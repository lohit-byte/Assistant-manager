import { NextResponse } from 'next/server'
import { Paddle, Environment, EventName } from '@paddle/paddle-node-sdk'
import { buildSubscriptionUpsert, planFromPaddleItems } from '@/lib/plans'
import { upsertGuildSubscription } from '@/lib/subscription'
import { createServiceClient } from '@/lib/supabase/server'
import { passExpiry, paddlePlanFromCustomData, verifyGuildPurchase } from '@/lib/paddle'
import { claimOrder, releaseOrder } from '@/lib/orders'

export const runtime = 'nodejs'

type CustomData = {
  guildId?: string
  planId?: string
  plan_key?: string
  discord_id?: string
} | null

/**
 * One Paddle endpoint for both products:
 *  - team subscription transactions carry `custom_data.guildId`;
 *  - Player Pass transactions carry `custom_data.plan_key` + `discord_id`.
 */
export async function POST(request: Request) {
  try {
    const signature = request.headers.get('paddle-signature') || ''
    const rawBody = await request.text()

    const paddle = new Paddle(process.env.PADDLE_API_KEY!, {
      environment:
        process.env.PADDLE_ENV === 'production' ? Environment.production : Environment.sandbox,
    })

    const event = await paddle.webhooks.unmarshal(
      rawBody,
      process.env.PADDLE_WEBHOOK_SECRET!,
      signature,
    )

    if (event && event.eventType === EventName.TransactionCompleted) {
      const transaction = event.data
      const customData = transaction.customData as CustomData

      if (customData?.plan_key) {
        await activatePlayerPass(transaction, customData)
      } else {
        await activateGuildSubscription(transaction, customData)
      }
    }

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error('Paddle Webhook Error:', error)
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 })
  }
}

async function activatePlayerPass(
  transaction: {
    id: string
    customerId?: string | null
    createdAt?: string | Date
    items?: unknown
  },
  customData: NonNullable<CustomData>,
) {
  const parsed = paddlePlanFromCustomData(customData)
  if (!parsed) {
    console.warn('Paddle webhook: player transaction has no valid plan/discord id', transaction.id)
    return
  }

  // The paid price wins; custom_data is browser-supplied and never grants a plan.
  const paidPrice = findPriceId(transaction.items)
  const expected = expectedPlayerPriceId(parsed.planKey)
  if (!expected) {
    console.error(
      'Paddle webhook: no player price configured for this plan, refusing the pass',
      transaction.id,
    )
    return
  }
  if (paidPrice !== expected) {
    console.warn('Paddle webhook: player price does not match the plan', transaction.id)
    return
  }

  const startsAt = transaction.createdAt ? new Date(transaction.createdAt) : new Date()
  const supabase = createServiceClient()
  const { error } = await supabase.from('player_passes').insert({
    discord_id: parsed.discordId,
    kind: parsed.planKey,
    status: 'active',
    source: 'paddle',
    external_ref: transaction.id,
    external_customer_id: transaction.customerId ?? null,
    starts_at: startsAt.toISOString(),
    expires_at: passExpiry(parsed.planKey, startsAt).toISOString(),
  })

  // Paddle retries webhooks; the (source, external_ref) unique index makes it idempotent.
  // Any other failure must throw so Paddle retries instead of losing a paid pass.
  if (error && error.code !== '23505') {
    throw new Error(`Could not activate Player Pass: ${error.message}`)
  }
  console.log(`✅ Paddle Player Pass active for ${parsed.discordId} (${parsed.planKey})`)
}

function findPriceId(items: unknown): string | null {
  if (!Array.isArray(items)) return null
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as { price?: { id?: string }; priceId?: string; price_id?: string }
    const id = record.price?.id ?? record.priceId ?? record.price_id
    if (typeof id === 'string' && id) return id
  }
  return null
}

function expectedPlayerPriceId(planKey: 'player_monthly' | 'player_yearly'): string | null {
  return planKey === 'player_monthly'
    ? process.env.PADDLE_PRICE_PLAYER_MONTHLY ?? null
    : process.env.PADDLE_PRICE_PLAYER_YEARLY ?? null
}

async function activateGuildSubscription(
  transaction: {
    id: string
    customData?: unknown
    items?: unknown
  },
  customData: CustomData,
) {
  // The paid price is authoritative. A transaction that carries a price id which is
  // not a configured team price is refused outright: a player-price checkout with a
  // forged `customData.planId` must never upgrade a guild. Only a transaction with no
  // price id at all (e.g. a manual/one-off invoice, which the browser cannot create)
  // may fall back to customData.
  const paidPlan = planFromPaddleItems(transaction.items as never, null)
  const paidPriceId = findPriceId(transaction.items)
  const fallbackPlan = paidPriceId ? null : planFromPaddleItems([], customData?.planId)

  // A checkout opened with the public client token can name any `customData.guildId`.
  // Only a guild prepared by /api/paddle/guild-intent (staff-checked) carries our
  // signature, so a price-bearing transaction must have one.
  const intent = paidPriceId
    ? verifyGuildPurchase((customData ?? {}) as Record<string, unknown>)
    : null
  if (paidPriceId && !intent) {
    console.warn(
      'Paddle webhook: guild transaction has no valid staff intent, ignoring',
      transaction.id,
    )
    return
  }

  const guildId = intent?.guildId ?? customData?.guildId
  if (!guildId || !/^\d+$/.test(String(guildId))) {
    console.warn('Paddle webhook: transaction has no valid guildId, ignoring', transaction.id)
    return
  }

  const planId = paidPlan ?? fallbackPlan
  if (!planId) {
    console.error(
      'Paddle webhook: transaction price is not a known team plan, ignoring',
      transaction.id,
      paidPriceId ?? '(no price id)',
    )
    return
  }
  if (!paidPlan) {
    console.warn(
      'Paddle webhook: no recognised price on transaction, using customData plan',
      transaction.id,
      planId,
    )
  }

  const supabase = createServiceClient()

  // Claim the transaction id before granting anything: Paddle retries deliveries
  // and a captured one can be re-sent, which must not extend the plan twice.
  const claimed = await claimOrder(supabase, {
    provider: 'paddle',
    orderId: transaction.id,
    guildId,
  })
  if (!claimed) return

  try {
    const { data: existing } = await supabase
      .from('guilds')
      .select('premium_ends_at, last_order_id')
      .eq('guild_id', guildId)
      .maybeSingle()

    const update = buildSubscriptionUpsert(existing ?? null, planId, transaction.id)
    await upsertGuildSubscription(supabase, guildId, update)

    console.log(
      `✅ Paddle Payment Success: upgraded guild ${guildId} (${planId}) until ${update.premium_ends_at}`,
    )
  } catch (error) {
    // Let Paddle's retry grant the paid order instead of losing it.
    await releaseOrder(supabase, 'paddle', transaction.id)
    throw error
  }
}
