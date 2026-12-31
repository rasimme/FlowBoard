# FlowBoard Design Guidelines

Reference for UI consistency with the OpenClaw Gateway Dashboard.

## Design System Origin

FlowBoard follows the **OpenClaw Gateway Dashboard** design language.
The Gateway uses a compiled SPA (control-ui) with Lucide icons, CSS custom properties,
and a dark-first approach. FlowBoard mirrors these patterns in vanilla CSS + JS modules.

## Typography

| Token | Value |
|-------|-------|
| `--font-body` | Space Grotesk, system fallbacks |
| `--mono` | JetBrains Mono, system monospace |
| Display weight | 600–700 |
| Body weight | 400–500 |
| Mono weight | 400–500 |

## Colors

One color says something: the **accent**. In the browser and in Telegram it is our red; inside
OpenClaw it is that of the theme the user chose, light, dark or made by themselves, and it can change
while the page is open. So a color is never written down where it is used, only a token.

| What it is | How it looks |
|------------|--------------|
| Main button | `--accent`, letters `--on-accent`, hovered `--accent-raised`. One per place: if two would stand side by side, the other one is `secondary` |
| Progress | `--accent` on `--bg-hover`. Nothing reported: no bar, not an empty one |
| Status of a task | Steps of the accent, and a form for whom colors do not tell apart: dotted ring (backlog), ring (open), ring with a point (in progress), half full (review), full (done). `StatusDot.jsx`, `Mark` in `TaskMarks.jsx`, in bars `.is-fill-<status>` |
| Selected, focused | `--accent` as a border, `--accent-subtle` as a surface |
| Blocked | A lock and the word, `--status-blocked` |
| Needs attention, waits for the user | `--warn` |
| Error, cannot be undone, high priority | `--danger` |
| A design topic was approved | `--ok`. **The only green there is** |
| Everything else | `--text-strong`, `--text`, `--muted`, `--border-strong`, `--secondary`, `--veil`. When in doubt: this |

- **Letters on a filled surface** are `--on-accent`, `--on-danger` or `--on-warn`, never white or
  black. They are computed from the surface and have at least 4.5:1 on every one. Where a browser
  cannot do that, the letters of the OpenClaw theme are used, or black.
- **A new shade** is mixed from a token, such as `color-mix(in srgb, var(--accent) 20%, transparent)`.
  Black is allowed for shadows and for what lies behind a dialog.
- **Colors that mean somebody or something else** stay out of this: agents and notes on the canvas
  (hues, below), and code.

`test-design-tokens-drift.js` reports a fixed color, green or blue in the wrong place;
`test-colors-e2e.js` measures forms and contrasts in a browser.

## Color Palette

### Core

| Token | Value | Usage |
|-------|-------|-------|
| `--bg` | `#12141a` | Page background |
| `--bg-elevated` | `#1a1d25` | Raised surfaces |
| `--bg-hover` | `#262a35` | Hover states |
| `--card` | `#181b22` | Card backgrounds |
| `--text` | `#e4e4e7` | Primary text |
| `--text-strong` | `#fafafa` | Headings, emphasis |
| `--muted` | `#71717a` | Secondary text, icons |
| `--border` | `#27272a` | Default borders |
| `--border-strong` | `#3f3f46` | Hover borders |

### Accent

| Token | Value | Usage |
|-------|-------|-------|
| `--accent` | `#ff5c5c` | Primary accent (OpenClaw red) |
| `--accent-hover` | `#ff7070` | Accent as text, hovered |
| `--accent-raised` | computed | A filled accent surface, hovered |
| `--on-accent` | computed (black on our red) | Letters on the accent |
| `--accent-subtle` | `rgba(255, 92, 92, 0.15)` | Accent backgrounds |
| `--accent-border` | 35 % of the accent | Borders beside `--accent-subtle` |

### Semantic

| Token | Value | Usage |
|-------|-------|-------|
| `--ok` | `#22c55e` | An approved design topic, nothing else |
| `--ok-subtle` | `rgba(34, 197, 94, 0.12)` | The same, as a background |
| `--warn` | `#f59e0b` | Warning, medium priority |
| `--warn-subtle` | `rgba(245, 158, 11, 0.12)` | Warning backgrounds |
| `--danger` | `#ef4444` | Error, high priority |
| `--danger-subtle` | `rgba(239, 68, 68, 0.12)` | Error backgrounds |
| `--info` | `#3b82f6` | Numbers in code |

## Border Radius

| Token | Value | Usage |
|-------|-------|-------|
| `--radius-sm` | `6px` | Small elements (pills, badges) |
| `--radius` / `--radius-md` | `8px` | Default (cards, inputs) |
| `--radius-lg` | `12px` | Large containers |
| `--radius-full` | `9999px` | Fully rounded (pills, dots) |

## Icons

**Library:** Lucide (https://lucide.dev)
**Style:** Stroke-based, consistent with Gateway Dashboard.

| Property | Value |
|----------|-------|
| ViewBox | `0 0 24 24` |
| Render size | 14–18px (context-dependent) |
| Fill | `none` |
| Stroke | `currentColor` |
| Stroke width | `1.5px` |
| Stroke linecap | `round` |
| Stroke linejoin | `round` |

### Icon Template
```html
<svg width="14" height="14" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.5"
  stroke-linecap="round" stroke-linejoin="round">
  <path d="..."/>
</svg>
```

### Icons in Use
- **Delete:** Trash icon (14px, in task cards)
- **Spec file:** File-text icon (14px, in task meta)
- **Add spec:** File-plus icon (14px, ghost on hover)

## Buttons

### Standard Button
```css
padding: 6px 10px; /* btn-sm */
font-size: 11px;
border-radius: var(--radius);
```

### Icon Button (Gateway: `.btn--icon`)
```css
width: 26–36px; height: 26–36px;
display: inline-flex; align-items: center; justify-content: center;
border: 1px solid var(--border);
background: var(--veil);
border-radius: var(--radius-sm);
```
Hover: `background: var(--bg-hover); border-color: var(--border-strong);`

### Ghost Button
Default state: transparent, invisible.
Hover: subtle border + background fade-in.
Used for: add actions on cards (appears on parent hover).

## Cards

```css
background: var(--card);
border: 1px solid var(--border);
border-radius: var(--radius);
```
Hover: `border-color: var(--border-strong);`

## Pills / Badges

```css
padding: 4px 10px;
border-radius: var(--radius-full);
font-size: 11px;
font-weight: 500;
```
Priority pills: `--danger` (high), `--warn` (medium), `--muted` (low), each with 15 % of it as background.

## Interaction Patterns

### Hover
- Cards: border-color transition to `--border-strong`
- Buttons: background shift (`--veil` → `--bg-hover`)
- Ghost elements: opacity fade-in (0 → 0.5 → 1)
- Transitions: `var(--duration-fast)` (150ms)

### Popovers
```css
position: absolute;
width: max-content;
background: var(--card);
border: 1px solid var(--border);
border-radius: var(--radius);
box-shadow: 0 12px 28px rgba(0,0,0,.35);
z-index: 100;
animation: popIn var(--duration-fast);
```

### Toasts
Position: bottom-right. Auto-dismiss after 3s.
Types: info (default) and success have no color, warn and error have theirs.

## Scrollbars

Custom scrollbar implementation (`.cscroll-*` classes).
Track: transparent. Thumb: `var(--border)`, hover: `var(--border-strong)`.
Width: 8px. Border-radius: full.

## Responsive

Breakpoint: `900px`
- Below: collapse project sidebar, hide file tree
- Single-column layout for mobile

## Language

**All UI text in English** — labels, buttons, toasts, placeholders, tab names.
Project content (tasks, specs, docs) can be in any language.

## Shared components (React)

Reusable UI lives in `dashboard/src/components/` and is composed with React. Icons come from
[`lucide-react`](https://lucide.dev) (14px, stroke-based) — import the named icon, e.g.
`import { Trash2 } from 'lucide-react'`. Common building blocks:

- **Modals / dialogs** → `src/components/Modal.jsx` (overlay; Escape/backdrop close). Use for
  destructive actions instead of `confirm()`.
- **Toasts** → `window.showToast(message, type)` — `'info'` (default), `'success'`, `'warn'`,
  `'error'`; auto-dismisses.
- **Scrollable panels** → `src/components/ScrollArea.jsx` (custom scrollbar; native scrollbars are
  hidden globally in `dashboard.css`).
- **Popovers** → `src/components/Popover.jsx`.

**Convention:** shared UI → `src/components/`; view-specific rendering stays under that view's
`src/pages/*` or `src/components/<area>/`. If two views need the same element, extract a shared
component.

## Color tokens — the Hue palette

Agent chips and canvas notes share one palette of numbered hue tokens defined as CSS custom
properties in `dashboard/styles/dashboard.css` (`--hue-1` … `--hue-8`). Each hue exposes variants:

| Variant | Use |
|---------|-----|
| `--hue-N` | base fill |
| `--hue-N-fg` | foreground/text on the hue |
| `--hue-N-soft` | subtle translucent fill |
| `--hue-N-canvas` | darkened note tint (`color-mix(… 35%, #0a0c10)`) |
| `--hue-N-ring` / `--hue-N-ring-soft` | borders / strokes |

Canvas note colors map to hues via `COLOR_STROKE` in `src/utils/canvasConstants.mjs`
(`grey→1`, `teal→2`, `blue→3`, `green→4`, `red→5`, `yellow→6`). Never hard-code hex for these —
reference the token so agent chips and canvas stay consistent (T-342). The token-drift test
(`test-design-tokens-drift.js`) fails the build if a `var(--…)` usage references an undefined token.

---

*Based on OpenClaw Gateway Dashboard (control-ui), analyzed 2026-02-19. Updated 2026-12-31.*
