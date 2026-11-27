/**
 * Pure Race helpers shared by the race page and its tests, plus the Overview
 * activity-feed read.
 *
 * The helpers are deterministic so they can be unit tested with node:test; the
 * only I/O is listRaceEvents, which returns [] instead of throwing (the
 * race_events table may not exist until the SQL is applied).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { RaceEvent, RaceSheetNode, RaceState } from './types.ts'

/** Race laps are always five nodes long; node numbers are 1..5. */
export const NODES_PER_LAP = 5

/** The `lap.node` key used by sheets, ping state and the bot. */
export function nodeKey(lap: number, node: number): string {
  return `${lap}.${node}`
}

/**
 * Advance one node, wrapping to node 1 of the next lap after node 5.
 * `0.0` is the "no node yet" sentinel, so the first advance lands on `1.1`.
 */
export function nextNode(lap: number, node: number): { lap: number; node: number } {
  if (lap <= 0 && node <= 0) return { lap: 1, node: 1 }
  const safeLap = Math.max(1, Math.trunc(lap))
  const current = Math.max(0, Math.trunc(node))
  if (current >= NODES_PER_LAP) return { lap: safeLap + 1, node: 1 }
  return { lap: safeLap, node: current + 1 }
}

const SHEET_TARGET_PATTERN = /^\s*(\d[\d,]*(?:\.\d+)?)\s*([km])?/i

/**
 * The count at the start of a sheet task: "15 breed" -> 15, "1.5K members" ->
 * 1500, "20,000 food" -> 20000. Null when the text has no leading count.
 */
export function parseSheetTarget(text: string | null | undefined): number | null {
  if (!text) return null
  const match = SHEET_TARGET_PATTERN.exec(String(text))
  if (!match) return null
  const value = Number(match[1].replace(/,/g, ''))
  if (!Number.isFinite(value)) return null
  const suffix = (match[2] ?? '').toLowerCase()
  const scale = suffix === 'k' ? 1_000 : suffix === 'm' ? 1_000_000 : 1
  return Math.round(value * scale)
}

/** How many DYP units are still missing (never negative). */
export function dypRemaining(state: Pick<RaceState, 'dyp_target' | 'dyp_progress'>): number {
  return Math.max(0, Number(state.dyp_target) - Number(state.dyp_progress))
}

/** A DYP task is complete once a positive target has been reached. */
export function isDypComplete(state: Pick<RaceState, 'dyp_target' | 'dyp_progress'>): boolean {
  const target = Number(state.dyp_target)
  return target > 0 && Number(state.dyp_progress) >= target
}

/** The sheet's node keys as a numeric list for the lap/node picker. */
export function sheetOptions(
  nodes: Record<string, RaceSheetNode>,
): { key: string; lap: number; node: number }[] {
  const options: { key: string; lap: number; node: number }[] = []
  for (const rawKey of Object.keys(nodes ?? {})) {
    const key = String(rawKey).trim()
    const match = /^(\d+)\.(\d+)$/.exec(key)
    if (!match) continue
    options.push({ key, lap: Number(match[1]), node: Number(match[2]) })
  }
  return options.sort((a, b) => a.lap - b.lap || a.node - b.node)
}

function twoDigits(hour: number): string {
  const normalised = ((Math.trunc(hour) % 24) + 24) % 24
  return String(normalised).padStart(2, '0')
}

/** Quiet hours as a human label, e.g. "08:00–23:00" (wrap-around allowed). */
export function quietWindowLabel(start: number, end: number): string {
  return `${twoDigits(start)}:00–${twoDigits(end)}:00`
}

/** The player's local hour (0..23) for a UTC offset in minutes. */
export function localHour(utcOffsetMinutes: number, at: Date = new Date()): number {
  const offset = Number.isFinite(utcOffsetMinutes) ? utcOffsetMinutes : 0
  const minutes = at.getUTCHours() * 60 + at.getUTCMinutes() + offset
  return Math.floor((((minutes % 1440) + 1440) % 1440) / 60)
}

/**
 * Whether `hour` is outside the quiet window `[start, end)`.
 * Wrap-around aware: start 22, end 6 means quiet 22:00–06:00.
 */
export function isAwake(hour: number, start: number, end: number): boolean {
  const h = ((Math.trunc(hour) % 24) + 24) % 24
  const s = ((Math.trunc(start) % 24) + 24) % 24
  const e = ((Math.trunc(end) % 24) + 24) % 24
  if (s === e) return true
  if (s < e) return h < s || h >= e
  return h >= e && h < s
}

/** Teams a viewer may open on the Race page: staff every team, a captain only their own. */
export function visibleRaceTeams<T extends { id: number | string }>(
  teams: T[],
  isStaff: boolean,
  captainTeamIds: number[],
): T[] {
  if (isStaff) return teams
  const captainIds = new Set(captainTeamIds.map(Number))
  return teams.filter((team) => captainIds.has(Number(team.id)))
}

/** The Overview race feed size: compact, latest first. */
export const RACE_FEED_LIMIT = 8

/**
 * The latest human-facing Race commands for the guild, newest first.
 *
 * Never throws: the bot's race_events table may not exist yet (the migration is
 * pasted by hand), so a database error becomes an empty feed rather than a
 * broken Overview.
 */
export async function listRaceEvents(
  supabase: SupabaseClient,
  guildId: string,
  limit: number = RACE_FEED_LIMIT,
): Promise<RaceEvent[]> {
  try {
    const { data, error } = await supabase
      .from('race_events')
      .select('*')
      .eq('guild_id', guildId)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) return []
    return ((data as RaceEvent[] | null) ?? [])
  } catch {
    return []
  }
}

