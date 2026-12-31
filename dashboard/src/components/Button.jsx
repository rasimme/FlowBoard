/**
 * Button — Themed button with variant, size, and disabled support.
 * @param {'accent'|'secondary'|'danger'|'ghost'} [variant='accent'] - Visual style
 * @param {'xs'|'sm'|'md'|'lg'|'icon'} [size='md'] - Size preset
 * @param {string} [type='button'] - HTML button type
 * @param {string} [className] - Extra classes
 * @param {ReactNode} children - Button content
 * @example <Button variant="danger" size="sm">Delete</Button>
 */
const variants = {
  accent: 'bg-accent text-on-accent font-semibold hover:bg-accent-raised active:bg-accent-raised',
  secondary: 'bg-bg-elevated text-text hover:bg-bg-hover',
  danger: 'bg-danger text-on-danger hover:brightness-110',
  // Red outline — used for "about-to-confirm" destructive actions like
  // Empty Trash. Border-solid is essential; without it browsers keep
  // their UA-default outset border-style (Tailwind preflight is off).
  'danger-outline': 'bg-transparent text-danger border border-solid border-danger hover:bg-danger-subtle',
  ghost: [
    'bg-transparent text-text border border-solid border-transparent',
    'hover:bg-bg-hover hover:border-border-strong',
  ].join(' '),
};

const sizes = {
  xs: 'h-[24px] px-2.5 text-[11px]',
  sm: 'px-[10px] py-[6px] text-[11px]',
  md: 'px-3.5 py-1.5 text-sm',
  lg: 'px-5 py-2 text-base',
  icon: 'w-9 h-9 p-0',
};

export default function Button({
  variant = 'accent',
  size = 'md',
  type = 'button',
  className = '',
  children,
  ...props
}) {
  return (
    <button
      type={type}
      className={[
        'inline-flex items-center justify-center gap-1.5 rounded-lg',
        'font-medium transition-all duration-fast cursor-pointer',
        // `border border-solid border-transparent` is the baseline:
        // it forces `border-style: solid` (killing the UA-default
        // outset that Tailwind preflight would normally neutralise,
        // but is disabled in this project) and a transparent colour.
        // Variants that want a visible border just set border-color
        // (ghost, danger-outline). Variants without border specs
        // (accent, secondary, danger) keep the transparent baseline
        // — same box size, no bevel, no two-tone contour.
        'border border-solid border-transparent outline-none appearance-none focus-visible:shadow-focus-accent',
        'disabled:opacity-50 disabled:cursor-not-allowed',
        variants[variant],
        sizes[size],
        className,
      ].join(' ')}
      {...props}
    >
      {children}
    </button>
  );
}
