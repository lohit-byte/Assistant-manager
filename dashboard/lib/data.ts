import type { SupabaseClient } from '@supabase/supabase-js'
import {
  DEFAULT_ATTACKS_REQUIRED,
  MAZE_WINDOWS,
  MAX_ATTACKS_REQUIRED,
  MIN_ATTACKS_REQUIRED,
  type MazeWindow,
} from './constants'
import { captainSlotError, isCaptainSlot, type CaptainSlot } from './setup'
import {
  parsePendingChange,
  type ApprovalKind,
  type PendingChange,
} from './approvals'
import {
  parseGuildAccess,
  parseGuildStaffRow,
  type Feature,
  type GuildAccess,
  type GuildStaffMember,
  type StaffTier,
} from './permissions'
import type {
  Alias,
  Guild,
  Id,
  MazeEvent,
  MazePingMention,
  MazeSchedule,
  Team,
  TeamCaptain,
  War,
  WarEntry,
  WarLog,
  WarSettings,
  Warning,
} from './types'
import type { RaceIgnore, RacePing, RacePingState, RaceSheet, RaceSheetNode, RaceState } from './types'

function throwIfError(error: { message: string; code?: string } | null, context: string): void {
  if (!error) return
  // Postgres refused the write (RLS): the server or role is not allowed to make
// this change. Free-tier war, alias and reminder reads are allowed; the dashboard is paid.
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    throw new Error(
      `${context}: this change isn't allowed for your server or role. Check Billing or ask a server admin.`,
    )
  }
  throw new Error(`${context}: ${error.message}`)
}

/**
 * Postgres 42703 = undefined_column. A dashboard deploy can run before a migration, so a
 * select/write that names a brand-new column retries without it and keeps working until the
 * SQL is applied (same pattern as the owner mirror in permissions-server.ts).
 */
function isMissingColumn(error: WriteError, column: string): boolean {
  if (!error || error.code !== '42703') return false
  return new RegExp(column, 'i').test(String(error.message ?? '') + ' ' + String(error.details ?? ''))
}

function cleanSnowflake(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const clean = String(value).trim()
  return clean || null
}

/* ------------------------------------------------------------------ guild */

export async function getGuild(supabase: SupabaseClient, guildId: string): Promise<Guild | null> {
  const { data, error } = await supabase
    .from('guilds')
    .select('*')
    .eq('guild_id', guildId)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load server')
  return (data as Guild | null) ?? null
}

/** Several guild rows in one request (RLS still limits this to the caller's servers). */
export async function getGuildsByIds(
  supabase: SupabaseClient,
  guildIds: string[],
): Promise<Map<string, Guild>> {
  const found = new Map<string, Guild>()
  const ids = Array.from(new Set(guildIds.filter((id) => /^\d+$/.test(id))))
  const CHUNK = 100
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK))

  // One failed chunk must only degrade its own cards, like the old per-guild reads did,
  // not blank out every server in the picker.
  const results = await Promise.allSettled(
    // `guild_id::text` keeps 18-digit snowflakes exact; the raw int8 arrives as a JSON
    // number and loses its last digits, which would break the card/row lookup.
    chunks.map((chunk) =>
      supabase.from('guilds').select('*,guild_id_text:guild_id::text').in('guild_id', chunk),
    ),
  )
  for (const result of results) {
    if (result.status !== 'fulfilled') continue
    const { data, error } = result.value
    if (error) continue
    for (const row of (data as (Guild & { guild_id_text?: string | null })[] | null) ?? []) {
      found.set(String(row.guild_id_text ?? row.guild_id), row)
    }
  }
  return found
}

/* ------------------------------------------------------------- war config */

export async function getWarSettings(
  supabase: SupabaseClient,
  guildId: string,
): Promise<WarSettings> {
  const { data, error } = await supabase
    .from('war_settings')
    .select('*')
    .eq('guild_id', guildId)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load war settings')

  const row = data as Partial<WarSettings> | null
  return {
    guild_id: guildId,
    attacks_required: row?.attacks_required ?? DEFAULT_ATTACKS_REQUIRED,
    exempt_absent: row?.exempt_absent ?? true,
  }
}

/**
 * True when `attacks_required` is a whole number in the allowed 1..6 range. ML wars allow at
 * most 6 attacks per player, so a higher value would promise attacks nobody can make.
 */
export function isValidAttacksRequired(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_ATTACKS_REQUIRED &&
    value <= MAX_ATTACKS_REQUIRED
  )
}

/** Keep the settings slider/state inside 1..6; a broken value falls back to the default. */
export function clampAttacksRequired(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ATTACKS_REQUIRED
  return Math.min(MAX_ATTACKS_REQUIRED, Math.max(MIN_ATTACKS_REQUIRED, Math.trunc(value)))
}

export async function saveWarSettings(
  supabase: SupabaseClient,
  guildId: string,
  values: Pick<WarSettings, 'attacks_required' | 'exempt_absent'>,
): Promise<void> {
  if (!isValidAttacksRequired(values.attacks_required)) {
    throw new Error('Required attacks must be between 1 and 6.')
  }
  const { error } = await supabase.from('war_settings').upsert(
    {
      guild_id: guildId,
      attacks_required: values.attacks_required,
      exempt_absent: values.exempt_absent,
    },
    { onConflict: 'guild_id' },
  )
  throwIfError(error, 'Could not save war settings')
}

/* -------------------------------------------------------------------- war */

export async function getWar(supabase: SupabaseClient, channelId: string): Promise<War | null> {
  const { data, error } = await supabase
    .from('wars')
    .select('*')
    .eq('channel_id', channelId)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load the war')
  return (data as War | null) ?? null
}

/** Every war row of the server: active and inactive, since between-wars absences live there. */
export async function listWarRows(supabase: SupabaseClient, guildId: string): Promise<War[]> {
  const { data, error } = await supabase.from('wars').select('*').eq('guild_id', guildId)

  throwIfError(error, 'Could not load wars')
  return (data as War[] | null) ?? []
}

export async function updateWar(
  supabase: SupabaseClient,
  channelId: string,
  patch: Partial<Omit<War, 'channel_id'>>,
): Promise<void> {
  const { error } = await supabase.from('wars').update(patch).eq('channel_id', channelId)
  throwIfError(error, 'Could not update the war')
}

export async function resetWarLists(supabase: SupabaseClient, channelId: string): Promise<void> {
  await updateWar(supabase, channelId, {
    missing_list: [],
    absent_list: [],
    attack_counts: {},
  })
}

export async function endWar(supabase: SupabaseClient, channelId: string): Promise<void> {
  await updateWar(supabase, channelId, {
    is_active: false,
    phase: 'ended',
    status_message_id: null,
  })
}

/* ------------------------------------------------------------------- maze */

/** The live maze, or the next one on the shared calendar. */
export async function getActiveMazeEvent(
  supabase: SupabaseClient,
): Promise<MazeEvent | null> {
  const cutoff = new Date(Date.now() - 6 * 3600_000).toISOString()
  const { data, error } = await supabase
    .from('maze_events')
    .select('*')
    .gte('event_end', cutoff)
    .neq('status', 'cancelled')
    .order('event_start', { ascending: true })
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load the maze event')
  return (data as MazeEvent | null) ?? null
}

/** Upcoming maze events, soonest first (the platform calendar). */
export async function listMazeEvents(
  supabase: SupabaseClient,
  limit = 12,
): Promise<MazeEvent[]> {
  const cutoff = new Date(Date.now() - 6 * 3600_000).toISOString()
  const { data, error } = await supabase
    .from('maze_events')
    .select('*')
    .gte('event_end', cutoff)
    .neq('status', 'cancelled')
    .order('event_start', { ascending: true })
    .limit(limit)

  throwIfError(error, 'Could not load the maze calendar')
  return (data as MazeEvent[] | null) ?? []
}

/**
 * Add a predicted maze to the shared calendar (platform owner only in the UI).
 * Select-then-write instead of an upsert on event_start: the live database does not
 * guarantee a unique index there, and a confirmed event must not be demoted to
 * "scheduled" by re-adding the same date.
 */
export async function addMazeEvent(
  supabase: SupabaseClient,
  values: { event_start: string; event_end: string },
): Promise<void> {
  const payload = {
    event_start: values.event_start,
    event_end: values.event_end,
    maze_type: '7d',
    status: 'scheduled',
    source: 'calendar',
  }
  const { data: existing, error: readError } = await supabase
    .from('maze_events')
    .select('id,status')
    .eq('event_start', values.event_start)
    .limit(1)
    .maybeSingle()
  throwIfError(readError, 'Could not check the maze calendar')

  if (existing?.status === 'confirmed') return // already the real event, nothing to add
  if (existing) {
    const { error } = await supabase.from('maze_events').update(payload).eq('id', existing.id)
    throwIfError(error, 'Could not add the maze event')
    return
  }
  const { error } = await supabase.from('maze_events').insert(payload)
  throwIfError(error, 'Could not add the maze event')
}

export async function cancelMazeEvent(supabase: SupabaseClient, id: Id): Promise<void> {
  const { error } = await supabase
    .from('maze_events')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', id)
  throwIfError(error, 'Could not remove the maze event')
}

/**
 * Confirm (or correct) the shared maze from the in-game countdown. Platform
 * operators do this from the dashboard; the bot re-arms every server afterwards.
 */
export async function confirmMazeEvent(
  supabase: SupabaseClient,
  guildId: string,
  discordId: string | null,
  values: { event_start: string; event_end: string; existing: MazeEvent | null },
): Promise<void> {
  const payload = {
    event_start: values.event_start,
    event_end: values.event_end,
    status: 'confirmed',
    source: 'report',
    confirmed_by_guild: guildId,
    confirmed_by_user: discordId,
    updated_at: new Date().toISOString(),
  }
  if (values.existing) {
    const { error } = await supabase
      .from('maze_events')
      .update(payload)
      .eq('id', values.existing.id)
    throwIfError(error, 'Could not confirm the maze')
    return
  }
  const { error } = await supabase.from('maze_events').insert({ ...payload, maze_type: '7d' })
  throwIfError(error, 'Could not confirm the maze')
}

/**
 * The editable discount ladder. `windows` is null when the built-in table
 * (`MAZE_WINDOWS`, mirrored in bot/maze_timing.py) is in use.
 */
export interface MazeSettings {
  windows: MazeWindow[] | null
  updated_by: Id | null
  updated_at: string | null
}

function readWindows(raw: unknown): MazeWindow[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const windows: MazeWindow[] = []
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 3) return null
    const [start, end, percent] = item
    if (typeof start !== 'number' || typeof end !== 'number' || typeof percent !== 'string') {
      return null
    }
    windows.push({ start, end, percent })
  }
  return windows
}

export async function getMazeSettings(supabase: SupabaseClient): Promise<MazeSettings> {
  const { data, error } = await supabase
    .from('maze_settings')
    .select('windows,updated_by,updated_at')
    .eq('id', 1)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load the maze settings')
  return {
    windows: readWindows(data?.windows),
    updated_by: (data?.updated_by as Id | null) ?? null,
    updated_at: (data?.updated_at as string | null) ?? null,
  }
}

/** Save an edited ladder (`null` restores the built-in table). */
export async function saveMazeWindows(
  supabase: SupabaseClient,
  windows: MazeWindow[] | null,
  discordId: string | null,
): Promise<void> {
  const { error } = await supabase.from('maze_settings').upsert(
    {
      id: 1,
      windows: windows ? windows.map((window) => [window.start, window.end, window.percent]) : null,
      updated_by: discordId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  )
  throwIfError(error, 'Could not save the maze schedule')
}

/** Queue a "ping now" request; the bot drains it within ~20 seconds. */
export async function requestMazePing(
  supabase: SupabaseClient,
  guildId: string,
  percent: string,
  discordId: string | null,
): Promise<void> {
  const { error } = await supabase.from('maze_pings').insert({
    guild_id: guildId,
    percent,
    requested_by: discordId,
  })
  throwIfError(error, 'Could not queue the maze ping')
}

/** The per-server alert subscription (channel, mention mode, on/off). */
export async function getMazeSchedule(
  supabase: SupabaseClient,
  guildId: string,
): Promise<MazeSchedule | null> {
  const { data, error } = await supabase
    .from('maze_schedules')
    .select('*')
    .eq('guild_id', guildId)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load the maze alerts')
  return (data as MazeSchedule | null) ?? null
}

export async function saveMazeSchedule(
  supabase: SupabaseClient,
  guildId: string,
  values: {
    /** Never null: maze_schedules.channel_id is NOT NULL in the live database. */
    channel_id: string
    ping_enabled_global: boolean
    ping_mention: MazePingMention
    ping_role_id: string | null
  },
): Promise<void> {
  const { error } = await supabase.from('maze_schedules').upsert(
    {
      guild_id: guildId,
      channel_id: values.channel_id,
      ping_enabled_global: values.ping_enabled_global,
      ping_mention: values.ping_mention,
      // The role is only meaningful while the mention mode is 'role'; clear it otherwise.
      ping_role_id: values.ping_mention === 'role' ? values.ping_role_id : null,
    },
    { onConflict: 'guild_id' },
  )
  throwIfError(error, 'Could not save the maze alerts')
}

export async function deleteMazeSchedule(
  supabase: SupabaseClient,
  guildId: string,
): Promise<void> {
  const { error } = await supabase.from('maze_schedules').delete().eq('guild_id', guildId)
  throwIfError(error, 'Could not turn maze alerts off')
}

/* ---------------------------------------------------------------- aliases */

/**
 * True when this Discord user has an alias row for the guild. Staff create those rows
 * with `!alias add`, so the dashboard uses this as the membership proof that lets a
 * regular member view an active server read-only.
 */
export async function isAliasMember(
  supabase: SupabaseClient,
  guildId: string,
  discordId: string,
): Promise<boolean> {
  const cleanId = discordId.replace(/\D/g, '')
  if (!cleanId) return false

  const { data, error } = await supabase
    .from('aliases')
    .select('id')
    .eq('guild_id', guildId)
    .eq('discord_id', cleanId)
    .limit(1)
    .maybeSingle()

  // A failed lookup means "no membership" rather than a broken dashboard.
  if (error) return false
  return Boolean(data)
}

export async function listAliases(supabase: SupabaseClient, guildId: string): Promise<Alias[]> {
  const { data, error } = await supabase
    .from('aliases')
    .select('*')
    .eq('guild_id', guildId)
    .order('alias_name', { ascending: true })

  throwIfError(error, 'Could not load aliases')
  return (data as Alias[] | null) ?? []
}

export async function addAlias(
  supabase: SupabaseClient,
  guildId: string,
  discordId: string,
  aliasName: string,
): Promise<void> {
  const cleanId = discordId.replace(/\D/g, '')
  const cleanAlias = aliasName.trim().toLowerCase()

  await supabase
    .from('users')
    .upsert({ discord_id: cleanId }, { onConflict: 'discord_id', ignoreDuplicates: true })

  const { error } = await supabase.from('aliases').upsert(
    {
      guild_id: guildId,
      discord_id: cleanId,
      alias_name: cleanAlias,
      managed_by: 'staff',
    },
    { onConflict: 'guild_id,alias_name' },
  )
  throwIfError(error, 'Could not add alias')
}

/**
 * Delete an alias and strip it from the guild's live war rows.
 *
 * The bot's active war caches identities in `wars.missing_list` / `absent_list` /
 * `missing_excluded`; deleting only the alias row would leave a ghost the bot keeps
 * pinging and later forwards to the persistent warning list at war end. The bot also
 * reconciles against the alias table on its own, but doing the cleanup here keeps the
 * dashboard and the bot consistent immediately.
 */
export async function deleteAlias(
  supabase: SupabaseClient,
  guildId: string,
  alias: Alias,
): Promise<void> {
  const name = alias.alias_name.trim().toLowerCase()
  const discordId =
    alias.discord_id === null || alias.discord_id === undefined
      ? null
      : String(alias.discord_id).trim()

  const { error } = await supabase.from('aliases').delete().eq('id', alias.id)
  throwIfError(error, 'Could not delete alias')

  // A user can hold several aliases (a rename adds one beside the old name). Only
  // drop the player's id-bearing war entries when this was their last alias; the
  // bot relabels entries for a player who is still on the team.
  let playerStillAliased = false
  if (discordId) {
    const { data: remaining, error: remainingError } = await supabase
      .from('aliases')
      .select('id')
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .limit(1)
    if (remainingError) {
      throw new Error(
        `Alias deleted, but the live war lists could not be checked: ${remainingError.message}`,
      )
    }
    playerStillAliased = Boolean(remaining && remaining.length > 0)
  }

  const { data, error: warsError } = await supabase
    .from('wars')
    .select('channel_id,missing_list,absent_list,missing_excluded')
    .eq('guild_id', guildId)
  if (warsError) {
    throw new Error(
      `Alias deleted, but the live war lists could not be cleaned: ${warsError.message}`,
    )
  }

  const withoutAlias = (raw: unknown): unknown[] | null => {
    if (!Array.isArray(raw)) return null
    return raw.filter((entry: unknown) => {
      if (typeof entry === 'string') return entry.trim().toLowerCase() !== name
      if (!entry || typeof entry !== 'object') return true
      const item = entry as { name?: unknown; id?: unknown }
      const entryName = typeof item.name === 'string' ? item.name.trim().toLowerCase() : ''
      const entryId =
        item.id === null || item.id === undefined ? '' : String(item.id).trim()
      // The deleted label is gone from every list it appears on.
      if (entryName === name) return false
      // An id-bearing entry belongs to that player even when its label is stale
      // (an older alias or a combined label); keep it while they still hold
      // another alias so the bot can relabel it.
      if (entryId && discordId) return entryId !== discordId || playerStillAliased
      return true
    })
  }

  for (const war of (data ?? []) as Array<{
    channel_id: number
    missing_list: unknown
    absent_list: unknown
    missing_excluded: unknown
  }>) {
    const missing = withoutAlias(war.missing_list)
    const absent = withoutAlias(war.absent_list)
    const excluded = withoutAlias(war.missing_excluded)
    if (missing === null && absent === null && excluded === null) continue
    const update: Record<string, unknown[]> = {}
    if (missing !== null) update.missing_list = missing
    if (absent !== null) update.absent_list = absent
    if (excluded !== null) update.missing_excluded = excluded
    const { error: updateError } = await supabase
      .from('wars')
      .update(update)
      .eq('channel_id', war.channel_id)
    throwIfError(updateError, 'Alias deleted, but a war could not be cleaned')
  }
}

/**
 * Rename an alias in place and migrate the guild's live war data, so a rename during an active
 * war does not lose the player's attack counts or create a ghost missing entry.
 * Throws a user-facing message when the new name is taken.
 */
export async function renameAlias(
  supabase: SupabaseClient,
  guildId: string,
  alias: Alias,
  newName: string,
): Promise<void> {
  const oldName = alias.alias_name.trim().toLowerCase()
  const cleanName = newName.trim().toLowerCase()
  if (!cleanName) throw new Error('Enter a new alias name.')
  // Renaming to the current name is the same user mistake as renaming onto another alias.
  if (cleanName === oldName) throw new Error(`“${cleanName}” already exists.`)

  // Aliases are stored lower-case; compare in JS so mixed-case rows are caught too.
  const aliases = await listAliases(supabase, guildId)
  const duplicate = aliases.find(
    (item) => item.id !== alias.id && item.alias_name.trim().toLowerCase() === cleanName,
  )
  if (duplicate) throw new Error(`“${cleanName}” already exists.`)

  const { error } = await supabase
    .from('aliases')
    .update({ alias_name: cleanName, managed_by: 'staff' })
    .eq('id', alias.id)
  throwIfError(error, 'Could not rename the alias')

  const { data, error: warsError } = await supabase
    .from('wars')
    .select('channel_id,attack_counts,missing_list,absent_list,missing_excluded')
    .eq('guild_id', guildId)
  if (warsError) {
    throw new Error(
      `Alias renamed, but the live war data could not be migrated: ${warsError.message}`,
    )
  }

  /**
   * Mirrors the bot's `_rename_entries`: rewrites `{ "name": ... }` entries and also the
   * legacy plain-string entries old war rows may still hold.
   */
  const renameEntries = (raw: unknown): { entries: unknown[] | null; changed: boolean } => {
    if (raw === null || raw === undefined) return { entries: null, changed: false }
    if (!Array.isArray(raw)) return { entries: null, changed: false }
    let changed = false
    const next = raw.map((entry: unknown) => {
      if (typeof entry === 'string') {
        if (entry.trim().toLowerCase() === oldName) {
          changed = true
          return cleanName
        }
        return entry
      }
      if (entry && typeof entry === 'object') {
        const name = (entry as { name?: unknown }).name
        if (typeof name === 'string' && name.trim().toLowerCase() === oldName) {
          changed = true
          return { ...(entry as Record<string, unknown>), name: cleanName }
        }
      }
      return entry
    })
    return { entries: next, changed }
  }

  for (const war of (data ?? []) as Pick<
    War,
    'channel_id' | 'attack_counts' | 'missing_list' | 'absent_list' | 'missing_excluded'
  >[]) {
    const counts: Record<string, number> = {}
    let changed = false
    for (const [name, value] of Object.entries(war.attack_counts ?? {})) {
      if (name.trim().toLowerCase() === oldName) {
        counts[cleanName] = value
        changed = true
      } else {
        counts[name] = value
      }
    }
    const missing = renameEntries(war.missing_list)
    const absent = renameEntries(war.absent_list)
    // A staff removal follows the rename too, or the bot's auto-sync re-adds the player.
    const excluded = renameEntries(war.missing_excluded)
    if (!changed && !missing.changed && !absent.changed && !excluded.changed) continue

    const { error: updateError } = await supabase
      .from('wars')
      .update({
        attack_counts: counts,
        missing_list: missing.entries ?? [],
        absent_list: absent.entries ?? [],
        missing_excluded: excluded.entries ?? [],
      })
      .eq('channel_id', war.channel_id)
    throwIfError(updateError, 'Alias renamed, but a war could not be updated')
  }
}

/* -------------------------------------------------------------------- teams */

export interface TeamValues {
  name: string
  war_channel_id: string | null
  team_role_id: string | null
  race_channel_id?: string | null
  race_role_id?: string | null
}

type WriteError = { message: string; code?: string; details?: string | null } | null

/** Friendly message for Postgres unique-violation (23505) writes on teams. */
function throwTeamWriteError(error: WriteError, context: string): void {
  if (!error) return
  if (error.code === '23505') {
    const text = `${error.message ?? ''} ${error.details ?? ''}`
    if (/race_channel/i.test(text)) {
      throw new Error('That race channel is already linked to another team.')
    }
    if (/war_channel/i.test(text)) {
      throw new Error('That war channel is already linked to another team.')
    }
    if (/name/i.test(text)) {
      throw new Error('A team with that name already exists.')
    }
    throw new Error('That team already exists.')
  }
  throw new Error(`${context}: ${error.message}`)
}

/** Friendly message for Postgres unique-violation (23505) writes on team captains. */
function throwCaptainWriteError(error: WriteError, context: string): void {
  if (!error) return
  if (error.code === '23505') {
    // The slot partial unique indexes (one Lead, one Helper per team) name themselves in
    // the constraint message, so the editor explains the real conflict.
    const text = `${error.message ?? ''} ${error.details ?? ''}`
    if (/one_lead_per_team|team_captains.*lead/i.test(text)) {
      throw new Error('This team already has a Lead. Move the current Lead to another slot first.')
    }
    if (/one_helper_per_team|team_captains.*helper/i.test(text)) {
      throw new Error('This team already has a Helper. Move the current Helper to another slot first.')
    }
    throw new Error('That user is already a captain of this team.')
  }
  throw new Error(`${context}: ${error.message}`)
}

/**
 * The bot still reads `wars.team_role_id` for announcements, so every team-role edit is
 * mirrored onto the team's war row when that row exists. A no-op when no war row exists.
 */
async function mirrorTeamRoleToWar(
  supabase: SupabaseClient,
  warChannelId: string | null,
  teamRoleId: string | null,
): Promise<void> {
  if (!warChannelId) return
  const { error } = await supabase
    .from('wars')
    .update({ team_role_id: teamRoleId })
    .eq('channel_id', warChannelId)
  if (error) {
    throw new Error(`Team saved, but the war role could not be synced: ${error.message}`)
  }
}

export async function listTeams(supabase: SupabaseClient, guildId: string): Promise<Team[]> {
  const { data, error } = await supabase
    .from('teams')
    .select('*')
    .eq('guild_id', guildId)
    .order('created_at', { ascending: true })

  throwIfError(error, 'Could not load teams')
  return (data as Team[] | null) ?? []
}

export async function createTeam(
  supabase: SupabaseClient,
  guildId: string,
  values: TeamValues,
): Promise<void> {
  const name = values.name.trim()
  if (!name) throw new Error('Enter a team name.')

  const warChannelId = cleanSnowflake(values.war_channel_id)
  const teamRoleId = cleanSnowflake(values.team_role_id)
  const raceChannelId = cleanSnowflake(values.race_channel_id ?? null)
  const raceRoleId = cleanSnowflake(values.race_role_id ?? null)

  const { error } = await supabase.from('teams').insert({
    guild_id: guildId,
    name,
    war_channel_id: warChannelId,
    team_role_id: teamRoleId,
    race_channel_id: raceChannelId,
    race_role_id: raceRoleId,
  })
  throwTeamWriteError(error, 'Could not create the team')

  // A role picked while creating the team must reach the bot too. Leaving it empty keeps any
  // existing `wars.team_role_id` (the bot's own role still wins until the team sets one).
  if (teamRoleId) await mirrorTeamRoleToWar(supabase, warChannelId, teamRoleId)
}

/**
 * Save a team and keep the bot's announcement role in sync: the bot still reads
 * `wars.team_role_id`, so mirror `teams.team_role_id` onto the team's war row when it exists.
 */
export async function saveTeam(
  supabase: SupabaseClient,
  team: Team,
  values: TeamValues,
): Promise<void> {
  const name = values.name.trim()
  if (!name) throw new Error('Enter a team name.')

  const warChannelId = cleanSnowflake(values.war_channel_id)
  const teamRoleId = cleanSnowflake(values.team_role_id)
  const raceChannelId = cleanSnowflake(values.race_channel_id ?? null)
  const raceRoleId = cleanSnowflake(values.race_role_id ?? null)

  const { error } = await supabase
    .from('teams')
    .update({
      name,
      war_channel_id: warChannelId,
      team_role_id: teamRoleId,
      race_channel_id: raceChannelId,
      race_role_id: raceRoleId,
    })
    .eq('id', team.id)
  throwTeamWriteError(error, 'Could not save the team')

  await mirrorTeamRoleToWar(supabase, warChannelId, teamRoleId)
}

/**
 * The War page's "Save Team Role" control. It writes the war row the bot reads and mirrors the
 * value onto the owning team row, so `teams.team_role_id` stays the single source of truth.
 */
export async function saveWarTeamRole(
  supabase: SupabaseClient,
  channelId: string,
  teamId: number | null,
  teamRoleId: string | null,
): Promise<void> {
  const cleanRole = cleanSnowflake(teamRoleId)
  const { error } = await supabase
    .from('wars')
    .update({ team_role_id: cleanRole })
    .eq('channel_id', channelId)
  throwIfError(error, 'Could not save the team role')

  if (teamId !== null) {
    const { error: teamError } = await supabase
      .from('teams')
      .update({ team_role_id: cleanRole })
      .eq('id', teamId)
    if (teamError) {
      throw new Error(`Team role saved to the war, but the team could not be updated: ${teamError.message}`)
    }
  }
}

export async function deleteTeam(supabase: SupabaseClient, teamId: number): Promise<void> {
  const { error } = await supabase.from('teams').delete().eq('id', teamId)
  throwIfError(error, 'Could not delete the team')
}

export interface TeamPlayer {
  team_id: number
  discord_id: Id
}

/**
 * One team's roster (`team_players`). A missing table (a deploy before the migration) or a
 * failed read means "no roster recorded": callers fall back to every alias instead of the War
 * page breaking.
 */
export async function listTeamPlayers(
  supabase: SupabaseClient,
  teamIds: number[],
): Promise<TeamPlayer[]> {
  if (teamIds.length === 0) return []
  const { data, error } = await supabase
    .from('team_players')
    .select('*')
    .in('team_id', teamIds)

  if (error) return []
  return (data as TeamPlayer[] | null) ?? []
}

export async function listTeamCaptains(
  supabase: SupabaseClient,
  teamIds: number[],
): Promise<TeamCaptain[]> {
  if (teamIds.length === 0) return []
  // Phase 3 added the `slot` column. A deploy before the migration still has to render the
  // team editor, so a 42703 retries without it and maps every row to a null slot (Co-lead).
  const baseColumns = '*,discord_id_text:discord_id::text'
  let result = await supabase
    .from('team_captains')
    .select(baseColumns + ',slot')
    .in('team_id', teamIds)
  if (isMissingColumn(result.error, 'slot')) {
    result = await supabase
      .from('team_captains')
      .select(baseColumns)
      .in('team_id', teamIds)
  }

  throwIfError(result.error, 'Could not load team captains')
  // Compare against the exact snowflake, never a JSON-number copy of it.
  return ((result.data ?? []) as unknown as (TeamCaptain & { discord_id_text?: string | null })[]).map(
    (captain) => ({
      ...captain,
      discord_id: captain.discord_id_text ?? captain.discord_id,
      slot: isCaptainSlot(captain.slot) ? captain.slot : null,
    }),
  )
}

/**
 * Add a captain in a slot (default Co-lead). The slot is validated against the five-slot
 * rules first; a re-add of someone already in that slot is a no-op. Before the Phase 3
 * migration the `slot` column does not exist: the insert retries without it, leaving the
 * database default (Co-lead) in place.
 */
export async function addTeamCaptain(
  supabase: SupabaseClient,
  guildId: string,
  teamId: number,
  discordId: string,
  slot: CaptainSlot = 'co_lead',
): Promise<void> {
  const cleanId = discordId.replace(/\D/g, '')
  if (cleanId.length < 17) throw new Error('Enter a valid Discord user ID (17–20 digits).')

  // A team's captains are its staff; the game allows 1 Lead + 3 Co-leads + 1 Helper, so five.
  const existingSlot = await supabase
    .from('team_captains')
    .select('discord_id,slot')
    .eq('team_id', teamId)
  let rows = (existingSlot.data ?? []) as { discord_id: string | number; slot?: string | null }[]
  if (isMissingColumn(existingSlot.error, 'slot')) {
    const existingPlain = await supabase
      .from('team_captains')
      .select('discord_id')
      .eq('team_id', teamId)
    throwIfError(existingPlain.error, 'Could not check the team captains')
    rows = (existingPlain.data ?? []) as { discord_id: string | number; slot?: string | null }[]
  } else {
    throwIfError(existingSlot.error, 'Could not check the team captains')
  }
  const limitError = captainSlotError(rows, slot, cleanId)
  if (limitError) throw new Error(limitError)

  // `team_captains.discord_id` references `users`, exactly like an alias row does.
  await supabase
    .from('users')
    .upsert({ discord_id: cleanId }, { onConflict: 'discord_id', ignoreDuplicates: true })

  let write = await supabase
    .from('team_captains')
    .upsert(
      { team_id: teamId, discord_id: cleanId, slot },
      { onConflict: 'team_id,discord_id', ignoreDuplicates: true },
    )
  if (isMissingColumn(write.error, 'slot')) {
    write = await supabase
      .from('team_captains')
      .upsert(
        { team_id: teamId, discord_id: cleanId },
        { onConflict: 'team_id,discord_id', ignoreDuplicates: true },
      )
  }
  throwCaptainWriteError(write.error, 'Could not add the captain')
}

/**
 * Move a captain to another slot without removing them. The database enforces one Lead and
 * one Helper per team; the three Co-leads are app-enforced, so callers validate with
 * `captainSlotError` first. Before the Phase 3 migration there is no `slot` column to write,
 * so the failure names the migration instead of showing a raw Postgres error.
 */
export async function updateTeamCaptainSlot(
  supabase: SupabaseClient,
  guildId: string,
  teamId: number,
  discordId: string,
  slot: CaptainSlot,
): Promise<void> {
  // The guild id is part of the public write signatures; the row is keyed by team + user.
  void guildId
  const cleanId = String(discordId).replace(/\D/g, '')
  if (cleanId.length < 17) throw new Error('Enter a valid Discord user ID (17–20 digits).')
  if (!isCaptainSlot(slot)) throw new Error('Pick a captain slot: Lead, Co-lead or Helper.')

  const { error } = await supabase
    .from('team_captains')
    .update({ slot })
    .eq('team_id', teamId)
    .eq('discord_id', cleanId)
  if (isMissingColumn(error, 'slot')) {
    throw new Error(
      'Captain slots are not available on this server yet: apply the team-captain-slots migration, then try again.',
    )
  }
  throwCaptainWriteError(error, 'Could not change the captain slot')
}

export async function removeTeamCaptain(
  supabase: SupabaseClient,
  teamId: number,
  discordId: string,
): Promise<void> {
  const { error } = await supabase
    .from('team_captains')
    .delete()
    .eq('team_id', teamId)
    .eq('discord_id', String(discordId).replace(/\D/g, ''))
  throwIfError(error, 'Could not remove the captain')
}

/**
 * Every team this Discord user captains, across servers. A `team_captains` row is an access
 * grant on any plan, so the server picker uses this to list captain servers. Lookup failures
 * (table missing before the migration, network) mean "no captain teams", never a broken page.
 */
export async function listCaptainTeams(
  supabase: SupabaseClient,
  discordId: string,
): Promise<Team[]> {
  const cleanId = discordId.replace(/\D/g, '')
  if (!cleanId) return []

  const { data, error } = await supabase
    .from('team_captains')
    .select('team_id')
    .eq('discord_id', cleanId)
  if (error) return []

  const teamIds = Array.from(
    new Set(
      (data ?? [])
        .map((row) => Number((row as { team_id: number }).team_id))
        .filter((id) => Number.isFinite(id)),
    ),
  )
  if (teamIds.length === 0) return []

  const { data: teams, error: teamsError } = await supabase
    .from('teams')
    .select('*,guild_id_text:guild_id::text')
    .in('id', teamIds)
  if (teamsError) return []
  // Snowflakes as text: an int8 read as a JSON number loses precision, so a captain
  // server would not match the exact Discord id the picker compares against.
  return ((teams ?? []) as (Team & { guild_id_text?: string | null })[]).map((team) => ({
    ...team,
    guild_id: team.guild_id_text ?? team.guild_id,
  }))
}

/* -------------------------------------------------------------- activity logs */

export async function listWarLogs(
  supabase: SupabaseClient,
  channelId: string,
  sinceIso: string | null,
  limit = 25,
): Promise<WarLog[]> {
  let query = supabase
    .from('war_logs')
    .select('*')
    .eq('channel_id', channelId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (sinceIso) query = query.gte('created_at', sinceIso)

  const { data, error } = await query
  throwIfError(error, 'Could not load the attack log')
  return (data as WarLog[] | null) ?? []
}

/* ------------------------------------------------------------- teams overview */

export interface TeamSnapshot {
  team: Team
  captains: TeamCaptain[]
  war: War | null
  /**
   * Newest `war_logs` row only, used for the "last attack" label. Raw log rows stay on the
   * staff/captain War page; the Overview never ships the whole log to members.
   */
  lastWarLog: WarLog | null
}

export interface TeamsOverview {
  teams: TeamSnapshot[]
  /** War channels the bot knows about that no team owns yet (Setup can import them). */
  detectedWarChannels: string[]
  warSettings: WarSettings
  aliases: Alias[]
}

/**
 * Everything the one-stop Overview needs: the guild's teams with their war rows, captains
 * and attack logs, plus channels the bot already tracks that are not in a team yet.
 * Team queries tolerate a missing `teams` table so a pre-migration deploy still renders.
 */
export async function getTeamsOverview(
  supabase: SupabaseClient,
  guildId: string,
): Promise<TeamsOverview> {
  const [settingsResult, aliasesResult, warsResult, teamsResult] =
    await Promise.allSettled([
      getWarSettings(supabase, guildId),
      listAliases(supabase, guildId),
      supabase.from('wars').select('*').eq('guild_id', guildId),
      listTeams(supabase, guildId),
    ])

  const warSettings: WarSettings =
    settingsResult.status === 'fulfilled'
      ? settingsResult.value
      : { guild_id: guildId, attacks_required: DEFAULT_ATTACKS_REQUIRED, exempt_absent: true }
  const aliases = aliasesResult.status === 'fulfilled' ? aliasesResult.value : []
  const wars =
    warsResult.status === 'fulfilled' && !warsResult.value.error
      ? ((warsResult.value.data as War[] | null) ?? [])
      : []
  const teams = teamsResult.status === 'fulfilled' ? teamsResult.value : []

  const warByChannel = new Map(wars.map((war) => [String(war.channel_id), war]))

  const captains =
    teams.length > 0
      ? await listTeamCaptains(supabase, teams.map((team) => team.id)).catch(() => [])
      : []

  const snapshots = await Promise.all(
    teams.map(async (team): Promise<TeamSnapshot> => {
      const warChannel = team.war_channel_id !== null ? String(team.war_channel_id) : null
      const war = warChannel ? warByChannel.get(warChannel) ?? null : null

      const lastWarLog = warChannel
        ? await listWarLogs(supabase, warChannel, war?.war_start ?? null, 1)
            .then((rows) => rows[0] ?? null)
            .catch(() => null)
        : null

      return {
        team,
        war,
        lastWarLog,
        captains: captains.filter((captain) => Number(captain.team_id) === Number(team.id)),
      }
    }),
  )

  const teamWarChannels = new Set(
    teams
      .filter((team) => team.war_channel_id !== null)
      .map((team) => String(team.war_channel_id)),
  )
  const detectedWarChannels = wars
    .map((war) => String(war.channel_id))
    .filter((channelId) => !teamWarChannels.has(channelId))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))

  return {
    teams: snapshots,
    detectedWarChannels,
    warSettings,
    aliases,
  }
}

/* --------------------------------------------------------------- warnings */

/** Normalise a war list entry (`{ name, id }`); legacy rows may still hold a plain string. */
export function normaliseWarEntries(entries: unknown): WarEntry[] {
  if (!Array.isArray(entries)) return []
  const normalised: WarEntry[] = []
  for (const raw of entries) {
    if (typeof raw === 'string') {
      const name = raw.trim()
      if (name) normalised.push({ name })
      continue
    }
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as { name?: unknown; id?: unknown }
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    const id =
      entry.id === null || entry.id === undefined || String(entry.id).trim() === ''
        ? undefined
        : (entry.id as Id)
    if (!name && id === undefined) continue
    normalised.push(id === undefined ? { name } : { name, id })
  }
  return normalised
}

/** `id:<discord id>` or `name:<lowercase name>`, mirroring the bot's `_entry_identity`. */
export function warEntryIdentity(entry: unknown): string {
  const [normalised] = normaliseWarEntries([entry])
  if (!normalised) return ''
  if (normalised.id !== undefined) return `id:${String(normalised.id).trim()}`
  return `name:${normalised.name.trim().toLowerCase()}`
}

/**
 * Next `wars.missing_excluded` after a dashboard missing-list edit. A removal is appended so the
 * bot's auto-sync does not add the player straight back; adding a player clears their exclusion.
 * Identity is the Discord id when present, else the lowercase name — the same rule the bot uses.
 */
export function nextMissingExcluded(
  current: unknown,
  change: { removed?: unknown; added?: unknown },
): WarEntry[] {
  const added = normaliseWarEntries(change.added)
  const addedIds = new Set(
    added.filter((entry) => entry.id !== undefined).map((entry) => String(entry.id).trim()),
  )
  const addedNames = new Set(
    added.map((entry) => entry.name.trim().toLowerCase()).filter(Boolean),
  )

  const next: WarEntry[] = []
  const seen = new Set<string>()
  for (const entry of normaliseWarEntries(current)) {
    if (entry.id !== undefined && addedIds.has(String(entry.id).trim())) continue
    if (addedNames.has(entry.name.trim().toLowerCase())) continue
    const identity = warEntryIdentity(entry)
    if (seen.has(identity)) continue
    seen.add(identity)
    next.push(entry)
  }
  for (const entry of normaliseWarEntries(change.removed)) {
    const identity = warEntryIdentity(entry)
    if (seen.has(identity)) continue
    seen.add(identity)
    next.push(entry)
  }
  return next
}

export interface ResetPlayerAttacksInput {
  war: War | null
  /** Display alias of the attendance row. */
  alias: string
  /** Discord id of the row; null for a legacy name-only row. */
  discordId: Id | null
  /** Every alias of the player's Discord user, so all their count keys are cleared. */
  aliases: Array<Pick<Alias, 'alias_name' | 'discord_id'>>
}

export interface ResetPlayerAttacksResult {
  /** `attack_counts` with every key of that player removed. */
  attackCounts: Record<string, number>
  missingList: WarEntry[]
  missingExcluded: WarEntry[]
  /** Sum of the removed count keys: the signed value the audit row would carry. */
  previousAttacks: number
  /** Entry appended to the missing list, or null when the war ended / they were already on it. */
  missingEntry: WarEntry | null
}

/** One negative `war_logs` row written for every alias count a reset removes. */
export interface AttackResetAuditRow {
  guild_id: Id
  channel_id: Id
  war_start: string | null
  discord_id: Id | null
  player_name: string
  attacks: number
  source: 'staff'
}

interface SplitPlayerAttackCounts {
  attackCounts: Record<string, number>
  removed: Array<{ name: string; count: number }>
  previousAttacks: number
}

/**
 * Splits `attack_counts` into the player's own keys (every alias name of their Discord id, plus
 * the displayed row alias) and everyone else's. Shared by the reset preview, the audit row builder
 * and the writer so the three can never drift apart.
 */
function splitPlayerAttackCounts(input: ResetPlayerAttacksInput): SplitPlayerAttackCounts {
  const alias = input.alias.trim()
  const discordId =
    input.discordId === null || input.discordId === undefined || String(input.discordId).trim() === ''
      ? null
      : String(input.discordId).trim()

  const names = new Set<string>()
  if (alias) names.add(alias.toLowerCase())
  for (const entry of input.aliases ?? []) {
    if (!entry) continue
    if (discordId !== null && String(entry.discord_id).trim() === discordId) {
      names.add(entry.alias_name.trim().toLowerCase())
    }
  }

  const attackCounts: Record<string, number> = {}
  const removed: Array<{ name: string; count: number }> = []
  let previousAttacks = 0
  for (const [name, rawCount] of Object.entries(input.war?.attack_counts ?? {})) {
    if (names.has(name.trim().toLowerCase())) {
      const count = Number(rawCount)
      if (Number.isFinite(count)) previousAttacks += count
      removed.push({ name, count: Number.isFinite(count) ? count : 0 })
      continue
    }
    attackCounts[name] = rawCount
  }
  return { attackCounts, removed, previousAttacks }
}

/**
 * The audit rows for a reset. `war_logs` stores signed attack deltas, so a correction is one
 * negative row per alias key that had a positive count: ratings and attendance fold them back to
 * zero instead of diverging from the cleared live counts.
 */
export function buildAttackResetAuditRows(input: ResetPlayerAttacksInput): AttackResetAuditRow[] {
  const war = input.war
  if (!war) return []
  const discordId =
    input.discordId === null || input.discordId === undefined || String(input.discordId).trim() === ''
      ? null
      : String(input.discordId).trim()
  return splitPlayerAttackCounts(input)
    .removed.filter((entry) => entry.count > 0)
    .map((entry) => ({
      guild_id: war.guild_id,
      channel_id: war.channel_id,
      war_start: war.war_start,
      discord_id: discordId,
      player_name: entry.name,
      attacks: -entry.count,
      source: 'staff' as const,
    }))
}

/**
 * State after staff reset a player's (falsely or abusively) reported attacks. Pure: the page
 * writes the returned lists and the bot's next war check sees the same rows.
 *
 * A player may own several aliases, so `attack_counts` is matched by every alias name of their
 * Discord id (and the displayed row alias). Their `missing_excluded` entry is dropped so the
 * bot can chase them again, and an active war gets them back on `missing_list` (deduped by
 * Discord id or name). `absent_list` is a separate concern and is never touched here.
 */
export function nextPlayerAttackReset(input: ResetPlayerAttacksInput): ResetPlayerAttacksResult {
  const war = input.war
  const alias = input.alias.trim()
  const discordId =
    input.discordId === null || input.discordId === undefined || String(input.discordId).trim() === ''
      ? null
      : String(input.discordId).trim()
  const { attackCounts, previousAttacks } = splitPlayerAttackCounts(input)
  const names = new Set<string>()
  if (alias) names.add(alias.toLowerCase())
  for (const entry of input.aliases ?? []) {
    if (!entry) continue
    if (discordId !== null && String(entry.discord_id).trim() === discordId) {
      names.add(entry.alias_name.trim().toLowerCase())
    }
  }

  const missingExcluded = normaliseWarEntries(war?.missing_excluded).filter((entry) => {
    if (discordId !== null && entry.id !== undefined && String(entry.id).trim() === discordId) {
      return false
    }
    return !names.has(entry.name.trim().toLowerCase())
  })

  const missingList = normaliseWarEntries(war?.missing_list)
  let missingEntry: WarEntry | null = null
  if (war?.is_active && alias) {
    const alreadyListed = missingList.some((entry) => {
      if (discordId !== null && entry.id !== undefined && String(entry.id).trim() === discordId) {
        return true
      }
      return names.has(entry.name.trim().toLowerCase())
    })
    if (!alreadyListed) {
      missingEntry = discordId === null ? { name: alias.toLowerCase() } : { name: alias.toLowerCase(), id: discordId }
      missingList.push(missingEntry)
    }
  }

  return { attackCounts, missingList, missingExcluded, previousAttacks, missingEntry }
}

/**
 * Apply a reset with the audit trail: the negative `war_logs` rows are inserted first, then the
 * war's counts/exclusions are cleared through the normal writer. If the war update fails the
 * inserted rows are deleted again and the original error is rethrown, so a correction never sits
 * in the log without the matching state change.
 */
export async function resetPlayerAttacks(
  supabase: SupabaseClient,
  channelId: string,
  input: ResetPlayerAttacksInput,
): Promise<ResetPlayerAttacksResult> {
  const next = nextPlayerAttackReset(input)
  const auditRows = buildAttackResetAuditRows(input)

  // Live state first: staff must see the reset even if the audit write fails. The original
  // counts/lists are restored below when the audit rows cannot be appended, so the log never
  // records a correction the board does not show (deleting audit rows is not possible: staff
  // only hold SELECT + INSERT on war_logs).
  await updateWar(supabase, channelId, {
    attack_counts: next.attackCounts,
    missing_list: next.missingList,
    missing_excluded: next.missingExcluded,
  })
  if (auditRows.length === 0) return next

  try {
    const { error } = await supabase.from('war_logs').insert(auditRows)
    throwIfError(error, 'Could not record the attack reset in the log')
  } catch (caught) {
    try {
      await updateWar(supabase, channelId, {
        attack_counts: input.war?.attack_counts ?? {},
        missing_list: input.war?.missing_list ?? [],
        missing_excluded: input.war?.missing_excluded ?? [],
      })
    } catch {
      // Both writes failed: surface the audit error, the operator retries after the database
      // is reachable again. This is the only path that can leave the log short of a correction.
    }
    throw caught
  }

  return next
}

/* ---------------------------------------------- staff attack override */

export interface RecordPlayerAttacksInput {
  war: War | null
  /** Display alias of the attendance row. */
  alias: string
  /** Discord id of the row; null for a legacy name-only row. */
  discordId: Id | null
  /** Every alias of that Discord user, so all their count keys fold into one total. */
  aliases: Array<Pick<Alias, 'alias_name' | 'discord_id'>>
  /** Attacks the player really did in the game (staff read them off the game). */
  attacks: number
  /** `war_settings.attacks_required`; 0 means no cap. */
  required: number
}

export interface RecordPlayerAttacksResult {
  /** `attack_counts` with the player's aliases folded into the displayed one. */
  attackCounts: Record<string, number>
  missingList: WarEntry[]
  missingExcluded: WarEntry[]
  previousAttacks: number
  /** Saved total, clamped to [0, required]. */
  attacks: number
  /** Signed `war_logs` rows for the difference (empty when nothing changed). */
  auditRows: AttackResetAuditRow[]
}

/**
 * State after staff correct a player's attacks because the player attacked in the game but never
 * told the bot. Pure: mirrors the bot's `set_player_total` (every alias key folds into the displayed
 * alias, the total is capped at the requirement) so the war board, the log and the bot agree.
 *
 * At the requirement the player comes off `missing_list` and their `missing_excluded` entry is
 * dropped — the exclusion only existed because staff cleared a list the bot kept refilling, and a
 * credited player cannot be re-added by the next war check. A partial total leaves the missing
 * list alone but still clears the exclusion, so the bot chases them again.
 */
export function nextPlayerAttackOverride(
  input: RecordPlayerAttacksInput,
): RecordPlayerAttacksResult {
  const war = input.war
  const key = (input.alias ?? '').trim().toLowerCase()
  const rawId = input.discordId === null || input.discordId === undefined ? '' : String(input.discordId).trim()
  const discordId: Id | null = rawId === '' ? null : (rawId as Id)
  const { attackCounts, previousAttacks } = splitPlayerAttackCounts(input)

  const names = new Set<string>()
  if (key) names.add(key)
  for (const entry of input.aliases ?? []) {
    if (!entry) continue
    if (discordId !== null && String(entry.discord_id).trim() === discordId) {
      names.add(entry.alias_name.trim().toLowerCase())
    }
  }

  const cap = Math.max(0, Math.trunc(Number(input.required) || 0))
  let attacks = Math.max(0, Math.trunc(Number(input.attacks) || 0))
  if (cap) attacks = Math.min(attacks, cap)
  if (key) attackCounts[key] = attacks

  const mine = (entry: WarEntry): boolean => {
    if (discordId !== null && entry.id !== undefined && String(entry.id).trim() === discordId) {
      return true
    }
    return names.has(entry.name.trim().toLowerCase())
  }
  const complete = cap > 0 && attacks >= cap
  const missingList = normaliseWarEntries(war?.missing_list).filter(
    (entry) => !(complete && mine(entry)),
  )
  const missingExcluded = normaliseWarEntries(war?.missing_excluded).filter((entry) => !mine(entry))

  const delta = attacks - previousAttacks
  const auditRows: AttackResetAuditRow[] = []
  if (war && key && delta !== 0) {
    auditRows.push({
      guild_id: war.guild_id,
      channel_id: war.channel_id,
      war_start: war.war_start,
      discord_id: discordId,
      player_name: key,
      attacks: delta,
      source: 'staff',
    })
  }

  return { attackCounts, missingList, missingExcluded, previousAttacks, attacks, auditRows }
}

/**
 * Apply the override with the audit trail: live counts/lists first, then one signed `war_logs` row.
 * If the log write fails the war is put back, so the board never shows a correction the log
 * cannot explain. `war_logs` rows are append-only for staff (SELECT + INSERT), like the reset.
 */
export async function recordStaffAttacks(
  supabase: SupabaseClient,
  channelId: string,
  input: RecordPlayerAttacksInput,
): Promise<RecordPlayerAttacksResult> {
  const next = nextPlayerAttackOverride(input)

  await updateWar(supabase, channelId, {
    attack_counts: next.attackCounts,
    missing_list: next.missingList,
    missing_excluded: next.missingExcluded,
  })
  if (next.auditRows.length === 0) return next

  try {
    const { error } = await supabase.from('war_logs').insert(next.auditRows)
    throwIfError(error, 'Could not record the attack override in the log')
  } catch (caught) {
    try {
      await updateWar(supabase, channelId, {
        attack_counts: input.war?.attack_counts ?? {},
        missing_list: input.war?.missing_list ?? [],
        missing_excluded: input.war?.missing_excluded ?? [],
      })
    } catch {
      // Both writes failed: surface the audit error, the operator retries after the database is back.
    }
    throw caught
  }

  return next
}

/* ---------------------------------------------- warning clearing */

export interface ClearWarningOptions {
  /** Discord id of the staff member clearing the row (null when the session has none). */
  clearedBy: Id | null
  /** Why it was cleared, e.g. "Attacked in game, never reported". */
  reason: string
}

/**
 * Mark a warning as cleared instead of deleting it: the row keeps its reason and gains who cleared
 * it and why, so the Warnings tab shows the correction rather than losing the history. Any ping
 * still sitting in `war_pings` for that warning is dropped — a cleared player must not be
 * @mentioned by a queued ping.
 */
export async function clearWarning(
  supabase: SupabaseClient,
  guildId: string,
  id: number,
  options: ClearWarningOptions,
): Promise<void> {
  const reason = (options.reason ?? '').trim()
  const rawId =
    options.clearedBy === null || options.clearedBy === undefined
      ? ''
      : String(options.clearedBy).trim()
  const clearedBy: Id | null = rawId === '' ? null : (rawId as Id)

  const { error } = await supabase
    .from('warnings')
    .update({
      status: 'cleared',
      cleared_at: new Date().toISOString(),
      cleared_by: clearedBy,
      cleared_reason: reason || null,
    })
    .eq('id', id)
    .eq('guild_id', guildId)
  throwIfError(error, 'Could not clear the warning')

  const { error: pingError } = await supabase.from('war_pings').delete().eq('warning_id', id)
  throwIfError(pingError, 'Could not clear the warning')
}

/** Live warnings first — pending, then warned; cleared rows are history. */
export function warningStatusRank(status: string | null | undefined): number {
  const key = (status ?? '').trim().toLowerCase()
  if (key === 'pending') return 0
  if (key === 'cleared') return 2
  return 1
}
/** Pending first, then newest first within each status. */
export function sortWarningsForList(warnings: Warning[]): Warning[] {
  return [...warnings].sort((left, right) => {
    const rank = warningStatusRank(left.status) - warningStatusRank(right.status)
    if (rank !== 0) return rank
    const leftCreated = left.created_at ? Date.parse(left.created_at) : 0
    const rightCreated = right.created_at ? Date.parse(right.created_at) : 0
    if (Number.isFinite(leftCreated) && Number.isFinite(rightCreated) && leftCreated !== rightCreated) {
      return rightCreated - leftCreated
    }
    return right.id - left.id
  })
}

export async function listWarnings(
  supabase: SupabaseClient,
  guildId: string,
): Promise<Warning[]> {
  const { data, error } = await supabase
    .from('warnings')
    .select('*')
    .eq('guild_id', guildId)
    .order('status', { ascending: true })
    .order('created_at', { ascending: false })
    .limit(200)

  throwIfError(error, 'Could not load warnings')
  return sortWarningsForList((data as Warning[] | null) ?? [])
}

export async function addWarning(
  supabase: SupabaseClient,
  guildId: string,
  discordId: string,
  reason: string,
  issuedBy: string | null,
): Promise<void> {
  const { error } = await supabase.from('warnings').insert({
    guild_id: guildId,
    discord_id: discordId.replace(/\D/g, ''),
    reason: reason.trim() || 'No reason provided',
    issued_by: issuedBy,
    status: 'warned',
    source: 'manual',
  })
  throwIfError(error, 'Could not add warning')
}

export interface WarPingTarget {
  channelId: string
  discordId: Id
  aliasName: string
  attacks: number
  required: number
  /** The war the warning belongs to; lets the ping post after that war ended. */
  warStart?: string | null
}

/**
 * Warning ping: record the warning and queue the bot's one-player @mention in one
 * transaction (`issue_manual_warning`). The single write also stores the war snapshot and
 * links the queue row to the warning, so a half-failure cannot record a warning the player
 * never received and the Delivery column/Retry keep working for bell-issued warnings.
 * Recording a warning without pinging (the drawer's "Record warning") stays a plain insert.
 */
export async function sendWarPing(
  supabase: SupabaseClient,
  guildId: string,
  target: WarPingTarget,
  requestedBy: string | null,
): Promise<void> {
  const discordId = String(target.discordId).replace(/\D/g, '')
  const { error } = await supabase.rpc('issue_manual_warning', {
    // Discord ids exceed 2^53: send snowflakes as text and let the bigint parameter cast them.
    p_guild_id: guildId,
    p_channel_id: target.channelId,
    p_war_start: target.warStart ?? null,
    p_discord_id: discordId,
    p_alias_name: target.aliasName,
    p_attacks: target.attacks,
    p_required: target.required,
    p_reason: `Warning ping — ${target.attacks}/${target.required} attacks reported`,
    p_requested_by: requestedBy ?? null,
  })
  if (!error) return

  // SQLSTATE/hint from the RPC: P0002/already_issued and 22023/missing_war.
  const hint = (error.hint ?? '').trim().toLowerCase()
  if (hint === 'already_issued' || error.code === 'P0002') {
    throw new Error('That player already has a warning for this war.')
  }
  if (hint === 'missing_war' || error.code === '22023') {
    throw new Error('This war has no start time yet, so the warning cannot be recorded.')
  }
  throw new Error('Could not send the warning ping.')
}

/**
 * Issue a pending warning from the persistent list. One atomic RPC queues the bot's one-player
 * ping in the warning's own war channel (the row names its war, so this still works after the war
 * ended) and flips the warning to `warned` with `ping_status='queued'`. The ping wording lives in
 * the bot; the database copies the snapshot columns it reads.
 */
export async function issueWarning(
  supabase: SupabaseClient,
  guildId: string,
  warning: Warning,
  requestedBy: string | null,
): Promise<void> {
  // The RPC runs under the caller's RLS; the guild id is kept in the signature for callers.
  void guildId
  if (warning.status !== 'pending') {
    throw new Error('That warning was already issued.')
  }

  const { error } = await supabase.rpc('issue_warning', {
    p_warning_id: warning.id,
    // Discord ids exceed 2^53: send the snowflake as text and let the bigint parameter cast it.
    p_requested_by: requestedBy ?? null,
  })
  if (!error) return

  // SQLSTATE/hint from the RPC: P0002/already_issued and 22023/missing_war.
  const hint = (error.hint ?? '').trim().toLowerCase()
  if (hint === 'already_issued' || error.code === 'P0002') {
    throw new Error('That warning was already issued.')
  }
  if (hint === 'missing_war' || error.code === '22023') {
    throw new Error('This warning has no war channel to ping.')
  }
  throw new Error('Could not issue the warning.')
}

/**
 * Re-queue a warning ping whose last delivery was `skipped` or `failed` (atomic RPC). Any other
 * state is refused by the database with P0002/not_retryable.
 */
export async function retryWarningPing(
  supabase: SupabaseClient,
  warning: Warning,
  requestedBy: string | null,
): Promise<void> {
  const { error } = await supabase.rpc('retry_warning_ping', {
    p_warning_id: warning.id,
    // Text keeps the full snowflake; the function parameter is bigint.
    p_requested_by: requestedBy ?? null,
  })
  if (!error) return

  const hint = (error.hint ?? '').trim().toLowerCase()
  if (hint === 'not_retryable' || error.code === 'P0002') {
    throw new Error('That warning ping cannot be retried.')
  }
  if (hint === 'missing_war' || error.code === '22023') {
    throw new Error('This warning has no war channel to ping.')
  }
  throw new Error('Could not retry the warning ping.')
}

export async function deleteWarning(
  supabase: SupabaseClient,
  guildId: string,
  id: number,
): Promise<void> {
  const { error } = await supabase
    .from('warnings')
    .delete()
    .eq('id', id)
    .eq('guild_id', guildId)
  throwIfError(error, 'Could not delete warning')
}

/* ---------------------------------------------------------------- summary */

export interface GuildSummary {
  war: War | null
  maze: MazeSchedule | null
  mazeEvent: MazeEvent | null
  mazeWindows: MazeWindow[] | null
  aliasCount: number
  warningCount: number
  /** Attack cap + excused policy, needed by the Overview's attendance maths. */
  settings: WarSettings
  /** Full alias rows so the Overview can fold name-only war entries into real players. */
  aliases: Alias[]
  /** The warning list, pending first, for the Overview's warning card. */
  warnings: Warning[]
}

export async function getGuildSummary(
  supabase: SupabaseClient,
  guildId: string,
  channelId?: string | null
): Promise<GuildSummary> {
  // If a channel is selected, fetch its specific war. Otherwise prefer the live war and fall
  // back to the most recent one, so the Overview keeps the ended war (and its missing count)
  // visible until the next war starts.
  const warPromise = channelId
    ? getWar(supabase, channelId)
    : supabase
        .from('wars')
        .select('*')
        .eq('guild_id', guildId)
        .order('is_active', { ascending: false })
        .order('war_start', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle()
        .then(res => res.data as War);

  // The war row decides which audit log to read, so it is resolved before the rest.
  const war = await Promise.resolve(warPromise)
    .then((value) => value ?? null)
    .catch(() => null)

  const [
    maze,
    mazeEvent,
    mazeSettings,
    aliasRows,
    aliases,
    warnings,
    warningCount,
    settings,
  ] = await Promise.allSettled([
      getMazeSchedule(supabase, guildId),
      getActiveMazeEvent(supabase),
      getMazeSettings(supabase),
      listAliases(supabase, guildId),
      supabase.from('aliases').select('id', { count: 'exact', head: true }).eq('guild_id', guildId),
      listWarnings(supabase, guildId),
      supabase.from('warnings').select('id', { count: 'exact', head: true }).eq('guild_id', guildId),
      getWarSettings(supabase, guildId),
    ])

  return {
    war,
    maze: maze.status === 'fulfilled' ? maze.value : null,
    mazeEvent: mazeEvent.status === 'fulfilled' ? mazeEvent.value : null,
    mazeWindows:
      mazeSettings.status === 'fulfilled' ? mazeSettings.value.windows ?? null : null,
    aliasCount: aliases.status === 'fulfilled' ? aliases.value.count ?? 0 : 0,
    warningCount:
      warningCount.status === 'fulfilled'
        ? warningCount.value.count ?? 0
        : warnings.status === 'fulfilled'
          ? warnings.value.length
          : 0,
    settings:
      settings.status === 'fulfilled'
        ? settings.value
        : { guild_id: guildId, attacks_required: DEFAULT_ATTACKS_REQUIRED, exempt_absent: true },
    aliases: aliasRows.status === 'fulfilled' ? aliasRows.value : [],
    warnings: warnings.status === 'fulfilled' ? warnings.value : [],
  }
}

/* ------------------------------------------------------------------- race */

function raceNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function raceNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function raceStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return String(value)
}

function raceContributors(value: unknown): string[] {
  return Array.isArray(value) ? value.map((id) => String(id)) : []
}

function raceTimezoneRoles(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const roles: Record<string, number> = {}
  for (const [roleId, offset] of Object.entries(value as Record<string, unknown>)) {
    const minutes = Number(offset)
    if (Number.isFinite(minutes)) roles[roleId] = minutes
  }
  return roles
}

/** Cast one `race_state` row into the string-id/number shape the page expects. */
function normaliseRaceState(row: unknown): RaceState | null {
  if (!row) return null
  const value = row as Record<string, unknown>
  return {
    guild_id: String(value.guild_id ?? ''),
    channel_id: String(value.channel_id ?? ''),
    team_id: raceNumberOrNull(value.team_id),
    is_active: Boolean(value.is_active),
    lap: raceNumber(value.lap),
    node: raceNumber(value.node),
    node_started_at: raceStringOrNull(value.node_started_at),
    sheet_name: raceStringOrNull(value.sheet_name),
    ofa_task: raceStringOrNull(value.ofa_task),
    ofa_target: raceStringOrNull(value.ofa_target),
    ofa_holder_id: raceStringOrNull(value.ofa_holder_id),
    ofa_done: Boolean(value.ofa_done),
    dyp_task: raceStringOrNull(value.dyp_task),
    dyp_target: raceNumber(value.dyp_target),
    dyp_progress: raceNumber(value.dyp_progress),
    dyp_contributors: raceContributors(value.dyp_contributors),
    je_task: raceStringOrNull(value.je_task),
    je_target: raceStringOrNull(value.je_target),
    je_progress: value.je_progress === null || value.je_progress === undefined ? '0' : String(value.je_progress),
    je_done: Boolean(value.je_done),
    ping_enabled: Boolean(value.ping_enabled),
    ping_interval_minutes: raceNumber(value.ping_interval_minutes, 60),
    quiet_start_hour: raceNumber(value.quiet_start_hour, 8),
    quiet_end_hour: raceNumber(value.quiet_end_hour, 23),
    ping_ofa: Boolean(value.ping_ofa),
    ping_je: Boolean(value.ping_je),
    timezone_roles: raceTimezoneRoles(value.timezone_roles),
    ping_requested_at: raceStringOrNull(value.ping_requested_at),
    updated_at: raceStringOrNull(value.updated_at),
  }
}

function normaliseRaceSheet(row: unknown): RaceSheet {
  const value = (row ?? {}) as Record<string, unknown>
  return {
    guild_id: String(value.guild_id ?? ''),
    name: String(value.name ?? ''),
    nodes: (value.nodes ?? {}) as Record<string, RaceSheetNode>,
    updated_at: raceStringOrNull(value.updated_at),
  }
}

/** The live Race board for one race channel, or null when it has none yet. */
export async function getRaceState(
  supabase: SupabaseClient,
  channelId: string,
): Promise<RaceState | null> {
  const { data, error } = await supabase
    .from('race_state')
    .select('*')
    .eq('channel_id', channelId)
    .limit(1)
    .maybeSingle()

  throwIfError(error, 'Could not load the race board')
  return normaliseRaceState(data)
}

/** Every Race board in a server (one row per race channel). */
export async function listRaceStates(
  supabase: SupabaseClient,
  guildId: string,
): Promise<RaceState[]> {
  const { data, error } = await supabase
    .from('race_state')
    .select('*')
    .eq('guild_id', guildId)
    .order('channel_id')

  throwIfError(error, 'Could not load the race boards')
  return ((data as unknown[] | null) ?? [])
    .map((row) => normaliseRaceState(row))
    .filter((row): row is RaceState => row !== null)
}

/**
 * Upsert one Race board (the channel is the identity) and return the saved row.
 * Numeric Discord ids stay strings here; Postgres casts them to BIGINT.
 */
export async function saveRaceState(
  supabase: SupabaseClient,
  patch: Partial<RaceState> & { guild_id: string; channel_id: string },
): Promise<RaceState> {
  const { data, error } = await supabase
    .from('race_state')
    .upsert(
      { ...patch, updated_at: patch.updated_at ?? new Date().toISOString() },
      { onConflict: 'channel_id' },
    )
    .select('*')
    .single()

  throwIfError(error, 'Could not save the race board')
  const state = normaliseRaceState(data)
  if (!state) throw new Error('Could not save the race board: the server returned no row.')
  return state
}

/** Every node sheet saved for a server. */
export async function listRaceSheets(
  supabase: SupabaseClient,
  guildId: string,
): Promise<RaceSheet[]> {
  const { data, error } = await supabase
    .from('race_sheets')
    .select('*')
    .eq('guild_id', guildId)
    .order('name')

  throwIfError(error, 'Could not load the race sheets')
  return ((data as unknown[] | null) ?? []).map((row) => normaliseRaceSheet(row))
}

/** Upsert a node sheet on (guild_id, name) and return the saved row. */
export async function saveRaceSheet(
  supabase: SupabaseClient,
  sheet: { guild_id: string; name: string; nodes: Record<string, RaceSheetNode> },
): Promise<RaceSheet> {
  const { data, error } = await supabase
    .from('race_sheets')
    .upsert(
      { guild_id: sheet.guild_id, name: sheet.name, nodes: sheet.nodes, updated_at: new Date().toISOString() },
      { onConflict: 'guild_id,name' },
    )
    .select('*')
    .single()

  throwIfError(error, 'Could not save the race sheet')
  return normaliseRaceSheet(data)
}

export async function deleteRaceSheet(
  supabase: SupabaseClient,
  guildId: string,
  name: string,
): Promise<void> {
  const { error } = await supabase
    .from('race_sheets')
    .delete()
    .eq('guild_id', guildId)
    .eq('name', name)
  throwIfError(error, 'Could not delete the race sheet')
}

/** Last-ping bookkeeping for a race channel's players. */
export async function listRacePingState(
  supabase: SupabaseClient,
  channelId: string,
): Promise<RacePingState[]> {
  const { data, error } = await supabase
    .from('race_ping_state')
    .select('*')
    .eq('channel_id', channelId)

  throwIfError(error, 'Could not load the race ping history')
  return ((data as Record<string, unknown>[] | null) ?? []).map((row) => ({
    guild_id: String(row.guild_id ?? ''),
    channel_id: String(row.channel_id ?? ''),
    discord_id: String(row.discord_id ?? ''),
    node_key: String(row.node_key ?? ''),
    last_ping_at: String(row.last_ping_at ?? ''),
    ping_count: raceNumber(row.ping_count),
  }))
}

/** Players currently muted for Race pings in a server. */
export async function listRaceIgnores(
  supabase: SupabaseClient,
  guildId: string,
): Promise<RaceIgnore[]> {
  const { data, error } = await supabase
    .from('race_ignores')
    .select('*')
    .eq('guild_id', guildId)
    .order('until')

  throwIfError(error, 'Could not load the race mutes')
  return ((data as Record<string, unknown>[] | null) ?? []).map((row) => ({
    guild_id: String(row.guild_id ?? ''),
    discord_id: String(row.discord_id ?? ''),
    until: String(row.until ?? ''),
  }))
}

/* ------------------------------------------------------- race pings + ignores */

/** Per-player ping requests queued from the Race page; the bot drains them. */
export async function listRacePings(
  supabase: SupabaseClient,
  channelId: string,
): Promise<RacePing[]> {
  const { data, error } = await supabase
    .from('race_pings')
    .select('*')
    .eq('channel_id', channelId)
    .order('created_at')

  throwIfError(error, 'Could not load race pings')
  return (data as RacePing[] | null) ?? []
}

/** Ask the bot to ping one player on its next tick. */
export async function queueRacePing(
  supabase: SupabaseClient,
  entry: { guild_id: string; channel_id: string; discord_id: string; requested_by?: string | null; kind?: string },
): Promise<void> {
  const { error } = await supabase.from('race_pings').insert({
    guild_id: entry.guild_id,
    channel_id: entry.channel_id,
    discord_id: entry.discord_id,
    kind: entry.kind ?? 'dyp',
    requested_by: entry.requested_by ?? null,
  })
  throwIfError(error, 'Could not queue the race ping')
}

/** Mute one player's race pings until a moment (staff action from the Race page). */
export async function saveRaceIgnore(
  supabase: SupabaseClient,
  entry: { guild_id: string; discord_id: string; until: string },
): Promise<void> {
  const { error } = await supabase.from('race_ignores').upsert(
    { guild_id: entry.guild_id, discord_id: entry.discord_id, until: entry.until },
    { onConflict: 'guild_id,discord_id' },
  )
  throwIfError(error, 'Could not mute race pings for that player')
}

export async function deleteRaceIgnore(
  supabase: SupabaseClient,
  guildId: string,
  discordId: string,
): Promise<void> {
  const { error } = await supabase
    .from('race_ignores')
    .delete()
    .eq('guild_id', guildId)
    .eq('discord_id', discordId)
  throwIfError(error, 'Could not unmute race pings for that player')
}

/* --------------------------------------------------- permissions and staff */

/**
 * The permission and staff routes return JSON with an `error` string on failure.
 * Turn that into a normal Error so the calling page can show it in a toast, the
 * same way the Supabase mutators above behave.
 */
async function requestApiJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, { cache: 'no-store', ...init })
  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok) {
    const record = recordOf(payload)
    const message = typeof record?.error === 'string' ? record.error : null
    if (response.status === 401) {
      throw new Error(message ?? 'Your session has expired. Reconnect Discord to continue.')
    }
    throw new Error(message ?? 'The request failed. Try again in a moment.')
  }
  return payload
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

/**
 * Effective access of the signed-in viewer in one server: owner, creator,
 * appointed tier/features and the Discord Manage Server safety net.
 */
export async function getGuildAccess(guildId: string): Promise<GuildAccess> {
  const payload = await requestApiJson(
    '/api/guild/permissions?guildId=' + encodeURIComponent(guildId),
  )
  const access = parseGuildAccess(payload)
  if (!access) {
    throw new Error('Could not read your permissions for this server. Reload the page and try again.')
  }
  return access
}

/** Every appointed staff member of one server (owner/creator only route). */
export async function listGuildStaff(guildId: string): Promise<GuildStaffMember[]> {
  const payload = await requestApiJson('/api/guild/staff?guildId=' + encodeURIComponent(guildId))
  const rows = recordOf(payload)?.staff
  if (!Array.isArray(rows)) return []
  return rows
    .map((row) => parseGuildStaffRow(row))
    .filter((member): member is GuildStaffMember => member !== null)
}

/** Appoint a member from the alias list, or re-save their tier/features. */
export async function appointGuildStaff(input: {
  guildId: string
  aliasName: string
  tier: StaffTier
  features: Feature[]
}): Promise<GuildStaffMember> {
  const payload = await requestApiJson('/api/guild/staff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const member = parseGuildStaffRow(recordOf(payload)?.member)
  if (!member) {
    throw new Error('The appointment was saved, but the response could not be read. Reload the page.')
  }
  return member
}

/** Change the tier/features of an existing appointment. */
export async function updateGuildStaff(input: {
  guildId: string
  discordId: string
  tier?: StaffTier
  features?: Feature[]
}): Promise<GuildStaffMember> {
  const payload = await requestApiJson('/api/guild/staff', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const member = parseGuildStaffRow(recordOf(payload)?.member)
  if (!member) {
    throw new Error('The update was saved, but the response could not be read. Reload the page.')
  }
  return member
}

/** Remove one appointment. */
export async function removeGuildStaff(guildId: string, discordId: string): Promise<void> {
  await requestApiJson('/api/guild/staff', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guildId, discordId }),
  })
}

/* ------------------------------------------------------- approval queue */

function pendingChangeFrom(value: unknown): PendingChange {
  const change = parsePendingChange(value)
  if (!change) {
    throw new Error('The approval queue returned a row this page could not read. Reload and try again.')
  }
  return change
}

/**
 * Pending requests and the settled audit history of one server (owner/creator
 * route). A pre-migration database returns two empty lists, never an error.
 */
export async function listApprovals(
  guildId: string,
): Promise<{ pending: PendingChange[]; history: PendingChange[] }> {
  const payload = await requestApiJson(
    '/api/guild/approvals?guildId=' + encodeURIComponent(guildId),
  )
  const record = recordOf(payload)
  const read = (value: unknown): PendingChange[] =>
    Array.isArray(value)
      ? value
          .map((row) => parsePendingChange(row))
          .filter((change): change is PendingChange => change !== null)
      : []
  return { pending: read(record?.pending), history: read(record?.history) }
}

/**
 * Queue one sensitive action for the owner instead of applying it. Owner/creator
 * callers are refused by the route (they write directly). The returned row is
 * still pending: the bot DMs the owner and applies it only after Accept.
 */
export async function requestApproval(input: {
  guildId: string
  kind: ApprovalKind
  payload: Record<string, unknown>
  summary: string
}): Promise<PendingChange> {
  const payload = await requestApiJson('/api/guild/approvals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return pendingChangeFrom(recordOf(payload)?.pending)
}

/** Owner decision on a queued action. 404 when the row is no longer pending. */
export async function decideApproval(input: {
  guildId: string
  id: number
  decision: 'approve' | 'reject'
}): Promise<PendingChange> {
  const payload = await requestApiJson('/api/guild/approvals', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return pendingChangeFrom(recordOf(payload)?.pending)
}
