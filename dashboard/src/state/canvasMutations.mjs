// Canvas API mutations (T-340-3) — fetch wrappers around the unchanged
// canvas endpoints (ADR-0014), with the exact optimistic-update ordering of
// the vanilla canvas: create is server-first (the note id comes from the
// server), text/color/size/position update memory first and persist silently.

import { remapRestoredConnections } from './canvasStore.mjs';
import { apiFetch } from '../utils/apiFetch.js';

function toast(msg, type) {
  if (window.showToast) window.showToast(msg, type);
}

// T-543-33: for each project the writes that are under way, and how many began or ended (T-562).
const writesOf = new Map();
const WAIT_FOR_WRITES_MS = 10000;

function writesIn(project) {
  if (!writesOf.has(project)) writesOf.set(project, { open: new Set(), count: 0 });
  return writesOf.get(project);
}

function api(path, opts = {}) {
  const writes = writesIn(path.split('/')[2]);
  const request = send(path, opts);
  writes.count += 1;
  writes.open.add(request);
  const done = () => { writes.count += 1; writes.open.delete(request); };
  request.then(done, done);
  return request;
}

/**
 * The notes and connections of a project. A list that was read while something was being
 * written may be without it, and would take away what is on the canvas already, such as a
 * new note. So it is read once more then, after the writes, as long as `wanted()`.
 * A write that gets no answer holds nothing up for good: it is no longer waited for, but the
 * list is read again, because others may have ended meanwhile (T-562).
 */
export async function readCanvas(project, wanted = () => true) {
  const writes = writesIn(project);
  const givenUp = new Set();
  const awaited = () => [...writes.open].filter(write => !givenUp.has(write));
  for (;;) {
    const before = writes.count;
    const clean = awaited().length === 0;
    const res = await apiFetch(`/api/projects/${project}/canvas`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!wanted() || (clean && writes.count === before)) return data;
    let timer;
    const enough = new Promise((resolve) => { timer = setTimeout(resolve, WAIT_FOR_WRITES_MS, true); });
    const gaveUp = await Promise.race([Promise.allSettled(awaited()), enough]) === true;
    clearTimeout(timer);
    if (!wanted()) return data;
    if (gaveUp) awaited().forEach(write => givenUp.add(write));
  }
}

async function send(path, opts) {
  // Route through apiFetch so canvas calls carry auth (session cookie via
  // credentials + Telegram init-data) like the rest of the app — a bare fetch
  // here 403'd under the Telegram/JWT tunnel deployment (T-355). apiFetch
  // stringifies object bodies and sets Content-Type.
  const res = await apiFetch(`/api${path}`, {
    method: opts.method || 'GET',
    body: opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && data.error === undefined) data.error = `HTTP ${res.status}`;
  return data;
}

/** Server-first create (vanilla createNoteAt). Returns the created note or null. */
export async function createNoteAt(project, dispatch, x, y) {
  if (!project) return null;
  try {
    const res = await api(`/projects/${project}/canvas/notes`, {
      method: 'POST',
      body: { text: '', x: Math.round(x), y: Math.round(y), color: 'grey' },
    });
    if (res.ok && res.note) {
      dispatch({ type: 'note-created', note: res.note });
      return res.note;
    }
    return null;
  } catch {
    toast('Failed to create note', 'error');
    return null;
  }
}

/** Optimistic text save; persistence failure is silent (vanilla saveNoteText). */
export async function saveNoteText(project, dispatch, id, text) {
  dispatch({ type: 'editing', id: null });
  dispatch({ type: 'note-patch', id, patch: { text } });
  if (!project) return;
  try {
    await api(`/projects/${project}/canvas/notes/${id}`, { method: 'PUT', body: { text } });
  } catch { /* silent — data is in memory */ }
}

/** Immediate position persist after drag end (vanilla saveNotePosition). */
export async function saveNotePosition(project, note) {
  if (!project || !note) return;
  try {
    await api(`/projects/${project}/canvas/notes/${note.id}`, {
      method: 'PUT', body: { x: Math.round(note.x), y: Math.round(note.y) },
    });
  } catch {
    toast('Position save failed — refresh may revert', 'warn');
  }
}

export async function deleteNote(project, dispatch, id) {
  if (!project) return false;
  try {
    const res = await api(`/projects/${project}/canvas/notes/${id}`, { method: 'DELETE' });
    if (res.ok) {
      dispatch({ type: 'note-deleted', id });
      return true;
    }
    return false;
  } catch {
    toast('Failed to delete note', 'error');
    return false;
  }
}

/**
 * Restore a just-deleted snapshot (T-345-5, Undo). Re-creates each buffered
 * note via POST (the server assigns a NEW id — canvas ids are monotonic and
 * never reused, so the old ids cannot return), builds an old→new id map, then
 * re-creates the buffered connections remapped onto the new ids. Returns the
 * map so the caller can re-select the restored notes. Note content, position,
 * color, size and the connection topology all come back; only the opaque id
 * strings differ — acceptable for undoing an accidental delete, and the only
 * possible behavior without a server-side soft-delete/restore endpoint.
 */
export async function restoreNotes(project, dispatch, snapshot) {
  if (!project || !snapshot) return new Map();
  const notes = snapshot.notes || [];
  // M4: the note POSTs are independent (the server assigns fresh ids), so fire
  // them in parallel instead of awaiting one at a time. Zip the results back
  // onto the source notes by index so the old→new id map stays correctly
  // aligned regardless of completion order.
  const results = await Promise.all(notes.map(n =>
    api(`/projects/${project}/canvas/notes`, {
      method: 'POST',
      body: { text: n.text, x: n.x, y: n.y, color: n.color, size: n.size },
    }).then(res => res, () => null) // per-note failure: best-effort restore
  ));
  const idMap = new Map();
  results.forEach((res, i) => {
    if (res && res.ok && res.note) {
      dispatch({ type: 'note-created', note: res.note });
      idMap.set(notes[i].oldId, res.note.id);
    }
  });
  // Connections depend on the id map; create them after the notes exist. (Kept
  // sequential — the set is small and saveConnection dedupes A→B/B→A.)
  for (const c of remapRestoredConnections(snapshot.connections || [], idMap)) {
    // eslint-disable-next-line no-await-in-loop
    await saveConnection(project, dispatch, c.from, c.to, c.fromPort, c.toPort);
  }
  if (idMap.size < notes.length) {
    toast('Some notes could not be restored', 'warn');
  }
  return idMap;
}

export async function setNoteColor(project, dispatch, id, color) {
  dispatch({ type: 'note-patch', id, patch: { color } });
  if (!project) return;
  try {
    await api(`/projects/${project}/canvas/notes/${id}`, { method: 'PUT', body: { color } });
  } catch { /* silent */ }
}

export async function setNoteSize(project, dispatch, id, size) {
  dispatch({ type: 'note-patch', id, patch: { size } });
  if (!project) return;
  try {
    await api(`/projects/${project}/canvas/notes/${id}`, { method: 'PUT', body: { size } });
  } catch { /* silent */ }
}

/** Create one note from a template (used by duplicate/paste). */
async function createNoteFrom(project, dispatch, body) {
  const res = await api(`/projects/${project}/canvas/notes`, { method: 'POST', body });
  if (res.ok && res.note) {
    dispatch({ type: 'note-created', note: res.note });
    return res.note.id;
  }
  return null;
}

/** Duplicate the given notes +40/+40 (vanilla duplicateSelected). Returns new ids. */
export async function duplicateNotes(project, dispatch, notes) {
  if (!project) return [];
  const newIds = [];
  for (const note of notes) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const id = await createNoteFrom(project, dispatch, {
        text: note.text || '',
        x: Math.round(note.x + 40),
        y: Math.round(note.y + 40),
        color: note.color || 'grey',
        size: note.size || 'small',
      });
      if (id) newIds.push(id);
    } catch { /* vanilla: per-note failures are silent */ }
  }
  if (newIds.length > 0) dispatch({ type: 'selection', ids: newIds });
  return newIds;
}

/** Paste clipboard items centered at (cx, cy) (vanilla pasteFromClipboard). */
export async function pasteNotes(project, dispatch, clipboard, cx, cy) {
  if (!project || clipboard.length === 0) return [];
  const newIds = [];
  for (const item of clipboard) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const id = await createNoteFrom(project, dispatch, {
        text: item.text,
        x: Math.round(cx + item.offsetX),
        y: Math.round(cy + item.offsetY),
        color: item.color,
        size: item.size,
      });
      if (id) newIds.push(id);
    } catch { /* silent */ }
  }
  if (newIds.length > 0) dispatch({ type: 'selection', ids: newIds });
  return newIds;
}

/**
 * Persist a dragged connection (vanilla saveConnection): the server dedupes
 * A→B/B→A (`duplicate: true` → no-op) and may answer `updated: true` when an
 * existing edge got new ports.
 */
export async function saveConnection(project, dispatch, fromId, toId, fromPort, toPort) {
  if (!project) return;
  try {
    const res = await api(`/projects/${project}/canvas/connections`, {
      method: 'POST',
      body: { from: fromId, to: toId, fromPort: fromPort || null, toPort: toPort || null },
    });
    if (res.ok && res.updated) {
      dispatch({ type: 'connection-ports', from: fromId, to: toId, fromPort, toPort });
    } else if (res.ok && !res.duplicate) {
      dispatch({
        type: 'connection-added',
        connection: { from: fromId, to: toId, fromPort: fromPort || null, toPort: toPort || null },
      });
    }
  } catch {
    toast('Failed to save connection', 'error');
  }
}

export async function deleteConnection(project, dispatch, from, to) {
  if (!project) return;
  try {
    await api(`/projects/${project}/canvas/connections`, {
      method: 'DELETE', body: { from, to, confirmation: 'delete-connections' }, // T-417-23
    });
    dispatch({ type: 'connection-deleted', from, to });
  } catch {
    toast('Failed to delete connection', 'error');
  }
}

/**
 * Promote selected notes to tasks via a Specify session (vanilla
 * sendPromote): empty notes are filtered, only intra-selection connections
 * travel, a duplicate active session (409) reopens the existing stepper.
 * `showStepper(sessionId)` opens the SpecifyStepper (SpecifyContext.show).
 */
export async function sendPromote(project, notes, connections, noteIds, mode, showStepper) {
  if (!project) return;

  const selected = noteIds
    .map(id => notes.find(n => n.id === id))
    .filter(n => n && n.text?.trim());
  if (selected.length === 0) {
    toast('No notes with text to promote', 'warn');
    return;
  }

  const idSet = new Set(noteIds);
  const conns = connections.filter(c => idSet.has(c.from) && idSet.has(c.to));

  try {
    const res = await api(`/projects/${project}/canvas/promote`, {
      method: 'POST',
      body: {
        notes: selected.map(n => ({ id: n.id, text: n.text, color: n.color || 'grey' })),
        connections: conns.map(c => ({ from: c.from, to: c.to })),
        mode,
      },
    });
    if (!res.ok) {
      if (res.error?.includes('active Specify session')) {
        const match = res.error.match(/(specify-[\w-]+)/);
        if (match?.[1] && showStepper) {
          showStepper(match[1]);
          return;
        }
      }
      toast(res.error || 'Promote failed', 'error');
      return;
    }
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success');
    if (!showStepper) {
      toast('Specify stepper not available', 'error');
      return;
    }
    showStepper(res.sessionId);
  } catch (err) {
    toast('Promote failed: ' + (err.message || 'Unknown error'), 'error');
  }
}

/**
 * Notes created via API land at (0,0); scatter them around the visible
 * center so they don't stack (vanilla repositionZeroNote). Persists silently.
 */
export function repositionZeroNote(project, dispatch, note, viewportW, viewportH, pan, scale) {
  const cx = (viewportW / 2 - pan.x) / scale;
  const cy = (viewportH / 2 - pan.y) / scale;
  // Round once so the in-memory note matches exactly what is persisted (avoids a
  // fractional-vs-rounded drift between state and the server, T-355).
  const x = Math.round(cx + (Math.random() - 0.5) * 200);
  const y = Math.round(cy + (Math.random() - 0.5) * 100);
  dispatch({ type: 'note-patch', id: note.id, patch: { x, y } });
  if (!project) return;
  api(`/projects/${project}/canvas/notes/${note.id}`, {
    method: 'PUT', body: { x, y },
  }).catch(() => {});
}
