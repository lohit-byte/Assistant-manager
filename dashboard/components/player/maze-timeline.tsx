'use client'

import { useMemo } from 'react'
import { Clock, Moon } from 'lucide-react'
import { formatDateTime, formatRelative } from '@/lib/format'
import type { MazeMoment } from '@/lib/maze'
import { useNow } from '@/lib/hooks'
import { Badge, EmptyState } from '@/components/ui'

export default function MazeTimeline({ moments }: { moments: MazeMoment[] }) {
  const now = useNow(30_000)
  const ordered = useMemo(
    () => [...moments].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime()),
    [moments],
  )
  const next = ordered.find((moment) => new Date(moment.at).getTime() > now.getTime())

  if (ordered.length === 0) {
    return (
      <EmptyState
        icon={<Moon className="h-7 w-7" />}
        title="No maze event scheduled"
        description="When the next maze event is published, its discount windows appear here and the bot DMs pass holders."
      />
    )
  }

  return (
    <div className="space-y-4">
      {next ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-400/25 bg-indigo-500/[0.08] px-4 py-3">
          <div>
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Next discount</p>
            <p className="mt-0.5 text-lg font-semibold text-white">{next.percent}</p>
          </div>
          <div className="text-right">
            <p className="text-sm font-medium text-indigo-200">{formatRelative(new Date(next.at), now)}</p>
            <p className="text-xs text-slate-500">{formatDateTime(next.at)}</p>
          </div>
        </div>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-2">
        {ordered.map((moment, index) => {
          const at = new Date(moment.at)
          const past = at.getTime() <= now.getTime()
          const isNext = next?.at === moment.at
          return (
            <div
              key={`${moment.at}-${index}`}
              className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 ${
                isNext
                  ? 'border-indigo-400/30 bg-indigo-500/10'
                  : past
                    ? 'border-white/[0.04] bg-white/[0.01]'
                    : 'border-white/[0.06] bg-white/[0.02]'
              }`}
            >
              <span
                className={`text-sm font-semibold ${
                  past ? 'text-slate-600' : isNext ? 'text-indigo-200' : 'text-slate-200'
                }`}
              >
                {moment.percent}
              </span>
              <span className="flex items-center gap-1.5 text-xs text-slate-500">
                <Clock className="h-3.5 w-3.5" />
                {past ? 'Passed' : formatDateTime(at)}
              </span>
              {isNext ? <Badge tone="purple">Next</Badge> : null}
            </div>
          )
        })}
      </div>
      <p className="text-xs text-slate-600">
        Times are shown in your local timezone. The bot DMs you at each window.
      </p>
    </div>
  )
}
