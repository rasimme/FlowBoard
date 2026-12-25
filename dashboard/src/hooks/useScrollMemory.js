import { useLayoutEffect } from 'react';

const positions = new Map();

/** What is opened anew starts at the top. */
export const forgetScroll = key => positions.delete(key);

/** Keeps the reading position under `key` while the view is not there. */
export function useScrollMemory(ref, key, ready) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!ready || !element) return undefined;
    element.scrollTop = positions.get(key) || 0;
    const remember = () => positions.set(key, element.scrollTop);
    element.addEventListener('scroll', remember, { passive: true });
    return () => element.removeEventListener('scroll', remember);
  }, [ref, key, ready]);
}
