import type { SupabaseClient } from '@supabase/supabase-js'
import { DAY_MS } from './stacking.ts'
import { PLAYER_PLANS } from './player-pricing.ts'

/**
 * The "Lock the Door" debt rule.
 *
 * A refunded yearly invoice takes back its coupons and any gifted Player Pass
 * time still inside the pass. Time a player already used cannot be taken back,
 * so its value is booked as a debt on the buyer (the account that paid for the
 * invoice, or the server owner when the buyer is unknown). While a debt is open
 * the account cannot redeem coupons or start another plan, and no new coupon is
 * minted for it. An operator settles the debt after the money is recovered.
 *
 * KNOWN LIMITATION (accepted by the owner on 2026-12-09): the block is per
 * Discord account, so a determined debtor can pay from a second account and dodge
 * it. Fixing that would need identity correlation (IP, device or payment
 * instrument matching), which is deliberately NOT built - no extra tracking is
 * added for this. The settle record stays the audit trail. TODO(coupon-debt):
 * revisit only if alt-account refund abuse actually shows up in the debt list.
 */

/** One coupon use is one monthly Player Pass, valued in USD. */
export const COUPON_GIFT_VALUE_USD = PLAYER_PLANS.player_monthly.prices.USD

/** Gift time is always the monthly pass, so its daily rate is the monthly price / 30. */
const GIFT_DAILY_RATE_USD = COUPON_GIFT_VALUE_USD / 30

/**
 * Value of one gift month a refund could not take back. The recovered amount is
 * how much pass time the revocation actually removed; the rest was consumed.
 */
export function couponShortfallUsd(recoveredUsd: number): number {
  const recovered = Number.isFinite(recoveredUsd) ? Math.max(0, recoveredUsd) : 0
  return Math.max(0, Math.round((COUPON_GIFT_VALUE_USD - recovered) * 100) / 100)
}

export { GIFT_DAILY_RATE_USD }

export const COUPON_DEBT_BLOCK_MESSAGE =
  'Your account has an unpaid coupon balance. Settle it with support before starting another plan.'

export const COUPON_DEBT_REDEEM_MESSAGE =
  'Your account has an unpaid coupon balance. Settle it with support before redeeming another coupon.'

/** 42703/42P01/PGRST202: the 2026-12-09 migration is not applied yet. */
function isMissingInfrastructure(error: { code?: string; message?: string }): boolean {
  if (error.code === '42703' || error.code === '42P01' || error.code === 'PGRST202') return true
  return /could not find the function|does not exist|schema cache/i.test(error.message ?? '')
}

/** Open debt in USD for one Discord account. Never throws on a pre-migration DB. */
export async function couponDebtUsd(
  supabase: SupabaseClient,
  discordId: string | null | undefined,
): Promise<number> {
  if (!discordId || !/^\d+$/.test(discordId)) return 0
  const { data, error } = await supabase.rpc('mla_coupon_debt_balance', {
    p_discord_id: discordId,
  })
  if (error) {
    if (isMissingInfrastructure(error)) return 0
    throw new Error('Could not read the coupon debt: ' + error.message)
  }
  const value = Number(data)
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : 0
}

export interface CouponDebtInput {
  discordId: string | null
  couponId: string | null
  externalRef: string
  orderId: string | null
  planId: string | null
  amountUsd: number
  detail?: Record<string, unknown>
}

/** Book one shortfall; idempotent per (coupon, use ref) inside the database. */
export async function recordCouponDebt(
  supabase: SupabaseClient,
  input: CouponDebtInput,
): Promise<boolean> {
  if (!(input.amountUsd > 0)) return false
  const { error } = await supabase.rpc('mla_record_coupon_debt', {
    p_discord_id: input.discordId,
    p_amount_usd: Math.round(input.amountUsd * 100) / 100,
    p_coupon_id: input.couponId,
    p_external_ref: input.externalRef,
    p_order_id: input.orderId,
    p_plan_id: input.planId,
    p_detail: input.detail ?? null,
  })
  if (error) {
    if (isMissingInfrastructure(error)) return false
    throw new Error('Could not record the coupon debt: ' + error.message)
  }
  return true
}

/** Operator action: settle every open debt of one account. */
export async function settleCouponDebt(
  supabase: SupabaseClient,
  discordId: string,
  note: string | null,
): Promise<{ ok: boolean; settled: number; amountUsd: number; error?: string }> {
  const { data, error } = await supabase.rpc('mla_settle_coupon_debt', {
    p_discord_id: discordId,
    p_note: note,
  })
  if (error) {
    if (isMissingInfrastructure(error)) {
      return { ok: false, settled: 0, amountUsd: 0, error: 'unavailable' }
    }
    throw new Error('Could not settle the coupon debt: ' + error.message)
  }
  const result = (data ?? {}) as Record<string, unknown>
  if (result.ok !== true) {
    return { ok: false, settled: 0, amountUsd: 0, error: String(result.error ?? 'failed') }
  }
  return {
    ok: true,
    settled: Number(result.settled ?? 0) || 0,
    amountUsd: Math.round((Number(result.amount_usd ?? 0) || 0) * 100) / 100,
  }
}

/**
 * Remaining paid pass value (USD) for one player, measured as the days left on
 * their active gift pass times the monthly daily rate. Used to find out how much
 * of a revoked gift month a refund actually took back.
 */
export async function remainingGiftValueUsd(
  supabase: SupabaseClient,
  discordId: string,
  now: Date = new Date(),
): Promise<number> {
  const { data, error } = await supabase
    .from('player_passes')
    .select('expires_at, kind, status, external_ref')
    .eq('discord_id', discordId)
    .eq('status', 'active')
    .in('kind', ['player_monthly', 'player_yearly'])
  if (error) {
    if (isMissingInfrastructure(error)) return 0
    throw new Error('Could not read the Player Pass: ' + error.message)
  }
  const rows = (data ?? []) as Array<Record<string, unknown>>
  let days = 0
  for (const row of rows) {
    if (String(row.external_ref ?? '').startsWith('trial:')) continue
    const end = Date.parse(String(row.expires_at ?? ''))
    if (!Number.isFinite(end)) {
      // A lifetime/manual pass has no end; its remaining value is unbounded, so a
      // revoked gift month costs nothing there.
      return Number.POSITIVE_INFINITY
    }
    days += Math.max(0, end - now.getTime()) / DAY_MS
  }
  return days * GIFT_DAILY_RATE_USD
}
