/**
 * Pure navigation visibility for the dashboard rail and the command palette.
 *
 * The approved model (docs/design/2026-12-06-owner-staff-permissions.md): Overview,
 * Settings, Billing, premium information and Help & Support are open to every
 * member; every other page needs the matching feature checkbox. Captains keep War,
 * Absences and Race for their own team, so those are reachable without a feature.
 *
 * Pure functions only (no React, no server code) so the node test runner can
 * import this module directly.
 */
import { canUseFeature, type Feature, type GuildAccess } from './permissions.ts'

/** What the rail needs to know about the viewer. */
export interface NavViewer {
  /** Effective access to this server; null until it has loaded. */
  access: GuildAccess | null
  /** The viewer captains at least one team (team-scoped War and Race only). */
  isCaptain: boolean
}

/**
 * Pages every member can open. These are never gated by a feature checkbox:
 * anyone may pay for the server or read the help library.
 */
export const MEMBER_SEGMENTS: readonly string[] = ['', '/settings', '/billing', '/help']

/**
 * Feature-gated pages. Server setup is also reachable through the Teams feature
 * because teams are managed inside the setup page.
 */
export const FEATURE_SEGMENTS: Record<string, readonly Feature[]> = {
  '/war': ['war'],
  '/absences': ['war'],
  '/race': ['race'],
  '/maze': ['maze'],
  '/aliases': ['aliases'],
  '/setup': ['server_setup', 'teams'],
}

/** Pages a captain keeps without an appointment (their own team's war, absences and race). */
export const CAPTAIN_SEGMENTS: readonly string[] = ['', '/war', '/absences', '/race', '/settings']

export interface NavItemLike {
  segment: string
}

export interface NavGroupLike<T extends NavItemLike> {
  label: string
  items: T[]
}

/** Build the viewer shape from the shell's access object and captain rows. */
export function navViewer(
  access: GuildAccess | null,
  captainTeamIds: readonly number[],
): NavViewer {
  return { access, isCaptain: captainTeamIds.length > 0 }
}

/**
 * Whether one route segment (after /dashboard/<guildId>) is visible. Unknown
 * segments are hidden rather than shown, so adding a page without a rule can
 * only keep it out of the rail.
 */
export function canSeeSegment(segment: string, viewer: NavViewer): boolean {
  if (MEMBER_SEGMENTS.includes(segment)) return true
  if (viewer.isCaptain && CAPTAIN_SEGMENTS.includes(segment)) return true
  const needed = FEATURE_SEGMENTS[segment]
  if (!needed) return false
  return needed.some((feature) => canUseFeature(viewer.access, feature))
}

/** Filter nav groups, dropping items the viewer may not open and empty groups. */
export function filterNavGroups<T extends NavItemLike>(
  groups: readonly NavGroupLike<T>[],
  viewer: NavViewer,
): NavGroupLike<T>[] {
  const visible: NavGroupLike<T>[] = []
  for (const group of groups) {
    const items = group.items.filter((item) => canSeeSegment(item.segment, viewer))
    if (items.length > 0) visible.push({ ...group, items })
  }
  return visible
}
