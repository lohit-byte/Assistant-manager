import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { callerKey, rateLimit } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Discord permission bits: Administrator (0x8), Manage Server (0x20). */
const PERMISSION_ADMINISTRATOR = BigInt(0x8)
const PERMISSION_MANAGE_GUILD = BigInt(0x20)

interface DiscordGuildPayload {
  id?: unknown
  permissions?: unknown
  owner?: unknown
}

function isStaff(guild: DiscordGuildPayload): boolean {
  if (guild.owner === true) return true
  try {
    const permissions = BigInt(String(guild.permissions ?? '0'))
    return (
      (permissions & PERMISSION_ADMINISTRATOR) === PERMISSION_ADMINISTRATOR ||
      (permissions & PERMISSION_MANAGE_GUILD) === PERMISSION_MANAGE_GUILD
    )
  } catch {
    return false
  }
}

/**
 * Record which Discord servers the signed-in user belongs to in `guild_members`.
 *
 * The dashboard talks to Postgres as the signed-in user, so row-level security
 * needs to know that user's servers. The bot keeps this table in sync in the
 * background; this route lets the first dashboard load work immediately instead
 * of waiting for the next bot pass.
 *
 * The Discord id always comes from the Supabase session (immutable identity), and
 * the provider token is only used to read *that user's* guild list from Discord.
 * The browser can never decide which guilds it may see.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 })
  }

  const limit = rateLimit(`guild-sync:${callerKey(request, discordId)}`, 20, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'Too many requests.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  let providerToken = ''
  try {
    const body = (await request.json()) as { providerToken?: unknown }
    providerToken = typeof body.providerToken === 'string' ? body.providerToken : ''
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  if (!providerToken) {
    return NextResponse.json({ error: 'Missing Discord session.' }, { status: 400 })
  }

  let guilds: DiscordGuildPayload[]
  try {
    // The token must belong to the signed-in Discord user. Otherwise a token
    // leaked from another (staff) account would let this route mint is_staff rows
    // for the caller in every guild that account manages.
    // Both Discord calls only need the token, so send them together. The identity check
    // below still runs before the guild list is used for anything.
    const [meResponse, response] = await Promise.all([
      fetch('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${providerToken}` },
        cache: 'no-store',
      }),
      fetch('https://discord.com/api/users/@me/guilds', {
        headers: { Authorization: `Bearer ${providerToken}` },
        cache: 'no-store',
      }),
    ])
    const me = meResponse.ok
      ? ((await meResponse.json()) as { id?: unknown })
      : null
    if (!me || String(me.id) !== discordId) {
      return NextResponse.json(
        { error: 'Discord session does not match the signed-in user. Sign in again.' },
        { status: 401 },
      )
    }

    if (!response.ok) {
      return NextResponse.json(
        { error: 'Discord rejected the session. Sign in again.' },
        { status: 401 },
      )
    }
    const data = (await response.json()) as unknown
    guilds = Array.isArray(data) ? (data as DiscordGuildPayload[]) : []
  } catch {
    return NextResponse.json({ error: 'Could not reach Discord.' }, { status: 502 })
  }

  const candidateRows = guilds
    .filter((guild) => typeof guild.id === 'string' && /^\d+$/.test(guild.id))
    .map((guild) => ({
      guild_id: guild.id as string,
      discord_id: discordId,
      is_staff: isStaff(guild),
      updated_at: new Date().toISOString(),
    }))

  if (candidateRows.length === 0) {
    return NextResponse.json({ synced: 0, staffGuildIds: [] })
  }

  try {
    const service = createServiceClient()

    // `guild_members.guild_id` references `guilds`, and the user is usually in
    // many Discord servers the bot has never joined. Insert only the rows whose
    // guild the bot knows about, or one unknown guild would fail the whole batch.
    const { data: knownGuilds, error: guildError } = await service
      .from('guilds')
      .select('guild_id')
      .in('guild_id', candidateRows.map((row) => row.guild_id))
    if (guildError) throw new Error(guildError.message)

    const known = new Set(
      (knownGuilds ?? []).map((row) => String((row as { guild_id: string | number }).guild_id)),
    )
    const rows = candidateRows.filter((row) => known.has(row.guild_id))

    // `/users/@me/guilds` only exposes Administrator/Manage Server, while the bot
    // also treats the configured leader/co-lead/staff roles as staff. Never let
    // this route *downgrade* a row the bot marked as staff: member rows are
    // inserted with `ignoreDuplicates`, so an existing is_staff = true survives.
    const staffRows = rows.filter((row) => row.is_staff)
    const memberRows = rows.filter((row) => !row.is_staff)

    // The two upserts touch disjoint rows, so they can run together.
    const writes = await Promise.all([
      staffRows.length > 0
        ? service.from('guild_members').upsert(staffRows, { onConflict: 'guild_id,discord_id' })
        : null,
      memberRows.length > 0
        ? service
            .from('guild_members')
            .upsert(memberRows, { onConflict: 'guild_id,discord_id', ignoreDuplicates: true })
        : null,
    ])
    for (const result of writes) {
      if (result?.error) throw new Error(result.error.message)
    }

    return NextResponse.json({
      synced: rows.length,
      staffGuildIds: rows.filter((row) => row.is_staff).map((row) => row.guild_id),
    })
  } catch (error) {
    console.error(
      'Guild membership sync failed:',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json({ error: 'Could not sync server access.' }, { status: 500 })
  }

}
