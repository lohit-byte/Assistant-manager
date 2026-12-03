import type { SupabaseClient } from '@supabase/supabase-js'
import { revokePlayerPassValue } from './player-data.ts'
import { disablePassCouponForOrder } from './coupons.ts'

/**
 * Reversals of a paid order: refunds, chargebacks and subscription cancellations.
 *
 * Providers retry webhooks. Revocations are set-based, so repeating one is
 * harmless, but every provider event is still deduplicated through
 * `processed_orders` before any write (see `lib/orders.ts`).
 */

const ADJUSTMENT_EVENTS = new Set(['adjustment.created', 'adjustment.updated'])
/** A refund or chargeback takes the paid entitlement back. */
const REVOKING_ACTIONS = new Set(['refund', 'chargeback'])
/**
 * Paddle adjustments arrive as `pending_approval` first and only reverse money
 * once approved. `completed` is accepted defensively for older payloads.
 */
const FINAL_STATUSES = new Set(['approved', 'completed'])

export interface PaddleAdjustmentInput {
  id?: unknown
  action?: unknown
  status?: unknown
  transactionId?: unknown
  subscriptionId?: unknown
}

/** One adjustment that must revoke the pass/server plan it was paid for. */
export interface PaddleRevocation {
  adjustmentId: string
  action: 'refund' | 'chargeback'
  /** The provider ids the paid entitlement is stored under, transaction first. */
  refs: string[]
}

/**
 * The adjustment to process, or null when the event is not a settled refund or
 * chargeback (e.g. a credit, a pending approval or a reversed chargeback).
 */
export function paddleRevocationTarget(
  eventType: string,
  adjustment: PaddleAdjustmentInput | null | undefined,
): PaddleRevocation | null {
  if (!ADJUSTMENT_EVENTS.has(eventType) || !adjustment) return null

  const id = typeof adjustment.id === 'string' ? adjustment.id : ''
  const action = typeof adjustment.action === 'string' ? adjustment.action : ''
  const status = typeof adjustment.status === 'string' ? adjustment.status : ''
  if (!id || !REVOKING_ACTIONS.has(action) || !FINAL_STATUSES.has(status)) return null

  // A Player Pass is stored under its transaction id; a server-plan
  // subscription may be referenced by either the transaction or the
  // subscription id, so both are matched.
  const refs = [adjustment.transactionId, adjustment.subscriptionId].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  if (refs.length === 0) return null

  return {
    adjustmentId: id,
    action: action as 'refund' | 'chargeback',
    refs: Array.from(new Set(refs)),
  }
}

function parseTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/**
 * The end date a cancelled subscription may keep: the earlier of what the
 * guild already paid for and the current billing period's end. The guild keeps
 * the time it paid for (no early cut) and the existing expiry path then ends
 * the plan at the period end. Returns null when there is nothing to shorten.
 */
export function shortenedPremiumEnd(
  storedEnd: unknown,
  currentPeriodEnd: unknown,
  _now: Date = new Date(),
): string | null {
  const stored = parseTime(storedEnd)
  const period = parseTime(currentPeriodEnd)
  // No stored end (manual lifetime grant) or no period end: leave it alone.
  if (stored === null || period === null) return null

  const end = Math.min(stored, period)
  if (end >= stored) return null
  return new Date(end).toISOString()
}

export interface EntitlementRevocationResult {
  /** The paid orders the provider event was matched to. */
  matchedOrders: number
  revokedPasses: number
  expiredGuilds: number
}

const EMPTY_REVOCATION: EntitlementRevocationResult = {
  matchedOrders: 0,
  revokedPasses: 0,
  expiredGuilds: 0,
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * Revoke every Player Pass and server plan paid by a refunded/charged-back
 * Paddle adjustment. Throws on a write failure so the caller can release the
 * adjustment claim and let the provider's retry finish the revocation.
 */
export async function revokePaddleEntitlement(
  client: SupabaseClient,
  target: PaddleRevocation,
): Promise<EntitlementRevocationResult> {
  if (target.refs.length === 0) return EMPTY_REVOCATION

  // `processed_orders` recorded the guild at grant time, so an adjustment only
  // needs its transaction/subscription id to find the server plan it reversed.
  // BIGINT ids lose precision as JSON numbers, so ask PostgREST for the exact
  // text form (Discord snowflakes are larger than Number.MAX_SAFE_INTEGER).
  const { data: orders, error: orderError } = await client
    .from('processed_orders')
    .select('guild_id_text:guild_id::text')
    .eq('provider', 'paddle')
    .in('order_id', target.refs)
  if (orderError) {
    throw new Error(`Could not read the refunded Paddle order: ${orderError.message}`)
  }

  const guildIds = Array.from(
    new Set(
      (orders ?? [])
        .map((row: { guild_id_text?: unknown; guild_id?: unknown }) =>
          text(row.guild_id_text) ?? text(row.guild_id),
        )
        .filter((value): value is string => value !== null),
    ),
  )

  // Player Passes are revoked by value: the active pass carries a ledger of
  // every order folded into it, so a refund of an earlier stacked purchase
  // removes exactly that purchase instead of the whole term (or nothing).
  let revokedPasses = 0
  for (const ref of target.refs) {
    if (await revokePlayerPassValue(client, 'paddle', ref)) revokedPasses += 1
  }

  // A refunded yearly order also kills the Player Pass coupon it minted and
  // removes exactly the pass time that coupon granted (the ledger ref, not the
  // whole term). Idempotent, so a retried adjustment repeats it safely.
  for (const ref of target.refs) {
    await disablePassCouponForOrder(client, 'paddle', ref)
  }

  let expiredGuilds = 0
  for (const guildId of guildIds) {
    const { error: guildError } = await client
      .from('guilds')
      .update({ premium_status: 'expired', plan: null })
      .eq('guild_id', guildId)
    if (guildError) {
      throw new Error(`Could not expire the refunded guild ${guildId}: ${guildError.message}`)
    }
    expiredGuilds += 1
  }

  return {
    matchedOrders: (orders ?? []).length,
    revokedPasses,
    expiredGuilds,
  }
}

/**
 * Shorten a cancelled subscription's access to its current period end and
 * return the new value, or null when the stored end is already at/before it.
 */
export async function shortenGuildPremiumEnd(
  client: SupabaseClient,
  guildId: string,
  storedEnd: unknown,
  currentPeriodEnd: unknown,
): Promise<string | null> {
  const shortened = shortenedPremiumEnd(storedEnd, currentPeriodEnd)
  if (!shortened) return null

  const { error } = await client
    .from('guilds')
    .update({ premium_ends_at: shortened })
    .eq('guild_id', guildId)
  if (error) {
    throw new Error(`Could not shorten the cancelled subscription: ${error.message}`)
  }
  return shortened
}

interface CashfreeRefundBody {
  type?: unknown
  data?: {
    refund?: { order_id?: unknown; refund_status?: unknown } | null
    order?: { order_id?: unknown } | null
  } | null
}

/**
 * The order id of a *successful* Cashfree refund event, else null.
 *
 * Cashfree sends `REFUND_STATUS_WEBHOOK` deliveries for pending, successful and
 * failed refunds; only a successful one reverses the entitlement. Anything
 * unknown or unverifiable is ignored exactly like an unsupported event type.
 */
export function cashfreeRefundOrderId(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const payload = body as CashfreeRefundBody
  const type = typeof payload.type === 'string' ? payload.type.toUpperCase() : ''
  if (!type.includes('REFUND')) return null

  const refund = payload.data?.refund ?? null
  if (!refund) return null
  const status = typeof refund.refund_status === 'string' ? refund.refund_status.toUpperCase() : ''
  if (status !== 'SUCCESS') return null

  return text(refund.order_id) ?? text(payload.data?.order?.order_id)
}

/**
 * Revoke the Player Pass or server plan paid by one Cashfree order. The order
 * must already be recorded in `processed_orders` (it is claimed when granted),
 * so a forged/unknown order id never matches anything. Throws on a write
 * failure; the caller prints it and never fails the delivery for it.
 */
export async function revokeCashfreeOrder(
  client: SupabaseClient,
  orderId: string,
): Promise<EntitlementRevocationResult> {
  // BIGINT ids lose precision as JSON numbers: fetch the exact text form.
  const { data: order, error: orderError } = await client
    .from('processed_orders')
    .select('guild_id_text:guild_id::text')
    .eq('provider', 'cashfree')
    .eq('order_id', orderId)
    .maybeSingle()
  if (orderError) {
    throw new Error(`Could not read the refunded Cashfree order: ${orderError.message}`)
  }
  if (!order) return EMPTY_REVOCATION

  // Player Passes are revoked by value (see revokePlayerPassValue).
  const revokedPasses = (await revokePlayerPassValue(client, 'cashfree', orderId)) ? 1 : 0

  // Kill the coupon minted by this yearly order and remove only the pass time
  // it granted. Idempotent, so a retried refund repeats it safely.
  await disablePassCouponForOrder(client, 'cashfree', orderId)

  let expiredGuilds = 0
  const guildId =
    text((order as { guild_id_text?: unknown }).guild_id_text) ??
    text((order as { guild_id?: unknown }).guild_id)
  if (guildId) {
    const { error: guildError } = await client
      .from('guilds')
      .update({ premium_status: 'expired', plan: null })
      .eq('guild_id', guildId)
    if (guildError) {
      throw new Error(`Could not expire the refunded guild ${guildId}: ${guildError.message}`)
    }
    expiredGuilds = 1
  }

  return {
    matchedOrders: 1,
    revokedPasses,
    expiredGuilds,
  }
}
