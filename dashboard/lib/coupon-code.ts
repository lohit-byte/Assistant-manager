/** Client-safe coupon helpers: no Node or database imports (the Billing and
 * Player Hub components import these too). Hashing lives in ../lib/coupons.ts,
 * which only server code imports. */

/** One coupon is minted per paid yearly server invoice. */
export const COUPON_CODE_LENGTH = 20
/** Gift uses per plan: Team (and legacy yearly) 5, Alliance 10. */
export const COUPON_USES_TEAM = 5
export const COUPON_USES_ALLIANCE = 10
/** A code must be used within 90 days of the day it was first issued. */
export const COUPON_EXPIRY_DAYS = 90
/** One player may receive at most this many gifted months in a rolling year. */
export const COUPON_GIFTED_MONTHS_PER_YEAR = 3
export const COUPON_EXTERNAL_REF_PREFIX = 'passcoupon:'

/** Uppercase letters and digits only, so paste damage (spaces, dashes) is harmless. */
export function normalizeCouponCode(input: string): string {
  return String(input ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase()
}

export function isValidCouponCode(code: string): boolean {
  return new RegExp('^[A-F0-9]{' + COUPON_CODE_LENGTH + '}$').test(code)
}

/** Display form: ABCD-EFGH-IJKL-MNOP-QRST. */
export function formatCouponCode(code: string): string {
  return normalizeCouponCode(code).replace(/(.{4})(?=.)/g, '$1-')
}

/** Yearly plans (Team, Alliance and the legacy elite yearly) get a coupon; monthly none. */
export function isYearlyPlanId(planId: string | null | undefined): boolean {
  if (!planId) return false
  return planId === 'elite' || planId.endsWith('_yearly')
}

/** How many gifts a yearly plan carries. Alliance 10, everything else yearly 5. */
export function couponMaxUses(planId: string | null | undefined): number {
  if (!planId) return COUPON_USES_TEAM
  return planId.startsWith('alliance') ? COUPON_USES_ALLIANCE : COUPON_USES_TEAM
}

/** Plan id for a coupon's guild, read from the yearly plan id we were given. */
export function couponPlanLabel(planId: string | null | undefined): string {
  return planId ? planId.replace(/_/g, ' ') : 'Yearly plan'
}

export function couponExternalRef(couponId: string, discordId: string): string {
  return COUPON_EXTERNAL_REF_PREFIX + couponId + ':' + discordId.replace(/\D/g, '')
}

/** True for a pass row whose time came from a coupon rather than a purchase. */
export function isGiftPassRef(externalRef: string | null | undefined): boolean {
  return String(externalRef ?? '').startsWith(COUPON_EXTERNAL_REF_PREFIX)
}
