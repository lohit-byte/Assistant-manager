import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeLadderKind, type IslandLadder, type IslandStep } from './island.ts'
import type { IslandPlan, PlanStep } from './island-plan.ts'
import { MAZE_WINDOWS, type MazeWindow } from './constants.ts'
import { buildMazeMoments, parseMazeWindows, type MazeMoment, type MazeType } from './maze.ts'
import { PASS_DURATION_DAYS, type PlayerPlanKey } from './player-pricing.ts'
import type { Currency } from './pricing.ts'
import { stackedPassWindow, type PassRowLike } from './stacking.ts'

function throwIfError(error: { message: string } | null, context: string): void {
  if (error) throw new Error(`${context}: ${error.message}`)
}

/* ------------------------------------------------------------- admin check */

export async function isPlayerAdmin(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.rpc('player_is_admin')
  if (error) return false
  return data === true
}

/* ------------------------------------------------------------------- maze */

/**
 * The maze calendar is shared with the team product (`shared/schema.sql`):
 * one platform event feeds team channel pings and Player Pass DMs.
 * Columns: event_start, event_end, maze_type, status, source, note.
 */
export interface MazeEventRow {
  id: number
  event_start: string
  event_end: string
  maze_type: MazeType
  status: 'scheduled' | 'confirmed' | 'cancelled' | string
  source?: string
  note?: string | null
  created_at: string
  updated_at: string
}

/** Player-facing name for a shared calendar row (the calendar stores `note`, not `title`). */
export function mazeEventTitle(row: Pick<MazeEventRow, 'note' | 'maze_type'>): string {
  const note = (row.note ?? '').trim()
  if (note) return note
  return row.maze_type === '3d' ? '3-day maze' : '7-day maze'
}

/** The shared calendar's "published" state: a confirmed event. */
export function isMazeEventConfirmed(row: Pick<MazeEventRow, 'status'>): boolean {
  return row.status === 'confirmed'
}

/** A confirmed event whose discount windows are still ahead. */
export function isMazeEventLive(
  row: Pick<MazeEventRow, 'status' | 'event_end'>,
  now: Date,
): boolean {
  if (!isMazeEventConfirmed(row)) return false
  const end = new Date(row.event_end).getTime()
  return Number.isFinite(end) && end > now.getTime()
}

/** Shared discount windows for a calendar row (mirrors bot/maze_timing.py). */
export function mazeEventMoments(
  row: Pick<MazeEventRow, 'event_start' | 'event_end' | 'maze_type'>,
  windows: MazeWindow[] = MAZE_WINDOWS,
): MazeMoment[] {
  return buildMazeMoments(row.event_start, row.event_end, row.maze_type, windows)
}

/**
 * The operator's editable discount ladder (`maze_settings` row 1), shared with
 * the team product. `null` in the database means the built-in table.
 */
export async function getMazeWindowSetting(supabase: SupabaseClient): Promise<MazeWindow[] | null> {
  const { data } = await supabase
    .from('maze_settings')
    .select('windows')
    .eq('id', 1)
    .limit(1)
    .maybeSingle()
  return parseMazeWindows(data?.windows)
}

export async function getMazeWindows(supabase: SupabaseClient): Promise<MazeWindow[]> {
  return (await getMazeWindowSetting(supabase)) ?? MAZE_WINDOWS
}

export async function listPublishedMazeEvents(supabase: SupabaseClient): Promise<MazeEventRow[]> {
  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('maze_events')
    .select('*')
    .eq('status', 'confirmed')
    .gt('event_end', now)
    .order('event_start', { ascending: true })
  throwIfError(error, 'Could not load maze events')
  return (data as MazeEventRow[] | null) ?? []
}

export async function listAllMazeEvents(supabase: SupabaseClient): Promise<MazeEventRow[]> {
  const { data, error } = await supabase
    .from('maze_events')
    .select('*')
    .order('event_start', { ascending: false })
  throwIfError(error, 'Could not load maze events')
  return (data as MazeEventRow[] | null) ?? []
}

export async function saveMazeEvent(
  supabase: SupabaseClient,
  input: {
    id?: number
    title: string
    event_start: string
    event_end: string
    maze_type: MazeType
    published: boolean
  },
): Promise<void> {
  const row = {
    event_start: input.event_start,
    event_end: input.event_end,
    maze_type: input.maze_type,
    // Unpublished player events must never leak into the team calendar: the team
    // bot treats any non-cancelled event as the current maze. A draft is stored
    // as cancelled so only the player-admin list shows it.
    status: input.published ? 'confirmed' : 'cancelled',
    source: 'player-admin',
    note: input.title.trim(),
  }
  const { error } = input.id
    ? await supabase.from('maze_events').update(row).eq('id', input.id)
    : await supabase.from('maze_events').insert(row)
  throwIfError(error, 'Could not save the maze event')
}

export async function deleteMazeEvent(supabase: SupabaseClient, id: number): Promise<void> {
  const { error } = await supabase.from('maze_events').delete().eq('id', id)
  throwIfError(error, 'Could not delete the maze event')
}

/* ---------------------------------------------------------------- islands */

export interface IslandEventRow {
  id: number
  slug: string
  kind: 'cells' | 'vault' | 'relics'
  title: string
  event_start: string
  event_end: string
  ladder: IslandLadder
  is_fixture: boolean
  published: boolean
  created_at: string
  updated_at: string
}

export interface IslandScheduleRow {
  id: number
  event_id: number
  name: string
  target_index: number
  buffer_hours: number
  shift_minutes: number
  steps: IslandStep[]
  total_skip_gems: number | null
  revision: number
  published: boolean
  created_at: string
}

export async function listPublishedIslandEvents(
  supabase: SupabaseClient,
): Promise<IslandEventRow[]> {
  const { data, error } = await supabase
    .from('island_events')
    .select('*')
    .eq('published', true)
    .order('event_start', { ascending: true })
  throwIfError(error, 'Could not load island events')
  return (data as IslandEventRow[] | null) ?? []
}

export async function listAllIslandEvents(supabase: SupabaseClient): Promise<IslandEventRow[]> {
  const { data, error } = await supabase
    .from('island_events')
    .select('*')
    .order('event_start', { ascending: false })
  throwIfError(error, 'Could not load island events')
  return (data as IslandEventRow[] | null) ?? []
}

export async function getIslandEventBySlug(
  supabase: SupabaseClient,
  slug: string,
): Promise<IslandEventRow | null> {
  const { data, error } = await supabase
    .from('island_events')
    .select('*')
    .eq('slug', slug)
    .limit(1)
    .maybeSingle()
  throwIfError(error, 'Could not load the island event')
  return (data as IslandEventRow | null) ?? null
}

/**
 * Save an island event and return its public slug.
 *
 * A new event's slug comes from the title; if that public link is already taken
 * (two events with the same title), a numeric suffix is appended rather than
 * failing the save — the caller shows the real link back to the operator.
 */
export async function saveIslandEvent(
  supabase: SupabaseClient,
  input: {
    id?: number
    slug: string
    kind: 'cells' | 'vault' | 'relics'
    title: string
    event_start: string
    event_end: string
    ladder: IslandLadder
    is_fixture: boolean
    published: boolean
  },
): Promise<string> {
  const base = {
    slug: input.slug.trim(),
    kind: input.kind,
    title: input.title.trim(),
    event_start: input.event_start,
    event_end: input.event_end,
    // The ladder carries its own kind + window; force both from the event kind so
    // a Relics event can never be saved with the Cells 96 h window.
    ladder: normalizeLadderKind(input.ladder, input.kind),
    is_fixture: input.is_fixture,
    published: input.published,
  }

  if (input.id) {
    const { error } = await supabase.from('island_events').update(base).eq('id', input.id)
    throwIfError(error, 'Could not save the island event')
    return base.slug
  }

  let slug = base.slug
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { error } = await supabase
      .from('island_events')
      .insert({ ...base, slug })
    if (!error) return slug
    const taken = /duplicate key|unique/i.test(error.message ?? '')
    if (!taken || attempt === 4) throwIfError(error, 'Could not save the island event')
    slug = `${base.slug}-${attempt + 2}`
  }
  return slug
}

export async function deleteIslandEvent(supabase: SupabaseClient, id: number): Promise<void> {
  const { error } = await supabase.from('island_events').delete().eq('id', id)
  throwIfError(error, 'Could not delete the island event')
}

export async function setIslandEventPublished(
  supabase: SupabaseClient,
  id: number,
  published: boolean,
): Promise<void> {
  const { error } = await supabase.from('island_events').update({ published }).eq('id', id)
  throwIfError(error, 'Could not update the island event')
}

export async function listPublishedIslandSchedules(
  supabase: SupabaseClient,
  eventId: number,
): Promise<IslandScheduleRow[]> {
  const { data, error } = await supabase
    .from('island_schedules')
    .select('*')
    .eq('event_id', eventId)
    .eq('published', true)
    .order('name', { ascending: true })
  throwIfError(error, 'Could not load island schedules')
  return (data as IslandScheduleRow[] | null) ?? []
}

export async function listIslandSchedules(
  supabase: SupabaseClient,
  eventId: number,
): Promise<IslandScheduleRow[]> {
  const { data, error } = await supabase
    .from('island_schedules')
    .select('*')
    .eq('event_id', eventId)
    .order('name', { ascending: true })
  throwIfError(error, 'Could not load island schedules')
  return (data as IslandScheduleRow[] | null) ?? []
}

export async function saveIslandSchedule(
  supabase: SupabaseClient,
  input: {
    id?: number
    event_id: number
    name: string
    target_index: number
    buffer_hours: number
    shift_minutes: number
    steps: IslandStep[]
    total_skip_gems: number | null
    published: boolean
  },
): Promise<void> {
  if (input.id) {
    const { data: current, error: loadError } = await supabase
      .from('island_schedules')
      .select('revision')
      .eq('id', input.id)
      .limit(1)
      .maybeSingle()
    throwIfError(loadError, 'Could not load the schedule')

    const { error } = await supabase
      .from('island_schedules')
      .update({
        name: input.name.trim(),
        target_index: input.target_index,
        buffer_hours: input.buffer_hours,
        shift_minutes: input.shift_minutes,
        steps: input.steps,
        total_skip_gems: input.total_skip_gems,
        published: input.published,
        revision: ((current as { revision: number } | null)?.revision ?? 0) + 1,
      })
      .eq('id', input.id)
    throwIfError(error, 'Could not save the schedule')
    return
  }

  const { error } = await supabase.from('island_schedules').insert({
    event_id: input.event_id,
    name: input.name.trim(),
    target_index: input.target_index,
    buffer_hours: input.buffer_hours,
    shift_minutes: input.shift_minutes,
    steps: input.steps,
    total_skip_gems: input.total_skip_gems,
    published: input.published,
  })
  throwIfError(error, 'Could not save the schedule')
}

export async function deleteIslandSchedule(
  supabase: SupabaseClient,
  id: number,
): Promise<void> {
  const { error } = await supabase.from('island_schedules').delete().eq('id', id)
  throwIfError(error, 'Could not delete the schedule')
}

export async function setIslandSchedulePublished(
  supabase: SupabaseClient,
  id: number,
  published: boolean,
): Promise<void> {
  const { error } = await supabase.from('island_schedules').update({ published }).eq('id', id)
  throwIfError(error, 'Could not update the schedule')
}

/* ----------------------------------------------------------------- passes */

export interface PlayerPassRow {
  id: number
  discord_id: number | string
  kind: PlayerPlanKey
  status: 'active' | 'expired' | 'revoked'
  source: 'manual' | 'paddle' | 'cashfree'
  external_ref: string | null
  external_customer_id: string | null
  starts_at: string
  expires_at: string | null
  created_at: string
}

export async function listMyPasses(
  supabase: SupabaseClient,
  discordId: string,
): Promise<PlayerPassRow[]> {
  const { data, error } = await supabase
    .from('player_passes')
    .select('*')
    .eq('discord_id', discordId)
    .order('expires_at', { ascending: false })
  throwIfError(error, 'Could not load player passes')
  return (data as PlayerPassRow[] | null) ?? []
}

export async function listAllPasses(supabase: SupabaseClient): Promise<PlayerPassRow[]> {
  const { data, error } = await supabase
    .from('player_passes')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  throwIfError(error, 'Could not load player passes')
  return (data as PlayerPassRow[] | null) ?? []
}

export async function grantPass(
  supabase: SupabaseClient,
  input: { discordId: string; kind: PlayerPlanKey; expiresAt?: string | null },
): Promise<void> {
  await grantStackedPass(supabase, {
    discordId: input.discordId,
    planKey: input.kind,
    source: 'manual',
    currency: 'INR',
    explicitExpiresAt: input.expiresAt ?? null,
  })
}

export async function revokePass(supabase: SupabaseClient, id: number): Promise<void> {
  const { error } = await supabase
    .from('player_passes')
    .update({ status: 'revoked' })
    .eq('id', id)
  throwIfError(error, 'Could not revoke the pass')
}

/* ---------------------------------------------------------- subscriptions */

export interface MazeSubscriptionRow {
  id: number
  discord_id: number | string
  event_id: number
  alerts_enabled: boolean
  sent_moments: string[]
  last_error: string | null
  created_at: string
}

export interface IslandSubscriptionRow {
  id: number
  discord_id: number | string
  event_id: number
  schedule_id: number
  pings_enabled: boolean
  sent_pings: string[]
  last_error: string | null
  created_at: string
}

export async function listMyMazeSubscriptions(
  supabase: SupabaseClient,
  discordId: string,
): Promise<MazeSubscriptionRow[]> {
  const { data, error } = await supabase
    .from('maze_subscriptions')
    .select('*')
    .eq('discord_id', discordId)
  throwIfError(error, 'Could not load maze settings')
  return (data as MazeSubscriptionRow[] | null) ?? []
}

export async function listMyIslandSubscriptions(
  supabase: SupabaseClient,
  discordId: string,
): Promise<IslandSubscriptionRow[]> {
  const { data, error } = await supabase
    .from('island_subscriptions')
    .select('*')
    .eq('discord_id', discordId)
  throwIfError(error, 'Could not load island settings')
  return (data as IslandSubscriptionRow[] | null) ?? []
}

export async function upsertMazeSubscription(
  supabase: SupabaseClient,
  input: { discordId: string; eventId: number; alertsEnabled: boolean },
): Promise<void> {
  const { error } = await supabase.from('maze_subscriptions').upsert(
    {
      discord_id: input.discordId,
      event_id: input.eventId,
      alerts_enabled: input.alertsEnabled,
    },
    { onConflict: 'discord_id,event_id' },
  )
  throwIfError(error, 'Could not save maze settings')
}

export async function upsertIslandSubscription(
  supabase: SupabaseClient,
  input: {
    discordId: string
    eventId: number
    scheduleId: number
    pingsEnabled: boolean
  },
): Promise<void> {
  const { error } = await supabase.from('island_subscriptions').upsert(
    {
      discord_id: input.discordId,
      event_id: input.eventId,
      schedule_id: input.scheduleId,
      pings_enabled: input.pingsEnabled,
    },
    { onConflict: 'discord_id,event_id' },
  )
  throwIfError(error, 'Could not save island settings')
}

/* ------------------------------------------------------- per-player plans */

/**
 * One player's island plan for one event (`island_player_plans`, added by
 * `shared/migrations/2026-11-17-island-player-plans.sql`).
 *
 * `steps[].at_minutes` is measured from `plan_started_at`, not from the event
 * start: a re-plan replaces the steps and bumps `revision`, and the bot's ping
 * dedupe key is `<revision>:<seq>`, so a re-plan restarts pings where they
 * should. `notified_revision` is the last revision the bot announced by DM.
 */
export interface IslandPlanRow {
  id: number
  discord_id: number | string
  event_id: number
  target_index: number
  current_index: number
  buffer_minutes: number
  plan_started_at: string
  steps: PlanStep[]
  snapshot: Record<string, unknown>
  total_gems: number | null
  reachable: boolean
  revision: number
  pings_enabled: boolean
  sent_pings: string[]
  notified_revision: number
  last_error: string | null
  created_at: string
  updated_at: string
}

export async function getMyIslandPlan(
  supabase: SupabaseClient,
  discordId: string,
  eventId: number,
): Promise<IslandPlanRow | null> {
  const { data, error } = await supabase
    .from('island_player_plans')
    .select('*')
    .eq('discord_id', discordId)
    .eq('event_id', eventId)
    .limit(1)
    .maybeSingle()
  // The table can be missing before the migration runs: treat it as "no plan".
  if (error) return null
  return (data as IslandPlanRow | null) ?? null
}

export async function listMyIslandPlans(
  supabase: SupabaseClient,
  discordId: string,
): Promise<IslandPlanRow[]> {
  const { data, error } = await supabase
    .from('island_player_plans')
    .select('*')
    .eq('discord_id', discordId)
  if (error) return []
  return (data as IslandPlanRow[] | null) ?? []
}

/** Create or replace the player's plan, bumping `revision` and restarting pings. */
export async function saveIslandPlan(
  supabase: SupabaseClient,
  input: {
    discordId: string
    eventId: number
    plan: IslandPlan
    snapshot: Record<string, unknown>
  },
): Promise<IslandPlanRow> {
  const current = await getMyIslandPlan(supabase, input.discordId, input.eventId)
  const revision = (current?.revision ?? 0) + 1
  const row = {
    discord_id: input.discordId,
    event_id: input.eventId,
    target_index: input.plan.target_index,
    current_index: input.plan.current_index,
    buffer_minutes: input.plan.buffer_minutes,
    plan_started_at: new Date().toISOString(),
    steps: input.plan.steps,
    snapshot: input.snapshot,
    total_gems: input.plan.total_gems,
    reachable: input.plan.reachable,
    revision,
    pings_enabled: current?.pings_enabled ?? true,
    sent_pings: [],
    updated_at: new Date().toISOString(),
  }
  const { data, error } = await supabase
    .from('island_player_plans')
    .upsert(row, { onConflict: 'discord_id,event_id' })
    .select('*')
  throwIfError(error, 'Could not save your island plan')
  const saved = (data as IslandPlanRow[] | null)?.[0]
  if (!saved) throw new Error('Could not save your island plan')
  return saved
}

export async function setMyIslandPlanPings(
  supabase: SupabaseClient,
  discordId: string,
  eventId: number,
  enabled: boolean,
): Promise<void> {
  const { error } = await supabase
    .from('island_player_plans')
    .update({ pings_enabled: enabled, updated_at: new Date().toISOString() })
    .eq('discord_id', discordId)
    .eq('event_id', eventId)
  throwIfError(error, 'Could not save your ping setting')
}

const MAX_PASS_STACK_ATTEMPTS = 5

function parseStamp(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Grant one paid Player Pass on top of whatever the player already paid for.
 *
 * The remaining value of the active pass is converted into days of the newly
 * purchased plan, so a second purchase never shortens or throws away the first.
 * Exactly one paid pass row stays active: old rows are retired with
 * `status = 'expired'` (history and refund references are kept). The partial
 * unique index `player_passes_one_active_paid` makes concurrent grants retry
 * instead of inserting two overlapping passes.
 *
 * Returns null when this exact order was already granted (idempotent retry).
 */
export async function grantStackedPass(
  supabase: SupabaseClient,
  input: {
    discordId: string
    planKey: PlayerPlanKey
    source: 'manual' | 'paddle' | 'cashfree'
    externalRef?: string | null
    customerId?: string | null
    currency: Currency
    now?: Date
    /** Admin override: grant at least this end date, by value-stacking never less. */
    explicitExpiresAt?: string | null
  },
): Promise<{ startsAt: string; expiresAt: string | null; lifetime: boolean } | null> {
  const discordId = input.discordId.replace(/\D/g, '')
  const now = input.now ?? new Date()

  // A retried provider delivery must not grant the same order twice.
  if (input.externalRef) {
    const { data: duplicate, error: duplicateError } = await supabase
      .from('player_passes')
      .select('id')
      .eq('source', input.source)
      .eq('external_ref', input.externalRef)
      .maybeSingle()
    throwIfError(duplicateError, 'Could not check the Player Pass order')
    if (duplicate) return null
  }

  for (let attempt = 0; attempt < MAX_PASS_STACK_ATTEMPTS; attempt += 1) {
    const { data, error } = await supabase
      .from('player_passes')
      .select('*')
      .eq('discord_id', discordId)
      .eq('status', 'active')
    throwIfError(error, 'Could not read the active Player Passes')

    const active = ((data ?? []) as PlayerPassRow[]).map(
      (row): PassRowLike => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        expires_at: row.expires_at,
        external_ref: row.external_ref,
      }),
    )
    const window = stackedPassWindow({
      activePasses: active,
      newPlan: input.planKey,
      currency: input.currency,
      now,
    })

    // Manual lifetime pass: nothing to add, and it must not be shortened or
    // duplicated (a second active paid row would break the unique index).
    if (window.lifetime) {
      return { startsAt: window.startsAt, expiresAt: null, lifetime: true }
    }

    let expiresAt = window.expiresAt
    if (input.explicitExpiresAt) {
      const explicit = parseStamp(input.explicitExpiresAt)
      const stacked = parseStamp(window.expiresAt)
      // An admin grant may extend a term but never cut one the player paid for.
      expiresAt = new Date(Math.max(explicit ?? 0, stacked ?? 0)).toISOString()
    }

    // Retire the old paid rows first: the partial unique index allows exactly
    // one active paid pass per player.
    if (window.expireIds.length > 0) {
      const { data: retired, error: retireError } = await supabase
        .from('player_passes')
        .update({ status: 'expired' })
        .in('id', window.expireIds)
        .eq('status', 'active')
        .select('id')
      throwIfError(retireError, 'Could not retire the old Player Pass')
      // A concurrent grant changed the rows we read: recompute on top of it.
      if ((retired ?? []).length !== window.expireIds.length) continue
    }

    const { error: insertError } = await supabase.from('player_passes').insert({
      discord_id: discordId,
      kind: input.planKey,
      status: 'active',
      source: input.source,
      external_ref: input.externalRef ?? null,
      external_customer_id: input.customerId ?? null,
      starts_at: window.startsAt,
      expires_at: expiresAt,
    })

    if (!insertError) {
      return { startsAt: window.startsAt, expiresAt, lifetime: false }
    }

    if (insertError.code === '23505') {
      const message = insertError.message ?? ''
      // Another grant won the race between our read and insert: retry so both
      // purchases stack instead of one being dropped.
      if (message.includes('player_passes_one_active_paid')) continue
      // Same order delivered twice: already granted above, treat as success.
      if (message.includes('player_passes_external_ref')) {
        await restoreRetiredPasses(supabase, window.expireIds)
        return null
      }
    }

    // Restore the retired rows (best effort) so a failed grant does not leave
    // the player without their existing pass while the provider retries.
    await restoreRetiredPasses(supabase, window.expireIds)
    throw new Error(`Could not activate Player Pass: ${insertError.message}`)
  }

  throw new Error(`Could not stack the Player Pass after ${MAX_PASS_STACK_ATTEMPTS} attempts`)
}

/** Best-effort undo of the retire step when the insert that replaces the rows fails. */
async function restoreRetiredPasses(supabase: SupabaseClient, ids: number[]): Promise<void> {
  if (ids.length === 0) return
  const { error } = await supabase
    .from('player_passes')
    .update({ status: 'active' })
    .in('id', ids)
    .eq('status', 'expired')
  if (error) {
    console.error('Could not restore Player Passes after a failed grant:', error.message)
  }
}
