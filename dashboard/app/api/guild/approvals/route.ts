import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getDiscordUserId } from '@/lib/discord'
import {
  approvalPayloadTooLarge,
  canRequestApproval,
  parsePendingChange,
  splitApprovals,
  validateApprovalRequest,
  type ApprovalRequester,
  type PendingChange,
} from '@/lib/approvals'
import { FEATURES, normalizeFeatureList, normalizeDiscordId } from '@/lib/permissions'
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

/** PostgREST columns for one pending_changes row, with int8 ids read as text. */
const APPROVAL_COLUMNS =
  'id,guild_id_text:guild_id::text,actor_discord_id_text:actor_discord_id::text,kind,payload,summary,status,created_at,notified_at,decided_at,decided_by_text:decided_by::text,applied_at,error'

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status, headers: NO_STORE })
}

function ok(body: Record<string, unknown>) {
  return NextResponse.json({ ok: true, ...body }, { headers: NO_STORE })
}

function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01'
}

function unavailable(): NextResponse {
  return fail(503, 'Approvals are not enabled yet. Apply the database migration first.')
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Map a PostgREST pending_changes row to the shape the dashboard renders. */
function toPendingChange(raw: unknown): PendingChange | null {
  const record = (raw ?? {}) as Record<string, unknown>
  return parsePendingChange({
    id: record.id,
    guild_id: record.guild_id_text ?? record.guild_id,
    actor_discord_id: record.actor_discord_id_text ?? record.actor_discord_id,
    kind: record.kind,
    payload: record.payload,
    summary: record.summary,
    status: record.status,
    created_at: record.created_at,
    notified_at: record.notified_at,
    decided_at: record.decided_at,
    decided_by: record.decided_by_text ?? record.decided_by,
    applied_at: record.applied_at,
    error: record.error,
  })
}

interface GuildTeamRow {
  id: unknown
  war_channel_id: unknown
  race_channel_id: unknown
}

/**
 * The guild's teams with the channel each one owns. A pre-race-migration
 * database has no race_channel_id column (42703): fall back to the war channel
 * instead of failing the whole request.
 */
async function readGuildTeams(
  service: SupabaseClient,
  guildId: string,
): Promise<GuildTeamRow[]> {
  const withRace = await service
    .from('teams')
    .select('id,war_channel_id,race_channel_id')
    .eq('guild_id', guildId)
  if (!withRace.error) return (withRace.data ?? []) as GuildTeamRow[]
  if (withRace.error.code !== '42703') throw new Error(withRace.error.message)
  const minimal = await service.from('teams').select('id,war_channel_id').eq('guild_id', guildId)
  if (minimal.error) throw new Error(minimal.error.message)
  return ((minimal.data ?? []) as Array<{ id: unknown; war_channel_id: unknown }>).map((row) => ({
    ...row,
    race_channel_id: null,
  }))
}

interface OwnerContext {
  discordId: string
  service: SupabaseClient
  ownerDiscordId: string | null
  creatorIds: string[]
}

/**
 * The signed-in requester, plus proof that they may read or decide approvals in
 * this guild: the Discord server owner (mirrored in guilds.owner_discord_id) or a
 * platform operator (CREATOR_DISCORD_IDS). Signed out gets 401, anyone else 403.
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
      'Service role is not configured for approvals:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Approvals are not configured. Try again later.')
  }

  try {
    const owner = await readGuildOwnerDiscordId(service, guildId)
    if (!owner.known) return fail(404, 'Server not found.')
    const isOwner = owner.ownerDiscordId !== null && owner.ownerDiscordId === discordId
    if (!isOwner && !isCreatorDiscordId(discordId)) {
      return fail(403, 'Only the server owner can see approval requests.')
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

interface RequesterContext extends OwnerContext {
  requester: ApprovalRequester
}

/**
 * POST /api/guild/approvals - queue one sensitive action for the owner.
 *
 * Body: { guildId, kind, payload, summary }. The caller must be a real member of
 * the server; the owner/creator bypass the queue entirely (409, their UI writes
 * directly). Permission is decided per kind from the appointment's feature ticks
 * and the caller's captaincies. The row is inserted with the service role and
 * notified_at left NULL: the bot's dispatch loop DMs the owner.
 */
export async function POST(request: Request) {
  const body = await readBody(request)
  if (!body) return fail(400, 'Invalid request.')

  const validated = validateApprovalRequest(body)
  if (!validated.ok) return fail(400, validated.error)
  const input = validated.value
  if (approvalPayloadTooLarge(input.payload)) {
    return fail(400, 'The action details are too large.')
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) return fail(401, 'Sign in with Discord first.')

  const limit = rateLimit(`guild-approvals-request:${callerKey(request, discordId)}`, 30, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { ok: false, error: 'Too many requests.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  let service: SupabaseClient
  try {
    service = createServiceClient()
  } catch (error) {
    console.error(
      'Service role is not configured for approvals:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Approvals are not configured. Try again later.')
  }

  try {
    const owner = await readGuildOwnerDiscordId(service, input.guildId)
    if (!owner.known) return fail(404, 'Server not found.')
    const isOwner = owner.ownerDiscordId !== null && owner.ownerDiscordId === discordId
    const isCreator = isCreatorDiscordId(discordId)
    if (isOwner || isCreator) {
      // The owner's own UI writes directly; the queue is for everyone else.
      return fail(409, 'owner-actions-apply-directly')
    }

    const member = await service
      .from('guild_members')
      .select('is_staff')
      .eq('guild_id', input.guildId)
      .eq('discord_id', discordId)
      .maybeSingle()
    if (member.error) throw new Error(member.error.message)
    if (!member.data) return fail(403, 'You are not a member of that server.')
    const hasDiscordManage = member.data.is_staff === true

    // Owner appointments: a missing guild_staff table (pre-migration) means no
    // appointment, never an error. The Discord Manage safety net holds every
    // feature, like the access model.
    const appointment = await service
      .from('guild_staff')
      .select('features')
      .eq('guild_id', input.guildId)
      .eq('discord_id', discordId)
      .maybeSingle()
    if (appointment.error && appointment.error.code !== '42P01') {
      console.error('Could not read the staff appointment:', appointment.error.message)
    }
    const appointmentRow = (appointment.data as { features: unknown } | null) ?? null
    const features = appointmentRow
      ? normalizeFeatureList(appointmentRow.features)
      : hasDiscordManage
        ? [...FEATURES]
        : []

    // Team scope: the caller's captaincies in this guild and the channels those
    // teams own, so a captain can queue their own team's destructive actions.
    const teamRows = await readGuildTeams(service, input.guildId)
    const guildTeamIds = new Set(
      teamRows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id)),
    )
    const captainies = await service
      .from('team_captains')
      .select('team_id')
      .eq('discord_id', discordId)
    if (captainies.error && captainies.error.code !== '42P01') {
      throw new Error(captainies.error.message)
    }
    const captainTeamIds = ((captainies.data ?? []) as Array<{ team_id: unknown }>)
      .map((row) => Number(row.team_id))
      .filter((id) => Number.isFinite(id) && guildTeamIds.has(id))
    const captainTeamSet = new Set(captainTeamIds)
    // reset_war_attacks is scoped to the war channel the team owns; the race
    // channel is not a war channel and grants nothing here.
    const captainChannelIds = teamRows
      .filter((row) => captainTeamSet.has(Number(row.id)))
      .map((row) =>
        row.war_channel_id === null || row.war_channel_id === undefined
          ? ''
          : String(row.war_channel_id),
      )
      .filter((id) => id !== '')

    const requester: ApprovalRequester = {
      isOwner: false,
      isCreator: false,
      features,
      captainTeamIds,
      captainChannelIds,
    }
    if (!canRequestApproval(requester, input.kind, input.payload)) {
      return fail(403, 'You do not have permission to request that change.')
    }

    const inserted = await service
      .from('pending_changes')
      // notified_at stays NULL: the bot's dispatch loop sends the owner DM.
      .insert({
        guild_id: input.guildId,
        actor_discord_id: discordId,
        kind: input.kind,
        payload: input.payload,
        summary: input.summary,
      })
      .select(APPROVAL_COLUMNS)
      .maybeSingle()
    if (isMissingTable(inserted.error)) return unavailable()
    if (inserted.error) throw new Error(inserted.error.message)

    const pending = toPendingChange(inserted.data)
    if (!pending) throw new Error('The queued change could not be read back.')
    return ok({ pending })
  } catch (error) {
    console.error(
      'Could not queue the approval request:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Could not send that request to the owner. Try again.')
  }
}

/**
 * GET /api/guild/approvals?guildId= - owner/creator only. Pending requests
 * first, then the settled history, in the shape the Approvals card renders.
 * A pre-migration database (no pending_changes table) is an empty queue, not a 500.
 */
export async function GET(request: Request) {
  const guildId = normalizeDiscordId(new URL(request.url).searchParams.get('guildId'))
  if (!guildId) return fail(400, 'Invalid server id.')

  const context = await requireOwner(request, guildId)
  if (context instanceof NextResponse) return context

  const limit = rateLimit(`guild-approvals:${callerKey(request, context.discordId)}`, 120, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { ok: false, error: 'Too many requests.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  try {
    const listed = await context.service
      .from('pending_changes')
      .select(APPROVAL_COLUMNS)
      .eq('guild_id', guildId)
      .order('created_at', { ascending: false })
    if (isMissingTable(listed.error)) return ok({ pending: [], history: [] })
    if (listed.error) throw new Error(listed.error.message)

    const changes = ((listed.data ?? []) as unknown[])
      .map((row) => toPendingChange(row))
      .filter((change): change is PendingChange => change !== null)
    return ok(splitApprovals(changes))
  } catch (error) {
    console.error(
      'Could not read approvals:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Could not load the approval queue. Try again.')
  }
}

/**
 * PATCH /api/guild/approvals - the owner's decision.
 *
 * Body: { guildId, id, decision: 'approve' | 'reject' }. Owner/creator only.
 * The update is conditional on status='pending' (a second click or an expired
 * row is a 404). The bot applies approved rows; this route only sets the decision.
 */
export async function PATCH(request: Request) {
  const body = await readBody(request)
  if (!body) return fail(400, 'Invalid request.')

  const guildId = normalizeDiscordId(body.guildId)
  if (!guildId) return fail(400, 'Missing server id.')
  const id = Number(body.id)
  if (!Number.isInteger(id) || id <= 0) return fail(400, 'Missing request id.')
  const decision = body.decision
  if (decision !== 'approve' && decision !== 'reject') {
    return fail(400, 'Pick Accept or Reject.')
  }

  const context = await requireOwner(request, guildId)
  if (context instanceof NextResponse) return context

  const limit = rateLimit(`guild-approvals-decide:${callerKey(request, context.discordId)}`, 60, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { ok: false, error: 'Too many requests.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  try {
    const updated = await context.service
      .from('pending_changes')
      .update({
        status: decision === 'approve' ? 'approved' : 'rejected',
        decided_at: new Date().toISOString(),
        decided_by: context.discordId,
      })
      .eq('id', id)
      .eq('guild_id', guildId)
      .eq('status', 'pending')
      .select(APPROVAL_COLUMNS)
      .maybeSingle()
    if (isMissingTable(updated.error)) return unavailable()
    if (updated.error) throw new Error(updated.error.message)
    if (!updated.data) return fail(404, 'That request is no longer pending.')

    const pending = toPendingChange(updated.data)
    if (!pending) throw new Error('The decision could not be read back.')
    return ok({ pending })
  } catch (error) {
    console.error(
      'Could not save the approval decision:',
      error instanceof Error ? error.message : error,
    )
    return fail(500, 'Could not save that decision. Try again.')
  }
}
