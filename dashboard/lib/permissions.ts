/**
 * The approved owner / staff / team permission model
 * (docs/design/2026-12-06-owner-staff-permissions.md).
 *
 * Pure functions and constants only: safe in a client component, a route handler
 * and a unit test. The database enforces "is this viewer server staff at all"
 * (mla_is_guild_staff); this module decides which feature a person may use.
 *
 * Tiers
 *   creator  - Discord ids in CREATOR_DISCORD_IDS (server-side env). Owner-level
 *              everywhere, never listed in any staff UI.
 *   owner    - the Discord server owner (guilds.owner_discord_id, truth Discord).
 *   staff    - appointed by the owner or creator with a tier and feature checkboxes.
 *   captain  - a team captain slot; that team only (unchanged, team-scoped).
 *   member   - has an alias; read-only dashboard.
 *
 * Not features, visible to every member: Overview, Billing, plan information,
 * Help & Support. Paying never implies any permission.
 */

export const FEATURES = ['war', 'race', 'maze', 'aliases', 'teams', 'server_setup'] as const
export type Feature = (typeof FEATURES)[number]

export const FEATURE_LABELS: Record<Feature, string> = {
  war: 'War',
  race: 'Race',
  maze: 'Maze',
  aliases: 'Aliases',
  teams: 'Teams',
  server_setup: 'Server setup',
}

/** One line under each checkbox; keep them short enough for a checkbox row. */
export const FEATURE_HINTS: Record<Feature, string> = {
  war: 'War clock, attacks, missing/absent, board, warnings, rating',
  race: 'Race nodes, DYP targets and reminder pings',
  maze: 'Maze schedule, discount alerts and test pings',
  aliases: 'Add, remove, sync and prune aliases',
  teams: 'Create/rename/delete teams, rosters and captain slots',
  server_setup: 'Channels, staff appointments and this setup page',
}

export const STAFF_TIERS = ['admin', 'helper', 'staff'] as const
export type StaffTier = (typeof STAFF_TIERS)[number]

export const STAFF_TIER_LABELS: Record<StaffTier, string> = {
  admin: 'Admin',
  helper: 'Helper',
  staff: 'Staff',
}

export const STAFF_TIER_HINTS: Record<StaffTier, string> = {
  admin: 'Owner-level default: every feature',
  helper: 'War, Race, Maze and Aliases by default',
  staff: 'War and Race by default',
}

/** Approved default tick sets (design decisions, 2026-12-06). */
export const TIER_DEFAULT_FEATURES: Record<StaffTier, readonly Feature[]> = {
  admin: [...FEATURES],
  helper: ['war', 'race', 'maze', 'aliases'],
  staff: ['war', 'race'],
}

export function defaultFeaturesFor(tier: StaffTier): Feature[] {
  return [...TIER_DEFAULT_FEATURES[tier]]
}

const FEATURE_SET = new Set<string>(FEATURES)

export function isFeature(value: unknown): value is Feature {
  return typeof value === 'string' && FEATURE_SET.has(value)
}

/** Unknown values are dropped; duplicates removed; order follows FEATURES. */
export function normalizeFeatureList(value: unknown): Feature[] {
  if (!Array.isArray(value)) return []
  const wanted = new Set(value.filter(isFeature))
  return FEATURES.filter((feature) => wanted.has(feature))
}

export function isStaffTier(value: unknown): value is StaffTier {
  return typeof value === 'string' && (STAFF_TIERS as readonly string[]).includes(value)
}

export function parseStaffTier(value: unknown): StaffTier | null {
  return isStaffTier(value) ? value : null
}

/** Discord ids are 17-20 digit snowflakes; accept only a decimal string. */
export function normalizeDiscordId(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
  return /^[0-9]{5,25}$/.test(text) ? text : null
}

/** One row of `guild_staff`, in the shape every dashboard component uses. */
export interface GuildStaffMember {
  id: number
  guildId: string
  discordId: string
  tier: StaffTier
  features: Feature[]
  appointedBy: string | null
  appointedAt: string | null
  /** Resolved from the guild's alias list; null when the person has no alias. */
  aliasName: string | null
}

export function parseGuildStaffRow(row: unknown): GuildStaffMember | null {
  if (!row || typeof row !== 'object') return null
  const record = row as Record<string, unknown>
  // Accept both shapes: the raw PostgREST row (snake_case, parsed inside the
  // route) and the serialised GuildStaffMember our own route returns
  // (camelCase, parsed by the browser). Without the camelCase fallbacks the
  // browser dropped every row it was given, so saving looked broken and the
  // saved list rendered empty.
  const guildId = normalizeDiscordId(record.guild_id ?? record.guildId)
  const discordId = normalizeDiscordId(record.discord_id ?? record.discordId)
  const tier = parseStaffTier(record.tier)
  if (!guildId || !discordId || !tier) return null
  const appointedBy = record.appointed_by ?? record.appointedBy
  const appointedAt = record.appointed_at ?? record.appointedAt
  const aliasName = record.alias_name ?? record.aliasName
  return {
    id: typeof record.id === 'number' ? record.id : Number(record.id) || 0,
    guildId,
    discordId,
    tier,
    features: normalizeFeatureList(record.features),
    appointedBy: normalizeDiscordId(appointedBy),
    appointedAt: typeof appointedAt === 'string' ? appointedAt : null,
    aliasName: typeof aliasName === 'string' && aliasName.trim() ? aliasName.trim() : null,
  }
}

/**
 * Everything the dashboard needs to decide what the viewer may see and do in
 * one server. `features` is the effective set: owner, creator and Discord
 * Administrator/Manage Server always hold every feature (safety net).
 */
export interface GuildAccess {
  guildId: string
  discordId: string | null
  isOwner: boolean
  isCreator: boolean
  /** Appointed tier, or null when the viewer is only owner/creator/manage-server. */
  tier: StaffTier | null
  features: Feature[]
  /** Discord Administrator / Manage Server, mirrored into guild_members.is_staff. */
  hasDiscordManage: boolean
}

export interface GuildAccessInput {
  guildId: string
  discordId: string | null
  ownerDiscordId: string | null
  creatorIds: readonly string[]
  tier?: StaffTier | null
  staffFeatures?: readonly string[]
  hasDiscordManage?: boolean
}

export function buildGuildAccess(input: GuildAccessInput): GuildAccess {
  const creatorIds = new Set(input.creatorIds.map((id) => String(id)))
  const isCreator = Boolean(input.discordId && creatorIds.has(input.discordId))
  const isOwner = Boolean(
    input.discordId && input.ownerDiscordId && input.discordId === input.ownerDiscordId,
  )
  const hasDiscordManage = input.hasDiscordManage === true
  const tier = input.tier ?? null
  const granted = normalizeFeatureList(input.staffFeatures ?? [])
  // Owner and creator always hold every feature. The Discord Administrator /
  // Manage Server safety net also grants every feature to anyone who is NOT
  // appointed: once the owner or creator appoints a person, the ticked features are the
  // deliberate grant and they take precedence (the UI seeds the approved
  // per-tier defaults, but the owner may untick one). guild_members.is_staff
  // mirrors appointees too, so it MUST NOT be treated as Discord-manage on its
  // own - otherwise every appointment would silently get all features.
  const features =
    isOwner || isCreator
      ? [...FEATURES]
      : tier !== null
        ? granted
        : hasDiscordManage
          ? [...FEATURES]
          : granted
  return {
    guildId: input.guildId,
    discordId: input.discordId,
    isOwner,
    isCreator,
    tier,
    features,
    hasDiscordManage,
  }
}

/** Owner-level: may appoint, edit and remove server staff. Never a plain member. */
export function canManageStaff(access: GuildAccess | null | undefined): boolean {
  return Boolean(access && (access.isOwner || access.isCreator))
}

/** Feature check for pages, nav and controls. Owner/creator/manage = every feature. */
export function canUseFeature(
  access: GuildAccess | null | undefined,
  feature: Feature,
): boolean {
  if (!access) return false
  if (access.isOwner || access.isCreator) return true
  // The Discord safety net only applies to unappointed staff; an appointment's
  // feature ticks are the owner's explicit decision.
  if (access.tier === null && access.hasDiscordManage) return true
  return access.features.includes(feature)
}

export function canUseAnyFeature(
  access: GuildAccess | null | undefined,
  features: readonly Feature[],
): boolean {
  return features.some((feature) => canUseFeature(access, feature))
}

/** True when the viewer was appointed (so they may appear in a staff list). */
export function isAppointedStaff(access: GuildAccess | null | undefined): boolean {
  return Boolean(access && access.tier !== null)
}

/** Dashboard route segment (after /dashboard/<guildId>) to the feature it needs. */
export const SEGMENT_FEATURES: Record<string, Feature> = {
  '/war': 'war',
  '/absences': 'war',
  '/race': 'race',
  '/maze': 'maze',
  '/aliases': 'aliases',
  '/setup': 'server_setup',
}

/** Segments that only a team captain may open on top of the member pages. */
export const CAPTAIN_SEGMENTS = ['', '/war', '/absences', '/race', '/settings'] as const

/**
 * The shape the server returns from GET /api/guild/permissions. Validated here so
 * a malformed response can only hide a feature, never grant one.
 */
export function parseGuildAccess(value: unknown): GuildAccess | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const guildId = normalizeDiscordId(record.guildId)
  if (!guildId) return null
  return {
    guildId,
    discordId: normalizeDiscordId(record.discordId),
    isOwner: record.isOwner === true,
    isCreator: record.isCreator === true,
    tier: parseStaffTier(record.tier),
    features: normalizeFeatureList(record.features),
    hasDiscordManage: record.hasDiscordManage === true,
  }
}

export interface AppointmentInput {
  guildId: string
  aliasName: string
  tier: StaffTier
  features: Feature[]
}

export type ValidatedAppointment =
  | { ok: true; value: AppointmentInput }
  | { ok: false; error: string }

/**
 * Validate the appointment form on both sides. The server still resolves the
 * alias -> Discord id and re-checks ownership; this only rejects obvious bad
 * input with a message a person can act on.
 */
export function validateAppointmentInput(input: {
  guildId?: unknown
  aliasName?: unknown
  tier?: unknown
  features?: unknown
}): ValidatedAppointment {
  const guildId = normalizeDiscordId(input.guildId)
  if (!guildId) return { ok: false, error: 'Missing server id.' }
  const aliasName = typeof input.aliasName === 'string' ? input.aliasName.trim() : ''
  if (!aliasName) return { ok: false, error: 'Pick a member from the alias list.' }
  if (aliasName.length > 64) return { ok: false, error: 'That alias is too long.' }
  const tier = parseStaffTier(input.tier)
  if (!tier) return { ok: false, error: 'Pick a tier: Admin, Helper or Staff.' }
  const features = normalizeFeatureList(input.features)
  if (features.length === 0) return { ok: false, error: 'Tick at least one feature.' }
  return { ok: true, value: { guildId, aliasName, tier, features } }
}

/** Parse a list of guild_staff rows (already alias-enriched), dropping malformed rows. */
export function parseGuildStaffList(value: unknown): GuildStaffMember[] {
  if (!Array.isArray(value)) return []
  const members: GuildStaffMember[] = []
  for (const row of value) {
    const member = parseGuildStaffRow(row)
    if (member) members.push(member)
  }
  return members
}

function staffTierRank(tier: StaffTier): number {
  return STAFF_TIERS.indexOf(tier)
}

/**
 * The staff list a screen may render: the server owner and every platform
 * operator (creator) are never listed (design: "Never rendered in Server setup
 * or any staff list"), and rows sort by tier (Admin, Helper, Staff) then alias.
 */
export function visibleGuildStaff(
  members: readonly GuildStaffMember[],
  hiddenDiscordIds: readonly string[],
): GuildStaffMember[] {
  const hidden = new Set(hiddenDiscordIds.map((id) => String(id)))
  return members
    .filter((member) => !hidden.has(member.discordId))
    .sort(
      (a, b) =>
        staffTierRank(a.tier) - staffTierRank(b.tier) ||
        (a.aliasName ?? '').toLowerCase().localeCompare((b.aliasName ?? '').toLowerCase()),
    )
}
