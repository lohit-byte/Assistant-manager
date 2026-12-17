import type { Id, Team, War, WarEntry } from './types'

/**
 * Pure helpers behind the Absences page.
 *
 * The bot stores absences in each team war row's `absent_list`. A dated entry carries a
 * UTC `start`/`end` window that the bot read in the server timezone (`guilds.timezone`,
 * falling back to UTC); `!war absent add` writes an undated manual entry that always counts.
 * `message_id` marks an entry that came from an absence-channel post. Nothing here touches
 * React, Supabase, or any external dependency, so the behaviour can be tested with node:test.
 */

export type AbsenceStatus = 'active' | 'upcoming' | 'manual' | 'ended'
export type AbsenceSource = 'discord' | 'dashboard' | 'manual'

export interface AbsenceRow {
  channelId: string
  teamName: string
  entry: WarEntry
  name: string
  discordId: Id | null
  start: string | null
  end: string | null
  days: number | null
  status: AbsenceStatus
  source: AbsenceSource
  period: string
}

export interface ListAbsencesInput {
  wars?: readonly War[] | null
  teams?: readonly Team[] | null
  now?: Date | number | string
  tz?: string | null
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

interface ZoneParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function toMs(value: Date | number | string): number {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? Date.now() : parsed
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Returns the input when it is a timezone Intl understands, otherwise 'UTC'. */
export function effectiveTimezone(value: string | null | undefined): string {
  const candidate = typeof value === 'string' ? value.trim() : ''
  if (!candidate) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate })
    return candidate
  } catch {
    return 'UTC'
  }
}

function zoneParts(ms: number, zone: string): ZoneParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms))
  const read = (type: string): number => {
    const found = parts.find((part) => part.type === type)
    return found ? Number(found.value) : NaN
  }
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  }
}

/** Offset of `zone` at the instant `utcMs`, in milliseconds east of UTC. */
function zoneOffsetMs(utcMs: number, zone: string): number {
  const p = zoneParts(utcMs, zone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(utcMs / 1000) * 1000
}

/**
 * UTC instant of a wall-clock time in `zone`.
 *
 * Offsets are sampled around the wall time, so half-hour zones and both DST transitions
 * resolve without a date library. A repeated wall time (fall-back) picks the earlier or
 * later instant as asked; a skipped wall time (spring-forward, e.g. a zone that jumps
 * 00:00 → 01:00) resolves to the first real instant after the gap, so a day still starts
 * on that day instead of an hour before it.
 */
function wallToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  zone: string,
  prefer: 'earlier' | 'later' = 'earlier',
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const offsets: number[] = []
  for (const probe of [-2, -1, 0, 1, 2]) {
    const offset = zoneOffsetMs(wall + probe * 86_400_000, zone)
    if (offsets.indexOf(offset) === -1) offsets.push(offset)
  }
  const candidates: number[] = []
  const addCandidate = (value: number): void => {
    if (candidates.indexOf(value) === -1) candidates.push(value)
  }
  for (const offset of offsets) {
    const candidate = wall - offset
    addCandidate(candidate)
    addCandidate(wall - zoneOffsetMs(candidate, zone))
  }

  const exact: number[] = []
  let afterGap: { at: number; local: number } | null = null
  for (const candidate of candidates) {
    const p = zoneParts(candidate, zone)
    const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
    if (local === wall) {
      exact.push(candidate)
    } else if (
      local > wall &&
      (afterGap === null || local < afterGap.local || (local === afterGap.local && candidate < afterGap.at))
    ) {
      afterGap = { at: candidate, local }
    }
  }
  if (exact.length > 0) return prefer === 'earlier' ? Math.min(...exact) : Math.max(...exact)
  if (afterGap) return afterGap.at
  // No candidate matched or followed the wall time: keep the closest offset estimate.
  return wall - zoneOffsetMs(wall, zone)
}

/** YYYY-MM-DD for the current (or given) instant in `tz`. */
export function todayInZone(tz: string, now: Date | number | string = new Date()): string {
  const p = zoneParts(toMs(now), effectiveTimezone(tz))
  return `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}`
}

function parseDateOnly(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

/**
 * Converts two local calendar dates (YYYY-MM-DD, read in `tz`) into a UTC window that
 * covers whole local days: start at 00:00:00, end at 23:59:59. Returns null for empty,
 * malformed, impossible, or reversed dates.
 */
export function dateRangeToUtc(
  startDate: string,
  endDate: string,
  tz: string,
): { start: string; end: string; days: number } | null {
  const start = parseDateOnly(startDate)
  const end = parseDateOnly(endDate)
  if (!start || !end) return null
  const startDay = Date.UTC(start.year, start.month - 1, start.day)
  const endDay = Date.UTC(end.year, end.month - 1, end.day)
  if (endDay < startDay) return null
  const zone = effectiveTimezone(tz)
  const startMs = wallToUtcMs(start.year, start.month, start.day, 0, 0, 0, zone, 'earlier')
  const endMs = wallToUtcMs(end.year, end.month, end.day, 23, 59, 59, zone, 'later')
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    days: Math.round((endDay - startDay) / 86_400_000) + 1,
  }
}

function parseTime(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

function partsFromIso(value: string | null | undefined, zone: string): ZoneParts | null {
  const ms = parseTime(value)
  if (ms === null) return null
  return zoneParts(ms, zone)
}

/** Inclusive count of local calendar days covered by the stored UTC window. */
export function periodDays(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  tz: string,
): number | null {
  const zone = effectiveTimezone(tz)
  const start = partsFromIso(startIso, zone)
  const end = partsFromIso(endIso, zone)
  if (!start || !end) return null
  const startDay = Date.UTC(start.year, start.month - 1, start.day)
  const endDay = Date.UTC(end.year, end.month - 1, end.day)
  if (endDay < startDay) return null
  return Math.round((endDay - startDay) / 86_400_000) + 1
}

/**
 * Human period in `tz`, e.g. "18 Dec → 21 Dec 2026". Times are shown when the window is
 * not whole-day ("18 Dec 18:00 → 21 Dec 22:00 2026"). Same-year ranges name the year once.
 */
export function formatAbsencePeriod(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  tz: string,
): string {
  const zone = effectiveTimezone(tz)
  const start = partsFromIso(startIso, zone)
  const end = partsFromIso(endIso, zone)
  if (!start || !end) return ''
  if (Date.UTC(end.year, end.month - 1, end.day) < Date.UTC(start.year, start.month - 1, start.day)) {
    return ''
  }
  const wholeDay =
    start.hour === 0 &&
    start.minute === 0 &&
    start.second === 0 &&
    end.hour === 23 &&
    end.minute === 59
  const startDate = `${start.day} ${MONTH_NAMES[start.month - 1] ?? ''}`
  const endDate = `${end.day} ${MONTH_NAMES[end.month - 1] ?? ''}`
  const startTime = `${pad2(start.hour)}:${pad2(start.minute)}`
  const endTime = `${pad2(end.hour)}:${pad2(end.minute)}`
  if (start.year === end.year) {
    const left = wholeDay ? startDate : `${startDate} ${startTime}`
    const right = wholeDay ? endDate : `${endDate} ${endTime}`
    return `${left} → ${right} ${end.year}`
  }
  const left = wholeDay ? `${startDate} ${start.year}` : `${startDate} ${start.year} ${startTime}`
  const right = wholeDay ? `${endDate} ${end.year}` : `${endDate} ${end.year} ${endTime}`
  return `${left} → ${right}`
}

/**
 * Status at `now`: an entry with no usable window is a manual excuse; otherwise it is
 * ended once `end` has passed, upcoming before `start`, and active in between.
 */
export function absenceStatus(
  entry: WarEntry | null | undefined,
  now: Date | number | string = Date.now(),
): AbsenceStatus {
  const when = toMs(now)
  const start = parseTime(entry?.start)
  const end = parseTime(entry?.end)
  if (start === null && end === null) return 'manual'
  if (end !== null && end < when) return 'ended'
  if (start !== null && start > when) return 'upcoming'
  return 'active'
}

function readName(entry: WarEntry | null | undefined): string {
  if (!entry || typeof entry !== 'object') return ''
  const value = (entry as { name?: unknown }).name
  return typeof value === 'string' ? value.trim() : ''
}

function readId(entry: WarEntry | null | undefined): string | null {
  if (!entry || typeof entry !== 'object') return null
  const value = (entry as { id?: unknown }).id
  return cleanId(value as Id | null | undefined)
}

function cleanId(value: Id | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text === '' ? null : text
}

/** Keeps usable entries (objects with a name, or plain name strings) and trims names. */
export function normaliseAbsenceEntries(list: unknown): WarEntry[] {
  if (!Array.isArray(list)) return []
  const rows: WarEntry[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      const name = item.trim()
      if (name) rows.push({ name })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const source = item as Record<string, unknown>
    const name = typeof source.name === 'string' ? source.name.trim() : ''
    if (!name) continue
    const entry: WarEntry = { name }
    if (source.id !== null && source.id !== undefined && String(source.id).trim() !== '') {
      entry.id = source.id as Id
    }
    if (typeof source.start === 'string' && source.start.trim() !== '') entry.start = source.start
    if (typeof source.end === 'string' && source.end.trim() !== '') entry.end = source.end
    if (typeof source.raw === 'string' && source.raw.trim() !== '') entry.raw = source.raw
    if (
      source.message_id !== null &&
      source.message_id !== undefined &&
      String(source.message_id).trim() !== ''
    ) {
      entry.message_id = source.message_id as Id
    }
    rows.push(entry)
  }
  return rows
}

/** Identity for replacing or removing a player: Discord id first, else lower-case alias. */
export function sameAbsencePlayer(
  a: WarEntry | null | undefined,
  b: WarEntry | null | undefined,
): boolean {
  const idA = readId(a)
  const idB = readId(b)
  if (idA !== null && idB !== null) return idA === idB
  const nameA = readName(a).toLowerCase()
  return nameA !== '' && nameA === readName(b).toLowerCase()
}

/** Replaces the same player's entry, then appends the new one at the end. */
export function addAbsenceEntry(
  entries: readonly WarEntry[] | null | undefined,
  entry: WarEntry,
): WarEntry[] {
  const base = normaliseAbsenceEntries(entries)
  const next = normaliseAbsenceEntries([entry])[0]
  if (!next) return base
  return [...base.filter((item) => !sameAbsencePlayer(item, next)), next]
}

/** Removes every entry belonging to the target player's identity. */
export function removeAbsenceEntry(
  entries: readonly WarEntry[] | null | undefined,
  target: WarEntry,
): WarEntry[] {
  return normaliseAbsenceEntries(entries).filter((item) => !sameAbsencePlayer(item, target))
}

/** Team name for a war channel, as the page and the list both display it. */
export function absenceTeamName(channelId: Id, teams: readonly Team[] | null | undefined): string {
  const key = cleanId(channelId)
  if (key === null) return 'War channel'
  for (const team of teams ?? []) {
    if (!team) continue
    if (cleanId(team.war_channel_id) === key && team.name && team.name.trim() !== '') {
      return team.name
    }
  }
  return `War channel ${key}`
}

function sourceOf(entry: WarEntry, status: AbsenceStatus): AbsenceSource {
  if (status === 'manual') return 'manual'
  const messageId = (entry as { message_id?: unknown }).message_id
  return messageId !== null && messageId !== undefined && String(messageId).trim() !== ''
    ? 'discord'
    : 'dashboard'
}

const STATUS_RANK: Record<AbsenceStatus, number> = {
  active: 0,
  upcoming: 1,
  manual: 2,
  ended: 3,
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Flattens every war row's absent list into display rows. Ended entries are hidden; the
 * rest are ordered active → upcoming → manual, then by start time and alias name. Inactive
 * war rows are included: the bot keeps between-wars absences there.
 */
export function listAbsences(input: ListAbsencesInput): AbsenceRow[] {
  const zone = effectiveTimezone(input.tz)
  const when = toMs(input.now ?? Date.now())
  const teamNames = new Map<string, string>()
  for (const team of input.teams ?? []) {
    if (!team) continue
    const key = cleanId(team.war_channel_id)
    if (key !== null && team.name && team.name.trim() !== '' && !teamNames.has(key)) {
      teamNames.set(key, team.name)
    }
  }

  const rows: AbsenceRow[] = []
  for (const war of input.wars ?? []) {
    if (!war) continue
    const channelKey = cleanId(war.channel_id)
    if (channelKey === null) continue
    const teamName = teamNames.get(channelKey) ?? `War channel ${channelKey}`
    for (const entry of normaliseAbsenceEntries(war.absent_list)) {
      const status = absenceStatus(entry, when)
      if (status === 'ended') continue
      const dated = status !== 'manual'
      const start = parseTime(entry.start) === null ? null : (entry.start as string)
      const end = parseTime(entry.end) === null ? null : (entry.end as string)
      const rawId = entry.id
      const discordId =
        rawId !== null && rawId !== undefined && String(rawId).trim() !== '' ? rawId : null
      rows.push({
        channelId: channelKey,
        teamName,
        entry,
        name: entry.name,
        discordId,
        start,
        end,
        days: dated ? periodDays(entry.start, entry.end, zone) : null,
        status,
        source: sourceOf(entry, status),
        period: dated ? formatAbsencePeriod(entry.start, entry.end, zone) : '',
      })
    }
  }

  rows.sort((a, b) => {
    const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status]
    if (rank !== 0) return rank
    const startA = parseTime(a.start) ?? Number.POSITIVE_INFINITY
    const startB = parseTime(b.start) ?? Number.POSITIVE_INFINITY
    if (startA !== startB) return startA < startB ? -1 : 1
    return (
      compareText(a.name.toLowerCase(), b.name.toLowerCase()) ||
      compareText(a.channelId, b.channelId)
    )
  })
  return rows
}
