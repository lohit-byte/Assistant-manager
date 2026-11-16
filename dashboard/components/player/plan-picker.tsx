'use client'

import { useEffect, useMemo, useState } from 'react'
import { Check, Sparkles } from 'lucide-react'
import BuyButton from '@/components/player/buy-button'
import {
  PLAYER_PLANS,
  SEPARATE_ANCHOR,
  playerPlanPerMonth,
  playerPlanPrice,
  playerYearlySavingsPercent,
  type PlayerPlanKey,
} from '@/lib/player-pricing'
import { detectCurrency, formatPrice, type Currency } from '@/lib/pricing'
import { formatDate } from '@/lib/format'
import { Badge } from '@/components/ui'

const INCLUDED = [
  'Maze discount DMs (10%, 20%, 30% windows)',
  'Progressive Islands skip-time DMs, +2 min cushion',
  'Every live event while your pass is active',
  'Local-time schedules in the Player Hub',
  'One DM channel, one renewal date, cancel anytime',
]

export default function PlanPicker({ defaultPlan = 'player_yearly' }: { defaultPlan?: PlayerPlanKey }) {
  const [currency, setCurrency] = useState<Currency>('USD')
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setCurrency(detectCurrency())
    setMounted(true)
  }, [])
  const [planKey, setPlanKey] = useState<PlayerPlanKey>(defaultPlan)
  const plan = PLAYER_PLANS[planKey]
  const monthly = PLAYER_PLANS.player_monthly.prices[currency]
  const yearly = PLAYER_PLANS.player_yearly.prices[currency]
  const anchor = SEPARATE_ANCHOR[currency]
  const yearlySaving = playerYearlySavingsPercent(currency)
  const charge =
    plan.cadence === 'year'
      ? `${playerPlanPrice(planKey, currency)}/year`
      : `${playerPlanPrice(planKey, currency)}/month`
  const renewal = useMemo(() => {
    if (!mounted) return null
    const date = new Date()
    date.setDate(date.getDate() + (plan.cadence === 'year' ? 365 : 30))
    return date
  }, [mounted, plan.cadence])

  return (
    <div className="surface p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-300">
            One pass, both modes
          </p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-white">Player Pass</h2>
        </div>
        <Badge tone="green" dot>
          Maze + Islands
        </Badge>
      </div>

      <ul className="mt-5 grid gap-2.5 sm:grid-cols-2">
        {INCLUDED.map((item) => (
          <li key={item} className="flex items-start gap-2 text-sm text-slate-300">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
            {item}
          </li>
        ))}
      </ul>

      <div className="mt-6 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-500 line-through">
            {formatPrice(anchor, currency)}/mo separately
          </span>
          <span className="font-semibold text-white">
            {formatPrice(monthly, currency)}/mo
          </span>
          <Badge tone="purple">Bundle price</Badge>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setPlanKey('player_monthly')}
            className={`rounded-xl border p-3 text-left transition-colors ${
              planKey === 'player_monthly'
                ? 'border-indigo-400/40 bg-indigo-500/10'
                : 'border-white/[0.08] bg-white/[0.02] hover:border-white/[0.16]'
            }`}
          >
            <p className="text-sm font-semibold text-white">Monthly</p>
            <p className="mt-0.5 text-xs text-slate-400">{charge}</p>
          </button>
          <button
            type="button"
            onClick={() => setPlanKey('player_yearly')}
            className={`rounded-xl border p-3 text-left transition-colors ${
              planKey === 'player_yearly'
                ? 'border-indigo-400/40 bg-indigo-500/10'
                : 'border-white/[0.08] bg-white/[0.02] hover:border-white/[0.16]'
            }`}
          >
            <p className="flex items-center justify-between text-sm font-semibold text-white">
              Yearly
              <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                Save {yearlySaving}%
              </span>
            </p>
            <p className="mt-0.5 text-xs text-slate-400">
              {formatPrice(yearly, currency)}/year · ≈
              {formatPrice(playerPlanPerMonth('player_yearly', currency), currency)}/mo
            </p>
          </button>
        </div>

        <div className="mt-4">
          <BuyButton
            planKey={planKey}
            label={`Start my pass — ${charge}`}
            className="w-full justify-center"
          />
          <p className="mt-2 text-center text-[11px] text-slate-500">
            {formatPrice(monthly * 12, currency)} a year if billed monthly · cancel anytime
          </p>
          <p className="mt-1 text-center text-[11px] text-slate-500">
            Takes about 2 taps after Discord login.
          </p>
        </div>

        <div className="mt-5 border-t border-white/[0.06] pt-4">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
            <Sparkles className="h-3.5 w-3.5 text-indigo-300" />
            What happens after you start
          </p>
          <ol className="mt-2 space-y-1.5 text-xs text-slate-500">
            <li>Today — instant access, one tap to connect Discord</li>
            <li>
              {renewal
                ? `${formatDate(renewal)} — renewal charge; Paddle emails the receipt`
                : 'Renewal charge — Paddle emails the receipt'}
            </li>
            <li>Cancel anytime before renewal; access stays to the end of the period</li>
          </ol>
        </div>
      </div>
    </div>
  )
}
