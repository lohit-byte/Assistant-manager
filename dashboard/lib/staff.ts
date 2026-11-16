import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { canManageGuild, fetchDiscordGuilds, type DiscordGuild } from './discord.ts'

/**
 * Proof of a successful staff check, kept for a week: Supabase token refreshes
 * drop `provider_token`, and without the hint /choose would stop working for
 * staff until they sign in again. It grants nothing — both doors are protected.
 */
export const STAFF_COOKIE = 'dsh_staff'
export const STAFF_COOKIE_MAX_AGE = 604_800

export type StaffCheck = 'staff' | 'player' | 'unknown'

/**
 * "Server staff" for the two-door chooser: the viewer can manage at least one
 * guild that also has the bot (a row in the `guilds` table).
 *
 * Three outcomes keep the re-check honest:
 *  - 'staff' / 'player': Discord answered and the guild intersection is known;
 *  - 'unknown': the check could not run (no provider token, Discord or DB error).
 *    Callers treat unknown as "not staff" but may fall back to the short-lived
 *    staff cookie set by the last successful callback check.
 */
export async function checkServerStaff(
  supabase: SupabaseClient,
  session?: Session | null,
): Promise<StaffCheck> {
  if (session === null) return 'unknown'

  let providerToken = session?.provider_token
  if (providerToken === undefined) {
    const { data } = await supabase.auth.getSession()
    providerToken = data.session?.provider_token ?? null
  }
  if (!providerToken) return 'unknown'

  let guilds: DiscordGuild[]
  try {
    guilds = await fetchDiscordGuilds(providerToken)
  } catch {
    return 'unknown'
  }

  const manageableGuildIds = guilds.filter(canManageGuild).map((guild) => guild.id)
  if (manageableGuildIds.length === 0) return 'player'

  const { data, error } = await supabase
    .from('guilds')
    .select('guild_id')
    .in('guild_id', manageableGuildIds)
  if (error) return 'unknown'

  const botGuildIds = new Set((data ?? []).map((row) => String(row.guild_id)))
  return manageableGuildIds.some((guildId) => botGuildIds.has(guildId)) ? 'staff' : 'player'
}
