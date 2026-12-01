import type { PlayerPassRow } from './player-data.ts'

/** Free Player Pass trial length. The bot only checks `expires_at`, so this is the single knob. */
export const TRIAL_DAYS = 14

const TRIAL_REF_PREFIX = 'trial:'
const DAY_MS = 86_400_000

export interface TrialPassInsert {
  discord_id: string
  kind: 'player_monthly'
  status: 'active'
  source: 'manual'
  external_ref: string
  starts_at: string
  expires_at: string
}

/**
 * The `(source, external_ref)` unique index is what makes the trial exactly once
 * per player: this ref can only be inserted for one Discord id.
 */
export function trialExternalRef(discordId: string): string {
  return `${TRIAL_REF_PREFIX}${discordId.replace(/\D/g, '')}`
}

/** The row inserted on a player's first hub visit. No DDL: existing columns only. */
export function buildTrialPass(discordId: string, startsAt: Date): TrialPassInsert {
  const expiresAt = new Date(startsAt.getTime() + TRIAL_DAYS * DAY_MS)
  return {
    discord_id: discordId.replace(/\D/g, ''),
    kind: 'player_monthly',
    status: 'active',
    source: 'manual',
    external_ref: trialExternalRef(discordId),
    starts_at: startsAt.toISOString(),
    expires_at: expiresAt.toISOString(),
  }
}

export function isTrialPass(pass: Pick<PlayerPassRow, 'source' | 'external_ref'>): boolean {
  return (
    pass.source === 'manual' &&
    typeof pass.external_ref === 'string' &&
    pass.external_ref.startsWith(TRIAL_REF_PREFIX)
  )
}

/** True when the pass grants access right now. Unreadable dates fail closed. */
export function isPassActive(
  pass: Pick<PlayerPassRow, 'status' | 'expires_at'>,
  now: Date,
): boolean {
  if (pass.status !== 'active') return false
  if (!pass.expires_at) return true
  const expires = new Date(pass.expires_at).getTime()
  return Number.isFinite(expires) && expires > now.getTime()
}

/** Whole days until `expires_at`, clamped at 0; null when there is no readable expiry. */
export function trialDaysLeft(
  expiresAt: string | null | undefined,
  now: Date,
): number | null {
  if (!expiresAt) return null
  const expires = new Date(expiresAt).getTime()
  if (!Number.isFinite(expires)) return null
  return Math.max(0, Math.ceil((expires - now.getTime()) / DAY_MS))
}
