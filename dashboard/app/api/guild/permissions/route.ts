import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { buildGuildAccess, normalizeDiscordId, parseStaffTier } from '@/lib/permissions'
import {
  getCreatorDiscordIds,
  isCreatorDiscordId,
  readGuildOwnerDiscordId,
} from '@/lib/permissions-server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { callerKey, rateLimit } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

/**
 * The signed-in viewer's effective access to one server (GuildAccess).
 *
 * Access is decided server-side from the session identity, `guild_members` (the
 * Discord Administrator / Manage Server mirror) and `guild_staff` (owner
 * appointments). The browser never names a Discord id. Rows a viewer may not
 * read degrade to "no row": a missing `guild_staff` table (migration not yet
 * applied) is not an error, it just means nobody has been appointed yet.
 */
export async function GET(request: Request) {
  const guildId = normalizeDiscordId(new URL(request.url).searchParams.get('guildId'))
  if (!guildId) {
    return NextResponse.json({ error: 'Invalid server id.' }, { status: 400, headers: NO_STORE })
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return NextResponse.json(
      { error: 'Sign in with Discord first.' },
      { status: 401, headers: NO_STORE },
    )
  }

  const limit = rateLimit(`guild-permissions:${callerKey(request, discordId)}`, 120, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'Too many requests.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  try {
    const service = createServiceClient()
    const isCreator = isCreatorDiscordId(discordId)

    const member = await service
      .from('guild_members')
      .select('is_staff')
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .maybeSingle()
    if (member.error) throw new Error(member.error.message)

    // Creators keep owner-level access on every server the bot knows about; an
    // ordinary viewer must at least be a member of the server.
    const owner = await readGuildOwnerDiscordId(service, guildId)
    if (!owner.known) {
      return NextResponse.json({ error: 'Server not found.' }, { status: 404, headers: NO_STORE })
    }
    const isOwner = owner.ownerDiscordId !== null && owner.ownerDiscordId === discordId
    if (!member.data && !isCreator && !isOwner) {
      return NextResponse.json(
        { error: 'You are not a member of that server.' },
        { status: 403, headers: NO_STORE },
      )
    }

    // Owner appointments. A pre-migration database has no table (42P01): that is
    // "no appointment", never a 500.
    const appointment = await service
      .from('guild_staff')
      .select('tier,features')
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .maybeSingle()
    if (appointment.error && appointment.error.code !== '42P01') {
      console.error('Could not read the staff appointment:', appointment.error.message)
    }
    const appointmentRow = (appointment.data as { tier: unknown; features: unknown } | null) ?? null

    const access = buildGuildAccess({
      guildId,
      discordId,
      ownerDiscordId: owner.ownerDiscordId,
      creatorIds: getCreatorDiscordIds(),
      tier: parseStaffTier(appointmentRow?.tier),
      staffFeatures: Array.isArray(appointmentRow?.features)
        ? (appointmentRow?.features as string[])
        : [],
      hasDiscordManage: member.data?.is_staff === true,
    })

    return NextResponse.json(access, { headers: NO_STORE })
  } catch (error) {
    console.error(
      'Could not build server access:',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json(
      { error: 'Could not load your permissions for that server.' },
      { status: 500, headers: NO_STORE },
    )
  }
}