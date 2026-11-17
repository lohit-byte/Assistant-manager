import { PLAYER_PLANS, type PlayerPlanKey } from './player-pricing.ts'
import type { Currency } from './pricing.ts'

/**
 * Cashfree handles the INR Player Pass checkout; Paddle handles USD.
 *
 * The order id is the only thing the webhook can trust, so it carries the plan
 * and the Discord id: `p<discordId>_<planCode>_<random>`. Every value the grant
 * needs is derived from provider-verified data, never from the browser.
 */
export const PLAYER_CASHFREE_CODE: Record<PlayerPlanKey, string> = {
  player_monthly: 'pm',
  player_yearly: 'py',
}

const CODE_TO_PLAN: Record<string, PlayerPlanKey> = {
  pm: 'player_monthly',
  py: 'player_yearly',
}

const ORDER_ID_PATTERN = /^p(\d{17,20})_(pm|py)_[a-z0-9]+$/

export interface PlayerOrderRef {
  discordId: string
  planKey: PlayerPlanKey
}

/** Build the Cashfree order id for one Player Pass purchase. */
export function playerOrderId(discordId: string, planKey: PlayerPlanKey, at = Date.now()): string {
  if (!/^\d{17,20}$/.test(discordId)) {
    throw new Error('A valid Discord id is required for a Player Pass order.')
  }
  return `p${discordId}_${PLAYER_CASHFREE_CODE[planKey]}_${at.toString(36)}`
}

/** Read the plan and Discord id back out of a Cashfree order id. */
export function parsePlayerOrderId(orderId: string): PlayerOrderRef | null {
  const match = ORDER_ID_PATTERN.exec(orderId)
  if (!match) return null
  const planKey = CODE_TO_PLAN[match[2]]
  if (!planKey) return null
  return { discordId: match[1], planKey }
}

/** True for an order id this module generated (a player pass, not a server plan). */
export function isPlayerOrderId(orderId: string): boolean {
  return parsePlayerOrderId(orderId) !== null
}

/** The catalogue price a Cashfree Player Pass order must have been charged. */
export function playerAmount(planKey: PlayerPlanKey, currency: Currency): number {
  return PLAYER_PLANS[planKey].prices[currency]
}
