/**
 * What somebody typed and has not sent (T-543-14): comments, the form of a new topic,
 * answers to what waits on one (T-543-17), and the plan of tasks somebody is looking
 * at, with the request for changes (T-543-18). It is in the storage of the tab, so that it is still there after the page
 * was left for a conversation, whether or not the browser kept the page. Every
 * change is written at once: nothing says reliably when a page ends.
 *
 * The oldest drafts go once there are too many, those with `goesFirst` before all others:
 * nothing somebody typed is lost for them (T-543-26). Without the storage, or if it is
 * full, they last as long as the page.
 */
const STORED_AS = 'flowboard:drafts';
const AT_MOST = 30;
const MAX_STORED = 1000 * 1000;

let drafts = null; // "kind of" -> value, the newest last
const listeners = new Set();

function all() {
  if (drafts) return drafts;
  drafts = new Map();
  try {
    for (const [id, value] of JSON.parse(sessionStorage.getItem(STORED_AS)) || []) if (value) drafts.set(id, value);
  } catch { /* nothing there, or nothing of ours */ }
  return drafts;
}

/** Hears when the drafts are others because of what happened elsewhere. */
export function onOtherDrafts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The browser brought this page back as it was. The same tab can have sent or
// changed a draft since then, on another load of FlowBoard.
globalThis.window?.addEventListener?.('pageshow', ({ persisted }) => {
  if (!persisted) return;
  try { sessionStorage.getItem(STORED_AS); } catch { return; } // what is known here is all there is
  drafts = null;
  listeners.forEach(listener => listener());
});

export const draftOf = (kind, of) => all().get(`${kind} ${of}`) ?? null;

/** All of a kind: `[{ of, value }]`, the newest last. */
export function draftsOf(kind) {
  const start = `${kind} `;
  return [...all()].filter(([id]) => id.startsWith(start)).map(([id, value]) => ({ of: id.slice(start.length), value }));
}

/** Keep `value`, or forget the draft if that is empty. */
export function keepDraft(kind, of, value) {
  const id = `${kind} ${of}`;
  const known = all();
  if (!known.delete(id) && !value) return;
  if (value) known.set(id, value);
  let text = JSON.stringify([...known]);
  while (known.size > AT_MOST || (text.length > MAX_STORED && known.size > 1)) {
    known.delete([...known].find(([, { goesFirst }]) => goesFirst)?.[0] ?? known.keys().next().value);
    text = JSON.stringify([...known]);
  }
  try {
    if (known.size) sessionStorage.setItem(STORED_AS, text);
    else sessionStorage.removeItem(STORED_AS);
  } catch { /* they last as long as the page */ }
}
