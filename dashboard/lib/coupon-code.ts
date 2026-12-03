/** Client-safe coupon code helpers: no Node or database imports (the Billing
 * and Player Hub components import these too). */

/** One coupon is minted per paid yearly server invoice. */
export const COUPON_USES = 10
/** 20 hex characters = 80 random bits of code. */
export const COUPON_CODE_LENGTH = 20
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

export function couponExternalRef(couponId: string, discordId: string): string {
  return COUPON_EXTERNAL_REF_PREFIX + couponId + ':' + discordId.replace(/\D/g, '')
}
