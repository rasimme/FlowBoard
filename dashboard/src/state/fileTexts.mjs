/**
 * What somebody typed in the editor of the Files page and has not saved (T-553), for each
 * file of each project by itself. It is in the storage of the tab, so it is there again
 * after another file, page or project, and after loading the page anew. Every change is
 * written at once: nothing says reliably when a page ends.
 *
 * Unlike the drafts in drafts.mjs none of them ever makes room for another. What the
 * storage does not take lasts as long as the page.
 *
 * A text is `{ text, base, … }` with `base`, the file it was made from, see FilePreview.
 */
const STORED_AS = 'flowboard:file-text:';

const unstored = new Map(); // id -> what the storage did not take
const listeners = new Set();
let version = 0;

const idOf = (project, path) => `${project}/${path}`;

function stored(id) {
  try { return sessionStorage.getItem(STORED_AS + id); } catch { return null; }
}

/** The text of this file that is not saved, or null. */
export function fileText(project, path) {
  if (!project || !path) return null;
  const id = idOf(project, path);
  if (unstored.has(id)) return unstored.get(id);
  try {
    const kept = JSON.parse(stored(id));
    return typeof kept?.text === 'string' && kept.base ? kept : null;
  } catch { return null; }
}

/** Keep `value` for this file, or nothing any more. */
export function keepFileText(project, path, value) {
  if (!project || !path) return;
  const id = idOf(project, path);
  const known = unstored.has(id) || stored(id) !== null;
  unstored.delete(id);
  if (value) {
    try { sessionStorage.setItem(STORED_AS + id, JSON.stringify(value)); } catch {
      unstored.set(id, value);
      try { sessionStorage.removeItem(STORED_AS + id); } catch { /* there is no storage */ }
    }
  } else {
    try { sessionStorage.removeItem(STORED_AS + id); } catch { /* there is no storage */ }
  }
  if (known === Boolean(value)) return;
  version += 1;
  listeners.forEach(listener => listener());
}

/** `text` is in the file now. What was typed since then stays. */
export function fileTextSaved(project, path, text) {
  if (fileText(project, path)?.text === text) keepFileText(project, path, null);
}

/** The ids of all files with a text that is not saved. */
function allIds() {
  const ids = [...unstored.keys()];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key.startsWith(STORED_AS)) ids.push(key.slice(STORED_AS.length));
    }
  } catch { /* there is no storage */ }
  return ids;
}

/** The files of a project with a text that is not saved. */
export function filesWithText(project) {
  const start = `${project}/`;
  return allIds().filter(id => id.startsWith(start)).map(id => id.slice(start.length)).sort();
}

/** For useSyncExternalStore: another number once other files have such a text. */
export const fileTextsVersion = () => version;
export function onFileTexts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The storage ends with the tab, and nobody knows whether it is closed or loaded anew. Also a
// text nobody has opened since then (T-562) is gone with it. A browser asks only once somebody
// has pressed something on the page.
globalThis.window?.addEventListener?.('beforeunload', (event) => {
  if (allIds().length) event.preventDefault();
});
