import type { SupabaseClient } from '@supabase/supabase-js'
import type { Currency, PlanId } from './pricing.ts'
import type { SubscriptionUpdate } from './plans.ts'
import { stackedGuildTerm } from './stacking.ts'

function isMissingPlanColumn(error: { code?: string; message?: string }): boolean {
  const message = error.message ?? ''
  return /plan/i.test(message) && (error.code === 'PGRST204' || /column/i.test(message))
}

/**
 * Service-role write of the subscription columns. If the dashboard is deployed before the
 * 2026-12 migration runs, the `plan` column is missing: retry once without it so a paying
 * customer is still upgraded instead of losing their payment.
 */
export async function upsertGuildSubscription(
  client: SupabaseClient,
  guildId: string,
  update: SubscriptionUpdate,
): Promise<void> {
  const first = await client
    .from('guilds')
    .upsert({ guild_id: guildId, ...update }, { onConflict: 'guild_id' })

  if (!first.error) return

  if (!isMissingPlanColumn(first.error)) throw first.error

  console.warn('guilds.plan column is missing; run the 2026-12 migration. Upgrading without it.')
  const { plan: _plan, ...legacyUpdate } = update
  const retry = await client
    .from('guilds')
    .upsert({ guild_id: guildId, ...legacyUpdate }, { onConflict: 'guild_id' })

  if (retry.error) throw retry.error
}

const MAX_STACK_ATTEMPTS = 5

interface GuildRow {
  premium_status?: string | null
  premium_ends_at?: string | null
  plan?: string | null
  max_teams?: number | null
  last_order_id?: string | null
}

/**
 * Apply one paid purchase to a guild's term, stacking the remaining paid value
 * instead of overwriting it.
 *
 * The read-modify-write is guarded by `last_order_id` as a compare-and-set: when
 * two paid webhooks land together, the loser re-reads the winner's term and
 * recomputes on top of it, so no purchase is ever lost.
 */
export async function applyGuildSubscription(
  client: SupabaseClient,
  guildId: string,
  purchase: { planId: PlanId; orderId: string; currency: Currency; now?: Date },
): Promise<SubscriptionUpdate | null> {
  const now = purchase.now ?? new Date()

  for (let attempt = 0; attempt < MAX_STACK_ATTEMPTS; attempt += 1) {
    // `select('*')` keeps the deploy-before-migration fallback reachable: a
    // named `plan` column would fail the read itself when the column is absent.
    const { data, error } = await client
      .from('guilds')
      .select('*')
      .eq('guild_id', guildId)
      .maybeSingle()
    if (error) throw error

    const existing = (data as GuildRow | null) ?? null
    const term = stackedGuildTerm({
      premiumStatus: existing?.premium_status,
      premiumEndsAt: existing?.premium_ends_at,
      plan: existing?.plan,
      maxTeams: existing?.max_teams,
      newPlan: purchase.planId,
      currency: purchase.currency,
      now,
    })

    const update: SubscriptionUpdate = {
      plan: term.plan,
      max_teams: term.maxTeams,
      premium_status: 'premium',
      premium_ends_at: term.premiumEndsAt,
      last_order_id: purchase.orderId,
      last_renewal_ping: 0,
    }

    // No guild row yet: the first paid purchase inserts it. A plain insert
    // (not an upsert) means two concurrent first purchases cannot overwrite
    // each other: the loser sees 23505, retries and stacks on the winner.
    if (!existing) {
      let { error: insertError } = await client
        .from('guilds')
        .insert({ guild_id: guildId, ...update })
      if (insertError && isMissingPlanColumn(insertError)) {
        const { plan: _plan, ...legacyUpdate } = update
        const retry = await client.from('guilds').insert({ guild_id: guildId, ...legacyUpdate })
        insertError = retry.error
      }
      if (!insertError) return update
      if (insertError.code === '23505') continue
      throw insertError
    }

    let write = client.from('guilds').update(update).eq('guild_id', guildId)
    write =
      existing.last_order_id === null || existing.last_order_id === undefined
        ? write.is('last_order_id', null)
        : write.eq('last_order_id', existing.last_order_id)

    let { data: written, error: writeError } = await write.select('guild_id')

    // Deploy-before-migration fallback: still upgrade, just without `plan`.
    if (writeError && isMissingPlanColumn(writeError)) {
      console.warn('guilds.plan column is missing; run the 2026-12 migration. Upgrading without it.')
      const { plan: _plan, ...legacyUpdate } = update
      let legacy = client.from('guilds').update(legacyUpdate).eq('guild_id', guildId)
      legacy =
        existing.last_order_id === null || existing.last_order_id === undefined
          ? legacy.is('last_order_id', null)
          : legacy.eq('last_order_id', existing.last_order_id)
      const retry = await legacy.select('guild_id')
      written = retry.data
      writeError = retry.error
    }

    if (writeError) throw writeError
    // Another paid webhook won the race: re-read and stack on top of its term.
    if ((written ?? []).length > 0) return update
  }

  throw new Error(`Could not stack the guild subscription after ${MAX_STACK_ATTEMPTS} attempts`)
}
