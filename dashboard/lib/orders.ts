import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * One row per provider order id (`processed_orders`), used by the payment
 * webhooks to make a retried or replayed delivery idempotent.
 *
 * The database has a `(provider, order_id)` primary key, so the insert is the
 * atomic claim: exactly one caller wins, every retry sees a duplicate. It is
 * deleted again only when the grant itself failed, so the provider's retry can
 * reprocess a paid order instead of losing it.
 */
export interface OrderClaim {
  provider: 'cashfree' | 'paddle'
  orderId: string
  guildId?: string | null
  discordId?: string | null
  amount?: number | null
  currency?: string | null
}

export async function claimOrder(service: SupabaseClient, claim: OrderClaim): Promise<boolean> {
  const { error } = await service.from('processed_orders').insert({
    provider: claim.provider,
    order_id: claim.orderId,
    guild_id: claim.guildId ?? null,
    discord_id: claim.discordId ?? null,
    amount: claim.amount ?? null,
    currency: claim.currency ?? null,
  })

  if (!error) return true
  // 23505 = duplicate key: this delivery was already processed. Treat as success.
  if (error.code === '23505') return false
  throw new Error(`Could not claim ${claim.provider} order ${claim.orderId}: ${error.message}`)
}

export async function releaseOrder(
  service: SupabaseClient,
  provider: OrderClaim['provider'],
  orderId: string,
): Promise<void> {
  const { error } = await service
    .from('processed_orders')
    .delete()
    .eq('provider', provider)
    .eq('order_id', orderId)
  if (error) {
    console.error(`Could not release ${provider} order ${orderId} after a failed grant:`, error.message)
  }
}
