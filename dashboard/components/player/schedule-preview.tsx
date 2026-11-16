'use client'

import { useEffect, useState } from 'react'
import { Clock, Layers } from 'lucide-react'
import BuyButton from '@/components/player/buy-button'
import { formatDateTime } from '@/lib/format'
import { upcomingPings, type IslandStep } from '@/lib/island'
import type { IslandScheduleRow } from '@/lib/player-data'
import { playerPlanPrice } from '@/lib/player-pricing'
import { detectCurrency, type Currency } from '@/lib/pricing'
import { useNow } from '@/lib/hooks'
import { Badge, EmptyState } from '@/components/ui'

function storageKey(eventId: number): string {
  return `player:island-schedule:${eventId}`
}

export default function SchedulePreview({
  eventId,
  eventStart,
  schedules,
}: {
  eventId: number
  eventStart: string
  schedules: IslandScheduleRow[]
}) {
  const now = useNow(30_000)
  const [currency, setCurrency] = useState<Currency>('USD')
  useEffect(() => {
    setCurrency(detectCurrency())
  }, [])
  const [scheduleId, setScheduleId] = useState<number | null>(schedules[0]?.id ?? null)

  useEffect(() => {
    const stored = Number(window.localStorage.getItem(storageKey(eventId)))
    if (stored && schedules.some((schedule) => schedule.id === stored)) setScheduleId(stored)
  }, [eventId, schedules])

  useEffect(() => {
    if (scheduleId) window.localStorage.setItem(storageKey(eventId), String(scheduleId))
  }, [eventId, scheduleId])

  if (schedules.length === 0) {
    return (
      <EmptyState
        icon={<Layers className="h-7 w-7" />}
        title="Schedules are being prepared"
        description="The operator has not published a schedule for this event yet. Check back soon."
      />
    )
  }

  const schedule = schedules.find((item) => item.id === scheduleId) ?? schedules[0]
  const pings = upcomingPings(new Date(eventStart), schedule.steps as IslandStep[], now, 8)

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          My schedule
        </label>
        <select
          value={schedule.id}
          onChange={(event) => setScheduleId(Number(event.target.value))}
          className="w-full rounded-xl border border-white/[0.1] bg-ink-900 px-3 py-2.5 text-sm text-slate-200 outline-none focus:border-indigo-400/60"
        >
          {schedules.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · target {item.target_index} · {item.buffer_hours}h buffer
            </option>
          ))}
        </select>
        <p className="text-xs text-slate-500">
          Your pick is saved in this browser. After sign-in it is restored in your Player Hub.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="purple">{schedule.steps.length} ping steps</Badge>
        <Badge tone="slate">{schedule.buffer_hours}h buffer</Badge>
        <Badge tone="slate">{schedule.shift_minutes} min shift</Badge>
        {schedule.total_skip_gems !== null ? (
          <Badge tone="amber">~{schedule.total_skip_gems} gems</Badge>
        ) : (
          <Badge tone="slate">Gem prices in game</Badge>
        )}
      </div>

      <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
          <Clock className="h-3.5 w-3.5 text-indigo-300" /> Next pings in your local time
        </p>
        {pings.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">This schedule has no upcoming pings.</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {pings.map(({ step, at }) => (
              <li key={step.seq} className="flex items-center justify-between gap-3 text-xs">
                <span className="text-slate-400">
                  {step.kind === 'skip' ? 'Skip' : 'Collect'} {step.seq} · {step.node_label}
                  {step.gems ? ` · ~${step.gems} gems` : ''}
                </span>
                <span className="font-medium text-slate-200">{formatDateTime(at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <BuyButton
          planKey="player_yearly"
          label={`Keep my schedule — ${playerPlanPrice('player_yearly', currency)}/year`}
          className="w-full justify-center"
        />
        <p className="mt-2 text-center text-[11px] text-slate-500">
          One Player Pass covers maze alerts and every island event. Times shown above are exactly
          what you will be pinged for.
        </p>
      </div>
    </div>
  )
}
