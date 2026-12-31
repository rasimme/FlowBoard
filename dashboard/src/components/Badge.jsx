/**
 * Badge — Inline status/label pill with semantic color variants.
 * @param {'default'|'accent'|'success'|'warning'|'danger'|'info'} [variant='default'] - Color variant
 * @param {string} [className] - Extra classes
 * @param {ReactNode} children - Badge text
 * @example <Badge variant="success">Active</Badge>
 */
const variants = {
  default: 'bg-bg-elevated text-muted',
  accent: 'bg-accent-subtle text-accent',
  success: 'bg-accent-subtle text-accent',
  warning: 'bg-warn-subtle text-warn',
  danger: 'bg-danger-subtle text-danger',
  info: 'bg-bg-elevated text-text',
};

export default function Badge({
  variant = 'default',
  className = '',
  children,
  ...props
}) {
  return (
    <span
      className={[
        'inline-flex items-center px-[11px] py-[5px] text-[12px] font-medium rounded-full',
        variants[variant],
        className,
      ].join(' ')}
      {...props}
    >
      {children}
    </span>
  );
}
