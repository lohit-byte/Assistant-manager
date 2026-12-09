import { createHmac, timingSafeEqual } from 'node:crypto'
import { planByAnyId, type PlanId } from './pricing.ts'
import type { PlayerPlanKey } from './player-pricing.ts'

export type { PlayerPlanKey }

export const PADDLE_PLAN_KEYS: PlayerPlanKey[] = ['player_monthly', 'player_yearly']

const PRICE_ENV: Record<PlayerPlanKey, string> = {
  player_monthly: 'PADDLE_PRICE_PLAYER_MONTHLY',
  player_yearly: 'PADDLE_PRICE_PLAYER_YEARLY',
}

/**
 * Production price ids as created in Paddle (2026-12-08 reprice). Price ids are public,
 * not secrets, so they live in code as the default; the env var above can
 * override them for sandbox/rotated catalogues.
 */
const PRICE_FALLBACK: Record<PlayerPlanKey, string> = {
  player_monthly: 'pri_01m9a2exy81pj818ggnx46x2g0',
  player_yearly: 'pri_01m9a2ey6k9tdmsm6kbhewdhr3',
}

/** The Paddle price id for a player plan: env override, else the shipped default. */
export function playerPriceId(planKey: PlayerPlanKey): string | null {
  return process.env[PRICE_ENV[planKey]] || PRICE_FALLBACK[planKey] || null
}

const PASS_DAYS: Record<PlayerPlanKey, number> = {
  player_monthly: 30,
  player_yearly: 365,
}

export interface PaddleConfig {
  apiKey: string
  webhookSecret: string
  env: 'sandbox' | 'production'
  priceIds: Partial<Record<PlayerPlanKey, string>>
}

export function paddleConfig(): PaddleConfig | null {
  const apiKey = process.env.PADDLE_API_KEY ?? ''
  const webhookSecret = process.env.PADDLE_WEBHOOK_SECRET
  // The webhook only needs the secret; checkout separately requires the key.
  if (!webhookSecret) return null

  const priceIds: Partial<Record<PlayerPlanKey, string>> = {}
  for (const key of PADDLE_PLAN_KEYS) {
    const value = playerPriceId(key)
    if (value) priceIds[key] = value
  }

  return {
    apiKey,
    webhookSecret,
    env: process.env.PADDLE_ENV === 'production' ? 'production' : 'sandbox',
    priceIds,
  }
}

function parseSignatureHeader(header: string): { ts: string; h1: string } | null {
  const parts = header.split(';').map((part) => part.trim())
  const ts = parts.find((part) => part.startsWith('ts='))?.slice(3)
  const h1 = parts.find((part) => part.startsWith('h1='))?.slice(3)
  if (!ts || !h1) return null
  return { ts, h1 }
}

export function verifyPaddleSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false
  const parsed = parseSignatureHeader(signatureHeader)
  if (!parsed) return false

  const expected = createHmac('sha256', secret).update(`${parsed.ts}:${rawBody}`).digest()
  let received: Buffer
  try {
    received = Buffer.from(parsed.h1, 'hex')
  } catch {
    return false
  }
  if (received.length !== expected.length) return false
  return timingSafeEqual(expected, received)
}

/**
 * Guild-plan purchases are prepared by `/api/paddle/guild-intent`, which checks
 * that the caller is staff of the guild, and the browser only carries the signed
 * result as `custom_data`. A checkout created straight from the public Paddle
 * client token cannot forge the signature, so it cannot name a guild it does not
 * staff. The webhook only derives a guild from signed data (or from a
 * no-price/manual invoice, which the browser cannot create).
 */
export interface GuildPurchaseIntent {
  guildId: string
  planId: PlanId
  /** The staff member paying; signed so the coupon debt can be attributed to them. */
  discordId: string
  ts: number
  sig: string
}

const GUILD_INTENT_TTL_MS = 24 * 60 * 60 * 1000

function guildIntentSignature(
  secret: string,
  guildId: string,
  planId: string,
  discordId: string,
  ts: number,
): Buffer {
  return createHmac('sha256', secret)
    .update(`${guildId}.${planId}.${discordId}.${ts}`)
    .digest()
}

export function signGuildPurchase(
  guildId: string,
  planId: PlanId,
  discordId: string,
  now: number = Date.now(),
): GuildPurchaseIntent {
  const config = paddleConfig()
  if (!config) throw new Error('Paddle is not configured')
  const sig = guildIntentSignature(config.webhookSecret, guildId, planId, discordId, now).toString(
    'base64url',
  )
  return { guildId, planId, discordId, ts: now, sig }
}

export function verifyGuildPurchase(
  customData: Record<string, unknown>,
  now: number = Date.now(),
): { guildId: string; planId: PlanId; discordId: string } | null {
  const config = paddleConfig()
  if (!config) return null

  const guildId = customData.guildId
  const planId = customData.planId
  const discordId = customData.discordId
  const ts = customData.ts
  const sig = customData.sig

  if (typeof guildId !== 'string' || !/^\d+$/.test(guildId)) return null
  if (typeof planId !== 'string' || !planByAnyId(planId)) return null
  if (typeof discordId !== 'string' || !/^\d{17,20}$/.test(discordId)) return null
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return null
  if (!Number.isFinite(now) || Math.abs(now - ts) > GUILD_INTENT_TTL_MS) return null
  if (typeof sig !== 'string') return null

  const expected = guildIntentSignature(config.webhookSecret, guildId, planId, discordId, ts)
  const received = Buffer.from(sig, 'base64url')
  if (received.length !== expected.length) return null
  return timingSafeEqual(received, expected)
    ? { guildId, planId: planId as PlanId, discordId }
    : null
}

/**
 * Reads the Discord id and plan from the transaction's custom_data. Paddle
 * copies transaction custom_data onto the subscription and its renewals.
 */
export function paddlePlanFromCustomData(
  customData: Record<string, unknown>,
): { planKey: PlayerPlanKey; discordId: string } | null {
  const planKey = customData.plan_key
  const discordId = customData.discord_id
  if (typeof planKey !== 'string' || !PADDLE_PLAN_KEYS.includes(planKey as PlayerPlanKey)) {
    return null
  }
  if (typeof discordId !== 'string' || !/^\d{17,20}$/.test(discordId)) {
    return null
  }
  return { planKey: planKey as PlayerPlanKey, discordId }
}

export function passExpiry(planKey: PlayerPlanKey, startsAt: Date): Date {
  return new Date(startsAt.getTime() + PASS_DAYS[planKey] * 86_400_000)
}

interface PaddleTransactionResponse {
  data?: {
    id?: string
    checkout?: { url?: string }
  }
}

/**
 * Create the Paddle transaction for one Player Pass.
 *
 * The browser opens it with `Paddle.Checkout.open({ transactionId, settings: {
 * successUrl } })` so the redirect after payment is ours. Never send
 * `checkout.url` here: Paddle treats it as the checkout page URL, so the customer
 * would be sent to our return URL instead of a payment page.
 */
export async function createPaddleCheckout(input: {
  planKey: PlayerPlanKey
  discordId: string
}): Promise<{ transactionId: string; url: string | null }> {
  const config = paddleConfig()
  if (!config || !config.apiKey) throw new Error('Paddle API key is not configured')

  const priceId = playerPriceId(input.planKey)
  if (!priceId) throw new Error(`No Paddle price configured for ${input.planKey}`)

  const base =
    config.env === 'sandbox' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com'

  const response = await fetch(`${base}/transactions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      items: [{ price_id: priceId, quantity: 1 }],
      custom_data: { plan_key: input.planKey, discord_id: input.discordId },
    }),
    cache: 'no-store',
  })

  const payload = (await response.json().catch(() => ({}))) as PaddleTransactionResponse & {
    error?: { detail?: string }
  }
  const transactionId = payload.data?.id
  if (!response.ok || !transactionId) {
    throw new Error(payload.error?.detail || `Paddle returned ${response.status}`)
  }

  return { transactionId, url: payload.data?.checkout?.url ?? null }
}
