import { randomBytes } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { DAY_MS, isPaidPassRow, passDailyRate, stackedPassWindow, type PassRowLike } from './stacking.ts'
import { PLAYER_PLANS, type PlayerPlanKey } from './player-pricing.ts'
import type { Currency } from './pricing.ts'
import {
  buildLedger,
  ledgerTotal,
  revokePlayerPassValue,
  type PassLedgerEntry,
  type PlayerPassRow,
} from './player-data.ts'

import {
  COUPON_CODE_LENGTH,
  COUPON_EXTERNAL_REF_PREFIX,
  COUPON_USES,
  couponExternalRef,
  formatCouponCode,
  isYearlyPlanId,
  isValidCouponCode,
  normalizeCouponCode,
} from './coupon-code.ts'

export {
  COUPON_CODE_LENGTH,
  COUPON_EXTERNAL_REF_PREFIX,
  COUPON_USES,
  couponExternalRef,
  formatCouponCode,
  isYearlyPlanId,
  isValidCouponCode,
  normalizeCouponCode,
}
/** Coupon passes are always valued in USD so the redemption price is stable. */
const COUPON_CURRENCY: Currency = 'USD'
/** The pass a coupon use grants, always one month. */
const COUPON_PLAN: PlayerPlanKey = 'player_monthly'
const MAX_REDEEM_ATTEMPTS = 5

export interface CouponSummary {
  code: string
  usesLeft: number
  maxUses: number
  status: 'active' | 'exhausted' | 'disabled'
  planId: string | null
  createdAt: string
}

export interface YearlyCouponInput {
  provider: 'paddle' | 'cashfree'
  orderId: string
  guildId: string
  planId: string | null | undefined
  buyerDiscordId?: string | null
}

export type RedeemError =
  | 'invalid_code'
  | 'not_found'
  | 'disabled'
  | 'exhausted'
  | 'already_used'
  | 'rate_limited'
  | 'lifetime'
  | 'busy'
  | 'unavailable'
  | 'failed'

export type RedeemCouponResult =
  | { ok: true; expiresAt: string; usesLeft: number }
  | { ok: false; error: RedeemError }

/** A fresh 20-character hex code. Long enough that guessing one is hopeless. */
export function generateCouponCode(): string {
  return randomBytes(COUPON_CODE_LENGTH / 2).toString('hex').toUpperCase()
}

/** The message shown for each refusal. */
export const REDEEM_ERROR_MESSAGE: Record<RedeemError, string> = {
  invalid_code: 'That code does not look right. Check it and try again.',
  not_found: 'No coupon matches that code.',
  disabled: 'This coupon was cancelled after a refund.',
  exhausted: 'This coupon has no uses left.',
  already_used: 'You already used this coupon.',
  rate_limited: 'Too many attempts. Wait a few minutes and try again.',
  lifetime: 'Your pass never expires, so there is nothing to add.',
  busy: 'The pass was being updated. Please try again.',
  unavailable: 'Coupons are not available yet.',
  failed: 'Could not redeem the coupon. Please try again.',
}

function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202' || /could not find the function|schema cache/i.test(error.message ?? '')
}

function asStatus(value: unknown): CouponSummary['status'] {
  return value === 'exhausted' || value === 'disabled' ? value : 'active'
}

function mapCouponRow(row: Record<string, unknown>): CouponSummary {
  const maxUses = Number(row.max_uses)
  const uses = Number(row.uses)
  return {
    code: String(row.code ?? ''),
    usesLeft: Math.max(0, (Number.isFinite(maxUses) ? maxUses : COUPON_USES) - (Number.isFinite(uses) ? uses : 0)),
    maxUses: Number.isFinite(maxUses) ? maxUses : COUPON_USES,
    status: asStatus(row.status),
    planId: typeof row.plan_id === 'string' ? row.plan_id : null,
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
  }
}

/**
 * Mint the coupon for one paid yearly order, or return the one already stored
 * for it. Idempotent on (provider, order_id): a replayed webhook and a retry
 * after a partial failure both return the same coupon and never mint a second.
 */
export async function ensureYearlyPassCoupon(
  supabase: SupabaseClient,
  input: YearlyCouponInput,
): Promise<{ created: boolean; code: string; usesLeft: number } | null> {
  if (!isYearlyPlanId(input.planId)) return null

  const { data, error } = await supabase.rpc('mla_create_pass_coupon', {
    p_guild_id: input.guildId,
    p_provider: input.provider,
    p_order_id: input.orderId,
    p_plan_id: input.planId ?? null,
    p_buyer_discord_id: input.buyerDiscordId ?? null,
  })

  if (error) {
    // Deploy-before-migration: no coupon table yet, the paid order still counts.
    if (isMissingFunction(error)) return null
    throw new Error('Could not create the Player Pass coupon: ' + error.message)
  }

  const record = (data ?? {}) as { created?: unknown; code?: unknown; uses?: unknown; max_uses?: unknown }
  if (typeof record.code !== 'string') return null
  const maxUses = Number(record.max_uses)
  const uses = Number(record.uses)
  return {
    created: record.created === true,
    code: record.code,
    usesLeft: Number.isFinite(maxUses) && Number.isFinite(uses) ? Math.max(0, maxUses - uses) : COUPON_USES,
  }
}

/** Coupons of one server, for the Billing page (authorized viewers only). */
export async function listGuildPassCoupons(
  supabase: SupabaseClient,
  guildId: string,
): Promise<CouponSummary[]> {
  if (!/^\d+$/.test(guildId)) return []
  const { data, error } = await supabase
    .from('player_pass_coupons')
    .select('code, uses, max_uses, status, plan_id, created_at')
    .eq('guild_id', guildId)
    .order('created_at', { ascending: false })
  if (error) throw new Error('Could not read the server coupons: ' + error.message)
  return (data ?? []).map((row) => mapCouponRow(row as Record<string, unknown>))
}

interface CouponPreview {
  startsAt: string
  expiresAt: string
  ledger: PassLedgerEntry[]
  expectedIds: number[]
  paidAmount: number
}

/**
 * Everything the redemption transaction needs, computed the same way
 * grantStackedPass does: the remaining value of the active pass plus one month
 * of Player Pass, converted into days of the new monthly pass.
 */
async function previewCouponPass(
  supabase: SupabaseClient,
  discordId: string,
  externalRef: string,
  now: Date,
): Promise<CouponPreview | 'lifetime'> {
  const { data, error } = await supabase
    .from('player_passes')
    .select('*')
    .eq('discord_id', discordId)
    .eq('status', 'active')
  if (error) throw new Error('Could not read the active Player Pass: ' + error.message)

  const rows = (data ?? []) as PlayerPassRow[]
  const activePaid = rows.filter((row) =>
    isPaidPassRow({
      id: row.id,
      kind: row.kind,
      status: row.status,
      expires_at: row.expires_at,
      external_ref: row.external_ref,
    }),
  )
  if (activePaid.some((row) => row.expires_at === null)) return 'lifetime'

  const paidRows: PassRowLike[] = activePaid.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    expires_at: row.expires_at,
    external_ref: row.external_ref,
  }))
  const window = stackedPassWindow({
    activePasses: paidRows,
    newPlan: COUPON_PLAN,
    currency: COUPON_CURRENCY,
    now,
  })
  if (window.lifetime) return 'lifetime'

  const paidAmount = PLAYER_PLANS[COUPON_PLAN].prices[COUPON_CURRENCY]
  const entry: PassLedgerEntry = {
    provider: 'manual',
    ref: externalRef,
    kind: COUPON_PLAN,
    value: paidAmount,
    currency: COUPON_CURRENCY,
  }
  const ledger = buildLedger(activePaid, entry, COUPON_CURRENCY, now.getTime())
  const expiresAt = new Date(
    Math.round(now.getTime() + (ledgerTotal(ledger, COUPON_CURRENCY) / passDailyRate(COUPON_PLAN, COUPON_CURRENCY)) * DAY_MS),
  ).toISOString()
  const expectedIds = activePaid
    .map((row) => row.id)
    .filter((id): id is number => typeof id === 'number')

  return { startsAt: now.toISOString(), expiresAt, ledger, expectedIds, paidAmount }
}

/**
 * Redeem one use for a signed-in Discord user.
 *
 * The check, the use record and the pass grant all happen inside one
 * transaction (`mla_redeem_pass_coupon`), which holds a row lock on the coupon:
 * the last use cannot be handed out twice and one user cannot redeem twice.
 * The pass is granted through the existing stacking function, so an active
 * pass is only ever extended, never shortened. A stale preview (another grant
 * landed in between) aborts without recording a use and is retried here.
 */
export async function redeemPassCoupon(
  supabase: SupabaseClient,
  input: { code: string; discordId: string; now?: Date },
): Promise<RedeemCouponResult> {
  const code = normalizeCouponCode(input.code)
  if (!isValidCouponCode(code)) return { ok: false, error: 'invalid_code' }

  const discordId = input.discordId.replace(/\D/g, '')
  if (!discordId) return { ok: false, error: 'invalid_code' }

  const { data: coupon, error: couponError } = await supabase
    .from('player_pass_coupons')
    .select('id, status, uses, max_uses')
    .eq('code', code)
    .maybeSingle()
  if (couponError) {
    if (isMissingFunction(couponError)) return { ok: false, error: 'unavailable' }
    throw new Error('Could not read the coupon: ' + couponError.message)
  }
  if (!coupon) return { ok: false, error: 'not_found' }

  const row = coupon as { id: string; status?: unknown; uses?: unknown; max_uses?: unknown }
  const maxUses = Number(row.max_uses)
  const uses = Number(row.uses)
  if (asStatus(row.status) === 'disabled') return { ok: false, error: 'disabled' }
  if (asStatus(row.status) === 'exhausted' || (Number.isFinite(uses) && Number.isFinite(maxUses) && uses >= maxUses)) {
    return { ok: false, error: 'exhausted' }
  }

  const externalRef = couponExternalRef(row.id, discordId)
  const now = input.now ?? new Date()

  for (let attempt = 0; attempt < MAX_REDEEM_ATTEMPTS; attempt += 1) {
    const preview = await previewCouponPass(supabase, discordId, externalRef, now)
    if (preview === 'lifetime') return { ok: false, error: 'lifetime' }

    const { data, error } = await supabase.rpc('mla_redeem_pass_coupon', {
      p_code: code,
      p_discord_id: discordId,
      p_external_ref: externalRef,
      p_starts_at: preview.startsAt,
      p_expires_at: preview.expiresAt,
      p_paid_amount: preview.paidAmount,
      p_currency: COUPON_CURRENCY,
      p_ledger: preview.ledger,
      p_expected_ids: preview.expectedIds,
    })

    if (error) {
      if (isMissingFunction(error)) return { ok: false, error: 'unavailable' }
      throw new Error('Could not redeem the coupon: ' + error.message)
    }

    const result = (data ?? {}) as {
      ok?: unknown
      stale?: unknown
      error?: unknown
      expires_at?: unknown
      uses_left?: unknown
    }
    if (result.stale === true) continue
    if (result.ok === true) {
      return {
        ok: true,
        expiresAt: typeof result.expires_at === 'string' ? result.expires_at : preview.expiresAt,
        usesLeft: Number(result.uses_left),
      }
    }
    const refusal = String(result.error ?? '')
    if (refusal === 'already_used' || refusal === 'exhausted' || refusal === 'disabled' ||
        refusal === 'not_found' || refusal === 'rate_limited') {
      return { ok: false, error: refusal as RedeemError }
    }
    return { ok: false, error: 'failed' }
  }

  return { ok: false, error: 'busy' }
}

/**
 * A refund/chargeback kills the coupon and removes exactly the pass time each
 * use granted: the stored pass ledger keeps every order's value, so revoking
 * the coupon's own entries leaves paid time untouched. Idempotent: calling it
 * twice re-disables the coupon and finds no ledgers left to change.
 */
export async function disablePassCouponForOrder(
  supabase: SupabaseClient,
  provider: 'paddle' | 'cashfree',
  orderId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc('mla_disable_pass_coupon', {
    p_provider: provider,
    p_order_id: orderId,
  })
  if (error) {
    if (isMissingFunction(error)) return false
    throw new Error('Could not disable the refunded coupon: ' + error.message)
  }

  const result = (data ?? {}) as { found?: unknown; uses?: unknown }
  if (result.found !== true) return false

  const uses = Array.isArray(result.uses) ? result.uses : []
  for (const use of uses) {
    const ref = typeof (use as { external_ref?: unknown }).external_ref === 'string'
      ? (use as { external_ref: string }).external_ref
      : ''
    if (!ref) continue
    await revokePlayerPassValue(supabase, 'manual', ref)
  }
  return true
}
