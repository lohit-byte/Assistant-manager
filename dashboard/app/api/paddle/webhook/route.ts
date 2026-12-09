import { NextResponse } from 'next/server'
import { Paddle, Environment, EventName } from '@paddle/paddle-node-sdk'
import { planFromPaddleItems } from '@/lib/plans'
import type { PlanId } from '@/lib/pricing'
import { applyGuildSubscription } from '@/lib/subscription'
import { createServiceClient } from '@/lib/supabase/server'
import { paddlePlanFromCustomData, playerPriceId, verifyGuildPurchase } from '@/lib/paddle'
import { grantStackedPass } from '@/lib/player-data'
import { ensureYearlyPassCoupon } from '@/lib/coupons'
import { claimOrder, releaseOrder } from '@/lib/orders'
import {
  paddleRevocationTarget,
  revokePaddleEntitlement,
  shortenGuildPremiumEnd,
  type PaddleAdjustmentInput,
} from '@/lib/payment-lifecycle'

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
    } else if (
      event &&
      (event.eventType === EventName.AdjustmentCreated ||
        event.eventType === EventName.AdjustmentUpdated)
    ) {
      // A settled refund/chargeback gives back the entitlement it paid for.
      await handleAdjustment(event.eventType, event.data as PaddleAdjustmentInput)
    } else if (event && event.eventType === EventName.SubscriptionCanceled) {
      // A cancellation keeps the paid period: shorten to the period end and let
      // the existing expiry path stop access, instead of cutting it off now.
      await handleSubscriptionCanceled(event.data as SubscriptionCanceledInput)
    }

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error('Paddle Webhook Error:', error)
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 })
  }
}

interface SubscriptionCanceledInput {
  id?: unknown
  customData?: unknown
  currentBillingPeriod?: { endsAt?: unknown } | null
}

/**
 * Revoke the paid entitlement behind a refund/chargeback. The adjustment id is
 * claimed first, exactly like a paid order, so a retried delivery is a no-op.
 * A write failure releases the claim and fails the delivery (500) so Paddle
 * retries the revocation instead of leaving a refunded entitlement live.
 */
async function handleAdjustment(eventType: string, adjustment: PaddleAdjustmentInput) {
  const target = paddleRevocationTarget(eventType, adjustment)
  if (!target) return

  const supabase = createServiceClient()
  const claimed = await claimOrder(supabase, {
    provider: 'paddle',
    orderId: target.adjustmentId,
  })
  // Duplicate delivery: this adjustment was already handled.
  if (!claimed) return

  try {
    const result = await revokePaddleEntitlement(supabase, target)
    if (result.matchedOrders === 0 && result.revokedPasses === 0) {
      console.warn(
        'Paddle webhook: refund/chargeback matched no pass or server plan',
        target.adjustmentId,
      )
    } else {
      console.log(
        `✅ Paddle ${target.action}: revoked ${result.revokedPasses} pass(es), expired ${result.expiredGuilds} guild(s)`,
        target.adjustmentId,
      )
    }
  } catch (error) {
    await releaseOrder(supabase, 'paddle', target.adjustmentId)
    console.error('Paddle webhook: refund revocation failed', target.adjustmentId, error)
    throw error
  }
}

async function handleSubscriptionCanceled(subscription: SubscriptionCanceledInput) {
  const subscriptionId = typeof subscription.id === 'string' ? subscription.id : ''
  if (!subscriptionId) return
  const customData = (subscription.customData ?? {}) as Record<string, unknown>

  try {
    const supabase = createServiceClient()
    const guildId = await guildForCanceledSubscription(supabase, subscriptionId, customData)
    if (!guildId) {
      console.warn('Paddle webhook: cancelled subscription has no known guild', subscriptionId)
      return
    }

    const { data: guild, error: readError } = await supabase
      .from('guilds')
      .select('premium_ends_at')
      .eq('guild_id', guildId)
      .maybeSingle()
    if (readError) {
      console.error('Paddle webhook: could not read the cancelled guild', subscriptionId, readError.message)
      return
    }

    const shortened = await shortenGuildPremiumEnd(
      supabase,
      guildId,
      (guild as { premium_ends_at?: unknown } | null)?.premium_ends_at,
      subscription.currentBillingPeriod?.endsAt,
    )
    if (shortened) {
      console.log(
        `✅ Paddle subscription cancelled: guild ${guildId} keeps access until ${shortened}`,
      )
    }
  } catch (error) {
    console.error('Paddle webhook: cancellation handling failed', subscriptionId, error)
  }
}

/**
 * The guild a cancelled subscription belongs to. `processed_orders` maps the
 * subscription id to the guild when the plan was granted; a freshly signed
 * staff intent is the fallback for a cancellation that lands before the grant.
 */
async function guildForCanceledSubscription(
  supabase: ReturnType<typeof createServiceClient>,
  subscriptionId: string,
  customData: Record<string, unknown>,
): Promise<string | null> {
  // BIGINT ids lose precision as JSON numbers, so read the exact text form.
  const { data, error } = await supabase
    .from('processed_orders')
    .select('guild_id_text:guild_id::text')
    .eq('provider', 'paddle')
    .eq('order_id', subscriptionId)
    .maybeSingle()
  if (error) {
    throw new Error(`Could not look up the cancelled subscription: ${error.message}`)
  }
  const mapped =
    (data as { guild_id_text?: unknown } | null)?.guild_id_text ??
    (data as { guild_id?: unknown } | null)?.guild_id
  if (typeof mapped === 'string' && mapped) return mapped

  return verifyGuildPurchase(customData)?.guildId ?? null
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

  const supabase = createServiceClient()

  // Claim the transaction first (same contract as a server-plan purchase): one
  // row in `processed_orders` makes the delivery idempotent and records that
  // this pass was paid for.
  const claimed = await claimOrder(supabase, {
    provider: 'paddle',
    orderId: transaction.id,
    discordId: parsed.discordId,
    currency: 'USD',
  })
  if (!claimed) return

  // A second pass bought before the current one ends stacks on top of it: the
  // remaining paid value converts into days of the plan just bought. A retried
  // delivery of the same transaction is a no-op (returns null).
  let window: Awaited<ReturnType<typeof grantStackedPass>>
  try {
    window = await grantStackedPass(supabase, {
      discordId: parsed.discordId,
      planKey: parsed.planKey,
      source: 'paddle',
      externalRef: transaction.id,
      customerId: transaction.customerId ?? null,
      currency: 'USD',
      now: new Date(),
    })
  } catch (error) {
    // Let Paddle retry instead of losing a paid pass.
    await releaseOrder(supabase, 'paddle', transaction.id)
    throw error
  }
  if (!window) {
    console.log('Paddle Player Pass already granted; replay ignored', transaction.id)
    return
  }
  console.log(
    `✅ Paddle Player Pass active for ${parsed.discordId} (${parsed.planKey}) until ${window.expiresAt ?? 'lifetime'}`,
  )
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
  return playerPriceId(planKey)
}

async function activateGuildSubscription(
  transaction: {
    id: string
    customData?: unknown
    items?: unknown
    subscriptionId?: string | null
  },
  customData: CustomData,
) {
  // The paid price is authoritative: the only way to know what was bought is the
  // price id on the transaction. `custom_data` is browser-settable, so a guild
  // grant always needs either our staff-signed intent or a stored subscription
  // mapping; there is no unsigned fallback.
  const paidPlan = planFromPaddleItems(transaction.items as never, null)
  const paidPriceId = findPriceId(transaction.items)
  const intent = verifyGuildPurchase((customData ?? {}) as Record<string, unknown>)

  const supabase = createServiceClient()

  let guildId: string | null = null
  let planId: PlanId | null = null

  if (intent) {
    guildId = intent.guildId
    if (paidPriceId) {
      // A price-bearing transaction must carry a configured team price. A
      // player-price checkout with a forged/signed intent must never upgrade a
      // guild, so an unrecognised price is refused instead of falling back.
      if (!paidPlan) {
        console.error(
          'Paddle webhook: transaction price is not a known team plan, ignoring',
          transaction.id,
          paidPriceId,
        )
        return
      }
      planId = paidPlan
    } else {
      // Price-less manual invoice (which the browser cannot create): the signed
      // plan is the only source of truth.
      planId = intent.planId
    }
  } else if (paidPriceId && transaction.subscriptionId) {
    // Renewal: Paddle copies the original custom_data onto the subscription and
    // its renewals, so the signed intent is older than its 24h TTL by the second
    // period. The subscription -> guild mapping recorded when the plan was first
    // granted is what proves which guild this renewal belongs to, and the price
    // id still proves what was paid.
    const mappedGuild = await guildForCanceledSubscription(supabase, transaction.subscriptionId, {})
    if (!paidPlan || !mappedGuild) {
      console.warn(
        'Paddle webhook: renewal has no known guild or team price, ignoring',
        transaction.id,
        transaction.subscriptionId,
      )
      return
    }
    guildId = mappedGuild
    planId = paidPlan
    console.log(`Paddle webhook: renewal ${transaction.id} for guild ${guildId} (${paidPlan})`)
  } else {
    console.warn(
      'Paddle webhook: guild transaction has no valid staff intent, ignoring',
      transaction.id,
    )
    return
  }

  if (!guildId || !/^\d+$/.test(String(guildId))) {
    console.warn('Paddle webhook: transaction has no valid guildId, ignoring', transaction.id)
    return
  }

  if (!planId) {
    console.error(
      'Paddle webhook: transaction price is not a known team plan, ignoring',
      transaction.id,
      paidPriceId ?? '(no price id)',
    )
    return
  }

  // Claim the transaction id before granting anything: Paddle retries deliveries
  // and a captured one can be re-sent, which must not extend the plan twice.
  const claimed = await claimOrder(supabase, {
    provider: 'paddle',
    orderId: transaction.id,
    guildId,
  })
  if (!claimed) {
    // Duplicate delivery: the plan is already applied. A previous delivery may
    // still have failed to mint the yearly coupon, and creation is idempotent on
    // the provider order id, so retry it here without touching the plan.
    await ensureYearlyPassCoupon(supabase, {
      provider: 'paddle',
      orderId: transaction.id,
      guildId,
      planId,
      buyerDiscordId: intent?.discordId ?? null,
    })
    // The first delivery may have failed before recording the subscription
    // mapping; record it now so a later cancellation can still find the guild.
    if (transaction.subscriptionId) {
      try {
        await claimOrder(supabase, {
          provider: 'paddle',
          orderId: transaction.subscriptionId,
          guildId,
        })
      } catch (mappingError) {
        console.error(
          'Paddle webhook: could not record subscription mapping on replay',
          transaction.subscriptionId,
          mappingError,
        )
      }
    }
    return
  }

  try {
    // Paid time stacks with value-proration; the write is compare-and-set so a
    // second delivery landing at the same time cannot overwrite this purchase.
    const update = await applyGuildSubscription(supabase, guildId, {
      planId,
      orderId: transaction.id,
      currency: 'USD',
    })

    console.log(
      `✅ Paddle Payment Success: stacked guild ${guildId} (${planId}) until ${update?.premium_ends_at ?? 'lifetime'}`,
    )

    // Record the subscription -> guild mapping so a later subscription.canceled
    // can find this guild even after the signed intent has expired. Best effort:
    // the plan was granted, so a mapping failure must not undo or retry it.
    if (transaction.subscriptionId) {
      try {
        await claimOrder(supabase, {
          provider: 'paddle',
          orderId: transaction.subscriptionId,
          guildId,
        })
      } catch (mappingError) {
        console.error(
          'Paddle webhook: could not record subscription mapping',
          transaction.subscriptionId,
          mappingError,
        )
      }
    }
  } catch (error) {
    // Let Paddle's retry grant the paid order instead of losing it.
    await releaseOrder(supabase, 'paddle', transaction.id)
    throw error
  }

  // A paid yearly invoice mints exactly one coupon (monthly plans mint none).
  // It runs after the plan is safely applied and outside the release-on-error
  // block: if it fails the delivery still fails (so Paddle retries, and the
  // replay branch above mints the coupon) but the plan is never applied twice.
  await ensureYearlyPassCoupon(supabase, {
    provider: 'paddle',
    orderId: transaction.id,
    guildId,
    planId,
    // Signed with the guild intent; null on pre-2026-12-09 subscriptions, where
    // the coupon debt falls back to the server owner.
    buyerDiscordId: intent?.discordId ?? null,
  })
}
