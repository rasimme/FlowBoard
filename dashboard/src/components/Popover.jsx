import { useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { getOverlayRoot } from '../utils/portalRoot.js';

/**
 * Popover — Anchored floating panel with animation, viewport clamping, and auto-close.
 * Renders via portal at body level to avoid scroll-container clipping.
 * Another press on what opened it closes it (T-543-26).
 * @param {boolean} open - Whether the popover is visible
 * @param {function} onClose - Called on click-outside, Escape, or scroll
 * @param {DOMRect} anchorRect - Anchor element's getBoundingClientRect() for positioning
 * @param {ReactNode} children - Popover content
 * @example
 * <Popover open={show} onClose={close} anchorRect={rect}>
 *   <Popover.Option onClick={handleA}>Option A</Popover.Option>
 *   <Popover.Option onClick={handleB}>Option B</Popover.Option>
 * </Popover>
 */
export default function Popover({ open, onClose, anchorRect, children, width }) {
  const ref = useRef(null);

  const handleClose = useCallback(() => {
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    // What opened it is where the anchor is. It would open it again with the click that follows
    // the press, so that click closes it, and nothing else hears of it. Also from the keyboard.
    const isOpener = (target) => {
      for (let node = target; node instanceof Element; node = node.parentElement) {
        const { left, top, width, height } = node.getBoundingClientRect();
        if (anchorRect && left === anchorRect.left && top === anchorRect.top && width === anchorRect.width && height === anchorRect.height) return true;
      }
      return false;
    };
    const onClickOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target) && !isOpener(e.target)) handleClose();
    };
    const onClickOpener = (e) => {
      if (!ref.current || ref.current.contains(e.target) || !isOpener(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    };
    const onEscape = (e) => {
      if (e.key === 'Escape') handleClose();
    };
    const onScroll = () => handleClose();

    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('click', onClickOpener, true);
    document.addEventListener('keydown', onEscape);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('click', onClickOpener, true);
      document.removeEventListener('keydown', onEscape);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, handleClose, anchorRect]);

  if (!open || !anchorRect) return null;

  // Position: default below anchor, flip above if overflows viewport
  const gap = 4;
  const popH = 200; // estimated max height for flip check
  // Width used for the right-edge clamp. 160 fits the short menus this was
  // built for (Status, Priority); anything wider under-clamps and can hang
  // off the right edge. Callers with wider content pass their own `width`
  // (T-452-2's work-state question form is 288). Default unchanged, so
  // existing call sites keep their exact positioning.
  const popW = typeof width === 'number' && width > 0 ? width : 160;

  let top = anchorRect.bottom + gap;
  let left = anchorRect.left;

  // Flip above if below overflows
  if (top + popH > window.innerHeight) {
    top = anchorRect.top - gap - popH;
    if (top < 0) top = anchorRect.bottom + gap; // fallback: stay below
  }

  // Clamp right edge
  if (left + popW > window.innerWidth) {
    left = window.innerWidth - popW - 8;
  }
  if (left < 8) left = 8;

  return createPortal(
    <div
      ref={ref}
      className="fixed bg-bg-elevated border border-border-strong rounded-lg shadow-lg py-1 w-max z-[1800] animate-pop-in"
      style={{ top, left }}
    >
      {children}
    </div>,
    getOverlayRoot()
  );
}

/**
 * Popover.Option — Standard option row inside a Popover.
 * @param {function} onClick - Click handler
 * @param {string} [className] - Extra classes
 * @param {ReactNode} children - Option label
 */
Popover.Option = function PopoverOption({ children, onClick, className = '' }) {
  // Reset classes (bg-transparent, border-0, appearance-none, text-inherit, font-[inherit])
  // restore what Tailwind preflight would normally do for <button>. Preflight is disabled
  // project-wide to avoid conflicts with legacy dashboard.css, so we apply the reset per-button.
  // Without this, browsers render buttons with `appearance: button` — light-gray bg, native
  // border, ~2px radius — which visually dominates the portaled popover interior.
  //
  // Padding and typography kept compact so short-label menus (status dots,
  // priority levels, route agents) stay visually tight. Popover's w-max on
  // the wrapper means the menu is as wide as its longest option — smaller
  // padding here = narrower popover overall.
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        // `w-full` deliberately NOT set: it produced a circular width
        // resolution with the popover wrapper's `w-max` (parent wants
        // max-content, child wants 100% of parent), which made the menu
        // render much wider than its actual content. Without w-full the
        // wrapper sizes to the widest row naturally.
        'block text-left text-xs px-2 py-1',
        'bg-transparent border-0 appearance-none text-inherit font-[inherit]',
        'hover:bg-bg-hover cursor-pointer transition-colors duration-fast',
        className,
      ].join(' ')}
    >
      {children}
    </button>
  );
};
