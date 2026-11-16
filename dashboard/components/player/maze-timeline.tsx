'use client'

import { useEffect, useMemo, useState } from 'react'
import { MAZE_WINDOWS } from '@/lib/constants'
import { formatDuration } from '@/lib/format'
import type { MazeMoment } from '@/lib/maze'
import { useNow } from '@/lib/hooks'
import { AlertRow } from '@/components/player/player-sheet'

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

/**
 * The discount windows that run from the start of every maze event. Shown when no event is
 * published: the schedule is fixed, only the start date is missing, and saying that is more
 * useful than an empty card.
 */
export function MazeWeekSchedule() {
  return (
    <ul>
      {MAZE_WINDOWS.map((window) => {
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
            note={`${window.end - window.start} h window`}
          />
        )
      })}
    </ul>
  )
}

/**
 * The alert timeline for a published maze event: every discount window in the visitor's own
 * timezone, the next one marked, past ones faded. Calm by design: it is a schedule to read,
 * not a countdown to fear.
 */
export default function MazeTimeline({ moments }: { moments: MazeMoment[] }) {
  const now = useNow(30_000)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const ordered = useMemo(
    () => [...moments].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime()),
    [moments],
  )

  if (ordered.length === 0) return <MazeWeekSchedule />

  // Times and states are visitor-local, so they render after mount. Server HTML keeps the
  // rows and their labels, the time column fills in on hydration.
  const reference = mounted ? now : null
  const next = reference
    ? ordered.find((moment) => new Date(moment.at).getTime() > reference.getTime())
    : undefined

  return (
    <ul>
      {ordered.map((moment) => {
        const at = new Date(moment.at)
        const past = reference ? at.getTime() <= reference.getTime() : false
        const isNext = next?.at === moment.at
        return (
          <AlertRow
            key={moment.at}
            time={reference ? localStamp(at) : ''}
            label={`${moment.percent} maze discount`}
            note={isNext && reference ? untilLabel(at, reference) : undefined}
            state={isNext ? 'next' : past ? 'past' : 'upcoming'}
            tag={isNext ? 'Next' : past ? 'Passed' : undefined}
          />
        )
      })}
    </ul>
  )
}
