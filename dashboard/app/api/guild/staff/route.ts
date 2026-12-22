import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getDiscordUserId } from '@/lib/discord'
import {
  normalizeDiscordId,
  normalizeFeatureList,
  parseGuildStaffRow,
  parseStaffTier,
  validateAppointmentInput,
  visibleGuildStaff,
  type GuildStaffMember,
  type StaffTier,
} from '@/lib/permissions'
import {
  getCreatorDiscordIds,
  isCreatorDiscordId,
  readGuildOwnerDiscordId,
} from '@/lib/permissions-server'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

/** PostgREST columns for one guild_staff row, with int8 ids read as text. */
const STAFF_COLUMNS =
  'id,guild_id_text:guild_id::text,discord_id_text:discord_id::text,tier,features,appointed_by_text:appointed_by::text,appointed_at'

interface AliasMaps {
  /** lowercased alias name -> Discord id; used to resolve what the owner typed. */
  byAlias: Map<string, string>
  /** Discord id -> display alias; used to enrich staff rows. */
  byDiscordId: Map<string, string>
}

interface OwnerContext {
  discordId: string
  service: SupabaseClient
  ownerDiscordId: string | null
  creatorIds: string[]
}

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status, headers: NO_STORE })
}

function ok(body: Record<string, unknown>) {
  return NextResponse.json({ ok: true, ...body }, { headers: NO_STORE })
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json()
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * The signed-in requester, plus proof that they may manage staff in this guild.
 *
 * Only the Discord server owner (mirrored in guilds.owner_discord_id) and a
 * platform operator (CREATOR_DISCORD_IDS) may list, appoint, edit or remove
 * server staff. Everyone else gets 403; a signed-out caller gets 401.
 */
async function requireOwner(
  request: Request,
  guildId: string,
): Promise<OwnerContext | NextResponse> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) return fail(401, 'Sign in with Discord first.')

  let service: SupabaseClient
  try {
    service = createServiceClient()
  } catch (error) {
    console.error(
      'Service role is not configured for staff management:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Staff management is not configured. Try again later.')
  }

  try {
    const owner = await readGuildOwnerDiscordId(service, guildId)
    if (!owner.known) return fail(404, 'Server not found.')
    const isOwner = owner.ownerDiscordId !== null && owner.ownerDiscordId === discordId
    if (!isOwner && !isCreatorDiscordId(discordId)) {
      return fail(403, 'Only the server owner can manage staff.')
    }
    return {
      discordId,
      service,
      ownerDiscordId: owner.ownerDiscordId,
      creatorIds: getCreatorDiscordIds(),
    }
  } catch (error) {
    console.error(
      'Could not verify server ownership:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Could not verify server ownership. Try again.')
  }
}

async function readAliasMaps(service: SupabaseClient, guildId: string): Promise<AliasMaps> {
  const maps: AliasMaps = { byAlias: new Map(), byDiscordId: new Map() }
  const { data, error } = await service
    .from('aliases')
    .select('discord_id_text:discord_id::text,alias_name')
    .eq('guild_id', guildId)
    .order('alias_name', { ascending: true })
  if (error) throw new Error(error.message)

  for (const row of (data ?? []) as { discord_id_text: string | null; alias_name: string | null }[]) {
    const discordId = normalizeDiscordId(row.discord_id_text)
    const aliasName = typeof row.alias_name === 'string' ? row.alias_name.trim() : ''
    if (!discordId || !aliasName) continue
    if (!maps.byAlias.has(aliasName.toLowerCase())) {
      maps.byAlias.set(aliasName.toLowerCase(), discordId)
    }
    if (!maps.byDiscordId.has(discordId)) maps.byDiscordId.set(discordId, aliasName)
  }
  return maps
}

/** Map a PostgREST guild_staff row to the shape the dashboard uses. */
function toStaffMember(raw: unknown, aliases: AliasMaps): GuildStaffMember | null {
  const record = (raw ?? {}) as Record<string, unknown>
  const discordId = normalizeDiscordId(record.discord_id_text)
  return parseGuildStaffRow({
    id: record.id,
    guild_id: record.guild_id_text,
    discord_id: record.discord_id_text,
    tier: record.tier,
    features: record.features,
    appointed_by: record.appointed_by_text,
    appointed_at: record.appointed_at,
    alias_name: discordId ? (aliases.byDiscordId.get(discordId) ?? null) : null,
  })
}

function isProtectedTarget(discordId: string, context: OwnerContext): boolean {
  if (context.ownerDiscordId && discordId === context.ownerDiscordId) return true
  return context.creatorIds.includes(discordId)
}

function unavailable(): NextResponse {
  // The guild_staff table exists only after the phase-1 migration is applied.
  return fail(503, 'Staff appointments are not enabled yet. Apply the database migration first.')
}

function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01'
}

/**
 * GET /api/guild/staff?guildId= - the appointed staff of one server.
 * Owner/creator only. The server owner and creators are filtered out.
 */
export async function GET(request: Request) {
  const guildId = normalizeDiscordId(new URL(request.url).searchParams.get('guildId'))
  if (!guildId) return fail(400, 'Invalid server id.')

  const context = await requireOwner(request, guildId)
  if (context instanceof NextResponse) return context

  try {
    const aliases = await readAliasMaps(context.service, guildId)
    const listed = await context.service.from('guild_staff').select(STAFF_COLUMNS).eq('guild_id', guildId)
    if (isMissingTable(listed.error)) return ok({ staff: [] })
    if (listed.error) throw new Error(listed.error.message)

    const hidden = [...context.creatorIds]
    if (context.ownerDiscordId) hidden.push(context.ownerDiscordId)
    const members = ((listed.data ?? []) as unknown[])
      .map((row) => toStaffMember(row, aliases))
      .filter((member): member is GuildStaffMember => member !== null)
    return ok({ staff: visibleGuildStaff(members, hidden) })
  } catch (error) {
    console.error('Could not list staff:', error instanceof Error ? error.message : error)
    return fail(500, 'Could not load the staff list. Try again.')
  }
}

/**
 * POST /api/guild/staff - appoint a member from the alias list (or re-save an
 * existing appointment). Body: { guildId, aliasName, tier, features }.
 *
 * The alias is resolved to a Discord id server-side; the browser can never name
 * a Discord id directly. appointed_at keeps the original appointment date when
 * the row already exists, so an edit does not look like a fresh appointment.
 */
export async function POST(request: Request) {
  const body = await readBody(request)
  if (!body) return fail(400, 'Invalid request.')

  const validated = validateAppointmentInput(body)
  if (!validated.ok) return fail(400, validated.error)
  const input = validated.value

  const context = await requireOwner(request, input.guildId)
  if (context instanceof NextResponse) return context

  try {
    const aliases = await readAliasMaps(context.service, input.guildId)
    const targetDiscordId = aliases.byAlias.get(input.aliasName.toLowerCase())
    if (!targetDiscordId) {
      return fail(
        400,
        "That player is not in this server's alias list. Run !alias sync in Discord first.",
      )
    }
    if (isProtectedTarget(targetDiscordId, context)) {
      return fail(400, 'The server owner and platform operators cannot be appointed as staff.')
    }

    const existing = await context.service
      .from('guild_staff')
      .select('id')
      .eq('guild_id', input.guildId)
      .eq('discord_id', targetDiscordId)
      .maybeSingle()
    if (isMissingTable(existing.error)) return unavailable()
    if (existing.error) throw new Error(existing.error.message)

    const write = existing.data
      ? await context.service
          .from('guild_staff')
          .update({ tier: input.tier, features: input.features, appointed_by: context.discordId })
          .eq('guild_id', input.guildId)
          .eq('discord_id', targetDiscordId)
      : await context.service
          .from('guild_staff')
          .insert({
            guild_id: input.guildId,
            discord_id: targetDiscordId,
            tier: input.tier,
            features: input.features,
            appointed_by: context.discordId,
          })
    if (isMissingTable(write.error)) return unavailable()
    if (write.error) throw new Error(write.error.message)

    const saved = await context.service
      .from('guild_staff')
      .select(STAFF_COLUMNS)
      .eq('guild_id', input.guildId)
      .eq('discord_id', targetDiscordId)
      .maybeSingle()
    if (saved.error) throw new Error(saved.error.message)
    const member = toStaffMember(saved.data, aliases)
    if (!member) throw new Error('The saved appointment could not be read back.')
    return ok({ member })
  } catch (error) {
    console.error('Could not save the staff appointment:', error instanceof Error ? error.message : error)
    return fail(500, 'Could not save the appointment. Try again.')
  }
}

/**
 * PATCH /api/guild/staff - change the tier/features of an existing appointment.
 * Body: { guildId, discordId, tier, features }. No upsert: 404 when unappointed.
 */
export async function PATCH(request: Request) {
  const body = await readBody(request)
  if (!body) return fail(400, 'Invalid request.')

  const guildId = normalizeDiscordId(body.guildId)
  if (!guildId) return fail(400, 'Missing server id.')
  const discordId = normalizeDiscordId(body.discordId)
  if (!discordId) return fail(400, 'Pick a member from the alias list.')
  const tier = parseStaffTier(body.tier)
  if (!tier) return fail(400, 'Pick a tier: Admin, Helper or Staff.')
  const features = normalizeFeatureList(body.features)
  if (features.length === 0) return fail(400, 'Tick at least one feature.')

  const context = await requireOwner(request, guildId)
  if (context instanceof NextResponse) return context

  try {
    if (isProtectedTarget(discordId, context)) {
      return fail(400, 'The server owner and platform operators are not managed here.')
    }

    const write = await context.service
      .from('guild_staff')
      .update({ tier, features, appointed_by: context.discordId })
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .select(STAFF_COLUMNS)
      .maybeSingle()
    if (isMissingTable(write.error)) return unavailable()
    if (write.error) throw new Error(write.error.message)
    if (!write.data) return fail(404, 'That person is not appointed staff in this server.')

    const aliases = await readAliasMaps(context.service, guildId)
    const member = toStaffMember(write.data, aliases)
    if (!member) throw new Error('The saved appointment could not be read back.')
    return ok({ member })
  } catch (error) {
    console.error('Could not update the staff appointment:', error instanceof Error ? error.message : error)
    return fail(500, 'Could not update the appointment. Try again.')
  }
}

/**
 * DELETE /api/guild/staff - remove one appointment. Body or query:
 * { guildId, discordId }. 404 when the person is not appointed.
 */
export async function DELETE(request: Request) {
  const url = new URL(request.url)
  const body = await readBody(request)
  const guildId = normalizeDiscordId(body?.guildId ?? url.searchParams.get('guildId'))
  if (!guildId) return fail(400, 'Missing server id.')
  const discordId = normalizeDiscordId(body?.discordId ?? url.searchParams.get('discordId'))
  if (!discordId) return fail(400, 'Missing member id.')

  const context = await requireOwner(request, guildId)
  if (context instanceof NextResponse) return context

  try {
    if (isProtectedTarget(discordId, context)) {
      return fail(400, 'The server owner and platform operators are not managed here.')
    }

    const removed = await context.service
      .from('guild_staff')
      .delete()
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .select('id')
    if (isMissingTable(removed.error)) return unavailable()
    if (removed.error) throw new Error(removed.error.message)
    if (!removed.data || removed.data.length === 0) {
      return fail(404, 'That person is not appointed staff in this server.')
    }
    return ok({})
  } catch (error) {
    console.error('Could not remove the staff appointment:', error instanceof Error ? error.message : error)
    return fail(500, 'Could not remove the appointment. Try again.')
  }
}
