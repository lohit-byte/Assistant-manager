/**
 * Server-only creator allowlist for the approved owner / staff / team permission
 * model (docs/design/2026-12-06-owner-staff-permissions.md).
 *
 * SET ON THE DEPLOYMENT: `CREATOR_DISCORD_IDS` (comma-separated Discord ids) in
 * Vercel -> Project -> Settings -> Environment Variables. It must be a plain
 * server-side variable: never rename it to `NEXT_PUBLIC_*`, or Next.js would bake
 * the allowlist into the browser bundle. The bot host sets the same variable
 * (falling back to `DEVELOPER_IDS`); the dashboard reads only this one.
 *
 * Fail closed: unset, empty or malformed values yield an empty list, which simply
 * means "no creator overrides" - the owner of each server still works normally.
 * This module stays dependency-free (no Supabase, no next/headers) so the pure
 * parser can be unit-tested with `node --test`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeDiscordId } from './permissions.ts'

/**
 * Parse a comma-separated Discord-id list. Whitespace is trimmed, entries that
 * are not plain decimal ids are dropped, and duplicates collapse. An empty or
 * non-string input gives an empty list (fail closed).
 */
export function parseCreatorDiscordIds(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return []
  const ids: string[] = []
  for (const part of raw.split(',')) {
    const id = normalizeDiscordId(part)
    if (!id || ids.includes(id)) continue
    ids.push(id)
  }
  return ids
}

/** The creator ids configured for this deployment (server-side env only). */
export function getCreatorDiscordIds(): string[] {
  return parseCreatorDiscordIds(process.env.CREATOR_DISCORD_IDS)
}

/** True when this Discord id is a platform operator (the creator tier). */
export function isCreatorDiscordId(discordId: string | null | undefined): boolean {
  const id = normalizeDiscordId(discordId)
  if (!id) return false
  return getCreatorDiscordIds().includes(id)
}

/**
 * Read the mirrored Discord owner id for one guild.
 *
 * `guilds.owner_discord_id` only exists after the phase-1 SQL migration has been
 * applied. Selecting a missing column fails with Postgres 42703, so this retries
 * without it and reports "no owner known" instead of failing the caller. The
 * dashboard must keep working on a database that has not been migrated yet.
 */
export async function readGuildOwnerDiscordId(
  service: SupabaseClient,
  guildId: string,
): Promise<{ known: boolean; ownerDiscordId: string | null }> {
  const withOwner = await service
    .from('guilds')
    .select('owner_text:owner_discord_id::text')
    .eq('guild_id', guildId)
    .maybeSingle()

  if (!withOwner.error) {
    const row = (withOwner.data as { owner_text: string | null } | null) ?? null
    return { known: row !== null, ownerDiscordId: row?.owner_text ?? null }
  }
  if (withOwner.error.code !== '42703') {
    throw new Error(withOwner.error.message)
  }

  // Pre-migration database: the guild may still exist, the owner column does not.
  const withoutOwner = await service
    .from('guilds')
    .select('guild_id')
    .eq('guild_id', guildId)
    .maybeSingle()
  if (withoutOwner.error) throw new Error(withoutOwner.error.message)
  return { known: withoutOwner.data !== null, ownerDiscordId: null }
}
