/**
 * PriorityPill — color-coded priority indicator with optional click action.
 *
 * Styling follows the Claude-Design handoff bundle (ax-section5 §
 * AxPriorityPill): subtle tinted pill with lowercase label.
 *
 *   low    → neutral
 *   medium → amber-tinted
 *   high   → red-tinted
 *
 * @param {'high'|'medium'|'low'} priority
 * @param {function} [onClick] — makes the pill clickable (button vs span)
 * @param {string} [className] — extra classes
 */
const styles = {
  // Theme tokens, so the pill follows a host theme (T-515-3).
  low:    { color: 'var(--muted)', bg: 'color-mix(in srgb, var(--muted) 15%, transparent)' },
  medium: { color: 'var(--warn)', bg: 'color-mix(in srgb, var(--warn) 15%, transparent)' },
  high:   { color: 'var(--danger)', bg: 'color-mix(in srgb, var(--danger) 15%, transparent)' },
};

export default function PriorityPill({ priority, onClick, className = '' }) {
  const Tag = onClick ? 'button' : 'span';
  const s = styles[priority] || styles.medium;
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={[
        'inline-flex items-center px-[8px] py-[2px]',
        'text-[10px] font-medium tracking-normal lowercase',
        'rounded-full border-0 whitespace-nowrap',
        'transition-colors duration-fast',
        onClick && 'cursor-pointer',
        className,
      ].filter(Boolean).join(' ')}
      style={{ color: s.color, background: s.bg }}
    >
      {priority}
    </Tag>
  );
}
