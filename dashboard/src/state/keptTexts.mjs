/**
 * Texts somebody typed and has not saved, each by itself in the storage of the tab, so they
 * are there again after another page or project, and after loading the page anew. Every change
 * is written at once: nothing says reliably when a page ends.
 *
 * Unlike the drafts in drafts.mjs none of them ever makes room for another, or for a draft.
 * What the storage does not take lasts as long as the page.
 */

/** Texts under names that start with `storedAs`. What `isText` refuses is none of them. */
export function keptTexts(storedAs, isText) {
  const unstored = new Map(); // id -> what the storage did not take
  const stored = (id) => {
    try { return sessionStorage.getItem(storedAs + id); } catch { return null; }
  };
  const forget = (id) => {
    try { sessionStorage.removeItem(storedAs + id); } catch { /* there is no storage */ }
  };

  const get = (id) => {
    if (unstored.has(id)) return unstored.get(id);
    try {
      const kept = JSON.parse(stored(id));
      return isText(kept) ? kept : null;
    } catch { return null; }
  };

  /** Keep `value`, or nothing any more. True if there is a text now and was none, or the other way round. */
  const keep = (id, value) => {
    const known = unstored.has(id) || stored(id) !== null;
    unstored.delete(id);
    if (value) {
      try { sessionStorage.setItem(storedAs + id, JSON.stringify(value)); } catch {
        unstored.set(id, value);
        forget(id); // or an older one would be there after loading the page anew
      }
    } else forget(id);
    return known !== Boolean(value);
  };

  const ids = () => {
    const found = [...unstored.keys()];
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key.startsWith(storedAs)) found.push(key.slice(storedAs.length));
      }
    } catch { /* there is no storage */ }
    return found;
  };

  // The storage ends with the tab, and nobody knows whether it is closed or loaded anew. Also a
  // text nobody has opened since then (T-562) is gone with it. A browser asks only once somebody
  // has pressed something on the page.
  globalThis.window?.addEventListener?.('beforeunload', (event) => {
    if (ids().length) event.preventDefault();
  });
  return { get, keep, ids };
}
