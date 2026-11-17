# Dashboard UI kit — build contract

Every page in `dashboard/app/**` must use these primitives. This file is the single source of
truth while the UI pass is in progress: build to these exact exports, do not invent parallel
ones. Written from the two reference PDFs (dashboard UI report + UX/conversion guide), adapted
to the existing "war board" design language (see `dashboard/DESIGN.md`).

## Non-negotiable design rules

1. **Tokens only.** Colour comes from Tailwind tokens defined in `app/globals.css` / `tailwind.config.ts`
   (`ink-*`, `slate-*`, `accent-*`, `steel-*`, `sage-*`, `danger-*`, `warn-*`, `paper`, `sheet`).
   Never a raw hex, never `text-blue-500`, never a gradient, never a glow, never `backdrop-blur`.
2. **Hairlines, not boxes.** Borders are `border-white/[0.07]` … `border-white/[0.14]` (the `--line`
   token picks these up). One border per surface. Separation inside a surface is a hairline or space,
   not a stack of cards.
3. **Type scale (dashboard is denser than marketing).** Body 12.5–13px, secondary 11.5–12px,
   labels 11px (`mono-label`), figures `data-mono` (tabular). Page titles use `PageHeader`.
   Never invent 14–18px body text in an app page.
4. **Radius.** `rounded-sm` (4px) on panels/inputs/buttons, `rounded-[2px]` on tags and rails.
   No `rounded-full` except status dots and avatars. No pills.
5. **Motion is tame.** 120–200ms, `transition-colors` / `transition-[width]` / opacity+translate
   only. Every animated class must be safe under `prefers-reduced-motion: reduce` (globals.css
   already zeroes animation/transition duration globally — do not add JS animation loops that
   ignore it; check `matchMedia('(prefers-reduced-motion: reduce)')` for anything JS-driven).
6. **Focus + keyboard.** Interactive elements get `focus-visible:ring-2 focus-visible:ring-accent-500/70`
   or rely on the global `:focus-visible` outline. Icon-only buttons need `aria-label`.
   Modals/popovers trap focus and restore it on close.
7. **Empty states are real.** Use `EmptyState` with a next action, never a bare "No data".
8. **Optimistic UI.** A write that the server will almost certainly accept renders *immediately*
   and reconciles or rolls back in the background. Use the pattern documented below.

## New component files (owner-locked)

| File | Owns |
| --- | --- |
| `components/ui.tsx` | existing primitives + conversion primitives (Lead only) |
| `components/charts.tsx` | all data visualisation |
| `components/data-table.tsx` | table, toolbar, bulk bar, `useDataTable` |
| `components/overlays.tsx` | Tabs, SegmentedControl, Modal, ConfirmDialog, Popover |
| `components/guild-shell.tsx` | the console shell / sidebar (Lead only) |
| `app/globals.css`, `lib/toast.tsx` | Lead only |

**Page owners must not edit owner-locked files.** Need a change there? Message the Lead.

## `components/charts.tsx`

Pure SVG, no chart library, no client-only measurement. Responsive via `viewBox` +
`preserveAspectRatio="none"` is *not* allowed for text; use fixed `height` and
`width="100%"` with `preserveAspectRatio="xMidYMid meet"` and a `viewBox` whose aspect ratio is
approximately right. Text inside charts must stay legible at 10–11px, so render axis labels as
HTML where possible (the SVG `text` fallback is fine for ticks).

```tsx
export type Tone = 'purple' | 'green' | 'red' | 'amber' | 'blue' | 'slate'
export type ChartDatum = { label: string; value: number; sublabel?: string }

/** Card wrapper with title / summary / range selector slot. No chart-specific chrome. */
export function ChartFrame(props: {
  title: string
  description?: string
  summary?: ReactNode     // the "quick summary" line, e.g. "24 of 30 reported"
  action?: ReactNode      // range selector lives here
  footer?: ReactNode
  children: ReactNode
  className?: string
}): JSX.Element

/** Vertical bars. Grid lines + value axis + per-bar hover title. */
export function BarChart(props: {
  data: ChartDatum[]
  height?: number          // px, default 160
  tone?: Tone              // default 'purple'
  max?: number             // default: nice max above data
  valueFormat?: (value: number) => string
  highlightIndex?: number
  showGrid?: boolean       // default true
  showValues?: boolean     // default false
  ariaLabel: string
}): JSX.Element

/** Single line, or 2–3 series. Dots optional, area wash optional. */
export function LineChart(props: {
  data: ChartDatum[]                       // x labels come from this
  series?: { name: string; values: number[]; tone: Tone }[]  // when set, data[].value is ignored
  height?: number
  tone?: Tone
  showGrid?: boolean
  showDots?: boolean
  valueFormat?: (value: number) => string
  ariaLabel: string
}): JSX.Element

/** Inline trend for a Stat card. No axes, no labels. */
export function Sparkline(props: {
  values: number[]
  tone?: Tone
  width?: number           // default 96
  height?: number          // default 28
  ariaLabel?: string
}): JSX.Element

/** Horizontal stacked bar with a legend. For composition (done / partial / missing). */
export function BreakdownBar(props: {
  segments: { label: string; value: number; tone: Tone }[]
  showLegend?: boolean     // default true
  ariaLabel: string
}): JSX.Element

/** Date/range selector for a chart. Small, tab-rail styled. */
export function RangeTabs(props: {
  options: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  ariaLabel: string
}): JSX.Element
```

Rules: grid lines use `stroke="rgb(var(--c-white) / 0.10)"`, bars `fill` from the accent/steel
tokens, labels `fill="currentColor"` with a `text-slate-500` container. Give every chart
`role="img"` and the given `ariaLabel`. Empty data → render `EmptyState`-like quiet message, not a
broken axis.

## `components/data-table.tsx`

```tsx
export type SortDirection = 'asc' | 'desc'

export interface Column<T> {
  key: string
  header: string
  /** Cell renderer. Renders plain nodes; the table adds padding/dividers. */
  cell: (row: T) => ReactNode
  /** Value used for sorting/filtering. Required when sortable or searchable. */
  value?: (row: T) => string | number
  sortable?: boolean
  align?: 'left' | 'right'
  /** Hide this column under a breakpoint. default: always visible */
  hideBelow?: 'sm' | 'md' | 'lg'
}

export function DataTable<T>(props: {
  rows: T[]
  columns: Column<T>[]
  getRowId: (row: T) => string | number
  /** Multi-select checkbox column + bulk actions. */
  selectable?: boolean
  selectedIds?: Set<string | number>
  onSelectedChange?: (ids: Set<string | number>) => void
  /** Row click / link. Renders rows as clickable (with keyboard support). */
  onRowClick?: (row: T) => void
  rowHref?: (row: T) => string
  /** Dim + strike a row while its optimistic delete is in flight. */
  pendingIds?: Set<string | number>
  empty?: ReactNode
  /** Rows are tall enough for two lines of metadata by default. */
  density?: 'normal' | 'compact'
  ariaLabel: string
}): JSX.Element

export function DataToolbar(props: {
  query: string
  onQueryChange: (value: string) => void
  placeholder?: string
  /** Each filter renders as a compact select. Value `''` means "all". */
  filters?: { id: string; label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }[]
  resultCount: number
  totalCount: number
  /** Extra controls at the right (export, refresh, create). */
  actions?: ReactNode
}): JSX.Element

/** Appears once at least one row is selected: count, clear, bulk actions. */
export function BulkBar(props: {
  count: number
  onClear: () => void
  children: ReactNode       // action buttons
}): JSX.Element

/** Optional headless helper so sorting/filtering behaviour is identical everywhere. */
export function useDataTable<T>(props: {
  rows: T[]
  columns: Column<T>[]
  getRowId: (row: T) => string | number
  searchKeys?: (row: T) => string
  initialSortKey?: string
  initialSortDirection?: SortDirection
}): {
  rows: T[]                       // filtered + sorted
  query: string
  setQuery: (value: string) => void
  sort: { key: string; direction: SortDirection } | null
  toggleSort: (key: string) => void
  selectedIds: Set<string | number>
  setSelectedIds: (ids: Set<string | number>) => void
  clearSelection: () => void
  totalCount: number
}
```

Rules: header row is `h-9` with `mono-label`-ish 11px text and a sort caret that only shows on
hover/focus/active; rows separated by `divide-y divide-white/[0.07]` at 12.5px; numbers right
aligned `data-mono`; the whole table sits inside a `surface` (or a `Card`) without a second border.
Multi-select: header tri-state checkbox (`indeterminate` via ref), shift-click range select.
Accessibility: `<th scope="col">`, `aria-sort`, `aria-label` on the table and checkboxes.

## `components/overlays.tsx`

```tsx
export function Tabs(props: {
  tabs: { id: string; label: string; count?: number; icon?: ReactNode }[]
  active: string
  onChange: (id: string) => void
  ariaLabel: string
  className?: string
  /** 'underline' (default, board style) | 'rail' (bordered segmented) */
  variant?: 'underline' | 'rail'
}): JSX.Element

export function SegmentedControl(props: {
  options: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  ariaLabel: string
  size?: 'sm' | 'md'
  /** 'board' (dark console, default) | 'sheet' (paper Player Pass surface) */
  tone?: 'board' | 'sheet'
}): JSX.Element

export function Modal(props: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'      // 400 / 520 / 720 px max width
  /** Set false for forms that must be dismissed deliberately. Default true. */
  dismissOnBackdrop?: boolean
}): JSX.Element | null

export function ConfirmDialog(props: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  description: string
  confirmLabel: string
  tone?: 'danger' | 'primary'
  loading?: boolean
}): JSX.Element | null

export function Popover(props: {
  trigger: ReactNode        // must be a focusable element (button)
  children: ReactNode | ((close: () => void) => ReactNode)
  label: string
  align?: 'start' | 'end'
  side?: 'bottom' | 'top'
  className?: string
}): JSX.Element
```

Rules: render through `createPortal` into `document.body` (guard `typeof document`). Backdrop
class `chart-in`? No — use the pre-defined classes `overlay-in`, `modal-in`, `popover-in` (already
in `globals.css`). Esc closes, backdrop click closes when allowed, focus moves into the dialog on
open and back to the trigger on close, `body` scroll locks while open, Tab cycles inside.
Popovers are non-blocking: click-away + Esc close, no scroll lock.

## `components/ui.tsx` — conversion primitives (Lead owns the file)

Page code may import these; they are added by the Lead in the same pass.

```tsx
/** Exact figure + anchored baseline + per-unit equivalent. Never ranges. */
export function PriceAnchor(props: {
  amount: ReactNode          // already formatted, e.g. "$84"
  cadence?: string           // "year"
  baseline?: string          // strikethrough comparison, e.g. "$144"
  baselineNote?: string      // "billed monthly"
  perUnit?: string           // "$7/month equivalent"
  tone?: 'default' | 'sheet'
}): JSX.Element

/** Goal-gradient progress: never renders 0%. A floor of 20% is credited on arrival. */
export function GoalProgress(props: {
  value: number
  max: number
  /** Steps credited before the user has done anything. Default 20% of max. */
  headStart?: number
  label?: string
  hint?: ReactNode
  tone?: Tone
}): JSX.Element

/** Paywall as transparent milestones, not a feature list. */
export function MilestoneTimeline(props: {
  rows: { when: string; title: string; detail?: string; state: 'done' | 'now' | 'next' }[]
  className?: string
}): JSX.Element

/** Objection killer printed right beside the primary action. */
export function Reassurance(props: { items: string[]; className?: string }): JSX.Element

/** Quantified effort instead of "quick setup". */
export function EffortBadge(props: { text: string; icon?: ReactNode }): JSX.Element

/** Loss-aversion notice. Use once per page, only for a real consequence. */
export function LossNotice(props: { title: string; children?: ReactNode; className?: string }): JSX.Element
```

## Optimistic UI pattern

```tsx
const [pending, setPending] = useState<Set<Id>>(new Set())
async function remove(id: Id) {
  const snapshot = rows
  setRows((current) => current.filter((row) => row.id !== id))   // instant
  setPending((set) => new Set(set).add(id))
  try {
    await deleteRow(id)
    toast.success('Removed', 'The bot sees the change immediately.')
  } catch (caught) {
    setRows(snapshot)                                            // rollback
    toast.error('Could not remove', caught instanceof Error ? caught.message : undefined)
  } finally {
    setPending((set) => { const next = new Set(set); next.delete(id); return next })
  }
}
```

Deletes/bulk actions/selects are optimistic. Anything that changes money or permissions waits for
the server and shows a disabled + spinner state.

## Copy rules (conversion guide, applied)

- **Ownership microcopy.** "Start my free trial", "Keep my war board", "Add my first team".
  Never "Subscribe", never "Select".
- **Exact figures.** No ranges, no "from". Show the single number the user will pay, and put the
  full total inside the primary button label when it is a purchase.
- **No mental arithmetic.** Compute totals, per-month equivalents, days left, and savings on screen.
- **Transparency.** Trial surfaces show the timeline: start → reminder on day 5 → billing on day 7.
- **Objection killers** sit next to the CTA: "No card needed", "Cancel any time before <date>".
- **Quantified effort**: "Starts in 2 taps", "3 fields, 30 seconds".
- **Loss aversion**: name what is at risk (history, data, progress), not what is gained.
- **Goal gradient**: never a 0% bar; setup/onboarding starts at a 20% head start.
- **Reciprocity/endowment**: let the user configure or preview before any signup/paywall ask.
