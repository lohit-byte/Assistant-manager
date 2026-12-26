export type Currency = 'USD' | 'INR'

/**
 * Sellable plans first; the three legacy ids stay in the union and the
 * catalogue below so stored rows, renewals and old Paddle prices still resolve.
 */
export type PlanId =
  | 'team_monthly'
  | 'team_yearly'
  | 'alliance_monthly'
  | 'alliance_yearly'
  | 'starter_monthly'
  | 'pro_monthly'
  | 'elite_yearly'

/** Alliance is sold as unlimited teams; the numeric sentinel keeps capacity checks simple. */
export const UNLIMITED_TEAMS = 1_000_000

export interface PricingPlan {
  id: PlanId
  name: string
  cadence: string
  description: string
  price: Record<Currency, number>
  max_teams: number
  /** Paddle production price id (USD). The webhook maps a paid price back to a plan. */
  paddlePriceId: string
  /** Paddle production price id for INR presentment, when one exists. */
  paddlePriceIdINR?: string
  badge?: string
  highlight?: boolean
}

export const CURRENCY_META: Record<Currency, { symbol: string; label: string; locale: string }> = {
  USD: { symbol: '$', label: 'USD', locale: 'en-US' },
  INR: { symbol: '₹', label: 'INR', locale: 'en-IN' },
}

/**
 * The plans on sale. Both server tiers unlock every feature; they differ only in
 * how many teams/channels the bot tracks per server.
 */
export const PRICING_PLANS: PricingPlan[] = [
  {
    id: 'team_monthly',
    name: 'Team',
    cadence: 'month',
    description: 'Paid automations for 1 team: live board refreshes, warning pings, maze and race alerts, billed monthly.',
    price: { USD: 3.99, INR: 299 },
    max_teams: 1,
    paddlePriceId: 'pri_01m9a2ev4zrg34z9m4275230mc',
    paddlePriceIdINR: 'pri_01m9a2evn97t1nsgn4390k4485',
  },
  {
    id: 'team_yearly',
    name: 'Team Yearly',
    cadence: 'year',
    description: 'Paid automations for 1 team: live board refreshes, warning pings, maze and race alerts, billed yearly.',
    price: { USD: 34, INR: 2499 },
    max_teams: 1,
    badge: 'Save 29%',
    paddlePriceId: 'pri_01m9a2evd14qrm57s70tqk2wdr',
    paddlePriceIdINR: 'pri_01m9a2evxzdsrtpa8vjngjyneh',
  },
  {
    id: 'alliance_monthly',
    name: 'Alliance',
    cadence: 'month',
    description: 'Paid automations for unlimited teams: live board refreshes, warning pings, maze and race alerts, billed monthly.',
    price: { USD: 5.99, INR: 449 },
    max_teams: UNLIMITED_TEAMS,
    highlight: true,
    paddlePriceId: 'pri_01m9a2ew6gjbjsv1ctbmckhhak',
    paddlePriceIdINR: 'pri_01m9a2ewq0bjpjbeqht9px2jxb',
  },
  {
    id: 'alliance_yearly',
    name: 'Alliance Yearly',
    cadence: 'year',
    description: 'Paid automations for unlimited teams: live board refreshes, warning pings, maze and race alerts, billed yearly.',
    price: { USD: 49, INR: 3499 },
    max_teams: UNLIMITED_TEAMS,
    badge: 'Save 32%',
    highlight: true,
    paddlePriceId: 'pri_01m9a2ewet9gw166pgm0z3vda8',
    paddlePriceIdINR: 'pri_01m9a2ewz3n2qr3cka0qtcq9y0',
  },
]

/**
 * Retired plans. No longer sold or shown, but their ids, team caps and Paddle
 * prices must keep resolving so existing subscribers renew normally.
 */
export const LEGACY_PRICING_PLANS: PricingPlan[] = [
  {
    id: 'starter_monthly',
    name: 'Starter Monthly (legacy)',
    cadence: 'month',
    description: 'One team, billed monthly. Grandfathered.',
    price: { USD: 10, INR: 999 },
    max_teams: 1,
    paddlePriceId: 'pri_01m6wykr8dysxvzrzpnmjm9p58',
  },
  {
    id: 'pro_monthly',
    name: 'Pro Monthly (legacy)',
    cadence: 'month',
    description: 'Up to 3 teams, billed monthly. Grandfathered.',
    price: { USD: 12, INR: 1299 },
    max_teams: 3,
    paddlePriceId: 'pri_01m6wyj4hnawz0ty059h9dx6y8',
  },
  {
    id: 'elite_yearly',
    name: 'Elite Yearly (legacy)',
    cadence: 'year',
    description: 'Unlimited teams, billed yearly. Grandfathered.',
    price: { USD: 84, INR: 7999 },
    max_teams: UNLIMITED_TEAMS,
    paddlePriceId: 'pri_01m6wyn8zyn445fawgtzttagxe',
  },
]

/** Every plan the code knows about: sellable first, then grandfathered. */
export const ALL_PRICING_PLANS: PricingPlan[] = [...PRICING_PLANS, ...LEGACY_PRICING_PLANS]

export function planByAnyId(id: string | null | undefined): PricingPlan | null {
  if (!id) return null
  return ALL_PRICING_PLANS.find((plan) => plan.id === id) ?? null
}

export const PLAN_FEATURES = [
  'War tracking with defence and attack timers',
  'Missing, excused and attack-count lists',
  '7-day and 3-day maze schedules with discounts',
  'Aliases and warnings shared with the bot',
  'Full dashboard access for this server',
]

export function formatPrice(amount: number, currency: Currency): string {
  const meta = CURRENCY_META[currency]
  return `${meta.symbol}${amount.toLocaleString(meta.locale, {
    maximumFractionDigits: 2,
  })}`
}

export function perMonthPrice(plan: PricingPlan, currency: Currency): number {
  const value = plan.cadence === 'year' ? plan.price[currency] / 12 : plan.price[currency]
  return Math.round(value * 100) / 100
}

/** The monthly plan in the same family (Team/Alliance) as the given plan. */
export function familyMonthly(plan: PricingPlan): PricingPlan | null {
  const family = plan.id.replace(/_(monthly|yearly)$/, '')
  return ALL_PRICING_PLANS.find((item) => item.id === `${family}_monthly`) ?? null
}

/** Whole-percent saving of a yearly plan against its own monthly price. */
export function planYearlySavings(plan: PricingPlan, currency: Currency): number {
  const monthly = familyMonthly(plan)
  if (!monthly) return 0
  const fullPrice = monthly.price[currency] * 12
  if (!fullPrice) return 0
  return Math.round((1 - plan.price[currency] / fullPrice) * 100)
}

/** The best yearly discount across the server tiers, as a whole percent. */
export function yearlySavings(currency: Currency): number {
  let best = 0
  for (const monthlyId of ['team_monthly', 'alliance_monthly'] as const) {
    const monthly = ALL_PRICING_PLANS.find((plan) => plan.id === monthlyId)
    const yearly = ALL_PRICING_PLANS.find((plan) => plan.id === `${monthlyId.split('_')[0]}_yearly`)
    if (!monthly || !yearly) continue
    const fullPrice = monthly.price[currency] * 12
    if (!fullPrice) continue
    best = Math.max(best, Math.round((1 - yearly.price[currency] / fullPrice) * 100))
  }
  return best
}

export function detectCurrency(): Currency {
  if (typeof navigator === 'undefined') return 'USD'

  const languages = [navigator.language, ...(navigator.languages ?? [])]
    .filter(Boolean)
    .map((language) => language.toLowerCase())

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  if (
    languages.some(
      (language) =>
        language === 'in' ||
        language === 'hi' ||
        language.endsWith('-in') ||
        language.startsWith('hi-'),
    ) ||
    timeZone === 'Asia/Kolkata' ||
    timeZone === 'Asia/Calcutta'
  ) {
    return 'INR'
  }

  return 'USD'
}
