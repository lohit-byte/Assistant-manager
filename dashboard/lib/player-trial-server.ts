import type { SupabaseClient } from '@supabase/supabase-js'
import { buildTrialPass } from './player-trial.ts'

export interface TrialStartResult {
  started: boolean
  reason: 'started' | 'pass_history' | 'already_started' | 'error'
}

/**
 * Start the one-time 14-day Player Pass trial for a Discord id.
 *
 * Trusted server code only (service role): the Discord id must come from the
 * signed-in session, never from a request body. Idempotent by design — a player
 * with any pass history gets `pass_history`, and a concurrent second call hits
 * the `(source, external_ref)` unique index (`23505`) and is treated the same.
 */
export async function ensurePlayerTrial(
  service: SupabaseClient,
  discordId: string,
): Promise<TrialStartResult> {
  try {
    const { data, error } = await service
      .from('player_passes')
      .select('id')
      .eq('discord_id', discordId)
      .limit(1)
    if (error) return { started: false, reason: 'error' }
    if (data && data.length > 0) return { started: false, reason: 'pass_history' }

    const { error: insertError } = await service
      .from('player_passes')
      .insert(buildTrialPass(discordId, new Date()))
    if (!insertError) return { started: true, reason: 'started' }
    if (insertError.code === '23505') return { started: false, reason: 'already_started' }
    return { started: false, reason: 'error' }
  } catch {
    return { started: false, reason: 'error' }
  }
}
