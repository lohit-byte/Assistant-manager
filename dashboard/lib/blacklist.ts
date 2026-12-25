/** Blacklist enforcement shared by trial and checkout routes. */
import type { SupabaseClient } from '@supabase/supabase-js'

export const ACCOUNT_BLACKLISTED_MESSAGE = 'This account is blocked. Contact support.'
export const SERVER_BLACKLISTED_MESSAGE = 'This server is blocked. Contact support.'

/** true = blocked, false = not blocked, null = the lookup failed (fail closed). */
export async function isUserBlacklisted(
  service: SupabaseClient,
  discordId: string,
): Promise<boolean | null> {
  const { data, error } = await service
    .from('users')
    .select('is_blacklisted')
    .eq('discord_id', discordId)
    .limit(1)
  if (error) return null
  const row = ((data ?? []) as Array<{ is_blacklisted?: boolean | null }>)[0]
  return row?.is_blacklisted === true
}
