import { NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { getDiscordUserId } from '@/lib/discord'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import { COUPON_DEBT_BLOCK_MESSAGE, couponDebtUsd } from '@/lib/coupon-debt'
import {
  PADDLE_PLAN_KEYS,
  createPaddleCheckout,
  paddleConfig,
  type PlayerPlanKey,
} from '@/lib/paddle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  let body: { planKey?: unknown }
  try {
    body = (await request.json()) as { planKey?: unknown }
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

  // Lock the Door: an unpaid coupon balance blocks a new pass.
  const debt = await couponDebtUsd(createServiceClient(), discordId)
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
