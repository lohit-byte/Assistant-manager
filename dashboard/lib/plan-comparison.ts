/**
 * Plan copy shared by the landing pricing summary and the /pricing comparison page.
 * Prices stay in the catalogues (lib/pricing.ts, lib/player-pricing.ts); this module
 * only describes what each server tier includes.
 */

import { PRICING_PLANS, UNLIMITED_TEAMS, type PlanId, type PricingPlan } from './pricing.ts'

export type ServerTier = 'team' | 'alliance'
export type BillingCadence = 'month' | 'year'

/** The short free-plan pitch used on the landing pricing summary. */
export const FREE_PLAN = {
  name: 'Free',
  tagline: 'For every server',
  priceLabel: '$0',
  bullets: [
    'War reminders and missing-attack pings',
    'War board, timers and attack log',
    'Player aliases via `!alias sync`',
    '1 team and full war history',
  ],
} as const

/** One cell in the server comparison table: true, false, or a short value like "1". */
export type ComparisonValue = boolean | string

export interface ComparisonRow {
  label: string
  free: ComparisonValue
  team: ComparisonValue
  alliance: ComparisonValue
  player: ComparisonValue
}

export interface ComparisonGroup {
  title: string
  rows: ComparisonRow[]
}

/**
 * Free tracking rows are true on every tier. Automations are the paid difference.
 * Kept here so the landing page and /pricing cannot drift apart.
 */
export const SERVER_COMPARISON: ComparisonGroup[] = [
  {
    title: 'Tracking, free forever',
    rows: [
      { label: 'War clock, phases and attack log', free: true, team: true, alliance: true, player: false },
      { label: 'War history and reports', free: true, team: true, alliance: true, player: false },
      { label: 'Server setup and war channels', free: false, team: true, alliance: true, player: false },
      { label: 'Player aliases', free: true, team: true, alliance: true, player: false },
      { label: 'Teams tracked', free: '1', team: '1', alliance: 'Unlimited', player: false },
    ],
  },
  {
    title: 'Automations',
    rows: [
      { label: 'War phase announcements', free: true, team: true, alliance: true, player: false },
      { label: 'Missing-attack reminders', free: true, team: true, alliance: true, player: false },
      { label: 'Live war board refreshes', free: false, team: true, alliance: true, player: false },
      { label: 'Absence exemptions and warnings', free: false, team: true, alliance: true, player: false },
      { label: 'Race node tracking and nudges', free: false, team: true, alliance: true, player: false },
      { label: 'Maze discount alerts', free: false, team: true, alliance: true, player: false },
    ],
  },
]

/** What a Player Pass includes. The 14-day trial unlocks all of it once per Discord account. */
export const PLAYER_PASS_FEATURES = [
  'Maze discount DMs at every window',
  'Island skip pings, schedule you choose',
  'Every live event while the pass is active',
  'Times in your own timezone',
] as const

const PLAYER_COMPARISON: ComparisonGroup = {
  title: 'Player Pass · solo players',
  rows: PLAYER_PASS_FEATURES.map((label) => ({
    label,
    free: false,
    team: false,
    alliance: false,
    player: true,
  })),
}

/** Every sellable plan in one matrix, used by the /pricing comparison table. */
export const PLAN_COMPARISON: ComparisonGroup[] = [...SERVER_COMPARISON, PLAYER_COMPARISON]

/** The sellable catalogue id for a server tier and billing period. */
export function serverPlanId(tier: ServerTier, cadence: BillingCadence): PlanId {
  return `${tier}_${cadence === 'month' ? 'monthly' : 'yearly'}` as PlanId
}

export function serverPlan(tier: ServerTier, cadence: BillingCadence): PricingPlan {
  const id = serverPlanId(tier, cadence)
  const plan = PRICING_PLANS.find((item) => item.id === id)
  if (!plan) throw new Error(`Missing server plan ${id}`)
  return plan
}

/** Text for a comparison cell; booleans become Yes/No labels the table can style. */
export function comparisonCell(value: ComparisonValue): string {
  if (typeof value === 'string') return value
  return value ? 'Yes' : 'No'
}

export const SERVER_PLAN_IDS: PlanId[] = ['team_monthly', 'team_yearly', 'alliance_monthly', 'alliance_yearly']

export const UNLIMITED_TEAM_LABEL = UNLIMITED_TEAMS >= 1_000_000 ? 'Unlimited' : String(UNLIMITED_TEAMS)
