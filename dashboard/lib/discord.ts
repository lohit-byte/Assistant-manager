import type { Session } from '@supabase/supabase-js'
import { PERMISSION_ADMINISTRATOR, PERMISSION_MANAGE_GUILD } from './constants'
import { isSnowflake } from './format'

export interface DiscordGuild {
  id: string
  name: string
  icon: string | null
  owner?: boolean
  permissions: string
}

export class DiscordApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'DiscordApiError'
    this.status = status
  }
}

export async function fetchDiscordGuilds(providerToken: string): Promise<DiscordGuild[]> {
  const response = await fetch('https://discord.com/api/users/@me/guilds', {
    headers: { Authorization: `Bearer ${providerToken}` },
    cache: 'no-store',
  })

  if (!response.ok) {
    throw new DiscordApiError(
      response.status,
      response.status === 401
        ? 'The Discord session has expired. Please sign in again.'
        : `Discord returned ${response.status}.`,
    )
  }

  const data = (await response.json()) as DiscordGuild[]
  return Array.isArray(data) ? data : []
}

export function canManageGuild(guild: DiscordGuild): boolean {
  if (guild.owner) return true
  try {
    const permissions = BigInt(guild.permissions || '0')
    return (
      (permissions & PERMISSION_ADMINISTRATOR) === PERMISSION_ADMINISTRATOR ||
      (permissions & PERMISSION_MANAGE_GUILD) === PERMISSION_MANAGE_GUILD
    )
  } catch {
    return false
  }
}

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
