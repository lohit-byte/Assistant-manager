import { NextResponse } from 'next/server'
import { Cashfree, CFEnvironment } from 'cashfree-pg'
import { PRICING_PLANS } from '@/lib/pricing'
import { CASHFREE_PLAN_CODE } from '@/lib/plans'
import { getDiscordUserId } from '@/lib/discord'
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

const ORDERS_PER_MINUTE = 5

/**
 * Create a Cashfree order for one server's plan.
 *
 * Only a signed-in staff member of that server may create an order for it: the
 * browser is never trusted with "which guild am I paying for". Order ids are
 * generated here, so the webhook can derive the guild and plan from provider-
 * verified data alone.
 */
export async function POST(request: Request) {
  try {
    const appId = process.env.CASHFREE_APP_ID
    const secret = process.env.CASHFREE_SECRET_KEY

    if (!appId || !secret) {
      console.error('Missing CASHFREE_APP_ID or CASHFREE_SECRET_KEY')
      return NextResponse.json({ error: 'Payments are not configured yet.' }, { status: 503 })
    }

    let body: { guildId?: unknown; planId?: unknown; currency?: unknown; confirmPlanChange?: unknown }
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

    // 1. The caller must be signed in.
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const discordId = getDiscordUserId(user)
    if (!discordId) {
      return NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 })
    }

    // 2. Abuse limit per account (best effort; see lib/rate-limit.ts).
    const limit = rateLimit(`cashfree-order:${callerKey(request, discordId)}`, ORDERS_PER_MINUTE, 60_000)
    if (!limit.ok) {
      return NextResponse.json(
        { error: 'Too many checkout attempts. Please wait a minute.' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
      )
    }

    // 3. Any member of the guild may pay for it (owner decision, 2026-12-06:
    //    billing is never staff- or owner-only, so a member can help the owner
    //    pay). The bot keeps guild_members in sync from Discord; /api/guild/sync
    //    records the caller. The browser is never trusted with the guild id.
    const service = createServiceClient()
    const { data: member, error: memberError } = await service
      .from('guild_members')
      .select('discord_id')
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .maybeSingle()

    if (memberError) {
      console.error('Could not check guild membership for checkout:', memberError.message)
      return NextResponse.json({ error: 'Could not verify server access. Try again.' }, { status: 500 })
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
      console.error('Could not check the server plan for checkout:', guildError.message)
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
      currency: 'INR',
    })
    const blocked = planChangeGuard(preview, body.confirmPlanChange)
    if (blocked) {
      return NextResponse.json(
        { error: blocked.error, ...(blocked.code ? { code: blocked.code } : {}) },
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

    // Cashfree is the INR rail only. The browser picks the currency for display;
    // the order itself is always INR, exactly like the Player Pass order route.
    if (body.currency !== undefined && body.currency !== 'INR') {
      return NextResponse.json(
        { error: 'Cashfree charges server plans in INR only.' },
        { status: 400 },
      )
    }
    const currency = 'INR' as const
    const orderId = `g${guildId}_${CASHFREE_PLAN_CODE[plan.id]}_${Date.now().toString(36)}`
    const origin = new URL(request.url).origin

    const response = await cashfree.PGCreateOrder({
      order_amount: plan.price[currency],
      order_currency: currency,
      order_id: orderId,
      customer_details: { customer_id: `g${guildId}`, customer_phone: '9999999999' },
      order_meta: { return_url: `${origin}/dashboard/${guildId}/billing?order_id={order_id}` },
    })

    return NextResponse.json({ payment_session_id: response.data.payment_session_id })
  } catch (error) {
    // Provider error details stay in the server log; the client gets a generic
    // message so internals (and Cashfree's own wording) are not exposed.
    const detail = (error as { response?: { data?: unknown } })?.response?.data
    console.error('Cashfree order failed:', detail || (error instanceof Error ? error.message : error))
    return NextResponse.json({ error: 'Could not start the payment. Please try again.' }, { status: 502 })
  }
}
