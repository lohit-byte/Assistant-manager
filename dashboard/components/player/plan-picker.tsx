'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { createClient } from '@/lib/supabase/client'
import BuyButton from '@/components/player/buy-button'
import {
  PLAYER_PLANS,
  playerPlanPerMonth,
  playerPlanPrice,
  playerYearlySavingsPercent,
  type PlayerPlanKey,
} from '@/lib/player-pricing'
import { detectCurrency, formatPrice, type Currency } from '@/lib/pricing'
import {
  Sheet,
  SheetHead,
  sheetButtonClass,
} from '@/components/player/player-sheet'

const INCLUDED = [
  'Maze discount DMs at every window',
  'Island skip pings, schedule you choose',
  'Every live event while the pass is active',
  'Times in your own timezone',
]

function PlanOption({
  planKey,
  selected,
  currency,
  onSelect,
}: {
  planKey: PlayerPlanKey
  selected: boolean
  currency: Currency
  onSelect: (key: PlayerPlanKey) => void
}) {
  const plan = PLAYER_PLANS[planKey]
  const price = playerPlanPrice(planKey, currency)
  const perMonth = playerPlanPerMonth(planKey, currency)
  const saving = playerYearlySavingsPercent(currency)
  const yearly = plan.cadence === 'year'

  return (
    <label
      className={`flex cursor-pointer flex-col justify-between gap-1 border p-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent-500/70 ${
        selected
          ? 'border-sheet-line/50 bg-sheet-line/[0.05]'
          : 'border-sheet-line/20 hover:bg-sheet-line/[0.03]'
      }`}
    >
      <input
        type="radio"
        name="player-plan"
        className="sr-only"
        checked={selected}
        onChange={() => onSelect(planKey)}
      />
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-medium text-sheet-ink">
          {yearly ? 'Yearly' : 'Monthly'}
        </span>
        <span aria-hidden className="flex items-center gap-1.5">
          <span
            className={`h-1.5 w-1.5 border ${
              selected ? 'border-sheet-mark bg-sheet-mark' : 'border-sheet-line/40'
            }`}
          />
        </span>
      </span>
      <span className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] leading-4 text-sheet-muted">
        <span className="data-mono text-[15px] leading-5 text-sheet-ink">{price}</span>
        <span>{yearly ? 'per year' : 'per month'}</span>
        {yearly ? <span>· about {formatPrice(perMonth, currency)}/mo</span> : null}
      </span>
      {yearly ? (
        <span className="text-[11px] leading-4 text-sheet-muted">Save {saving}% vs monthly</span>
      ) : (
        <span className="text-[11px] leading-4 text-sheet-muted">Cancel before renewal</span>
      )}
    </label>
  )
}

/**
 * Trial first, price second, purchase third. A player who has never had a pass needs exactly
 * one action: sign in, and the trial starts on its own. The purchase path stays available
 * for people whose trial already ended, without pushing them into it.
 */
export default function PlanPicker({ defaultPlan = 'player_yearly' }: { defaultPlan?: PlayerPlanKey }) {
  const [currency, setCurrency] = useState<Currency>('USD')
  const [planKey, setPlanKey] = useState<PlayerPlanKey>(defaultPlan)
  const [signedIn, setSignedIn] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setCurrency(detectCurrency())
    const supabase = createClient()
    void supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)))
  }, [])

  const startTrial = async () => {
    setStarting(true)
    setError(null)
    try {
      await beginDiscordSignIn('player')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not reach Discord. Please try again.')
      setStarting(false)
    }
  }

  const charge = `${playerPlanPrice(planKey, currency)}${
    PLAYER_PLANS[planKey].cadence === 'year' ? '/yr' : '/mo'
  }`

  return (
    <Sheet>
      <SheetHead
        left={<p className="text-[11.5px] font-medium text-sheet-muted">Player pass</p>}
        right="Maze + Islands"
      />

      <div className="px-4 py-4 sm:px-5 sm:py-5">
        <p className="data-mono text-[11px] leading-4 text-sheet-muted">Free trial</p>
        <p className="display mt-1.5 text-[clamp(1.6rem,3vw,2rem)] text-sheet-ink">7 days free</p>
        <p className="mt-2 max-w-[42ch] text-[13px] leading-5 text-sheet-ink">
          Full access from the first alert: maze discount DMs and island skip pings. No card
          needed to start.
        </p>

        <ul className="mt-4 grid gap-1.5">
          {INCLUDED.map((item) => (
            <li key={item} className="flex items-start gap-2 text-[12.5px] leading-5 text-sheet-muted">
              <span aria-hidden className="mt-[7px] h-1 w-1 shrink-0 bg-sheet-line/50" />
              {item}
            </li>
          ))}
        </ul>

        <div className="mt-5">
          {signedIn ? (
            <Link href="/player/hub" className={sheetButtonClass('ink', 'lg', 'w-full')}>
              Open my Player Hub
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          ) : (
            <button
              type="button"
              onClick={startTrial}
              disabled={starting}
              className={sheetButtonClass('ink', 'lg', 'w-full')}
            >
              {starting ? 'Opening Discord…' : 'Start 7 days free'}
            </button>
          )}
          {error ? (
            <p className="mt-2 text-[12px] leading-5 text-danger-400" role="alert">
              {error}
            </p>
          ) : null}
          <p className="mt-2 text-center text-[11.5px] leading-4 text-sheet-muted">
            Day 8: the pass pauses until you pay. Nothing charges automatically.
          </p>
        </div>

        <div className="mt-6 border-t border-sheet-line/15 pt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-[12.5px] font-medium text-sheet-ink">After the trial</p>
            <p className="data-mono text-[11.5px] text-sheet-muted">
              $6/mo or $49/yr · ₹299 or ₹2499
            </p>
          </div>

          <fieldset className="mt-3">
            <legend className="sr-only">Billing period</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <PlanOption
                planKey="player_monthly"
                selected={planKey === 'player_monthly'}
                currency={currency}
                onSelect={setPlanKey}
              />
              <PlanOption
                planKey="player_yearly"
                selected={planKey === 'player_yearly'}
                currency={currency}
                onSelect={setPlanKey}
              />
            </div>
          </fieldset>

          <div className="mt-3">
            <BuyButton
              planKey={planKey}
              appearance="sheet"
              label={`Pay for a pass — ${charge}`}
              className="w-full"
            />
            <p className="mt-2 text-[11.5px] leading-4 text-sheet-muted">
              For a pass that already ended, or if you would rather skip the trial. Paddle handles
              the receipt and renewal; cancel before the next renewal date.
            </p>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
