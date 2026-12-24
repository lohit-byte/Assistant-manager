import { ALL_PRICING_PLANS, UNLIMITED_TEAMS, planByAnyId, type PlanId } from './pricing.ts'

export { UNLIMITED_TEAMS }

export const PLAN_TEAMS: Record<PlanId, number> = {
  team_monthly: 1,
  team_yearly: 1,
  alliance_monthly: UNLIMITED_TEAMS,
  alliance_yearly: UNLIMITED_TEAMS,
  starter_monthly: 1,
  pro_monthly: 3,
  elite_yearly: UNLIMITED_TEAMS,
}

export interface GuildPlanFields {
  plan?: string | null
  max_teams?: number | null
}

export interface GuildAccessFields extends GuildPlanFields {
  premium_status?: string | null
  premium_ends_at?: string | null
  trial_ends_at?: string | null
}

export interface SubscriptionUpdate {
  plan: PlanId
  max_teams: number
  premium_status: 'premium'
  premium_ends_at: string | null
  last_order_id: string
  last_renewal_ping: 0
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** A stored plan id, or null when the value is missing/unknown. */
export function planById(id: string | null | undefined): PlanId | null {
  return planByAnyId(id)?.id ?? null
}

/**
 * The plan a guild paid for. Legacy rows (no stored plan) are inferred from the old
 * 1/3/99 team caps; anything else stays unknown instead of guessing a capacity.
 */
export function planForGuild(guild: GuildPlanFields): PlanId | null {
  const stored = planById(guild.plan)
  if (stored) return stored

  const cap = guild.max_teams
  if (cap === null || cap === undefined) return null
  if (cap <= 1) return 'starter_monthly'
  if (cap <= 3) return 'pro_monthly'
  if (cap >= 99) return 'elite_yearly'
  return null
}

/** `premium` with no end date is a manual lifetime grant; it never expires. */
export function isPremiumActive(
  guild: { premium_status?: string | null; premium_ends_at?: string | null },
  now: Date = new Date(),
): boolean {
  if (guild.premium_status !== 'premium') return false
  if (!guild.premium_ends_at) return true
  const end = parseDate(guild.premium_ends_at)
  return end !== null && end.getTime() > now.getTime()
}

export function hasActiveAccess(guild: GuildAccessFields, now: Date = new Date()): boolean {
  if (isPremiumActive(guild, now)) return true
  if (guild.premium_status !== 'trial') return false
  const end = parseDate(guild.trial_ends_at)
  return end !== null && end.getTime() > now.getTime()
}

/**
 * The plan state the UI should show. A trial or paid term that has run out is
 * the free plan, never a "paused" server; the stored status may lag by a sweep.
 */
export function effectivePlanStatus(
  guild: GuildAccessFields,
  now: Date = new Date(),
): 'premium' | 'trial' | 'expired' {
  if (isPremiumActive(guild, now)) return 'premium'
  if (guild.premium_status === 'trial') {
    const end = parseDate(guild.trial_ends_at)
    if (end !== null && end.getTime() > now.getTime()) return 'trial'
  }
  return 'expired'
}

/** Plan capacity while access is active; an expired term falls back to the 1-team cap. */
export function effectiveTeamLimit(guild: GuildAccessFields, now: Date = new Date()): number {
  if (!hasActiveAccess(guild, now)) return 1
  const plan = planForGuild(guild)
  if (plan) return PLAN_TEAMS[plan]
  const cap = guild.max_teams
  return cap !== null && cap !== undefined && cap > 0 ? cap : 1
}

/** Cashfree order ids carry a short plan code (s/p/e); keep the map in one place. */
export const CASHFREE_PLAN_CODE: Record<PlanId, string> = {
  team_monthly: 't',
  team_yearly: 'y',
  alliance_monthly: 'a',
  alliance_yearly: 'l',
  starter_monthly: 's',
  pro_monthly: 'p',
  elite_yearly: 'e',
}

export function planFromCashfreeCode(code: string | null | undefined): PlanId | null {
  const match = Object.entries(CASHFREE_PLAN_CODE).find(([, short]) => short === code)
  return match ? (match[0] as PlanId) : null
}

export function planLabel(guild: GuildPlanFields): string {
  const plan = planForGuild(guild)
  if (!plan) return 'Premium'
  return ALL_PRICING_PLANS.find((item) => item.id === plan)?.name ?? 'Premium'
}

export function teamLimitLabel(limit: number): string {
  return limit >= UNLIMITED_TEAMS ? 'Unlimited' : String(limit)
}

/**
 * Paddle puts the price on the transaction. Mapping that id is the only way to know what
 * the customer actually paid for; customData is client-supplied and only a fallback.
 */
export function planFromPaddleItems(
  items: Array<{ price?: { id?: string } | null }>,
  customDataPlanId?: string | null,
): PlanId | null {
  for (const item of items ?? []) {
    const priceId = item?.price?.id
    if (!priceId) continue
    const paid = ALL_PRICING_PLANS.find(
      (plan) => plan.paddlePriceId === priceId || plan.paddlePriceIdINR === priceId,
    )
    if (paid) return paid.id
  }
  return planById(customDataPlanId)
}
