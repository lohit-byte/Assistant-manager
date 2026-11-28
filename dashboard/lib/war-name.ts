import type { War } from './types'

/** Matches the `wars.name` column comment; the API keeps the same cap. */
export const WAR_NAME_MAX = 60

/**
 * The label a staff member typed, or null for "no name". The war start, phase
 * and duration are never touched here — Discord stays the clock's source.
 */
export function normaliseWarName(raw: string): string | null {
  const trimmed = raw.trim()
  return trimmed ? trimmed.slice(0, WAR_NAME_MAX) : null
}

/**
 * A name belongs to the war it was set for: it is stored next to that war's
 * `war_start`. The bot rebases `war_start` when it starts the next war on the
 * same channel, so a stale label hides instead of renaming the new war.
 */
export function warDisplayName(
  war: Pick<War, 'name' | 'name_war_start' | 'war_start'>,
): string | null {
  if (!war.name || !war.name_war_start || !war.war_start) return null
  const named = new Date(war.name_war_start).getTime()
  const started = new Date(war.war_start).getTime()
  if (Number.isNaN(named) || Number.isNaN(started)) return null
  return named === started ? war.name : null
}
