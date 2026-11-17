import type { ReactNode } from 'react'
import { cn } from '@/lib/format'

/**
 * The individual product is a schedule printed on a lit paper sheet, pinned to the same
 * board the staff console uses. Everything here is server-safe (no hooks, no 'use client')
 * so both server pages and client components can share it.
 */

export function Sheet({
  children,
  className,
  pinned = false,
}: {
  children: ReactNode
  className?: string
  pinned?: boolean
}) {
  return <div className={cn('sheet', pinned && 'sheet-pinned', className)}>{children}</div>
}

/** One ruled strip at the top of a sheet: what it is on the left, a quiet note on the right. */
export function SheetHead({
  left,
  right,
  className,
}: {
  left: ReactNode
  right?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-sheet-line/15 px-4 py-3 sm:px-5',
        className,
      )}
    >
      {left}
      {right ? <div className="text-[11.5px] leading-4 text-sheet-muted">{right}</div> : null}
    </div>
  )
}

/** Small sheet label used in sheet heads and over groups. */
export function SheetLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('text-[11.5px] font-medium leading-4 text-sheet-muted', className)}>
      {children}
    </p>
  )
}

export type AlertState = 'next' | 'upcoming' | 'past'
export type SurfaceTone = 'sheet' | 'board'

/**
 * One line of the alert timeline. The time is a ruled column on the left, the alert sits
 * beside it, and only the next alert carries the signal mark. Reads like a timetable, not a
 * list of cards. `tone="board"` is the same row on the dark board (the Hub cards), so the
 * timetable never lands as dark ink on a dark panel.
 */
export function AlertRow({
  time,
  label,
  note,
  state = 'upcoming',
  tag,
  tone = 'sheet',
}: {
  time: string
  label: string
  note?: string
  state?: AlertState
  tag?: string
  tone?: SurfaceTone
}) {
  const board = tone === 'board'
  return (
    <li
      className={cn(
        'flex items-start justify-between gap-4 border-t py-3 first:border-t-0',
        board ? 'border-white/[0.07]' : 'border-sheet-line/12',
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          className={cn(
            'data-mono w-[74px] shrink-0 whitespace-pre-line pt-px text-[11px] leading-4 sm:w-[92px]',
            board ? 'text-slate-500' : 'text-sheet-muted',
          )}
        >
          {time}
        </span>
        <span
          aria-hidden
          className={cn(
            'mt-[5px] h-1.5 w-1.5 shrink-0 border',
            board
              ? state === 'next'
                ? 'border-accent-500 bg-accent-500'
                : state === 'past'
                  ? 'border-white/[0.2] bg-white/[0.2]'
                  : 'border-white/[0.32] bg-transparent'
              : state === 'next'
                ? 'border-sheet-mark bg-sheet-mark'
                : state === 'past'
                  ? 'border-sheet-line/25 bg-sheet-line/25'
                  : 'border-sheet-line/45 bg-transparent',
          )}
        />
        <div className="min-w-0">
          <p
            className={cn(
              'text-[13px] leading-5',
              board
                ? state === 'past'
                  ? 'text-slate-500'
                  : 'text-slate-200'
                : state === 'past'
                  ? 'text-sheet-muted'
                  : 'text-sheet-ink',
              state === 'next' && 'font-medium',
            )}
          >
            {label}
          </p>
          {note ? (
            <p
              className={cn(
                'mt-0.5 text-[11.5px] leading-4',
                board ? 'text-slate-500' : 'text-sheet-muted',
              )}
            >
              {note}
            </p>
          ) : null}
        </div>
      </div>
      {tag ? (
        <span
          className={cn(
            'mt-0.5 shrink-0 text-[11.5px] leading-4',
            state === 'next'
              ? board
                ? 'font-medium text-accent-300'
                : 'font-medium text-sheet-mark-ink'
              : board
                ? 'text-slate-500'
                : 'text-sheet-muted',
          )}
        >
          {tag}
        </span>
      ) : null}
    </li>
  )
}

/** Two-column fact on a sheet, ruled. Used for terms, dates and counts. */
export function FactRow({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t border-sheet-line/12 py-2.5 text-[12.5px] leading-5">
      <span className="shrink-0 text-sheet-muted">{term}</span>
      <span className="min-w-0 text-right text-sheet-ink">{children}</span>
    </div>
  )
}

/**
 * Buttons that live inside a sheet. `ink` is the primary action (the ink pad), `quiet` is
 * the secondary. Both are safe at a thumb: 40 px minimum, 44 px at `lg`.
 */
export function sheetButtonClass(
  variant: 'ink' | 'quiet' = 'ink',
  size: 'sm' | 'md' | 'lg' = 'md',
  className?: string,
): string {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-sm border font-medium tracking-normal transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-sheet disabled:cursor-not-allowed disabled:opacity-50'
  const variants: Record<'ink' | 'quiet', string> = {
    ink: 'btn-sheet',
    quiet: 'border-sheet-line/25 text-sheet-ink hover:bg-sheet-line/[0.06]',
  }
  const sizes: Record<'sm' | 'md' | 'lg', string> = {
    sm: 'min-h-9 px-2.5 py-1.5 text-[12px]',
    md: 'min-h-10 px-3.5 py-2 text-[13px]',
    lg: 'min-h-11 px-4 py-2.5 text-[13px]',
  }
  return cn(base, variants[variant], sizes[size], className)
}

/** Secondary action that sits on the dark board ground rather than a sheet. */
export function boardButtonClass(size: 'sm' | 'md' | 'lg' = 'md', className?: string): string {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-sm border border-white/[0.16] font-medium tracking-normal text-slate-200 transition-colors duration-150 hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950'
  const sizes: Record<'sm' | 'md' | 'lg', string> = {
    sm: 'min-h-9 px-2.5 py-1.5 text-[12px]',
    md: 'min-h-10 px-3.5 py-2 text-[13px]',
    lg: 'min-h-11 px-4 py-2.5 text-[13px]',
  }
  return cn(base, sizes[size], className)
}

/**
 * Explanatory rows sit on the board, not on a sheet: paper is for the schedule itself, the
 * ruled dark list keeps the page from becoming one bright slab after another.
 */
export function BoardRows({ items }: { items: Array<{ label: string; detail?: string }> }) {
  return (
    <ul className="border-t border-white/[0.14]">
      {items.map((item) => (
        <li
          key={item.label}
          className="flex flex-col gap-1 border-b border-white/[0.08] py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
        >
          <span className="text-[13px] font-medium leading-5 text-slate-200">{item.label}</span>
          {item.detail ? (
            <span className="text-[12.5px] leading-5 text-slate-500 sm:text-right">
              {item.detail}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

/** Section heading used above a dark ruled list inside a player page. */
export function BoardHeading({ title, note }: { title: string; note?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-white/[0.14] pt-3.5">
      <h2 className="text-[13.5px] font-medium leading-5 text-slate-200">{title}</h2>
      {note ? <p className="text-[11.5px] leading-4 text-slate-500">{note}</p> : null}
    </div>
  )
}
