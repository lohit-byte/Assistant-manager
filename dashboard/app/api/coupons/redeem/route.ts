import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { COUPON_ERROR_MESSAGE, redeemPassCoupon, type CouponError } from '@/lib/coupons'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import { COUPON_DEBT_REDEEM_MESSAGE, couponDebtUsd } from '@/lib/coupon-debt'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** A signed-in Discord user may try a handful of codes per minute. */
const REDEEM_PER_MINUTE = 5

const STATUS_BY_ERROR: Partial<Record<CouponError, number>> = {
  invalid_code: 400,
  not_found: 404,
  not_issued: 409,
  disabled: 409,
  exhausted: 409,
  expired: 409,
  already_used: 409,
  yearly_limit: 409,
  active_pass: 409,
  rate_limited: 429,
  unavailable: 503,
}

/**
 * Redeem one use of a Player Pass gift coupon.
 *
 * There is no checkout and no payment provider here: the signed-in Discord user
 * submits a code and the database grants one monthly pass, with no billing and
 * no auto-renewal. The real counting and the pass grant happen in
 * `mla_redeem_pass_coupon` (row lock + one transaction), so this route cannot
 * hand out an extra use or a second use to the same user.
 */
export async function POST(request: Request) {
  try {
    let body: { code?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const code = typeof body.code === 'string' ? body.code : ''
    if (!code.trim()) {
      return NextResponse.json({ error: 'Enter a coupon code.' }, { status: 400 })
    }

    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const discordId = getDiscordUserId(user)
    if (!discordId) {
      return NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 })
    }

    const service = createServiceClient()

    // Lock the Door: a player with an unpaid coupon balance redeems nothing new.
    const debt = await couponDebtUsd(service, discordId)
    if (debt > 0) {
      return NextResponse.json(
        { error: COUPON_DEBT_REDEEM_MESSAGE, code: 'debt', debtUsd: debt },
        { status: 409 },
      )
    }

    const limit = rateLimit('coupon-redeem:' + callerKey(request, discordId), REDEEM_PER_MINUTE, 60_000)
    if (!limit.ok) {
      return NextResponse.json(
        { error: COUPON_ERROR_MESSAGE.rate_limited },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
      )
    }

    const result = await redeemPassCoupon(service, { code, discordId })

    if (result.ok) {
      console.log('Player Pass gift redeemed', { discordId, usesLeft: result.usesLeft })
      return NextResponse.json({ ok: true, expiresAt: result.expiresAt, usesLeft: result.usesLeft })
    }

    const status = STATUS_BY_ERROR[result.error] ?? 500
    const message = status === 500 ? COUPON_ERROR_MESSAGE.failed : COUPON_ERROR_MESSAGE[result.error]
    return NextResponse.json({ error: message, code: result.error }, { status })
  } catch (error) {
    console.error('Coupon redeem failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not redeem the coupon. Please try again.' }, { status: 500 })
  }
}
