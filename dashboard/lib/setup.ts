import { UNLIMITED_TEAMS } from './plans'
import { isSnowflake } from './format'

/**
 * Pure helpers behind the Server setup page. Everything here is dependency-free (no Supabase,
 * no React) so `scripts/check-setup.cjs` can compile and assert it offline, the same way
 * `scripts/check-rating.cjs` checks `lib/rating.ts`.
 *
 * The guild row stores two optional channel snowflakes the bot reads:
 *   maze_channel_id     -> maze discount pings
 *   absence_channel_id  -> absence posts with date ranges
 * Empty means "not set", never the string `''`.
 *
 * Staff is no longer configured with role ids: the approved owner/staff model
 * (docs/design/2026-12-06-owner-staff-permissions.md) appoints people from the
 * alias list into `guild_staff` with per-feature checkboxes. See lib/permissions.ts.
 */

export type GuildSetupField = 'maze_channel_id' | 'absence_channel_id'

export interface GuildSetupValues {
  maze_channel_id: string
  absence_channel_id: string
}

/** Validated values ready for `from('guilds').update(...)`; null means "not set". */
export type GuildSetupUpdate = Record<GuildSetupField, string | null>

export type GuildSetupErrors = Partial<Record<GuildSetupField, string>>

export interface GuildSetupValidation {
  ok: boolean
  errors: GuildSetupErrors
  /** Only meaningful when `ok`; invalid fields come back null. */
  update: GuildSetupUpdate
}

export const GUILD_SETUP_FIELDS: GuildSetupField[] = ['maze_channel_id', 'absence_channel_id']

export const GUILD_SETUP_LABELS: Record<GuildSetupField, string> = {
  maze_channel_id: 'Maze channel ID',
  absence_channel_id: 'Absence channel ID',
}

/**
 * The five captain slots per team: 1 Lead, 3 Co-leads, 1 Helper. `slot` is the
 * `team_captains.slot` column from the Phase 3 migration; a row read before that migration
 * (or with a null slot) behaves as a Co-lead, the column default. Every slot is optional.
 */
export const CAPTAIN_SLOTS = ['lead', 'co_lead', 'helper'] as const
export type CaptainSlot = (typeof CAPTAIN_SLOTS)[number]

export const CAPTAIN_SLOT_LABELS: Record<CaptainSlot, string> = {
  lead: 'Lead',
  co_lead: 'Co-lead',
  helper: 'Helper',
}

export const CAPTAIN_SLOT_LIMITS: Record<CaptainSlot, number> = {
  lead: 1,
  co_lead: 3,
  helper: 1,
}

/** The user-facing summary of the slot limits, used in every refusal message. */
export const CAPTAIN_SLOT_SUMMARY = 'A team can have one Lead, three Co-leads and one Helper.'

/**
 * A team's captains are its staff on the bot. The game allows one alliance leader, three
 * co-leaders and one helper, so five staff per team is the most anybody can actually hold.
 * Every slot is optional: a team can run with fewer captains.
 */
export const MAX_TEAM_CAPTAINS = 5

/**
 * Why adding this player to the team's captains should be refused, or null when it is
 * fine. Re-adding someone who is already a captain is a no-op, not a limit violation.
 */
export function captainLimitError(captainIds: string[], discordId: string): string | null {
  const clean = String(discordId).replace(/\D/g, '')
  const ids = captainIds.map((id) => String(id).replace(/\D/g, ''))
  if (ids.includes(clean)) return null
  if (ids.length >= MAX_TEAM_CAPTAINS) {
    return `A team can have up to ${MAX_TEAM_CAPTAINS} staff (1 leader, 3 co-leads and 1 helper). Remove one before adding another.`
  }
  return null
}

/** True when a value is one of the three captain slots. */
export function isCaptainSlot(value: unknown): value is CaptainSlot {
  return typeof value === 'string' && (CAPTAIN_SLOTS as readonly string[]).includes(value)
}

/**
 * The slot a captain row counts as. A row without the column (a deploy before the Phase 3
 * migration) or with a null/unknown value counts as a Co-lead, the column default, so the
 * limits stay meaningful before the SQL is applied.
 */
export function effectiveCaptainSlot(captain: { slot?: unknown } | null | undefined): CaptainSlot {
  return isCaptainSlot(captain?.slot) ? captain.slot : 'co_lead'
}

/** How many captains currently fill each slot, counting rows without a slot as Co-leads. */
export function slotCounts(
  captains: ({ discord_id?: string | number | null; slot?: unknown } | null | undefined)[],
): Record<CaptainSlot, number> {
  const counts: Record<CaptainSlot, number> = { lead: 0, co_lead: 0, helper: 0 }
  for (const captain of captains) counts[effectiveCaptainSlot(captain)] += 1
  return counts
}

function cleanCaptainId(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/\D/g, '')
}

/**
 * Why putting this player in `slot` should be refused, or null when it is fine.
 *   * Limits: one Lead, three Co-leads, one Helper, and five captains in total.
 *   * Re-adding somebody who already holds that slot is a no-op, not a refusal.
 *   * Changing somebody's slot counts them out of the old slot first.
 *   * Passing no discord id means "a new captain": the total limit applies as well.
 */
export function captainSlotError(
  captains: ({ discord_id?: string | number | null; slot?: unknown } | null | undefined)[],
  slot: CaptainSlot,
  discordId?: string | number | null,
): string | null {
  if (!isCaptainSlot(slot)) return 'Pick a captain slot: Lead, Co-lead or Helper.'
  const clean = cleanCaptainId(discordId)
  const existing = clean
    ? captains.find((captain) => cleanCaptainId(captain?.discord_id) === clean) ?? null
    : null
  if (existing && effectiveCaptainSlot(existing) === slot) return null

  const counts = slotCounts(captains)
  const limit = CAPTAIN_SLOT_LIMITS[slot]
  const held = counts[slot]
  if (held >= limit) {
    return `The ${CAPTAIN_SLOT_LABELS[slot]} slot${limit > 1 ? 's are' : ' is'} already filled. ${CAPTAIN_SLOT_SUMMARY}`
  }
  if (!existing && captains.length >= MAX_TEAM_CAPTAINS) {
    return `A team can have up to ${MAX_TEAM_CAPTAINS} staff (1 Lead, 3 Co-leads and 1 Helper). Remove one before adding another.`
  }
  return null
}

/** Trimmed string, or null when the value is empty / whitespace only. */
export function normalizeId(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const clean = String(value).trim()
  return clean.length > 0 ? clean : null
}

export interface ParsedId {
  ok: boolean
  /** Trimmed id, or null when the field is empty ("not set"). */
  value: string | null
  error: string | null
}

/** Validate one optional Discord id: empty is fine (not set), otherwise 17–20 digits. */
export function parseDiscordId(
  value: string | number | null | undefined,
  label: string,
  kind: 'role' | 'channel' = 'channel',
): ParsedId {
  const clean = normalizeId(value)
  if (clean === null) return { ok: true, value: null, error: null }
  if (!isSnowflake(clean)) {
    return {
      ok: false,
      value: null,
      error: `${label} must be a Discord ${kind} ID (17–20 digits), or empty.`,
    }
  }
  return { ok: true, value: clean, error: null }
}

export function parseChannelId(
  value: string | number | null | undefined,
  label = 'Channel ID',
): ParsedId {
  return parseDiscordId(value, label, 'channel')
}

/**
 * Validate the whole guild setup card at once. Callers save `update` with a single
 * `from('guilds').update(...)` so a half-valid form never writes.
 */
export function validateGuildSetup(values: GuildSetupValues): GuildSetupValidation {
  const errors: GuildSetupErrors = {}
  const update: GuildSetupUpdate = {
    maze_channel_id: null,
    absence_channel_id: null,
  }

  for (const field of GUILD_SETUP_FIELDS) {
    const parsed = parseChannelId(values[field], GUILD_SETUP_LABELS[field])
    update[field] = parsed.value
    if (!parsed.ok) errors[field] = parsed.error ?? 'Check this ID.'
  }

  return { ok: Object.keys(errors).length === 0, errors, update }
}

export type SetupTaskKey = 'teams' | GuildSetupField

export interface SetupTask {
  key: SetupTaskKey
  label: string
  /** Short human value: "3 of 5 teams", "Set", "Not set". */
  value: string
  configured: boolean
}

export interface SetupSummary {
  tasks: SetupTask[]
  configured: number
  total: number
  /**
   * Goal-gradient percentage. The bot is already in the server (the dashboard cannot load
   * otherwise), so setup is never a 0% state: the head start is counted as one extra step.
   */
  percent: number
  complete: boolean
  /** First unconfigured task, for the Overview CTA copy. */
  next: SetupTask | null
}

export interface SetupSummaryInput {
  teamCount: number
  maxTeams?: number | null
  mazeChannelId?: string | number | null
  absenceChannelId?: string | number | null
}

/** Turn the guild row + team count into the Overview checklist. Pure, so it is easy to test. */
export function buildSetupSummary(input: SetupSummaryInput): SetupSummary {
  const teamCount = Math.max(0, Math.floor(input.teamCount || 0))
  const hasTeamLimit =
    input.maxTeams !== null && input.maxTeams !== undefined && input.maxTeams > 0
  const maxTeams = hasTeamLimit ? Math.floor(input.maxTeams as number) : 1
  const teamLimitText = maxTeams >= UNLIMITED_TEAMS ? 'Unlimited' : String(maxTeams)

  const tasks: SetupTask[] = [
    {
      key: 'teams',
      label: 'Teams',
      value: hasTeamLimit
        ? `${teamCount} of ${teamLimitText}`
        : `${teamCount} ${teamCount === 1 ? 'team' : 'teams'}`,
      configured: teamCount > 0,
    },
    {
      key: 'maze_channel_id',
      label: 'Maze channel',
      value: normalizeId(input.mazeChannelId) ? 'Set' : 'Not set',
      configured: Boolean(normalizeId(input.mazeChannelId)),
    },
    {
      key: 'absence_channel_id',
      label: 'Absence channel',
      value: normalizeId(input.absenceChannelId) ? 'Set' : 'Not set',
      configured: Boolean(normalizeId(input.absenceChannelId)),
    },
  ]

  const configured = tasks.filter((task) => task.configured).length
  const total = tasks.length
  // The +1 head start is the bot already being installed; see SetupSummary.percent.
  const percent = Math.round(((configured + 1) / (total + 1)) * 100)

  return {
    tasks,
    configured,
    total,
    percent,
    complete: configured === total,
    next: tasks.find((task) => !task.configured) ?? null,
  }
}
