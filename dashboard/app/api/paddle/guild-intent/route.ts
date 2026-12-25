import { NextResponse } from 'next/server'
import { PRICING_PLANS } from '@/lib/pricing'
import { getDiscordUserId } from '@/lib/discord'
import { paddleConfig, signGuildPurchase } from '@/lib/paddle'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { callerKey, rateLimit } from '@/lib/rate-limit'
import { COUPON_DEBT_BLOCK_MESSAGE, couponDebtUsd } from '@/lib/coupon-debt'
import {
  ACCOUNT_BLACKLISTED_MESSAGE,
  SERVER_BLACKLISTED_MESSAGE,
  isUserBlacklisted,
} from '@/lib/blacklist'
import { planChangeGuard, previewGuildPlanChange } from '@/lib/stacking'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const INTENTS_PER_MINUTE = 10

/**
 * Sign one guild plan for Paddle checkout.
 *
 * The browser opens Paddle's overlay with the public client token, so it can put
 * any `custom_data` on the transaction. This route checks that the caller is
 * staff of the guild they are paying for and returns a signed custom_data blob;
 * the webhook refuses to upgrade a guild without it.
 */
export async function POST(request: Request) {
  try {
    let body: { guildId?: unknown; planId?: unknown; confirmPlanChange?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const guildId = String(body.guildId ?? '')
    const plan = PRICING_PLANS.find((item) => item.id === body.planId)
    if (!plan || !/^\d+$/.test(guildId)) {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const discordId = getDiscordUserId(user)
    if (!discordId) {
      return NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 })
    }

    const limit = rateLimit(
      `paddle-intent:${callerKey(request, discordId)}`,
      INTENTS_PER_MINUTE,
      60_000,
    )
    if (!limit.ok) {
      return NextResponse.json(
        { error: 'Too many checkout attempts. Please wait a minute.' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
      )
    }

    if (!paddleConfig()) {
      return NextResponse.json({ error: 'Payments are not configured yet.' }, { status: 503 })
    }

    // Same membership check as the Cashfree order route: any member may pay for
    // the server (billing is never staff-only), and the browser is never trusted
    // with "which guild am I paying for".
    const service = createServiceClient()
    const { data: member, error: memberError } = await service
      .from('guild_members')
      .select('discord_id')
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .maybeSingle()

    if (memberError) {
      console.error('Could not check guild membership for Paddle intent:', memberError.message)
      return NextResponse.json(
        { error: 'Could not verify server access. Try again.' },
        { status: 500 },
      )
    }
    if (!member) {
      return NextResponse.json(
        { error: 'You need to be a member of that server to start its payment.' },
        { status: 403 },
      )
    }

    // Blacklisted accounts cannot buy or upgrade a plan.
    const blacklisted = await isUserBlacklisted(service, discordId)
    if (blacklisted === null) {
      return NextResponse.json({ error: 'Could not check this account. Try again.' }, { status: 500 })
    }
    if (blacklisted) {
      return NextResponse.json({ error: ACCOUNT_BLACKLISTED_MESSAGE }, { status: 403 })
    }

    // Lock the Door: an account with an unpaid coupon balance starts no new plan.
    const debt = await couponDebtUsd(service, discordId)
    if (debt > 0) {
      return NextResponse.json({ error: COUPON_DEBT_BLOCK_MESSAGE, debtUsd: debt }, { status: 403 })
    }

    const { data: guild, error: guildError } = await service
      .from('guilds')
      .select('premium_status, premium_ends_at, plan, max_teams, is_blacklisted')
      .eq('guild_id', guildId)
      .maybeSingle()
    if (guildError) {
      console.error('Could not check the server plan for Paddle intent:', guildError.message)
      return NextResponse.json({ error: 'Could not check the server plan. Try again.' }, { status: 500 })
    }
    if (guild?.is_blacklisted) {
      return NextResponse.json({ error: SERVER_BLACKLISTED_MESSAGE }, { status: 403 })
    }
    const preview = previewGuildPlanChange({
      premiumStatus: guild?.premium_status,
      premiumEndsAt: guild?.premium_ends_at,
      plan: guild?.plan,
      maxTeams: guild?.max_teams,
      newPlan: plan.id,
      currency: 'USD',
    })
    const blocked = planChangeGuard(preview, body.confirmPlanChange)
    if (blocked) {
      return NextResponse.json(
        { error: blocked.error, ...(blocked.code ? { code: blocked.code } : {}) },
        { status: blocked.status },
      )
    }

    // The buyer's id is part of the signed payload, so the webhook can attribute
    // any refunded coupon value to the account that paid for it.
    return NextResponse.json(signGuildPurchase(guildId, plan.id, discordId))
  } catch (error) {
    console.error(
      'Paddle guild intent failed:',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json({ error: 'Could not start the payment. Please try again.' }, { status: 500 })
  }
}
