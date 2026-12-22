import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import {
  COUPON_ERROR_MESSAGE,
  issueGuildPassCoupon,
  listGuildPassCoupons,
  type CouponError,
} from '@/lib/coupons'
import { COUPON_GIFTED_MONTHS_PER_YEAR, COUPON_EXPIRY_DAYS } from '@/lib/coupon-code'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** A staff member may issue or regenerate a handful of codes per minute. */
const ISSUE_PER_MINUTE = 10

const STATUS_BY_ERROR: Partial<Record<CouponError, number>> = {
  not_found: 404,
  disabled: 409,
  exhausted: 409,
  expired: 409,
  collision: 409,
  rate_limited: 429,
  unavailable: 503,
}

/**
 * Read the signed-in Discord user and prove they are staff of `guildId`.
 * Same check as the checkout routes: `guild_members.is_staff`.
 */
async function authorize(request: Request, guildId: string): Promise<
  | { ok: true; discordId: string }
  | { ok: false; response: NextResponse }
> {
  if (!/^\d+$/.test(guildId)) {
    return { ok: false, response: NextResponse.json({ error: 'Invalid request.' }, { status: 400 }) }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return { ok: false, response: NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 }) }
  }

  const service = createServiceClient()
  const { data: member, error } = await service
    .from('guild_members')
    .select('is_staff')
    .eq('guild_id', guildId)
    .eq('discord_id', discordId)
    .maybeSingle()
  if (error) {
    console.error('Could not check guild staff for coupons:', error.message)
    return { ok: false, response: NextResponse.json({ error: 'Could not verify server access. Try again.' }, { status: 500 }) }
  }
  if (!member?.is_staff) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'You need the Manage Server permission in that server to manage its coupons.' },
        { status: 403 },
      ),
    }
  }
  return { ok: true, discordId }
}

/**
 * Coupons of one server, for the Billing page. Never includes a code: only a
 * SHA-256 hash is stored, so a code can be shown once and never read again.
 */
export async function GET(request: Request) {
  try {
    const guildId = new URL(request.url).searchParams.get('guildId') ?? ''
    const auth = await authorize(request, guildId)
    if (!auth.ok) return auth.response

    const coupons = await listGuildPassCoupons(createServiceClient(), guildId)
    return NextResponse.json({
      coupons,
      policy: {
        expiryDays: COUPON_EXPIRY_DAYS,
        giftedMonthsPerYear: COUPON_GIFTED_MONTHS_PER_YEAR,
      },
    })
  } catch (error) {
    console.error('Coupon list failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not load the coupons. Try again.' }, { status: 500 })
  }
}

/**
 * Issue the code for a coupon, or regenerate a leaked one. The new plaintext is
 * returned in this response only; the database keeps just its hash. Regenerating
 * kills the previous code and keeps the used count.
 */
export async function POST(request: Request) {
  try {
    let body: { couponId?: unknown; guildId?: unknown; action?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const guildId = typeof body.guildId === 'string' ? body.guildId : ''
    const couponId = typeof body.couponId === 'string' ? body.couponId : ''
    const action = body.action === 'regenerate' ? 'regenerate' : body.action === 'issue' ? 'issue' : ''
    if (!couponId || !action) {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const auth = await authorize(request, guildId)
    if (!auth.ok) return auth.response

    const limit = rateLimit('coupon-issue:' + callerKey(request, auth.discordId), ISSUE_PER_MINUTE, 60_000)
    if (!limit.ok) {
      return NextResponse.json(
        { error: COUPON_ERROR_MESSAGE.rate_limited },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
      )
    }

    const result = await issueGuildPassCoupon(createServiceClient(), { couponId, guildId })
    if (result.ok) {
      console.log('Player Pass coupon code issued to staff', { couponId, action })
      // The plaintext code is in this body only; keep it out of any cache.
      return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
    }

    const status = STATUS_BY_ERROR[result.error] ?? 500
    const message = status === 500 ? COUPON_ERROR_MESSAGE.failed : COUPON_ERROR_MESSAGE[result.error]
    return NextResponse.json({ error: message, code: result.error }, { status })
  } catch (error) {
    console.error('Coupon issue failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not create the code. Try again.' }, { status: 500 })
  }
}
