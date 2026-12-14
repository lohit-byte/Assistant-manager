/**
 * Tiny in-process rate limiter for the public/machine API routes.
 *
 * This is best effort: each serverless instance has its own map and a cold start
 * resets it. It exists to stop a single caller hammering the payment provider or
 * an endpoint from one instance; the durable limit belongs at the hosting edge
 * or in a shared store. Never use it as an authorization check.
 */
interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()
const MAX_KEYS = 10_000

export interface RateLimitResult {
  ok: boolean
  retryAfterSeconds: number
}

export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now()
  const bucket = buckets.get(key)

  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_KEYS) {
      // Drop expired buckets before refusing to grow the map.
      buckets.forEach((value, bucketKey) => {
        if (value.resetAt <= now) buckets.delete(bucketKey)
      })
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { ok: true, retryAfterSeconds: 0 }
  }

  bucket.count += 1
  if (bucket.count > limit) {
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) }
  }
  return { ok: true, retryAfterSeconds: 0 }
}

/** Best-effort caller key: the authenticated Discord id, else the forwarded IP. */
export function callerKey(request: Request, discordId?: string | null): string {
  if (discordId) return `discord:${discordId}`
  const forwarded = request.headers.get('x-forwarded-for') ?? ''
  const ip = forwarded.split(',')[0]?.trim()
  return `ip:${ip || 'unknown'}`
}
