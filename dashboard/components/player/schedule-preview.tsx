'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { createClient } from '@/lib/supabase/client'
import BuyButton from '@/components/player/buy-button'
import { formatDuration } from '@/lib/format'
import { upcomingPings, type IslandStep } from '@/lib/island'
import type { IslandScheduleRow } from '@/lib/player-data'
import { playerPlanPrice } from '@/lib/player-pricing'
import { detectCurrency, type Currency } from '@/lib/pricing'
import { useNow } from '@/lib/hooks'
import { AlertRow, FactRow, sheetButtonClass } from '@/components/player/player-sheet'

function storageKey(eventId: number): string {
  return `player:island-schedule:${eventId}`
}

/** "Nov 17 · 21:40" in the visitor's own locale and timezone. */
function localStamp(at: Date): string {
  const date = at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return `${date}\n${time}`
}

/**
 * The chosen island schedule, read as a schedule: the next pings in the visitor's own time,
 * then the option picker, then one action. Nothing is purchased before the pings are visible.
 */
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
  const [mounted, setMounted] = useState(false)
  const [currency, setCurrency] = useState<Currency>('USD')
  const [signedIn, setSignedIn] = useState(false)
  const [starting, setStarting] = useState(false)
  const [scheduleId, setScheduleId] = useState<number | null>(schedules[0]?.id ?? null)

  useEffect(() => {
    setMounted(true)
    setCurrency(detectCurrency())
    const supabase = createClient()
    void supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)))
  }, [])

  useEffect(() => {
    const stored = Number(window.localStorage.getItem(storageKey(eventId)))
    if (stored && schedules.some((schedule) => schedule.id === stored)) setScheduleId(stored)
  }, [eventId, schedules])

  useEffect(() => {
    if (scheduleId) window.localStorage.setItem(storageKey(eventId), String(scheduleId))
  }, [eventId, scheduleId])

  if (schedules.length === 0) {
    return (
      <div className="px-4 py-5 sm:px-5">
        <p className="text-[13px] leading-5 text-sheet-ink">No schedule published yet</p>
        <p className="mt-1.5 max-w-[46ch] text-[12.5px] leading-5 text-sheet-muted">
          The operator publishes each schedule with the event. Once one is up, every ping time
          appears here in your own timezone, before you pay anything.
        </p>
        <ul className="mt-4">
          <AlertRow time="Event" label="Pick the schedule that fits your play time" />
          <AlertRow time="Then" label="Every skip and collect, with the ping time" />
          <AlertRow time="Sign-in" label="The bot DMs you at each ping +2 minutes" />
        </ul>
      </div>
    )
  }

  const schedule = schedules.find((item) => item.id === scheduleId) ?? schedules[0]
  // Ping times are visitor-local, so the first server render lists every step and the
  // mounted pass keeps only the upcoming ones. No hydration mismatch, no missing rows.
  const pings = upcomingPings(
    new Date(eventStart),
    schedule.steps as IslandStep[],
    mounted ? now : new Date(0),
    8,
  )

  const startTrial = async () => {
    setStarting(true)
    try {
      await beginDiscordSignIn('player')
    } catch {
      setStarting(false)
    }
  }

  return (
    <div className="px-4 py-4 sm:px-5 sm:py-5">
      <label htmlFor={`island-schedule-${eventId}`} className="sr-only">
        My schedule
      </label>
      <div className="relative">
        <select
          id={`island-schedule-${eventId}`}
          value={schedule.id}
          onChange={(event) => setScheduleId(Number(event.target.value))}
          className="w-full appearance-none border border-sheet-line/25 bg-sheet py-2.5 pl-3 pr-9 text-[13px] text-sheet-ink focus:border-sheet-line/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
        >
          {schedules.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · target {item.target_index} · {item.buffer_hours}h buffer
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-sheet-muted"
          aria-hidden
        />
      </div>
      <p className="mt-1.5 text-[11.5px] leading-4 text-sheet-muted">
        Saved in this browser. After sign-in the Player Hub remembers it.
      </p>

      <div className="mt-4">
        <FactRow term="Ping steps">{schedule.steps.length}</FactRow>
        <FactRow term="Shift">{schedule.shift_minutes} min</FactRow>
        {schedule.total_skip_gems !== null ? (
          <FactRow term="Skip cost">about {schedule.total_skip_gems} gems</FactRow>
        ) : (
          <FactRow term="Skip cost">gem prices shown in game</FactRow>
        )}
      </div>

      <p className="mt-5 text-[11.5px] font-medium leading-4 text-sheet-muted">
        Next pings, your local time
      </p>
      {pings.length === 0 ? (
        <p className="mt-2 text-[12.5px] leading-5 text-sheet-muted">
          This schedule has no upcoming pings. The event may have ended, or the remaining steps
          are behind you.
        </p>
      ) : (
        <ul className="mt-1">
          {pings.map(({ step, at }) => (
            <AlertRow
              key={step.seq}
              time={mounted ? localStamp(at) : ''}
              label={`${step.kind === 'skip' ? 'Skip' : 'Collect'} ${step.seq} · ${step.node_label}`}
              note={step.gems ? `about ${step.gems} gems` : undefined}
            />
          ))}
        </ul>
      )}

      <div className="mt-5 border-t border-sheet-line/15 pt-4">
        {signedIn ? (
          <Link href="/player/hub" className={sheetButtonClass('ink', 'lg', 'w-full')}>
            Open my Player Hub
          </Link>
        ) : (
          <button
            type="button"
            onClick={startTrial}
            disabled={starting}
            className={sheetButtonClass('ink', 'lg', 'w-full')}
          >
            {starting ? 'Opening Discord…' : 'Start 14 days free'}
          </button>
        )}
        <p className="mt-2 text-center text-[11.5px] leading-4 text-sheet-muted">
          14 days free, full access. No card for the trial.
        </p>
        <div className="mt-3">
          <BuyButton
            planKey="player_yearly"
            currency={currency}
            appearance="sheet"
            label={`Keep my schedule — ${playerPlanPrice('player_yearly', currency)}/yr`}
            className="w-full"
          />
        </div>
        <p className="mt-2 text-[11.5px] leading-4 text-sheet-muted">
          One Player Pass covers private island schedules and every maze discount alert. The
          times above are exactly what the bot pings you for.
        </p>
      </div>
    </div>
  )
}
