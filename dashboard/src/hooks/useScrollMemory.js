import { useLayoutEffect } from 'react';

const positions = new Map();
const mounted = new Map(); // key -> the element that is on screen
const leaving = new Map(); // key -> the position before a step away from it

/** What is opened anew starts at the top. */
export const forgetScroll = key => positions.delete(key);

/** T-543-11: go to a position, at once or when the view is there again. */
export function restoreScroll(key, top) {
  positions.set(key, top);
  if (mounted.has(key)) mounted.get(key).scrollTop = top;
}

/** Keep the position as it is now for the step that is about to be taken. */
export const leaveScroll = key => leaving.set(key, mounted.get(key)?.scrollTop ?? positions.get(key) ?? 0);

/** The position to come back to. */
export const scrollToKeep = key => leaving.get(key) ?? positions.get(key) ?? 0;

/** The step is taken, or was none. */
export const scrollKept = () => leaving.clear();

/** Keeps the reading position under `key` while the view is not there. */
export function useScrollMemory(ref, key, ready) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!ready || !element) return undefined;
    element.scrollTop = positions.get(key) || 0;
    mounted.set(key, element);
    const remember = () => positions.set(key, element.scrollTop);
    element.addEventListener('scroll', remember, { passive: true });
    return () => {
      element.removeEventListener('scroll', remember);
      if (mounted.get(key) === element) mounted.delete(key);
    };
  }, [ref, key, ready]);
}
