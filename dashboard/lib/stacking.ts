import { PLAN_TEAMS, planForGuild } from './plans.ts'
import { PASS_DURATION_DAYS, PLAYER_PLANS, PLAYER_PASS_KINDS, type PlayerPlanKey } from './player-pricing.ts'
import { ALL_PRICING_PLANS, type Currency, type PlanId } from './pricing.ts'

/**
 * Entitlement stacking for both paid products.
 *
 * A purchase made before the current term ends is never thrown away. The
 * remaining paid value is converted at the old plan's daily rate and re-bought
 * at the new plan's daily rate, then the purchase's own period is added on top:
 *
 *   newDays = (remainingValue + newPrice) / newRate
 *
 * Same plan + same currency therefore adds exactly the purchased period, while
 * an upgrade or downgrade converts the leftover value instead of losing it.
 * Trial time has no paid value and is not converted.
 */

export const DAY_MS = 86_400_000

const PLAN_DAYS: Record<PlanId, number> = {
  team_monthly: 30,
  team_yearly: 365,
  alliance_monthly: 30,
  alliance_yearly: 365,
  starter_monthly: 30,
  pro_monthly: 30,
  elite_yearly: 365,
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function planPrice(planId: PlanId, currency: Currency): number {
  return ALL_PRICING_PLANS.find((plan) => plan.id === planId)?.price[currency] ?? 0
}

function planDailyRate(planId: PlanId, currency: Currency): number {
  return planPrice(planId, currency) / PLAN_DAYS[planId]
}

function passPrice(planKey: PlayerPlanKey, currency: Currency): number {
  return PLAYER_PLANS[planKey].prices[currency]
}

export function passDailyRate(planKey: PlayerPlanKey, currency: Currency): number {
  return passPrice(planKey, currency) / PASS_DURATION_DAYS[planKey]
}

export interface GuildStackInput {
  premiumStatus?: string | null
  premiumEndsAt?: string | null
  plan?: string | null
  maxTeams?: number | null
  newPlan: PlanId
  currency: Currency
  now?: Date
}

export interface GuildTerm {
  plan: PlanId
  maxTeams: number
  premiumEndsAt: string | null
  /** `premium` with no end date is a manual lifetime grant; it stays lifetime. */
  lifetime: boolean
}

export interface GuildPlanChangePreview {
  term: GuildTerm
  /** The server currently has an unexpired paid term (including lifetime). */
  active: boolean
  currentPlan: PlanId | null
  currentMaxTeams: number | null
  changesPlan: boolean
  changesCapacity: boolean
  endsEarlier: boolean
  /** True when lifetime access already covers the chosen plan, so paying adds nothing. */
  noChange: boolean
}

export const PLAN_CHANGE_CONFIRMATION_CODE = 'PLAN_CHANGE_CONFIRMATION_REQUIRED'

/** What a purchase would do to an active term, for confirmation copy and route guards. */
export function previewGuildPlanChange(input: GuildStackInput): GuildPlanChangePreview {
  const nowMs = (input.now ?? new Date()).getTime()
  const term = stackedGuildTerm(input)
  const currentPlan = planForGuild({ plan: input.plan, max_teams: input.maxTeams })
  const currentEndsAt = input.premiumStatus === 'premium' ? (input.premiumEndsAt ?? null) : null
  const currentEndMs = parseTime(currentEndsAt)
  const active =
    input.premiumStatus === 'premium' &&
    (currentEndsAt === null || (currentEndMs !== null && currentEndMs > nowMs))
  const currentMaxTeams = currentPlan ? PLAN_TEAMS[currentPlan] : null
  const termEndMs = parseTime(term.premiumEndsAt)
  const changesPlan = active && term.plan !== currentPlan
  const changesCapacity = active && currentMaxTeams !== null && term.maxTeams !== currentMaxTeams
  const endsEarlier = active && currentEndMs !== null && termEndMs !== null && termEndMs < currentEndMs
  const noChange =
    active &&
    !changesPlan &&
    !changesCapacity &&
    term.premiumEndsAt === currentEndsAt

  return {
    term,
    active,
    currentPlan,
    currentMaxTeams,
    changesPlan,
    changesCapacity,
    endsEarlier,
    noChange,
  }
}

/** Checkout guard for a plan change on an already-paid server. */
export function planChangeGuard(
  preview: GuildPlanChangePreview,
  confirmed: unknown,
): { status: number; error: string; code?: string } | null {
  if (preview.noChange) {
    return { status: 409, error: 'Lifetime access already covers this plan; no payment is needed.' }
  }
  if (
    preview.active &&
    (preview.changesPlan || preview.changesCapacity || preview.endsEarlier) &&
    confirmed !== true
  ) {
    return {
      status: 409,
      error: 'This server already has an active plan. Confirm the plan change before paying.',
      code: PLAN_CHANGE_CONFIRMATION_CODE,
    }
  }
  return null
}

export interface PassChangePreview {
  window: PassWindow
  active: boolean
  currentPlan: PlayerPlanKey | null
  currentExpiresAt: string | null
  changesPlan: boolean
  endsEarlier: boolean
  /** A lifetime pass already covers everything, so paying adds nothing. */
  noChange: boolean
}

/** What a Player Pass purchase would do to an active paid pass. */
export function previewPassPurchase(input: {
  activePasses: PassRowLike[]
  newPlan: PlayerPlanKey
  currency: Currency
  now?: Date
}): PassChangePreview {
  const nowMs = (input.now ?? new Date()).getTime()
  const paid = input.activePasses.filter(isPaidPassRow)
  const window = stackedPassWindow(input)
  const lifetime = paid.some((row) => row.expires_at === null)

  let currentPlan: PlayerPlanKey | null = null
  let currentExpiresAt: string | null = null
  let currentEndMs: number | null = null
  for (const row of paid) {
    if (row.expires_at === null) {
      currentPlan = row.kind as PlayerPlanKey
      currentExpiresAt = null
      currentEndMs = null
      break
    }
    const expiresMs = parseTime(row.expires_at)
    if (expiresMs === null || expiresMs <= nowMs) continue
    if (currentEndMs === null || expiresMs > currentEndMs) {
      currentEndMs = expiresMs
      currentExpiresAt = row.expires_at
      currentPlan = row.kind as PlayerPlanKey
    }
  }

  const active = lifetime || currentEndMs !== null
  const newEndMs = parseTime(window.expiresAt)
  const changesPlan = active && !lifetime && currentPlan !== input.newPlan
  const endsEarlier =
    active && !lifetime && currentEndMs !== null && newEndMs !== null && newEndMs < currentEndMs

  return {
    window,
    active,
    currentPlan,
    currentExpiresAt,
    changesPlan,
    endsEarlier,
    noChange: lifetime,
  }
}

/** Checkout guard for a Player Pass change on an already-active pass. */
export function passChangeGuard(
  preview: PassChangePreview,
  confirmed: unknown,
): { status: number; error: string; code?: string } | null {
  if (preview.noChange) {
    return { status: 409, error: 'Your lifetime Player Pass already covers everything; no payment is needed.' }
  }
  if (preview.active && (preview.changesPlan || preview.endsEarlier) && confirmed !== true) {
    return {
      status: 409,
      error: 'You already have an active Player Pass. Confirm the pass change before paying.',
      code: PLAN_CHANGE_CONFIRMATION_CODE,
    }
  }
  return null
}

export function stackedGuildTerm(input: GuildStackInput): GuildTerm {
  const nowMs = (input.now ?? new Date()).getTime()
  const existingPlan = planForGuild({ plan: input.plan, max_teams: input.maxTeams })
  const newMaxTeams = PLAN_TEAMS[input.newPlan]

  // A manual lifetime grant cannot be shortened by another purchase. Only a
  // wider plan is worth applying on top.
  if (input.premiumStatus === 'premium' && !input.premiumEndsAt) {
    const currentTeams = existingPlan ? PLAN_TEAMS[existingPlan] : (input.maxTeams ?? 0)
    // A lifetime grant is either manual or inherited: a narrower plan must not
    // silently downgrade the capacity the guild already has. Keep the wider of
    // the two plans (plan capacity is what `effectiveTeamLimit` trusts).
    const keepExisting =
      existingPlan !== null && PLAN_TEAMS[existingPlan] >= PLAN_TEAMS[input.newPlan]
    return {
      plan: keepExisting && existingPlan ? existingPlan : input.newPlan,
      maxTeams: Math.max(newMaxTeams, currentTeams),
      premiumEndsAt: null,
      lifetime: true,
    }
  }

  const endMs = parseTime(input.premiumEndsAt)
  const paidTimeLeft = input.premiumStatus === 'premium' && endMs !== null ? endMs - nowMs : 0
  const newRate = planDailyRate(input.newPlan, input.currency)
  // A paid term with an unknown/legacy plan still has value: credit its
  // remaining days at the new plan's rate (simple extension) instead of
  // silently truncating the term to a fresh period.
  const remainingValue =
    paidTimeLeft > 0
      ? (paidTimeLeft / DAY_MS) *
        (existingPlan ? planDailyRate(existingPlan, input.currency) : newRate)
      : 0
  const totalDays = newRate > 0 ? (remainingValue + planPrice(input.newPlan, input.currency)) / newRate : 0

  return {
    plan: input.newPlan,
    maxTeams: newMaxTeams,
    premiumEndsAt: new Date(Math.round(nowMs + totalDays * DAY_MS)).toISOString(),
    lifetime: false,
  }
}

export interface PassRowLike {
  id?: number
  kind: string
  status: string
  expires_at: string | null
  external_ref?: string | null
}

export interface PassWindow {
  startsAt: string
  expiresAt: string | null
  /** Active paid rows that must be retired so exactly one paid pass stays live. */
  expireIds: number[]
  lifetime: boolean
}

/** A trial row (`external_ref = 'trial:<discord id>'`) is not a paid purchase. */
export function isPaidPassRow(row: PassRowLike): boolean {
  if (row.status !== 'active') return false
  if (!PLAYER_PASS_KINDS.includes(row.kind as PlayerPlanKey)) return false
  return !String(row.external_ref ?? '').startsWith('trial:')
}

export function stackedPassWindow(input: {
  activePasses: PassRowLike[]
  newPlan: PlayerPlanKey
  currency: Currency
  now?: Date
}): PassWindow {
  const nowMs = (input.now ?? new Date()).getTime()
  const paidRows = input.activePasses.filter(isPaidPassRow)
  const startsAt = new Date(nowMs).toISOString()

  // A pass with no end date is a manual lifetime grant; a purchase adds nothing.
  if (paidRows.some((row) => row.expires_at === null)) {
    return { startsAt, expiresAt: null, expireIds: [], lifetime: true }
  }

  let remainingValue = 0
  const expireIds: number[] = []
  for (const row of paidRows) {
    if (typeof row.id === 'number') expireIds.push(row.id)
    const expiresMs = parseTime(row.expires_at)
    if (expiresMs === null || expiresMs <= nowMs) continue
    remainingValue +=
      ((expiresMs - nowMs) / DAY_MS) * passDailyRate(row.kind as PlayerPlanKey, input.currency)
  }

  const newRate = passDailyRate(input.newPlan, input.currency)
  const totalDays = newRate > 0 ? (remainingValue + passPrice(input.newPlan, input.currency)) / newRate : 0

  return {
    startsAt,
    expiresAt: new Date(Math.round(nowMs + totalDays * DAY_MS)).toISOString(),
    expireIds,
    lifetime: false,
  }
}
