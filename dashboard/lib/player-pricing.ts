import type { Currency } from './pricing.ts'
import { formatPrice } from './pricing.ts'

export type PlayerPlanKey = 'player_monthly' | 'player_yearly'

export interface PlayerPlan {
  key: PlayerPlanKey
  label: string
  cadence: 'month' | 'year'
  description: string
  prices: Record<Currency, number>
  badge?: string
}

export const PLAYER_PLANS: Record<PlayerPlanKey, PlayerPlan> = {
  player_monthly: {
    key: 'player_monthly',
    label: 'Monthly',
    cadence: 'month',
    description: 'Personal DM alerts for maze discounts, island skip timers & reminders.',
    prices: { USD: 1.99, INR: 99 },
  },
  player_yearly: {
    key: 'player_yearly',
    label: 'Yearly',
    cadence: 'year',
    description: 'The same personal alerts for a full year at the best rate.',
    prices: { USD: 14.99, INR: 699 },
    badge: 'Save 37%',
  },
}

export const PLAYER_PLAN_KEYS: PlayerPlanKey[] = ['player_monthly', 'player_yearly']
export const PLAYER_PASS_KINDS = PLAYER_PLAN_KEYS

/** What maze + islands would cost if sold separately, used as the anchor. */
export const SEPARATE_ANCHOR: Record<Currency, number> = { USD: 10, INR: 478 }

export const PASS_DURATION_DAYS: Record<PlayerPlanKey, number> = {
  player_monthly: 30,
  player_yearly: 365,
}

export function playerPlanPrice(key: PlayerPlanKey, currency: Currency): string {
  return formatPrice(PLAYER_PLANS[key].prices[currency], currency)
}

export function playerPlanPerMonth(key: PlayerPlanKey, currency: Currency): number {
  const plan = PLAYER_PLANS[key]
  const value = plan.cadence === 'year' ? plan.prices[currency] / 12 : plan.prices[currency]
  return Math.round(value * 100) / 100
}

export function playerYearlySavingsPercent(currency: Currency): number {
  const monthly = PLAYER_PLANS.player_monthly.prices[currency] * 12
  if (!monthly) return 0
  return Math.round((1 - PLAYER_PLANS.player_yearly.prices[currency] / monthly) * 100)
}
