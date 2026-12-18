'use client'

import { useEffect, useState, type CSSProperties } from 'react'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import { formatDateTime, formatDuration, warPhaseLabel, type WarWindow } from '@/lib/format'
import { RollingClock } from '@/components/rolling-clock'

/**
 * The war board, as the overview's spine. Same surface, rail and counters as the sample board on
 * the landing page, but driven by this server's real war row. The clock ticks once a second; the
 * rail uses the whole war window so it agrees with the war page's total progress bar.
 */
export function WarSpine({
  guildId,
  war,
  counts,
}: {
  guildId: string
  war: WarWindow
  counts: { missing: number; excused: number; logged: number }
}) {
  const [now, setNow] = useState<number | null>(null)

  const active = war.active && war.phaseEnd !== null && war.warEnd !== null

  useEffect(() => {
    setNow(Date.now())
    // An ended war keeps a stopped clock: no interval, so nothing ticks at 00:00:00.
    if (!active) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [active])

  const phaseEnd = war.phaseEnd
  const warEnd = war.warEnd
  const start = war.start
  const phaseLeft = active && phaseEnd !== null && now !== null ? phaseEnd.getTime() - now : null
  const warLeft = active && warEnd !== null && now !== null ? warEnd.getTime() - now : null

  const warTotalHours =
    start && warEnd
      ? Math.max(1, Math.round((warEnd.getTime() - start.getTime()) / 3_600_000))
      : 48
  const warDefenceHours =
    start && war.defenceEnd
      ? Math.max(1, Math.round((war.defenceEnd.getTime() - start.getTime()) / 3_600_000))
      : 24

  let progress = 0
  if (start && warEnd && now !== null) {
    const total = warEnd.getTime() - start.getTime()
    progress = total > 0 ? Math.min(100, Math.max(0, ((now - start.getTime()) / total) * 100)) : 0
  }

  return (
    <section className="war-board mb-6 before:hidden after:hidden" aria-label="War clock">
      <div className="board-head flex-wrap px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <span className={active ? 'live-dot' : 'live-dot opacity-40'} aria-hidden />
          <span className="mono-label whitespace-nowrap text-slate-400">War board</span>
          <span className="mono-label hidden truncate text-slate-600 sm:inline">
            / {warTotalHours}h alliance war
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="board-phase">
            {active || war.phase === 'ended' ? warPhaseLabel(war.phase) : 'Idle'}
          </span>
          <Link
            href={`/dashboard/${guildId}/war`}
            className="mono-label inline-flex items-center gap-1 text-slate-400 transition-colors hover:text-slate-100"
          >
            War room
            <ArrowUpRight className="h-3 w-3" aria-hidden />
          </Link>
        </div>
      </div>

      <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-[1fr_auto] lg:items-center">
        <div className="min-w-0">
          <div className="mt-3 flex items-baseline gap-2">
            {phaseLeft !== null ? (
              <RollingClock
                secondsLeft={Math.floor(phaseLeft / 1000)}
                size="md"
                label={active ? `the ${warPhaseLabel(war.phase)} phase` : 'the war'}
              />
            ) : (
              <span className="data-mono text-2xl text-slate-500">--:--:--</span>
            )}
            {active ? <span className="mono-label text-slate-500">left</span> : null}
          </div>
          <p className="mono-label mt-2 text-slate-500">
            {active && phaseEnd
              ? `Phase ends ${formatDateTime(phaseEnd)}`
              : war.phase === 'ended'
                ? 'War ended. Start the next one in Discord'
                : 'No war running. Start one in Discord'}
            {warLeft !== null && warLeft > 0
              ? ` / war clock ${formatDuration(warLeft)} left`
              : ''}
          </p>

          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <span
                className={`mono-label ${war.phase === 'defence' ? 'text-steel-300' : 'text-slate-600'}`}
              >
                Defence / {warDefenceHours}h
              </span>
              <span
                className={`mono-label ${war.phase === 'attack' ? 'text-accent-400' : 'text-slate-600'}`}
              >
                Attack / {warTotalHours - warDefenceHours}h
              </span>
            </div>
            <div
              className="rail"
              style={{
                gridTemplateColumns: `${warDefenceHours}fr ${warTotalHours - warDefenceHours}fr`,
              }}
              aria-hidden
            >
              <span className="rail__seg rail__seg--defence" />
              <span className="rail__seg rail__seg--attack" />
              <span className="rail__marker" style={{ '--p': progress } as CSSProperties} />
            </div>
            <div className="mt-2 flex items-center justify-between">
              <span className="mono-label text-slate-600">{warTotalHours}h left</span>
              <span className="mono-label text-slate-600">24h left</span>
              <span className="mono-label text-slate-600">0h</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5 lg:w-[300px]">
          <div className="board-count">
            <p className="mono-label text-slate-500">Missing</p>
            <p className="board-count__value mt-1 text-warn-300">{counts.missing}</p>
          </div>
          <div className="board-count">
            <p className="mono-label text-slate-500">Excused</p>
            <p className="board-count__value mt-1 text-steel-400">{counts.excused}</p>
          </div>
          <div className="board-count">
            <p className="mono-label text-slate-500">Logged</p>
            <p className="board-count__value mt-1">{counts.logged}</p>
          </div>
        </div>
      </div>
    </section>
  )
}
