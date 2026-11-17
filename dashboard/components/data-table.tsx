'use client'

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { buttonClass } from '@/components/ui'
import { cn } from '@/lib/format'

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

type RowId = string | number
type SortState = { key: string; direction: SortDirection } | null
type Density = 'normal' | 'compact'

const hideBelowClass: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'hidden sm:table-cell',
  md: 'hidden md:table-cell',
  lg: 'hidden lg:table-cell',
}

/** Compact control chrome, matching ui.tsx inputs at the denser table scale. */
const controlClass =
  'h-8 min-w-0 rounded-sm border border-white/[0.12] bg-ink-950/40 text-[12.5px] text-slate-100 transition-colors placeholder:text-slate-600 focus:border-accent-500/60 focus:outline-none focus:ring-1 focus:ring-accent-500/30'

const checkboxClass =
  'h-3.5 w-3.5 shrink-0 cursor-pointer align-middle accent-accent-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-ink-950 disabled:cursor-not-allowed disabled:opacity-40'

const cellPadding: Record<Density, string> = {
  normal: 'py-2.5',
  compact: 'py-1.5',
}

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

/** True for clicks on controls nested inside a clickable row: those must not start a navigation. */
function isInteractiveTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
  return Boolean(
    target.closest('a,button,input,select,textarea,label,[role="button"],[data-row-ignore]'),
  )
}

/**
 * Dense data table. Sorting is owned by the table itself (one click on a sortable header flips
 * asc/desc); filtering and selection can be lifted into `useDataTable` when a toolbar needs them.
 */
export function DataTable<T>({
  rows,
  columns,
  getRowId,
  selectable = false,
  selectedIds,
  onSelectedChange,
  onRowClick,
  rowHref,
  pendingIds,
  empty,
  density = 'normal',
  ariaLabel,
  query,
  onClearQuery,
}: {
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
  /** Optional extension: the active search term, used only by the built-in empty row. */
  query?: string
  onClearQuery?: () => void
}): JSX.Element {
  const router = useRouter()
  const [sort, setSort] = useState<SortState>(null)
  const [internalSelection, setInternalSelection] = useState<Set<RowId>>(() => new Set<RowId>())
  const selection = selectedIds ?? internalSelection
  const lastIndexRef = useRef<number | null>(null)
  const headerCheckboxRef = useRef<HTMLInputElement>(null)
  // One hidden next/link per linkable row: the row (which is a <tr>) cannot be an anchor,
  // so activating the row clicks this anchor and navigation stays client-side.
  const rowLinkRefs = useRef(new Map<RowId, HTMLAnchorElement>())

  const sortedRows = useMemo(() => {
    if (!sort) return rows
    const column = columns.find((candidate) => candidate.key === sort.key)
    if (!column?.value) return rows
    const read = column.value
    const factor = sort.direction === 'asc' ? 1 : -1
    return [...rows].sort((left, right) => compareValues(read(left), read(right)) * factor)
  }, [rows, columns, sort])

  const totalRows = sortedRows.length
  const allSelected =
    selectable && totalRows > 0 && sortedRows.every((row) => selection.has(getRowId(row)))
  const someSelected =
    selectable && !allSelected && sortedRows.some((row) => selection.has(getRowId(row)))

  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = Boolean(someSelected)
  }, [someSelected, allSelected])

  const updateSelection = (next: Set<RowId>) => {
    if (onSelectedChange) onSelectedChange(next)
    else setInternalSelection(next)
  }

  const toggleAll = () => {
    const next = new Set(selection)
    if (allSelected) {
      for (const row of sortedRows) next.delete(getRowId(row))
    } else {
      for (const row of sortedRows) next.add(getRowId(row))
    }
    lastIndexRef.current = null
    updateSelection(next)
  }

  const toggleRow = (index: number, event: ChangeEvent<HTMLInputElement>) => {
    const row = sortedRows[index]
    if (!row) return
    const id = getRowId(row)
    const next = new Set(selection)
    const shouldSelect = !next.has(id)
    const native = event.nativeEvent as MouseEvent | undefined
    const from = lastIndexRef.current

    // Shift-click selects the visible range since the previous checkbox, like a file list.
    if (native?.shiftKey && from !== null && from >= 0 && from < totalRows && from !== index) {
      const start = Math.min(from, index)
      const end = Math.max(from, index)
      for (let cursor = start; cursor <= end; cursor += 1) {
        const rangeRow = sortedRows[cursor]
        if (!rangeRow) continue
        const rangeId = getRowId(rangeRow)
        if (shouldSelect) next.add(rangeId)
        else next.delete(rangeId)
      }
    } else if (shouldSelect) {
      next.add(id)
    } else {
      next.delete(id)
    }

    lastIndexRef.current = index
    updateSelection(next)
  }

  const toggleSort = (key: string) => {
    setSort((current) =>
      current?.key === key
        ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' },
    )
  }

  const activateRow = (row: T) => {
    if (onRowClick) {
      onRowClick(row)
      return
    }
    const href = rowHref?.(row)
    if (!href) return
    const link = rowLinkRefs.current.get(getRowId(row))
    if (link) link.click()
    else router.push(href)
  }

  const columnCount = columns.length + (selectable ? 1 : 0)

  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full text-left" aria-label={ariaLabel}>
        <thead>
          <tr className="border-b border-white/[0.09]">
            {selectable ? (
              <th scope="col" className="h-9 w-10 px-3 text-left align-middle">
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  checked={Boolean(allSelected)}
                  onChange={toggleAll}
                  disabled={totalRows === 0}
                  aria-label="Select all rows"
                  className={checkboxClass}
                />
              </th>
            ) : null}
            {columns.map((column) => {
              const sortable = Boolean(column.sortable && column.value)
              const activeDirection = sort?.key === column.key ? sort.direction : null
              const ariaSort = sortable
                ? activeDirection === 'asc'
                  ? 'ascending'
                  : activeDirection === 'desc'
                    ? 'descending'
                    : 'none'
                : undefined

              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={ariaSort}
                  className={cn(
                    'mono-label h-9 whitespace-nowrap p-0 text-[11px] text-slate-500',
                    column.align === 'right' ? 'text-right' : 'text-left',
                    column.hideBelow && hideBelowClass[column.hideBelow],
                  )}
                >
                  {sortable ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className={cn(
                        'flex h-9 w-full items-center gap-1 px-3 transition-colors hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70',
                        column.align === 'right' ? 'justify-end text-right' : 'text-left',
                      )}
                    >
                      <span className="truncate">{column.header}</span>
                      <span
                        className={cn('sort-caret inline-flex shrink-0', activeDirection && 'text-accent-400')}
                        data-active={activeDirection ? 'true' : undefined}
                        aria-hidden
                      >
                        {activeDirection === 'desc' ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronUp className="h-3 w-3" />
                        )}
                      </span>
                    </button>
                  ) : (
                    <span
                      className={cn(
                        'flex h-9 items-center px-3',
                        column.align === 'right' && 'justify-end',
                      )}
                    >
                      {column.header}
                    </span>
                  )}
                </th>
              )
            })}
          </tr>
        </thead>

        {totalRows === 0 ? (
          <tbody>
            <tr>
              <td colSpan={columnCount} className="px-3 py-8 align-middle">
                {empty ?? (
                  <div className="flex flex-col items-center justify-center gap-1.5 text-center">
                    {query?.trim() ? (
                      <>
                        <p className="text-[12.5px] text-slate-400">No rows match “{query.trim()}”</p>
                        {onClearQuery ? (
                          <button
                            type="button"
                            onClick={onClearQuery}
                            className="text-[11.5px] text-slate-500 underline-offset-2 transition-colors hover:text-slate-200 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                          >
                            Clear search
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <p className="text-[12.5px] text-slate-500">No rows yet</p>
                    )}
                  </div>
                )}
              </td>
            </tr>
          </tbody>
        ) : (
          <tbody className="divide-y divide-white/[0.07]">
            {sortedRows.map((row, index) => {
              const id = getRowId(row)
              const selected = selection.has(id)
              const pending = pendingIds?.has(id) ?? false
              const href = rowHref?.(row)
              const interactive = Boolean(onRowClick || href) && !pending
              const rowLabel = columns[0]?.value ? String(columns[0].value(row)) : String(id)

              return (
                <tr
                  key={String(id)}
                  tabIndex={interactive ? 0 : undefined}
                  onClick={
                    interactive
                      ? (event) => {
                          if (event.defaultPrevented || isInteractiveTarget(event.target)) return
                          activateRow(row)
                        }
                      : undefined
                  }
                  onKeyDown={
                    interactive
                      ? (event) => {
                          if (event.key !== 'Enter' || event.defaultPrevented) return
                          if (isInteractiveTarget(event.target)) return
                          event.preventDefault()
                          activateRow(row)
                        }
                      : undefined
                  }
                  className={cn(
                    'transition-colors',
                    interactive && 'cursor-pointer',
                    selected ? 'bg-white/[0.04]' : 'hover:bg-white/[0.03]',
                    pending && 'pointer-events-none opacity-50',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70',
                  )}
                >
                  {selectable ? (
                    <td
                      className={cn('w-10 px-3 align-middle', cellPadding[density])}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={(event) => toggleRow(index, event)}
                        disabled={pending}
                        aria-label={`Select ${rowLabel}`}
                        className={checkboxClass}
                      />
                    </td>
                  ) : null}

                  {columns.map((column, columnIndex) => (
                    <td
                      key={column.key}
                      className={cn(
                        'px-3 align-middle text-[12.5px] text-slate-300',
                        cellPadding[density],
                        column.align === 'right' ? 'text-right data-mono' : 'text-left',
                        column.hideBelow && hideBelowClass[column.hideBelow],
                      )}
                    >
                      {column.cell(row)}
                      {columnIndex === 0 && href && !onRowClick ? (
                        <Link
                          href={href}
                          prefetch={false}
                          tabIndex={-1}
                          aria-hidden
                          onClick={(event) => event.stopPropagation()}
                          ref={(node) => {
                            if (node) rowLinkRefs.current.set(id, node)
                            else rowLinkRefs.current.delete(id)
                          }}
                          className="sr-only"
                        >
                          Open row
                        </Link>
                      ) : null}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        )}
      </table>
    </div>
  )
}

/**
 * Dense table toolbar: controlled search, compact filter selects, a mono result counter and
 * optional right-hand actions. Filtering itself is the parent's job (`useDataTable` does it).
 */
export function DataToolbar({
  query,
  onQueryChange,
  placeholder = 'Search rows',
  filters,
  resultCount,
  totalCount,
  actions,
}: {
  query: string
  onQueryChange: (value: string) => void
  placeholder?: string
  /** Each filter renders as a compact select. Value `''` means "all". */
  filters?: {
    id: string
    label: string
    value: string
    options: { value: string; label: string }[]
    onChange: (value: string) => void
  }[]
  resultCount: number
  totalCount: number
  /** Extra controls at the right (export, refresh, create). */
  actions?: ReactNode
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] px-3 py-2">
      <div className="relative w-full sm:w-64">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
          aria-hidden
        />
        <input
          type="text"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          autoComplete="off"
          spellCheck={false}
          className={cn(controlClass, 'w-full pl-8 pr-8')}
        />
        {query ? (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            aria-label="Clear search"
            className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[2px] text-slate-500 transition-colors hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
      </div>

      {filters?.map((filter) => {
        const hasAllOption = filter.options.some((option) => option.value === '')
        return (
          <div key={filter.id} className="relative">
            <select
              value={filter.value}
              onChange={(event) => filter.onChange(event.target.value)}
              aria-label={filter.label}
              className={cn(controlClass, 'appearance-none pl-2.5 pr-7')}
            >
              {hasAllOption ? null : <option value="">All {filter.label.toLowerCase()}</option>}
              {filter.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500"
              aria-hidden
            />
          </div>
        )
      })}

      <div className="ml-auto flex flex-wrap items-center gap-2">
        <span className="data-mono text-[11px] text-slate-500" aria-live="polite">
          {resultCount} of {totalCount}
        </span>
        {actions ? <div className="flex items-center gap-1.5">{actions}</div> : null}
      </div>
    </div>
  )
}

/** Appears once at least one row is selected: count, clear, bulk actions. Sticks above the table. */
export function BulkBar({
  count,
  onClear,
  children,
}: {
  count: number
  onClear: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <div className="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-white/[0.14] bg-ink-800 px-3 py-2">
      <span className="data-mono text-[11.5px] text-slate-100" aria-live="polite">
        {count} selected
      </span>
      <button type="button" onClick={onClear} className={buttonClass('ghost', 'sm')}>
        Clear
      </button>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  )
}

/**
 * Headless filtering/sorting/selection so every page behaves identically. Search is
 * case-insensitive over `searchKeys(row)` when given, else over the columns' `value`s.
 */
export function useDataTable<T>({
  rows,
  columns,
  searchKeys,
  initialSortKey,
  initialSortDirection = 'asc',
}: {
  rows: T[]
  columns: Column<T>[]
  getRowId: (row: T) => string | number
  searchKeys?: (row: T) => string
  initialSortKey?: string
  initialSortDirection?: SortDirection
}): {
  rows: T[]
  query: string
  setQuery: (value: string) => void
  sort: { key: string; direction: SortDirection } | null
  toggleSort: (key: string) => void
  selectedIds: Set<string | number>
  setSelectedIds: (ids: Set<string | number>) => void
  clearSelection: () => void
  totalCount: number
} {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: string; direction: SortDirection } | null>(() =>
    initialSortKey ? { key: initialSortKey, direction: initialSortDirection } : null,
  )
  const [selectedIds, setSelectedIds] = useState<Set<string | number>>(
    () => new Set<string | number>(),
  )

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return rows
    return rows.filter((row) => {
      if (searchKeys) return searchKeys(row).toLowerCase().includes(needle)
      return columns.some((column) => {
        if (!column.value) return false
        return String(column.value(row)).toLowerCase().includes(needle)
      })
    })
  }, [rows, columns, searchKeys, query])

  const sorted = useMemo(() => {
    if (!sort) return filtered
    const column = columns.find((candidate) => candidate.key === sort.key)
    if (!column?.value) return filtered
    const read = column.value
    const factor = sort.direction === 'asc' ? 1 : -1
    return [...filtered].sort((left, right) => compareValues(read(left), read(right)) * factor)
  }, [filtered, columns, sort])

  const toggleSort = (key: string) => {
    setSort((current) =>
      current?.key === key
        ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' },
    )
  }

  const clearSelection = () => setSelectedIds(new Set<string | number>())

  return {
    rows: sorted,
    query,
    setQuery,
    sort,
    toggleSort,
    selectedIds,
    setSelectedIds,
    clearSelection,
    totalCount: rows.length,
  }
}
