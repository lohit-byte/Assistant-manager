import type { SupabaseClient } from '@supabase/supabase-js'
import { buildTrialPass } from './player-trial.ts'
import { isUserBlacklisted } from './blacklist.ts'

export interface TrialStartResult {
  started: boolean
  reason: 'started' | 'pass_history' | 'already_started' | 'blacklisted' | 'error'
}

/**
 * Start the one-time 14-day Player Pass trial for a Discord id.
 *
 * Trusted server code only (service role): the Discord id must come from the
 * signed-in session, never from a request body. Blacklisted accounts never
 * start a trial, and a player with any pass history gets `pass_history`.
 * Concurrent second calls hit the `(source, external_ref)` unique index
 * (`23505`) and are treated the same.
 */
export async function ensurePlayerTrial(
  service: SupabaseClient,
  discordId: string,
): Promise<TrialStartResult> {
  try {
    const blocked = await isUserBlacklisted(service, discordId)
    if (blocked === null) return { started: false, reason: 'error' }
    if (blocked) return { started: false, reason: 'blacklisted' }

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
