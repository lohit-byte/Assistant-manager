import { NextResponse } from 'next/server'
import { Cashfree, CFEnvironment } from 'cashfree-pg'
import { getDiscordUserId } from '@/lib/discord'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import {
  playerAmount,
  playerOrderId,
} from '@/lib/player-cashfree'
import { PLAYER_PLAN_KEYS, type PlayerPlanKey } from '@/lib/player-pricing'
import { COUPON_DEBT_BLOCK_MESSAGE, couponDebtUsd } from '@/lib/coupon-debt'
import { ACCOUNT_BLACKLISTED_MESSAGE, isUserBlacklisted } from '@/lib/blacklist'
import { listMyPasses } from '@/lib/player-data'
import { passChangeGuard, previewPassPurchase } from '@/lib/stacking'

export const runtime = 'nodejs'

const ORDERS_PER_MINUTE = 5

/**
 * Create a Cashfree order for one Player Pass (the INR checkout).
 *
 * The USD checkout stays on Paddle (`/api/paddle/checkout`); this is the same
 * split the server plans use. The caller must be signed in with Discord, and the
 * order id is generated here so the webhook can derive the plan and the player
 * from provider-verified data alone.
 */
export async function POST(request: Request) {
  try {
    const appId = process.env.CASHFREE_APP_ID
    const secret = process.env.CASHFREE_SECRET_KEY

    if (!appId || !secret) {
      console.error('Missing CASHFREE_APP_ID or CASHFREE_SECRET_KEY')
      return NextResponse.json({ error: 'Payments are not configured yet.' }, { status: 503 })
    }

    let body: { planKey?: unknown; currency?: unknown; confirmPlanChange?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const planKey = body.planKey
    if (typeof planKey !== 'string' || !PLAYER_PLAN_KEYS.includes(planKey as PlayerPlanKey)) {
      return NextResponse.json({ error: 'Choose a valid Player Pass plan.' }, { status: 400 })
    }
    if (body.currency !== undefined && body.currency !== 'INR') {
      return NextResponse.json(
        { error: 'Cashfree charges Player Passes in INR only.' },
        { status: 400 },
      )
    }

    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const discordId = getDiscordUserId(user)
    if (!discordId) {
      return NextResponse.json({ error: 'Sign in with Discord to start a pass.' }, { status: 401 })
    }

    // Blacklisted accounts cannot buy or upgrade.
    const service = createServiceClient()
    const blacklisted = await isUserBlacklisted(service, discordId)
    if (blacklisted === null) {
      return NextResponse.json({ error: 'Could not check this account. Try again.' }, { status: 500 })
    }
    if (blacklisted) {
      return NextResponse.json({ error: ACCOUNT_BLACKLISTED_MESSAGE }, { status: 403 })
    }

    // Lock the Door: an unpaid coupon balance blocks a new pass.
    const debt = await couponDebtUsd(service, discordId)
    if (debt > 0) {
      return NextResponse.json({ error: COUPON_DEBT_BLOCK_MESSAGE, debtUsd: debt }, { status: 403 })
    }

    // Abuse limit per account (best effort; see lib/rate-limit.ts).
    const limit = rateLimit(
      `cashfree-player-order:${callerKey(request, discordId)}`,
      ORDERS_PER_MINUTE,
      60_000,
    )
    if (!limit.ok) {
      return NextResponse.json(
        { error: 'Too many checkout attempts. Please wait a minute.' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
      )
    }

    let activePasses
    try {
      activePasses = await listMyPasses(service, discordId)
    } catch (error) {
      console.error(
        'Could not read the current Player Pass for Cashfree checkout:',
        error instanceof Error ? error.message : error,
      )
      return NextResponse.json({ error: 'Could not check your current pass. Try again.' }, { status: 500 })
    }
    const preview = previewPassPurchase({
      activePasses,
      newPlan: planKey as PlayerPlanKey,
      currency: 'INR',
    })
    const blocked = passChangeGuard(preview, body.confirmPlanChange)
    if (blocked) {
      return NextResponse.json(
        {
          error: blocked.error,
          ...(blocked.code
            ? {
                code: blocked.code,
                preview: {
                  currentPlan: preview.currentPlan,
                  currentExpiresAt: preview.currentExpiresAt,
                  newPlan: planKey,
                  newExpiresAt: preview.window.expiresAt,
                  changesPlan: preview.changesPlan,
                  endsEarlier: preview.endsEarlier,
                },
              }
            : {}),
        },
        { status: blocked.status },
      )
    }

    // Production by default; CASHFREE_ENV=sandbox makes test keys usable.
    // Trailing false disables Cashfree's bundled Sentry analytics (on by default in v6).
    const cashfree = new Cashfree(
      process.env.CASHFREE_ENV === 'sandbox'
        ? CFEnvironment.SANDBOX
        : CFEnvironment.PRODUCTION,
      appId,
      secret,
      undefined,
      undefined,
      undefined,
      false,
    )

    const key = planKey as PlayerPlanKey
    const orderId = playerOrderId(discordId, key)
    const origin = new URL(request.url).origin

    const response = await cashfree.PGCreateOrder({
      order_amount: playerAmount(key, 'INR'),
      order_currency: 'INR',
      order_id: orderId,
      // Discord gives us no phone or email. Cashfree accepts dummy details for
      // customers who do not need a receipt by phone; the pass is delivered in
      // Discord and the Price/plan are verified again by the webhook.
      customer_details: { customer_id: `p${discordId}`, customer_phone: '9999999999' },
      order_meta: {
        return_url: `${origin}/player/hub?checkout=success&order_id={order_id}`,
      },
    })

    return NextResponse.json({ payment_session_id: response.data.payment_session_id })
  } catch (error) {
    // Provider error details stay in the server log; the client gets a generic
    // message so internals (and Cashfree's own wording) are not exposed.
    const detail = (error as { response?: { data?: unknown } })?.response?.data
    console.error('Cashfree player order failed:', detail || (error instanceof Error ? error.message : error))
    return NextResponse.json({ error: 'Could not start the payment. Please try again.' }, { status: 502 })
  }
}
