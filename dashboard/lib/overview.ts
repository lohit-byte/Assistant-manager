import type { AttendanceRow, AttendanceSummary } from './attendance'
import type { WarLog } from './types'

/**
 * Current-war numbers for the Overview KPI band.
 *
 * Everything here is derived from counters the bot already wrote (`attack_counts`, the missing
 * list and the absent list, folded into attendance rows). Nothing is estimated: "expected" is
 * the attack cap for the players who are not excused, "reported" is what the bot counted.
 */
export interface AttackProgress {
  /** Attacks the bot counted for players who are not excused. */
  reported: number
  /** Cap across the players who are not excused. */
  expected: number
  /** Expected minus reported, never negative. */
  owed: number
  /** Reported as a whole percent, clamped to 0..100. */
  percent: number
  /** Players still short of the cap (partial + none). */
  playersOwing: number
  done: number
  partial: number
  none: number
  excused: number
}

export function attackProgress(
  summary: AttendanceSummary,
  rows: readonly AttendanceRow[],
  required: number,
): AttackProgress {
  const cap = Number.isFinite(required) ? Math.max(0, required) : 0
  const expected = cap * (summary.done + summary.partial + summary.none)
  let reported = 0
  for (const row of rows) {
    if (row.status === 'excused') continue
    const attacks = Number.isFinite(row.attacks) ? Math.max(0, row.attacks) : 0
    reported += attacks
  }
  const owed = Math.max(0, expected - reported)
  const percent = expected > 0 ? Math.min(100, Math.round((reported / expected) * 100)) : 0

  return {
    reported,
    expected,
    owed,
    percent,
    playersOwing: summary.partial + summary.none,
    done: summary.done,
    partial: summary.partial,
    none: summary.none,
    excused: summary.excused,
  }
}

/* ------------------------------------------------------------- attack ribbon */

/** One logged report placed on the 48 h war ribbon. */
export interface RibbonPip {
  /** Minutes since the war started (0..2880). */
  atMin: number
  /** Attacks that report credited (usually 1..6). */
  count: number
}

export interface RibbonRow {
  alias: string
  discordId: string | null
  attacks: number
  required: number
  excused: boolean
  /** Logged reports, oldest first. Empty when the war log no longer holds the rows. */
  pips: RibbonPip[]
  /** Dated absence-channel windows that excuse this player, in war minutes. */
  absences: AbsenceBand[]
}

/** The whole war is a fixed 48 h window: defence 24 h, then attack 24 h. */
export const WAR_MINUTES = 48 * 60

function normaliseId(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const clean = String(value).trim()
  return clean || null
}

function normaliseName(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

/**
 * Put the war's `war_logs` rows on per-player timelines. A row matches by Discord id first
 * (the log's name can be stale after a rename) and by alias name otherwise. Logs outside the
 * 48 h window, malformed timestamps and zero/negative deltas are dropped rather than guessed.
 */
export function buildRibbonRows(
  rows: readonly AttendanceRow[],
  logs: readonly WarLog[],
  warStartMs: number,
  required: number,
  absentList?: unknown,
): RibbonRow[] {
  const byId = new Map<string, RibbonRow>()
  const byName = new Map<string, RibbonRow>()

  const ribbons: RibbonRow[] = rows.map((row) => {
    const ribbon: RibbonRow = {
      alias: row.alias,
      discordId: normaliseId(row.discordId),
      attacks: Number.isFinite(row.attacks) ? Math.max(0, row.attacks) : 0,
      required,
      excused: row.status === 'excused',
      pips: [],
      absences: [],
    }
    if (ribbon.discordId) byId.set(ribbon.discordId, ribbon)
    const name = normaliseName(row.alias)
    if (name) byName.set(name, ribbon)
    return ribbon
  })

  if (!Number.isFinite(warStartMs)) return ribbons

  for (const log of logs) {
    const created = log.created_at ? Date.parse(log.created_at) : NaN
    if (Number.isNaN(created)) continue

    const atMin = (created - warStartMs) / 60_000
    if (atMin < 0 || atMin > WAR_MINUTES) continue

    const count = Number(log.attacks)
    if (!Number.isFinite(count) || count <= 0) continue

    const logId = normaliseId(log.discord_id)
    const target = (logId ? byId.get(logId) : undefined) ?? byName.get(normaliseName(log.player_name))
    if (!target) continue

    target.pips.push({ atMin, count })
  }

  for (const ribbon of ribbons) ribbon.pips.sort((a, b) => a.atMin - b.atMin)

  // Dated absences become bands on the player's own row, matched by id first so a rename
  // between the absence post and the war board cannot lose the band.
  for (const band of absenceBands(absentList, warStartMs)) {
    const target =
      (band.discordId ? byId.get(band.discordId) : undefined) ??
      (band.name ? byName.get(normaliseName(band.name)) : undefined)
    if (target) target.absences.push(band)
  }
  for (const ribbon of ribbons) ribbon.absences.sort((a, b) => a.fromMin - b.fromMin)

  return ribbons
}

/* --------------------------------------------------------------- absences */

/** A dated absent-list entry, expressed in minutes from the war start. */
export interface AbsenceBand {
  name: string | null
  discordId: string | null
  fromMin: number
  toMin: number
}

/**
 * Only absence-channel entries carry a start/end period; manual `!war absent add` entries have
 * no dates and cannot be placed on the timeline, so they are skipped here (they still excuse the
 * player in the attendance table). Periods are clamped to the 48 h window and normalised when a
 * row somehow stores them backwards.
 */
export function absenceBands(absentList: unknown, warStartMs: number): AbsenceBand[] {
  if (!Array.isArray(absentList) || !Number.isFinite(warStartMs)) return []

  const bands: AbsenceBand[] = []
  for (const raw of absentList) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as { name?: unknown; id?: unknown; start?: unknown; end?: unknown }
    const start = typeof entry.start === 'string' ? Date.parse(entry.start) : NaN
    const end = typeof entry.end === 'string' ? Date.parse(entry.end) : NaN
    if (Number.isNaN(start) || Number.isNaN(end)) continue

    const from = Math.max(0, Math.min(WAR_MINUTES, (Math.min(start, end) - warStartMs) / 60_000))
    const to = Math.max(0, Math.min(WAR_MINUTES, (Math.max(start, end) - warStartMs) / 60_000))
    if (to <= from) continue

    bands.push({
      name: typeof entry.name === 'string' ? entry.name.trim() || null : null,
      discordId:
        typeof entry.id === 'string' || typeof entry.id === 'number'
          ? normaliseId(entry.id)
          : null,
      fromMin: from,
      toMin: to,
    })
  }
  return bands
}
