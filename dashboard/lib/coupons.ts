import { createHash, randomBytes } from 'node:crypto'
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
  COUPON_GIFT_VALUE_USD,
  couponDebtUsd,
  couponShortfallUsd,
  recordCouponDebt,
  remainingGiftValueUsd,
} from './coupon-debt.ts'
import {
  COUPON_CODE_LENGTH,
  COUPON_EXPIRY_DAYS,
  COUPON_EXTERNAL_REF_PREFIX,
  COUPON_GIFTED_MONTHS_PER_YEAR,
  COUPON_USES_ALLIANCE,
  COUPON_USES_TEAM,
  couponExternalRef,
  couponMaxUses,
  formatCouponCode,
  isGiftPassRef,
  isYearlyPlanId,
  isValidCouponCode,
  normalizeCouponCode,
} from './coupon-code.ts'

export {
  COUPON_CODE_LENGTH,
  COUPON_EXPIRY_DAYS,
  COUPON_EXTERNAL_REF_PREFIX,
  COUPON_GIFTED_MONTHS_PER_YEAR,
  COUPON_USES_ALLIANCE,
  COUPON_USES_TEAM,
  couponExternalRef,
  couponMaxUses,
  formatCouponCode,
  isGiftPassRef,
  isYearlyPlanId,
  isValidCouponCode,
  normalizeCouponCode,
}

/** Coupon passes are always valued in USD so the redemption price is stable. */
const COUPON_CURRENCY: Currency = 'USD'
/** The pass a coupon use grants, always one month. */
const COUPON_PLAN: PlayerPlanKey = 'player_monthly'
/** The source recorded on a gifted pass row (never a payment provider). */
const GIFT_PASS_SOURCE = 'manual'
const MAX_REDEEM_ATTEMPTS = 3
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type CouponStatus = 'unissued' | 'active' | 'exhausted' | 'expired' | 'disabled'

export interface CouponSummary {
  id: string
  status: CouponStatus
  uses: number
  maxUses: number
  usesLeft: number
  planId: string | null
  codeVersion: number
  issuedAt: string | null
  expiresAt: string | null
  createdAt: string
}

export interface YearlyCouponInput {
  provider: 'paddle' | 'cashfree'
  orderId: string
  guildId: string
  planId: string | null | undefined
  buyerDiscordId?: string | null
}

export interface CouponMint {
  created: boolean
  couponId: string
  maxUses: number
  uses: number
}

export type CouponError =
  | 'invalid_code'
  | 'not_found'
  | 'not_issued'
  | 'disabled'
  | 'exhausted'
  | 'expired'
  | 'already_used'
  | 'yearly_limit'
  | 'active_pass'
  | 'rate_limited'
  | 'busy'
  | 'unavailable'
  | 'collision'
  | 'failed'

export type RedeemCouponResult =
  | { ok: true; expiresAt: string; usesLeft: number }
  | { ok: false; error: CouponError }

export type IssueCouponResult =
  | { ok: true; code: string; expiresAt: string | null; usesLeft: number; codeVersion: number }
  | { ok: false; error: CouponError }

/** A fresh 20-character hex code. 80 random bits; guessing one is hopeless. */
export function generateCouponCode(): string {
  return randomBytes(COUPON_CODE_LENGTH / 2).toString('hex').toUpperCase()
}

/**
 * The only form of a code that is ever stored: SHA-256 of the normalized code,
 * lowercase hex. Hashing happens here in Node, never in SQL or the browser.
 */
export function hashCouponCode(input: string): string {
  return createHash('sha256').update(normalizeCouponCode(input), 'utf8').digest('hex')
}

/** The message shown for each refusal. */
export const COUPON_ERROR_MESSAGE: Record<CouponError, string> = {
  invalid_code: 'That code does not look right. Check it and try again.',
  not_found: 'No coupon matches that code.',
  not_issued: 'This coupon does not have a code yet.',
  disabled: 'This coupon was cancelled after a refund.',
  exhausted: 'This coupon has no uses left.',
  expired: 'This coupon has expired.',
  already_used: 'You already used this coupon.',
  yearly_limit: 'You have already had 3 gifted months this year. That is the yearly limit.',
  active_pass: 'You already have a paid Player Pass. Redeem the gift after it ends.',
  rate_limited: 'Too many attempts. Wait a few minutes and try again.',
  busy: 'The pass was being updated. Please try again.',
  unavailable: 'Coupons are not available yet.',
  collision: 'Could not create a unique code. Please try again.',
  failed: 'Could not redeem the coupon. Please try again.',
}

/** Older name kept so existing call sites keep working. */
export const REDEEM_ERROR_MESSAGE = COUPON_ERROR_MESSAGE

const REFUSALS: ReadonlySet<string> = new Set<CouponError>([
  'invalid_code',
  'not_found',
  'not_issued',
  'disabled',
  'exhausted',
  'expired',
  'already_used',
  'yearly_limit',
  'active_pass',
  'rate_limited',
  'busy',
  'unavailable',
  'collision',
  'failed',
])

function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202' || /could not find the function|schema cache/i.test(error.message ?? '')
}

/** 42703 = unknown column, 42P01 = unknown table: the migration is not applied. */
function isMissingSchema(error: { code?: string; message?: string }): boolean {
  if (error.code === '42703' || error.code === '42P01') return true
  return /column .* does not exist|relation .* does not exist|schema cache/i.test(error.message ?? '')
}

function asStatus(value: unknown): CouponStatus {
  if (value === 'unissued' || value === 'exhausted' || value === 'expired' || value === 'disabled') {
    return value
  }
  return 'active'
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function number(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** A coupon past its expiry date reads as expired even before anyone touches it. */
function effectiveStatus(row: Record<string, unknown>, nowMs: number): CouponStatus {
  const status = asStatus(row.status)
  if (status !== 'active' && status !== 'unissued') return status
  const expiresMs = Date.parse(String(row.expires_at ?? ''))
  if (status === 'active' && Number.isFinite(expiresMs) && expiresMs <= nowMs) return 'expired'
  return status
}

function mapCouponRow(row: Record<string, unknown>, nowMs: number): CouponSummary {
  const maxUses = number(row.max_uses, COUPON_USES_TEAM)
  const uses = number(row.uses, 0)
  return {
    id: String(row.id ?? ''),
    status: effectiveStatus(row, nowMs),
    uses,
    maxUses,
    usesLeft: Math.max(0, maxUses - uses),
    planId: text(row.plan_id),
    codeVersion: number(row.code_version, 0),
    issuedAt: text(row.issued_at),
    expiresAt: text(row.expires_at),
    createdAt: text(row.created_at) ?? '',
  }
}

/**
 * Mint the coupon for one paid yearly order, or return the one already stored
 * for it. Idempotent on (provider, order_id): a replayed webhook and a retry
 * after a partial failure both return the same coupon and never mint a second.
 *
 * No code is created (or returned) here: the buyer issues one from Billing, so
 * the plaintext only ever exists in that HTTP response.
 */
export async function ensureYearlyPassCoupon(
  supabase: SupabaseClient,
  input: YearlyCouponInput,
): Promise<CouponMint | null> {
  if (!isYearlyPlanId(input.planId)) return null

  // Lock the Door: an account with an open coupon debt gets no new gift coupon,
  // even when a provider auto-renews the invoice. The plan itself still applies.
  const debt = await couponDebtUsd(supabase, input.buyerDiscordId ?? null)
  if (debt > 0) {
    console.warn('Skipped the yearly Player Pass coupon: the buyer has an open coupon debt', {
      orderId: input.orderId,
      amountUsd: debt,
    })
    return null
  }

  const { data, error } = await supabase.rpc('mla_create_pass_coupon', {
    p_guild_id: input.guildId,
    p_provider: input.provider,
    p_order_id: input.orderId,
    p_plan_id: input.planId ?? null,
    p_buyer_discord_id: input.buyerDiscordId ?? null,
  })

  if (error) {
    // Deploy-before-migration: no coupon table yet, the paid order still counts.
    if (isMissingFunction(error) || isMissingSchema(error)) return null
    throw new Error('Could not create the Player Pass coupon: ' + error.message)
  }

  const record = (data ?? {}) as Record<string, unknown>
  if (typeof record.id !== 'string') return null
  return {
    created: record.created === true,
    couponId: record.id,
    maxUses: number(record.max_uses, couponMaxUses(input.planId)),
    uses: number(record.uses, 0),
  }
}

/** Coupons of one server, for the Billing page (staff only). Never a code. */
export async function listGuildPassCoupons(
  supabase: SupabaseClient,
  guildId: string,
  now: Date = new Date(),
): Promise<CouponSummary[]> {
  if (!/^\d+$/.test(guildId)) return []
  const { data, error } = await supabase
    .from('player_pass_coupons')
    .select('id, uses, max_uses, status, plan_id, created_at, issued_at, expires_at, code_version')
    .eq('guild_id', guildId)
    .order('created_at', { ascending: false })
  if (error) {
    // Deploy-before-migration: the card simply has nothing to show.
    if (isMissingFunction(error) || isMissingSchema(error)) return []
    throw new Error('Could not read the server coupons: ' + error.message)
  }
  const nowMs = now.getTime()
  return (data ?? []).map((row) => mapCouponRow(row as Record<string, unknown>, nowMs))
}

/**
 * Issue a code for one coupon, or regenerate a leaked one. The caller must have
 * already checked server access for the guild; the guild id is re-checked here
 * so an id from another server cannot be issued against.
 *
 * The plaintext is returned exactly once. Only its hash is stored; the old code
 * (if any) stops working immediately and the used count carries over.
 */
export async function issueGuildPassCoupon(
  supabase: SupabaseClient,
  input: { couponId: string; guildId: string },
): Promise<IssueCouponResult> {
  if (!UUID_PATTERN.test(input.couponId) || !/^\d+$/.test(input.guildId)) {
    return { ok: false, error: 'not_found' }
  }

  const { data: coupon, error: readError } = await supabase
    .from('player_pass_coupons')
    .select('id, guild_id, status')
    .eq('id', input.couponId)
    .eq('guild_id', input.guildId)
    .maybeSingle()
  if (readError) {
    if (isMissingFunction(readError) || isMissingSchema(readError)) {
      return { ok: false, error: 'unavailable' }
    }
    throw new Error('Could not read the coupon: ' + readError.message)
  }
  if (!coupon) return { ok: false, error: 'not_found' }

  const status = asStatus((coupon as Record<string, unknown>).status)
  if (status === 'disabled') return { ok: false, error: 'disabled' }
  if (status === 'exhausted') return { ok: false, error: 'exhausted' }
  if (status === 'expired') return { ok: false, error: 'expired' }

  const code = generateCouponCode()
  const { data, error } = await supabase.rpc('mla_issue_pass_coupon', {
    p_coupon_id: input.couponId,
    p_code_hash: hashCouponCode(code),
  })
  if (error) {
    if (isMissingFunction(error) || isMissingSchema(error)) return { ok: false, error: 'unavailable' }
    if (error.code === '23505') return { ok: false, error: 'collision' }
    throw new Error('Could not issue the coupon code: ' + error.message)
  }

  const result = (data ?? {}) as Record<string, unknown>
  if (result.ok !== true) {
    const refusal = String(result.error ?? '')
    if (REFUSALS.has(refusal)) return { ok: false, error: refusal as CouponError }
    return { ok: false, error: 'failed' }
  }

  console.log('Player Pass coupon code issued', { couponId: input.couponId, version: result.code_version })
  return {
    ok: true,
    code,
    expiresAt: text(result.expires_at),
    usesLeft: number(result.uses_left, 0),
    codeVersion: number(result.code_version, 1),
  }
}

interface CouponPreview {
  startsAt: string
  expiresAt: string
  ledger: PassLedgerEntry[]
  expectedIds: number[]
  paidAmount: number
}

/**
 * Everything the redemption transaction needs, computed the way
 * grantStackedPass does. Coupon time only stacks on coupon time: an active paid
 * pass (or a lifetime manual grant) refuses the gift instead of being extended.
 */
async function previewCouponPass(
  supabase: SupabaseClient,
  discordId: string,
  externalRef: string,
  now: Date,
): Promise<CouponPreview | 'active_pass'> {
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
  // A purchased (or manually granted) pass is never stacked onto by a gift.
  if (activePaid.some((row) => !isGiftPassRef(row.external_ref))) return 'active_pass'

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
  if (window.lifetime) return 'active_pass'

  const paidAmount = PLAYER_PLANS[COUPON_PLAN].prices[COUPON_CURRENCY]
  const entry: PassLedgerEntry = {
    provider: GIFT_PASS_SOURCE,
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
 * The rule checks, the use record and the pass grant all happen inside one
 * transaction (`mla_redeem_pass_coupon`): a per-player advisory lock and a row
 * lock on the coupon mean the last use cannot be handed out twice, one user
 * cannot redeem twice, and the yearly cap cannot be raced. A stale preview
 * (another grant landed in between) aborts without recording a use and is
 * retried here.
 */
export async function redeemPassCoupon(
  supabase: SupabaseClient,
  input: { code: string; discordId: string; now?: Date },
): Promise<RedeemCouponResult> {
  const code = normalizeCouponCode(input.code)
  if (!isValidCouponCode(code)) return { ok: false, error: 'invalid_code' }

  const discordId = input.discordId.replace(/\D/g, '')
  if (!discordId) return { ok: false, error: 'invalid_code' }

  const codeHash = hashCouponCode(code)
  const now = input.now ?? new Date()

  const couponId = await findCouponId(supabase, codeHash)
  const externalRef = couponExternalRef(couponId, discordId)

  for (let attempt = 0; attempt < MAX_REDEEM_ATTEMPTS; attempt += 1) {
    const preview = await previewCouponPass(supabase, discordId, externalRef, now)
    if (preview === 'active_pass') return { ok: false, error: 'active_pass' }

    const { data, error } = await supabase.rpc('mla_redeem_pass_coupon', {
      p_code_hash: codeHash,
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
      if (isMissingFunction(error) || isMissingSchema(error)) return { ok: false, error: 'unavailable' }
      throw new Error('Could not redeem the coupon: ' + error.message)
    }

    const result = (data ?? {}) as Record<string, unknown>
    if (result.stale === true) continue
    if (result.ok === true) {
      return {
        ok: true,
        expiresAt: typeof result.expires_at === 'string' ? result.expires_at : preview.expiresAt,
        usesLeft: number(result.uses_left, 0),
      }
    }
    const refusal = String(result.error ?? '')
    if (REFUSALS.has(refusal)) return { ok: false, error: refusal as CouponError }
    return { ok: false, error: 'failed' }
  }

  return { ok: false, error: 'busy' }
}

/**
 * Resolve the coupon row for a code hash (id only). The redemption RPC re-reads
 * and locks the row by hash anyway; this read only supplies the pass ref so a
 * refund can find the grant again. A missing coupon yields a synthetic id and
 * the RPC refuses the redemption.
 */
async function findCouponId(supabase: SupabaseClient, codeHash: string): Promise<string> {
  const { data, error } = await supabase
    .from('player_pass_coupons')
    .select('id')
    .eq('code_hash', codeHash)
    .maybeSingle()
  if (error) {
    if (isMissingFunction(error) || isMissingSchema(error)) return 'unknown'
    throw new Error('Could not read the coupon: ' + error.message)
  }
  const id = (data as Record<string, unknown> | null)?.id
  return typeof id === 'string' ? id : 'unknown'
}

/**
 * A refund/chargeback kills the coupon and revokes every Player Pass month it
 * granted. The pass ledger keeps every grant's value, so revoking the coupon's
 * own refs removes exactly the gifted time and leaves purchased time alone.
 * Idempotent: calling it twice re-disables the coupon and finds no refs left to
 * revoke.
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
    if (isMissingFunction(error) || isMissingSchema(error)) return false
    throw new Error('Could not disable the refunded coupon: ' + error.message)
  }

  const result = (data ?? {}) as {
    found?: unknown
    coupon_id?: unknown
    guild_id?: unknown
    order_id?: unknown
    plan_id?: unknown
    buyer_discord_id?: unknown
    uses?: unknown
  }
  if (result.found !== true) return false

  const couponId = text(result.coupon_id)
  const orderRef = text(result.order_id)
  const planRef = text(result.plan_id)
  const guildId = text(result.guild_id)
  const buyerId = text(result.buyer_discord_id)

  // Lock the Door: the debt lands on the account that paid the invoice. Coupons
  // minted before the buyer was recorded fall back to the server owner.
  const account = buyerId ?? (guildId ? await guildOwner(supabase, guildId) : null)

  const uses = Array.isArray(result.uses) ? result.uses : []
  const revokedRefs: string[] = []
  let bookedUsd = 0
  for (const use of uses) {
    const record = use as Record<string, unknown>
    const ref = text(record.external_ref)
    const discordId = text(record.discord_id)
    if (!ref) continue

    // How much gifted time can this refund actually take back? Whatever the pass
    // already consumed stays with the player and becomes a debt.
    const before = discordId ? await remainingGiftValueUsd(supabase, discordId) : 0
    const revoked = await revokePlayerPassValue(supabase, GIFT_PASS_SOURCE, ref)
    const after = discordId ? await remainingGiftValueUsd(supabase, discordId) : 0
    if (revoked) revokedRefs.push(ref)

    const recovered = Math.min(COUPON_GIFT_VALUE_USD, Math.max(0, before - after))
    const shortfall = couponShortfallUsd(recovered)
    if (shortfall > 0) {
      const booked = await recordCouponDebt(supabase, {
        discordId: account,
        couponId,
        externalRef: ref,
        orderId: orderRef,
        planId: planRef,
        amountUsd: shortfall,
        detail: {
          provider,
          recovered_usd: Math.round(recovered * 100) / 100,
          // Recorded so a pre-migration row without an owner is still visible.
          guild_id: guildId,
          redeemer_discord_id: discordId,
        },
      })
      if (booked) bookedUsd += shortfall
    }
  }

  // Mark the uses revoked only after their value is gone, so a failure here
  // leaves the refs visible and the provider's retry can finish the job.
  if (couponId && revokedRefs.length > 0) {
    const { error: finishError } = await supabase.rpc('mla_finish_coupon_revocation', {
      p_coupon_id: couponId,
      p_refs: revokedRefs,
    })
    if (finishError) {
      throw new Error('Could not record the coupon revocation: ' + finishError.message)
    }
  }

  console.log('Player Pass coupon disabled after refund', {
    couponId,
    revoked: revokedRefs.length,
    debtUsd: Math.round(bookedUsd * 100) / 100,
    account: account ? 'attributed' : 'unattributed',
  })
  return true
}

/** The server owner is the fallback debtor when the coupon predates buyer capture. */
async function guildOwner(supabase: SupabaseClient, guildId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('guilds')
    .select('owner_discord_id')
    .eq('guild_id', guildId)
    .maybeSingle()
  if (error) {
    if (isMissingSchema(error)) return null
    throw new Error('Could not read the server owner for the coupon debt: ' + error.message)
  }
  return text((data as Record<string, unknown> | null)?.owner_discord_id)
}
