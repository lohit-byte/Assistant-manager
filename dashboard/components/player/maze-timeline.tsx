'use client'

import { useEffect, useMemo, useState } from 'react'
import { MAZE_WINDOWS, type MazeWindow } from '@/lib/constants'
import { formatDuration } from '@/lib/format'
import type { MazeMoment } from '@/lib/maze'
import { useNow } from '@/lib/hooks'
import { SegmentedControl } from '@/components/overlays'
import { AlertRow, type SurfaceTone } from '@/components/player/player-sheet'
import { cn } from '@/lib/format'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

type Range = '3' | '7'

const RANGE_OPTIONS = [
  { id: '3', label: '3-day' },
  { id: '7', label: '7-day' },
]

/** "Nov 17 · 21:40" in the visitor's own locale and timezone. */
function localStamp(at: Date): string {
  const date = at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return `${date}\n${time}`
}

/** "in 3h 20m" for an upcoming moment. */
function untilLabel(at: Date, now: Date): string {
  const diff = at.getTime() - now.getTime()
  return diff > 0 ? `in ${formatDuration(diff)}` : 'now'
}

/** How long the discount stays open, matching the moment to its ladder window. */
function windowDuration(
  at: string,
  eventStart: string | undefined,
  windows: MazeWindow[],
): number | null {
  if (!eventStart) return null
  const start = new Date(eventStart).getTime()
  const offsetHours = Math.round((new Date(at).getTime() - start) / HOUR_MS)
  const match = windows.find((window) => window.start === offsetHours)
  return match ? match.end - match.start : null
}

/**
 * The range switch lives on the surface it sits on: the board SegmentedControl on a dark
 * card, and the same behaviour built from sheet buttons on a paper sheet (the board control's
 * ink/muted variables do not flip on paper). Both are a labelled, keyboard-reachable group.
 */
function RangeSwitch({
  value,
  onChange,
  tone,
}: {
  value: Range
  onChange: (value: Range) => void
  tone: SurfaceTone
}) {
  if (tone === 'board') {
    return (
      <SegmentedControl
        options={RANGE_OPTIONS}
        value={value}
        onChange={(id) => onChange(id as Range)}
        ariaLabel="Schedule range"
        size="sm"
      />
    )
  }
  return (
    <div role="group" aria-label="Schedule range" className="inline-flex border border-sheet-line/25">
      {RANGE_OPTIONS.map((option, index) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id as Range)}
          className={cn(
            'px-2.5 py-1 text-[11.5px] font-medium leading-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70',
            index > 0 && 'border-l border-sheet-line/25',
            value === option.id
              ? 'bg-sheet-line/[0.12] text-sheet-ink'
              : 'text-sheet-muted hover:text-sheet-ink',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** One quiet line, not a page-level empty state: the schedule exists, this range is clear. */
function EmptyRange({ onReset }: { onReset: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sheet-line/12 py-3">
      <p className="text-[12.5px] leading-5 text-sheet-muted">
        No discount windows in the first 3 days of this event.
      </p>
      <button
        type="button"
        onClick={onReset}
        className="text-[11.5px] font-medium leading-4 text-sheet-mark-ink hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
      >
        Show all 7 days
      </button>
    </div>
  )
}

/**
 * The discount windows that run from the start of every maze event. Shown when no event is
 * published: the schedule is fixed, only the start date is missing, and saying that is more
 * useful than an empty card.
 */
export function MazeWeekSchedule({
  windows = MAZE_WINDOWS,
  tone = 'sheet',
}: {
  windows?: MazeWindow[]
  tone?: SurfaceTone
}) {
  const [range, setRange] = useState<Range>('7')
  const shown = useMemo(
    () => (range === '3' ? windows.filter((window) => window.start < 72) : windows),
    [range, windows],
  )

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <p
          className={cn(
            'text-[11.5px] leading-4',
            tone === 'board' ? 'text-slate-500' : 'text-sheet-muted',
          )}
        >
          {windows.length} fixed windows from the event clock
        </p>
        <RangeSwitch value={range} onChange={setRange} tone={tone} />
      </div>
      <ul aria-label="Maze discount windows">
        {shown.map((window) => {
          const day = Math.floor(window.start / 24)
          const hours = window.start % 24
          const when =
            window.start === 0
              ? 'Hour 0'
              : day === 0
                ? `Hour ${hours}`
                : hours === 0
                  ? `Day ${day}`
                  : `Day ${day}, ${hours} h`
          return (
            <AlertRow
              key={window.start}
              time={when}
              label={`${window.percent} maze discount`}
              note={`${window.end - window.start}h open`}
              tone={tone}
            />
          )
        })}
      </ul>
      {shown.length === 0 ? <EmptyRange onReset={() => setRange('7')} /> : null}
    </div>
  )
}

/**
 * The alert timeline for a published maze event: every discount window in the visitor's own
 * timezone, with how long it stays open, the next one marked and past ones faded. Calm by
 * design: it is a schedule to read, not a countdown to fear.
 */
export default function MazeTimeline({
  moments,
  eventStart,
  windows = MAZE_WINDOWS,
  tone = 'sheet',
}: {
  moments: MazeMoment[]
  /** Event start, so rows can show the window length and the 3/7-day range. */
  eventStart?: string
  windows?: MazeWindow[]
  tone?: SurfaceTone
}) {
  const now = useNow(30_000)
  const [mounted, setMounted] = useState(false)
  const [range, setRange] = useState<Range>('7')
  useEffect(() => setMounted(true), [])

  const ordered = useMemo(
    () => [...moments].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime()),
    [moments],
  )

  const shown = useMemo(() => {
    if (range === '7' || !eventStart) return ordered
    const start = new Date(eventStart).getTime()
    if (!Number.isFinite(start)) return ordered
    return ordered.filter((moment) => new Date(moment.at).getTime() - start < 3 * DAY_MS)
  }, [eventStart, ordered, range])

  if (ordered.length === 0) return <MazeWeekSchedule windows={windows} tone={tone} />

  // Times and states are visitor-local, so they render after mount. Server HTML keeps the
  // rows and their labels, the time column fills in on hydration.
  const reference = mounted ? now : null
  const next = reference
    ? shown.find((moment) => new Date(moment.at).getTime() > reference.getTime())
    : undefined

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <p
          className={cn(
            'text-[11.5px] leading-4',
            tone === 'board' ? 'text-slate-500' : 'text-sheet-muted',
          )}
        >
          {shown.length} {shown.length === 1 ? 'window' : 'windows'} in this range
        </p>
        {eventStart ? <RangeSwitch value={range} onChange={setRange} tone={tone} /> : null}
      </div>
      <ul aria-label="Maze discount windows in your local time">
        {shown.map((moment) => {
          const at = new Date(moment.at)
          const past = reference ? at.getTime() <= reference.getTime() : false
          const isNext = next?.at === moment.at
          const duration = windowDuration(moment.at, eventStart, windows)
          const note = [
            duration !== null ? `${duration}h open` : null,
            isNext && reference ? untilLabel(at, reference) : null,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <AlertRow
              key={moment.at}
              time={reference ? localStamp(at) : ''}
              label={`${moment.percent} maze discount`}
              note={note || undefined}
              state={isNext ? 'next' : past ? 'past' : 'upcoming'}
              tag={isNext ? 'Next' : past ? 'Passed' : undefined}
              tone={tone}
            />
          )
        })}
      </ul>
      {shown.length === 0 ? <EmptyRange onReset={() => setRange('7')} /> : null}
    </div>
  )
}
