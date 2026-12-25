import { NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { getDiscordUserId } from '@/lib/discord'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import { COUPON_DEBT_BLOCK_MESSAGE, couponDebtUsd } from '@/lib/coupon-debt'
import { ACCOUNT_BLACKLISTED_MESSAGE, isUserBlacklisted } from '@/lib/blacklist'
import {
  PADDLE_PLAN_KEYS,
  createPaddleCheckout,
  paddleConfig,
  type PlayerPlanKey,
} from '@/lib/paddle'
import { listMyPasses } from '@/lib/player-data'
import { passChangeGuard, previewPassPurchase } from '@/lib/stacking'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  let body: { planKey?: unknown; confirmPlanChange?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }

  const planKey = body.planKey
  if (typeof planKey !== 'string' || !PADDLE_PLAN_KEYS.includes(planKey as PlayerPlanKey)) {
    return NextResponse.json({ error: 'Choose a valid Player Pass plan.' }, { status: 400 })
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

  const limit = rateLimit(`paddle-checkout:${callerKey(request, discordId)}`, 10, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'Too many checkout attempts. Please wait a minute.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  if (!paddleConfig()?.apiKey) {
    return NextResponse.json(
      {
        error:
          'Sales are not configured yet. Contact support and we will activate your pass manually.',
      },
      { status: 503 },
    )
  }

  let activePasses
  try {
    activePasses = await listMyPasses(service, discordId)
  } catch (error) {
    console.error(
      'Could not read the current Player Pass for Paddle checkout:',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json({ error: 'Could not check your current pass. Try again.' }, { status: 500 })
  }
  const preview = previewPassPurchase({
    activePasses,
    newPlan: planKey as PlayerPlanKey,
    currency: 'USD',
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

  try {
    // The browser opens this transaction in Paddle's overlay checkout with its
    // own successUrl; the API must not set checkout.url here.
    const { transactionId, url } = await createPaddleCheckout({
      planKey: planKey as PlayerPlanKey,
      discordId,
    })
    return NextResponse.json({ transaction_id: transactionId, url })
  } catch (error) {
    console.error('Paddle checkout failed', error instanceof Error ? error.message : error)
    return NextResponse.json(
      { error: 'Could not open checkout. Please try again or contact support.' },
      { status: 502 },
    )
  }
}
