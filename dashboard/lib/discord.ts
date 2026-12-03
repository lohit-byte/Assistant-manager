import type { Session } from '@supabase/supabase-js'
import { isSnowflake } from './format'

/**
 * The Discord user id behind the Supabase session.
 *
 * Only the immutable provider identity is trusted (`auth.identities.identity_data->>'sub'`,
 * the same value the RLS helpers use). `user_metadata` is writable through
 * `supabase.auth.updateUser()`, so it is never an identity source here.
 */
export function getDiscordUserId(user: Session['user'] | null | undefined): string | null {
  if (!user) return null

  const identities = user.identities ?? []
  const candidates: unknown[] = [
    ...identities.filter((identity) => identity.provider === 'discord').map((identity) => identity.identity_data?.sub),
    ...identities.map((identity) => identity.identity_data?.sub),
  ]

  for (const candidate of candidates) {
    const value = typeof candidate === 'number' ? String(candidate) : candidate
    if (typeof value === 'string' && isSnowflake(value)) return value.trim()
  }
  return null
}

/** Backwards-compatible alias used by the server picker and dashboard shell. */
export function discordIdFromSession(user: Session['user'] | null | undefined): string | null {
  return getDiscordUserId(user)
}
