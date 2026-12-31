/**
 * StatusDot — the sign of a task status. Every status has a form of its own (dotted ring, ring,
 * ring with a point, half full, full), so that it can be told without colors (D-006).
 *
 * @param {string} status - backlog, open, in-progress, review, done or archived
 * @param {string} [className] - Extra classes
 */
export default function StatusDot({ status, className = '' }) {
  return <span className={`status-dot status-dot-${status} ${className}`.trim()} aria-hidden="true" />;
}
