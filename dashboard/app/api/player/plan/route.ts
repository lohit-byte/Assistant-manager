import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { getMyIslandPlan, saveIslandPlan, setMyIslandPlanPings, type IslandEventRow } from '@/lib/player-data'
import { isPassActive } from '@/lib/player-trial'
import { ensurePlayerTrial } from '@/lib/player-trial-server'
import {
  IslandPlanError,
  planIsland,
  type IslandPlan,
} from '@/lib/island-plan'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ITEMS = ['gold', 'food', 'fight', 'breed', 'hatch', 'pvp'] as const

function integer(value: unknown, fallback: number | null = null): number | null {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.floor(parsed) : null
}

function collectedFrom(value: unknown): Partial<Record<(typeof ITEMS)[number], number>> {
  const result: Partial<Record<(typeof ITEMS)[number], number>> = {}
  if (!value || typeof value !== 'object') return result
  for (const item of ITEMS) {
    const raw = (value as Record<string, unknown>)[item]
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) result[item] = Math.floor(parsed)
  }
  return result
}

/**
 * Create or re-plan the signed-in player's island plan.
 *
 * The Discord id comes from the session only. The plan is recomputed here from
 * the event's ladder (never trusted from the client), so the bot pings the same
 * numbers the page showed.
 *
 * Body: `{ eventId, targetIndex, currentIndex?, collected?, bufferHours?, windowMinutes? }`.
 * `windowMinutes` is the player-corrected time left; without it the server uses
 * `event_end - now`.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return NextResponse.json(
      { error: 'sign_in_required', message: 'Sign in with Discord to plan your island.' },
      { status: 401 },
    )
  }

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'bad_request', message: 'Invalid JSON.' }, { status: 400 })
  }

  const eventId = integer(body.eventId)
  const targetIndex = integer(body.targetIndex)
  if (eventId === null || targetIndex === null || targetIndex < 1) {
    return NextResponse.json(
      { error: 'bad_request', message: 'eventId and targetIndex are required.' },
      { status: 400 },
    )
  }

  // The trial and every paid plan grant the same individual features. A
  // signed-in player with no pass history gets the one-time trial here too, so
  // arriving straight at an island page never hits the paywall on day one.
  const readPasses = () =>
    supabase.from('player_passes').select('*').eq('discord_id', discordId)

  let { data: passes, error: passError } = await readPasses()
  if (passError) {
    return NextResponse.json(
      { error: 'lookup_failed', message: 'Could not read your Player Pass.' },
      { status: 500 },
    )
  }
  if (!passes || passes.length === 0) {
    try {
      await ensurePlayerTrial(createServiceClient(), discordId)
      const retry = await readPasses()
      passes = retry.data ?? []
    } catch {
      // Service role unavailable: fall through to the paywall.
    }
  }
  const now = new Date()
  if (!(passes ?? []).some((pass) => isPassActive(pass, now))) {
    return NextResponse.json(
      {
        error: 'subscription_required',
        message: 'Please subscribe to enable premium features.',
      },
      { status: 403 },
    )
  }

  const { data: eventRow, error: eventError } = await supabase
    .from('island_events')
    .select('*')
    .eq('id', eventId)
    .eq('published', true)
    .limit(1)
    .maybeSingle()
  if (eventError || !eventRow) {
    return NextResponse.json(
      { error: 'event_not_found', message: 'That island event is not published.' },
      { status: 404 },
    )
  }
  const event = eventRow as IslandEventRow & { ladder: IslandEventRow['ladder'] }

  const bufferHours = Math.max(0, integer(body.bufferHours, 0) ?? 0)
  const currentIndex = integer(body.currentIndex, 1) ?? 1
  const collected = collectedFrom(body.collected)

  const serverWindow = Math.max(
    0,
    Math.floor((new Date(event.event_end).getTime() - now.getTime()) / 60_000),
  )
  const corrected = integer(body.windowMinutes)
  const windowMinutes =
    corrected === null ? serverWindow : Math.max(0, Math.min(corrected, serverWindow))

  let plan: IslandPlan
  try {
    plan = planIsland({
      ladder: event.ladder,
      targetIndex,
      windowMinutes,
      bufferMinutes: bufferHours * 60,
      currentIndex,
      collected,
    })
  } catch (error) {
    if (error instanceof IslandPlanError) {
      return NextResponse.json({ error: error.code, message: error.message }, { status: 400 })
    }
    return NextResponse.json(
      { error: 'plan_failed', message: 'Could not compute that plan.' },
      { status: 500 },
    )
  }

  try {
    const saved = await saveIslandPlan(supabase, {
      discordId,
      eventId,
      plan,
      snapshot: {
        current_index: currentIndex,
        collected,
        window_minutes: windowMinutes,
        buffer_minutes: bufferHours * 60,
      },
    })
    return NextResponse.json({ plan, saved })
  } catch (error) {
    return NextResponse.json(
      {
        error: 'save_failed',
        message: error instanceof Error ? error.message : 'Could not save your plan.',
      },
      { status: 500 },
    )
  }
}

/** Toggle the DMs for one existing plan. Body: `{ eventId, enabled }`. */
export async function PATCH(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return NextResponse.json({ error: 'sign_in_required' }, { status: 401 })
  }
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 })
  }
  const eventId = integer(body.eventId)
  if (eventId === null) {
    return NextResponse.json({ error: 'bad_request', message: 'eventId is required.' }, { status: 400 })
  }
  const existing = await getMyIslandPlan(supabase, discordId, eventId)
  if (!existing) {
    return NextResponse.json(
      { error: 'plan_not_found', message: 'Set your target node first.' },
      { status: 404 },
    )
  }
  try {
    await setMyIslandPlanPings(supabase, discordId, eventId, body.enabled !== false)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return NextResponse.json(
      {
        error: 'save_failed',
        message: error instanceof Error ? error.message : 'Could not save your setting.',
      },
      { status: 500 },
    )
  }
}
