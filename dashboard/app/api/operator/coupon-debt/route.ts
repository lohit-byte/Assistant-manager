import { NextResponse } from 'next/server'
import { settleCouponDebt } from '@/lib/coupon-debt'
import { getDiscordUserId } from '@/lib/discord'
import { isSnowflake } from '@/lib/format'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** An operator settles a handful of accounts per minute at most. */
const SETTLE_PER_MINUTE = 20

/** The console lists open debts; older pages stay in the database for the record. */
const MAX_OPEN_DEBTS = 200

/** A row of public.player_pass_coupon_debt as PostgREST returns it. */
interface DebtRowRecord {
  id: string | number
  discord_id: string | number | null
  coupon_id: string | null
  external_ref: string | null
  order_id: string | null
  plan_id: string | null
  amount_usd: number | string | null
  reason: string | null
  detail: Record<string, unknown> | null
  created_at: string
}

interface DebtRow {
  id: string
  discord_id: string
  coupon_id: string | null
  external_ref: string | null
  order_id: string | null
  plan_id: string | null
  amount_usd: number
  reason: string
  detail: Record<string, unknown> | null
  created_at: string
}

/** int8 arrives as a JSON number and loses snowflake precision; the cast keeps it exact. */
function serializeDebt(row: DebtRowRecord): DebtRow {
  return {
    id: String(row.id),
    discord_id: String(row.discord_id ?? ''),
    coupon_id: row.coupon_id ?? null,
    external_ref: row.external_ref ?? null,
    order_id: row.order_id ?? null,
    plan_id: row.plan_id ?? null,
    amount_usd: Math.round((Number(row.amount_usd ?? 0) || 0) * 100) / 100,
    reason: row.reason ?? '',
    detail: row.detail ?? null,
    created_at: row.created_at,
  }
}

/**
 * The signed-in operator behind the request, or the response to send instead.
 * Same shape as the coupon routes: auth first, then the operator tier.
 */
async function authorize(
  supabase: SupabaseClient,
): Promise<
  | { ok: true; discordId: string; supabase: SupabaseClient }
  | { ok: false; response: NextResponse }
> {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return { ok: false, response: NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 }) }
  }

  // The table's RLS policy and the settle function both re-check this; here it
  // only turns a silent empty list into an honest answer.
  const { data: isOperator, error } = await supabase.rpc('player_is_admin')
  if (error) {
    console.error('Could not check the operator tier:', error.message)
    return {
      ok: false,
      response: NextResponse.json({ error: 'Could not verify operator access. Try again.' }, { status: 500 }),
    }
  }
  if (isOperator !== true) {
    // Deliberately quiet: the page shows "Operators only", not an error.
    return { ok: false, response: NextResponse.json({ error: 'Operators only.' }, { status: 403 }) }
  }

  return { ok: true, discordId, supabase }
}

/** Open coupon debts, newest first. Read with the authenticated client so RLS applies. */
export async function GET() {
  try {
    const supabase = await createClient()
    const auth = await authorize(supabase)
    if (!auth.ok) return auth.response

    const { data, error } = await supabase
      .from('player_pass_coupon_debt')
      .select(
        // safeFetch turns every 16+ digit JSON number into a string before parse,
        // so the snowflake arrives exact even though the column is int8.
        'id,discord_id,coupon_id,external_ref,order_id,plan_id,amount_usd,reason,detail,created_at',
      )
      .is('settled_at', null)
      .order('created_at', { ascending: false })
      .limit(MAX_OPEN_DEBTS)

    if (error) {
      console.error('Could not list coupon debts:', error.message)
      return NextResponse.json({ error: 'Could not load the coupon debts. Try again.' }, { status: 500 })
    }

    const debts = ((data ?? []) as unknown as DebtRowRecord[]).map(serializeDebt)
    return NextResponse.json({ debts })
  } catch (error) {
    console.error('Coupon debt list failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not load the coupon debts. Try again.' }, { status: 500 })
  }
}

/**
 * Settle every open debt of one Discord account. Only a real operator reaches
 * the function; the database checks the same thing again before it writes.
 */
export async function POST(request: Request) {
  try {
    let body: { discordId?: unknown; note?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const discordId = typeof body.discordId === 'string' ? body.discordId.trim() : ''
    if (!isSnowflake(discordId)) {
      return NextResponse.json({ error: 'Enter a valid Discord user ID (17–20 digits).' }, { status: 400 })
    }

    const supabase = await createClient()
    const auth = await authorize(supabase)
    if (!auth.ok) return auth.response

    const limit = rateLimit(
      'coupon-debt-settle:' + callerKey(request, auth.discordId),
      SETTLE_PER_MINUTE,
      60_000,
    )
    if (!limit.ok) {
      return NextResponse.json(
        { error: 'Too many settle attempts. Try again in a minute.' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
      )
    }

    const rawNote = typeof body.note === 'string' ? body.note.trim() : ''
    const note = rawNote ? rawNote.slice(0, 500) : null

    const result = await settleCouponDebt(auth.supabase, discordId, note)
    if (!result.ok) {
      if (result.error === 'forbidden') {
        return NextResponse.json({ error: 'Operators only.' }, { status: 403 })
      }
      console.error('Could not settle the coupon debt:', result.error ?? 'unknown error')
      return NextResponse.json({ error: 'Could not settle the coupon debt. Try again.' }, { status: 500 })
    }

    console.log('Coupon debt settled', { discordId, settled: result.settled })
    return NextResponse.json({ ok: true, settled: result.settled, amountUsd: result.amountUsd })
  } catch (error) {
    console.error('Coupon debt settle failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not settle the coupon debt. Try again.' }, { status: 500 })
  }
}
