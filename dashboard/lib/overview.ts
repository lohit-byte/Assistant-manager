import type { AttendanceRow, AttendanceSummary } from './attendance'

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
