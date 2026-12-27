import { useLayoutEffect } from 'react';

/**
 * T-543-28: keeps the content of an element that covers the window within what can be seen of
 * it. The keyboard of a phone lies over the window without making it smaller, so whatever
 * stands at the bottom would be behind it. The element itself stays as large as it is and
 * only gets a padding, so measuring it again gives the same.
 */
export function useVisibleArea(ref, active) {
  useLayoutEffect(() => {
    const view = window.visualViewport;
    if (!active || !view) return undefined;
    let last = '';
    let room = null; // how much can be seen, whichever part it is
    const fit = () => {
      const area = ref.current;
      if (!area) return;
      const { top, bottom } = area.getBoundingClientRect();
      // Somebody who enlarges the page wants to look closer: only the keyboard counts then.
      const zoomed = view.scale > 1.05;
      const over = zoomed ? 0 : Math.max(0, view.offsetTop - top);
      const under = Math.max(0, bottom - (zoomed ? top + view.height * view.scale : view.offsetTop + view.height));
      const padding = `${Math.round(over)}px 0 ${Math.round(under)}px`;
      if (padding === last) return;
      last = padding;
      area.style.padding = padding;
      // Where somebody only moves what can be seen, they want to read there (T-543-26).
      const before = room;
      room = Math.round(view.height * view.scale);
      if (room === before) return;
      // What somebody is typing in stays in sight.
      const field = document.activeElement;
      if (field?.matches('textarea, input') && area.contains(field)) field.scrollIntoView({ block: 'nearest' });
    };
    fit();
    view.addEventListener('resize', fit);
    view.addEventListener('scroll', fit);
    return () => {
      view.removeEventListener('resize', fit);
      view.removeEventListener('scroll', fit);
    };
  }, [ref, active]);
}
