'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { createClient } from '@/lib/supabase/client'
import BuyButton from '@/components/player/buy-button'
import {
  PLAYER_PLANS,
  SEPARATE_ANCHOR,
  playerPlanPerMonth,
  playerPlanPrice,
  playerYearlySavingsPercent,
  type PlayerPlanKey,
} from '@/lib/player-pricing'
import { TRIAL_DAYS } from '@/lib/player-trial'
import { CURRENCY_META, detectCurrency, formatPrice, type Currency } from '@/lib/pricing'
import { PriceAnchor, Reassurance } from '@/components/ui'
import { SegmentedControl } from '@/components/overlays'
import {
  Sheet,
  SheetHead,
  sheetButtonClass,
} from '@/components/player/player-sheet'
import { formatDate } from '@/lib/format'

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
  const yearly = plan.cadence === 'year'
  const monthlyTwelve = PLAYER_PLANS.player_monthly.prices[currency] * 12
  const saving = playerYearlySavingsPercent(currency)
  const badge = yearly && saving > 0 ? `Save ${saving}%` : plan.badge

  return (
    <label
      className={`flex cursor-pointer flex-col border p-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent-500/70 ${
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
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-[13px] font-medium leading-5 text-sheet-ink">
            {plan.label}
          </span>
          <span className="mt-0.5 block text-[11.5px] leading-4 text-sheet-muted">
            {yearly ? 'One payment, a full year' : 'Month to month'}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2 pt-0.5">
          {badge ? (
            <span className="border border-sheet-line/30 px-1.5 py-0.5 text-[10.5px] leading-4 text-sheet-ink">
              {badge}
            </span>
          ) : null}
          <span aria-hidden className="h-3 w-3 border border-sheet-line/40 p-[2px]">
            {selected ? <span className="block h-full w-full bg-sheet-mark" /> : null}
          </span>
        </span>
      </span>
      <PriceAnchor
        className="mt-3"
        tone="sheet"
        amount={price}
        cadence={yearly ? 'year' : 'month'}
        baseline={yearly ? formatPrice(monthlyTwelve, currency) : formatPrice(SEPARATE_ANCHOR[currency], currency)}
        baselineNote={yearly ? 'if billed monthly' : 'if bought separately'}
        perUnit={yearly ? `${formatPrice(perMonth, currency)}/month equivalent` : undefined}
        note={yearly ? `${saving}% less than ${PLAYER_PLANS.player_monthly.label.toLowerCase()} billing` : undefined}
      />
    </label>
  )
}

/**
 * Trial first, price second, purchase third. A player who has never had a pass needs exactly
 * one action here: sign in with Discord. The trial itself is only started by an explicit action
 * on the player surfaces (the "Start my free trial" button), never by a page load or prefetch.
 * The purchase path stays available for people whose trial already ended, without pushing them
 * into it.
 */
export default function PlanPicker({
  defaultPlan = 'player_yearly',
  trialEndsAt,
  compact = false,
}: {
  defaultPlan?: PlayerPlanKey
  /** The real end of the visitor's trial, when it is known: drives "cancel before <date>". */
  trialEndsAt?: string | null
  /** Hub mode: the trial has already started, so only the plan cards and the purchase path. */
  compact?: boolean
}) {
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

  const plan = PLAYER_PLANS[planKey]
  const cadence = plan.cadence === 'year' ? 'year' : 'month'
  const total = `${playerPlanPrice(planKey, currency)}/${cadence}`

  return (
    <Sheet>
      <SheetHead
        left={<p className="text-[11.5px] font-medium text-sheet-muted">Player pass</p>}
        right={
          <span className="flex flex-wrap items-center justify-end gap-2">
            <span className="hidden sm:inline">Maze + Islands</span>
            <SegmentedControl
              tone="sheet"
              ariaLabel="Currency"
              size="sm"
              value={currency}
              onChange={(next) => setCurrency(next as Currency)}
              options={[
                { id: 'USD', label: `USD ${CURRENCY_META.USD.symbol}` },
                { id: 'INR', label: `INR ${CURRENCY_META.INR.symbol}` },
              ]}
            />
          </span>
        }
      />

      <div className="px-4 py-4 sm:px-5 sm:py-5">
        {compact ? (
          <p className="text-[13px] font-medium leading-5 text-sheet-ink">Choose a pass</p>
        ) : (
          <>
        <p className="data-mono text-[11px] leading-4 text-sheet-muted">Free trial</p>
        <p className="display mt-1.5 text-[clamp(1.6rem,3vw,2rem)] text-sheet-ink">
          {TRIAL_DAYS} days free
        </p>
        <p className="mt-2 max-w-[42ch] text-[13px] leading-5 text-sheet-ink">
          Full access from the first alert: maze discount DMs and island skip pings. No card
          needed to start.
        </p>

        <ul className="mt-4 grid gap-1.5">
          {INCLUDED.map((item) => (
            <li key={item} className="flex items-start gap-2 text-[13px] leading-5 text-sheet-muted">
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
              {starting ? 'Opening Discord…' : 'Start my free trial'}
            </button>
          )}
          {error ? (
            <p className="mt-2 text-[12px] leading-5 text-danger-500" role="alert">
              {error}
            </p>
          ) : null}
          <Reassurance
            tone="sheet"
            className="mt-2.5 justify-center"
            items={[
              'No card needed',
              trialEndsAt ? `Cancel any time before ${formatDate(trialEndsAt)}` : 'Cancel any time',
            ]}
          />
        </div>
          </>
        )}

        <div className={compact ? 'mt-4' : 'mt-6 border-t border-sheet-line/15 pt-4'}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-[13px] font-medium text-sheet-ink">
              {compact ? 'Billing period' : 'After the trial'}
            </p>
            <p className="data-mono text-[11.5px] text-sheet-muted">
              {playerPlanPrice('player_monthly', currency)}/mo ·{' '}
              {playerPlanPrice('player_yearly', currency)}/yr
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
              currency={currency}
              appearance="sheet"
              label={`Keep my pings — ${total}`}
              className="w-full"
            />
            <p className="mt-2 text-[11.5px] leading-4 text-sheet-muted">
              For a pass that already ended, or if you would rather skip the trial.{' '}
              {currency === 'INR'
                ? 'Cashfree handles the UPI/card payment and receipt; this is a one-time payment and does not auto-renew.'
                : 'Paddle handles the card payment and receipt; cancel before the next renewal date.'}
            </p>
            {compact ? (
              <Reassurance
                tone="sheet"
                className="mt-2"
                items={[
                  currency === 'INR' ? 'One-time payment · no auto-renew' : 'Paddle sends the receipt',
                  currency === 'INR'
                    ? 'Cashfree sends the receipt'
                    : trialEndsAt
                      ? `Current pass runs to ${formatDate(trialEndsAt)}`
                      : 'Cancel any time',
                ]}
              />
            ) : null}
          </div>
        </div>
      </div>
    </Sheet>
  )
}
