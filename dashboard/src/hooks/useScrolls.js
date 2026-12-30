import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { allSeen, alsoSeen } from '../utils/designStage.mjs';

/**
 * T-557, T-577-2: what somebody has had in sight of a text, before one tap may save an answer to
 * it. For the overview and for the view beside a chat.
 */

const KEPT_MS = 100; // what was in sight as long as this was painted
const FADED = 14; // pixels at the end of a part that goes on below, see `is-cut` in design-stage.css

// What has to be read of a text before one tap saves, see aboutSeen.
export const asked = { 'data-asked': '' };
const isAsked = part => part.hasAttribute('data-asked') && Boolean(part.textContent.trim());
const toTop = node => [node, ...node.children].forEach((part) => { part.scrollTop = 0; });
/** The words that make it another text. What else stands there, such as a hint, comes and goes. */
const wordsOf = (node) => {
  const parts = [...node.children].filter(isAsked);
  return (parts.length ? parts : [node]).map(({ textContent }) => textContent).join('\n');
};

/**
 * A place that may have to scroll: `[ref, measured, measure]`. `measured` is null until it was
 * measured, then `{ high, full, read, below, above }`: how high its place is, how high all of it,
 * whether somebody scrolled to its end, and whether there is more below, or above. `parts` says the same of
 * each of its entries, for thenSeen and aboutSeen: one that is folded stays as it was, and one with `data-part` has that as its `part`. With `past`, what
 * somebody scrolls past counts as well, however large the steps are. While a dialog lies over it (`away`),
 * nothing is kept for later.
 * `measure('step')` forgets what was read: it was laid out in another way, maybe one nobody saw. What
 * was on screen before stays read. `measure('layout')` forgets that too. Whoever was in the middle of
 * what has to be read begins at its top then: at its end nothing would say what is missing. It begins anew with
 * another text, and with another `id`.
 */
export function useScrolls(id, { past = false, away = false } = {}) {
  const [node, ref] = useState(null);
  const [measured, setMeasured] = useState(null);
  const about = useRef(null);
  about.current ??= { said: null, read: false, parts: new Map(), kept: new WeakMap() };
  const keeping = useRef(null);
  const jumped = useRef(false); // the focus went to something further down, and nobody scrolled there
  useEffect(() => () => clearTimeout(keeping.current), []);
  const measure = useCallback((why) => {
    if (!node) return setMeasured(null);
    if (why === 'step' || why === 'layout') about.current = { ...about.current, read: false, parts: new Map() };
    if (why === 'layout') about.current.kept = new WeakMap();
    const { parts: before, kept } = about.current;
    const { clientHeight: high, scrollTop } = node;
    // On a phone nothing is cut, though a place for a finger may be larger than its line.
    const full = getComputedStyle(node).overflowY === 'visible' ? high : node.scrollHeight;
    const below = full - high - scrollTop > 1;
    const above = scrollTop > 1;
    if (scrollTop > 0 && !below && !jumped.current) about.current.read = true;
    const { top } = node.getBoundingClientRect();
    const end = below ? high - FADED : high;
    const look = (part) => {
      const had = before.get(part);
      const box = part.getBoundingClientRect();
      if (!box.height) return had || (isAsked(part) ? { asked: true, high: 0, full: 0, seen: [], read: false } : null);
      // A long text on a phone scrolls in a place of its own.
      const own = part.scrollHeight > part.clientHeight + 1 && getComputedStyle(part).overflowY !== 'visible';
      const all = own ? part.scrollHeight : box.height;
      const at = own ? [part.scrollTop, part.scrollTop + part.clientHeight] : [top - box.top, top + end - box.top];
      const same = had?.full === all; // laid out as before
      // Not only when a scroll is heard: the card can be drawn anew before that.
      const [from, to] = past && same && !jumped.current ? [Math.min(had.at[0], at[0]), Math.max(had.at[1], at[1])] : at;
      const seen = alsoSeen(same ? had.seen : [], all, from, to);
      const read = Boolean(had?.read) || kept.get(part) === part.textContent || allSeen(seen, all);
      // Nobody scrolls in what was not painted.
      if (past && same && read && !had.read && at[0] !== had.at[0]) kept.set(part, part.textContent);
      return { part: part.dataset.part, asked: isAsked(part), high: own ? part.clientHeight : high, full: all, seen, read, at, lost: past && !same && !read && at[0] > 1 };
    };
    const parts = new Map([...node.children].map(part => [part, look(part)]));
    if ([...parts.values()].some(part => part?.asked && part.lost)) {
      toTop(node);
      return measure('step');
    }
    about.current.parts = parts;
    clearTimeout(keeping.current);
    if (!away) keeping.current = setTimeout(() => parts.forEach((found, part) => { if (found?.read) kept.set(part, part.textContent); }), KEPT_MS);
    const now = { high, full, read: about.current.read, below, above, parts: [...parts.values()].map(part => part && { ...part, at: undefined, lost: undefined }) };
    return setMeasured(old => (JSON.stringify(old) === JSON.stringify(now) ? old : now));
  }, [node, past, away]);
  // Before it is painted, so that nobody sees or presses what counts for the text before.
  useLayoutEffect(() => {
    const said = node && `${id} ${wordsOf(node)}`;
    if (said === about.current.said) return;
    about.current = { said, read: false, parts: new Map(), kept: new WeakMap() };
    if (node) toTop(node);
    measure();
  });
  useEffect(() => {
    if (!node) return undefined;
    const observer = new ResizeObserver(measure);
    // Its entries as well: they can get higher while their place stays as it is.
    const observe = () => [node, ...node.children].forEach(part => observer.observe(part));
    const parts = new MutationObserver(observe);
    observe();
    parts.observe(node, { childList: true });
    const listen = { passive: true, capture: true }; // also to an entry that scrolls itself
    node.addEventListener('scroll', measure, listen);
    let frame = 0;
    const jump = ({ target }) => {
      if (target === node || isAsked(target)) return;
      jumped.current = true;
      cancelAnimationFrame(frame);
      // The scroll it causes is heard before the second frame.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { jumped.current = false; }); });
    };
    node.addEventListener('focusin', jump);
    return () => {
      cancelAnimationFrame(frame);
      jumped.current = false;
      node.removeEventListener('focusin', jump);
      observer.disconnect();
      parts.disconnect();
      node.removeEventListener('scroll', measure, listen);
    };
  }, [node, measure]);
  return [ref, measured, measure];
}
