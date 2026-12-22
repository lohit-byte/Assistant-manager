import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { callerKey, rateLimit } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface MembershipRow {
  guild_id_text: string
  is_staff: boolean | null
}

interface GuildRow {
  guild_id_text: string
  name: string | null
  icon: string | null
}

/**
 * The signed-in user's servers, read from `guild_members` instead of Discord.
 *
 * Discord's `/users/@me/guilds` needs the OAuth provider token, which Supabase does not
 * refresh — so every access-token refresh (~1 h) used to force a full re-authorization.
 * `guild_members` is kept current by the bot (startup, join/leave, role changes, five-minute
 * pass) and is the same table the RLS helpers authorize against, so this route cannot
 * widen access: it only reports rows that already exist for the caller's Discord id.
 *
 * The Discord id always comes from the Supabase session (immutable identity); the browser
 * can never name another user.
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 })
  }

  const limit = rateLimit(`guild-mine:${callerKey(request, discordId)}`, 60, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'Too many requests.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  try {
    const service = createServiceClient()
    const { data: memberships, error: memberError } = await service
      // int8 columns must be read as text: JSON numbers lose precision above 2^53,
      // which silently corrupts 18-digit Discord ids.
      .from('guild_members')
      .select('guild_id_text:guild_id::text,is_staff')
      .eq('discord_id', discordId)
    if (memberError) throw new Error(memberError.message)

    const rows = (memberships ?? []) as MembershipRow[]
    if (rows.length === 0) {
      return NextResponse.json({ guilds: [] }, { headers: { 'Cache-Control': 'no-store' } })
    }

    // Only servers the bot knows about can be displayed (guild_members is FK-bound to
    // guilds, so this is a display-data join, not an access decision).
    const { data: guildRows, error: guildError } = await service
      .from('guilds')
      .select('guild_id_text:guild_id::text,name,icon')
      .in(
        'guild_id',
        rows.map((row) => row.guild_id_text),
      )
    if (guildError) throw new Error(guildError.message)

    const staffById = new Map(rows.map((row) => [row.guild_id_text, row.is_staff === true]))
    const guilds = ((guildRows ?? []) as GuildRow[]).map((row) => ({
      id: row.guild_id_text,
      name: row.name ?? `Server ${row.guild_id_text}`,
      icon: row.icon ?? null,
      is_staff: staffById.get(row.guild_id_text) === true,
    }))

    return NextResponse.json({ guilds }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error(
      'Could not read guild memberships:',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json({ error: 'Could not load your servers.' }, { status: 500 })
  }
}