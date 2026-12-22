import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { buildTrialPass } from '@/lib/player-trial'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Starts the one-time 14-day Player Pass trial for the signed-in player.
 *
 * The Discord id comes from the session only — never from the request body —
 * so this can only ever create a trial for the caller. Idempotent by design:
 * a player with any pass history gets `started: false`, and a concurrent second
 * call hits the `(source, external_ref)` unique index and is treated the same.
 */
export async function POST() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  if (!discordId) {
    return NextResponse.json({ error: 'Sign in with Discord to start your trial.' }, { status: 401 })
  }

  try {
    const service = createServiceClient()
    const { data: existing, error: readError } = await service
      .from('player_passes')
      .select('id')
      .eq('discord_id', discordId)
      .limit(1)
    if (readError) throw new Error(readError.message)

    if (existing && existing.length > 0) {
      return NextResponse.json({ started: false, reason: 'pass_history' })
    }

    const { error: insertError } = await service
      .from('player_passes')
      .insert(buildTrialPass(discordId, new Date()))
    if (insertError) {
      // 23505 = unique violation: another request started the same trial first.
      if (insertError.code === '23505') {
        return NextResponse.json({ started: false, reason: 'already_started' })
      }
      throw new Error(insertError.message)
    }

    return NextResponse.json({ started: true })
  } catch (error) {
    console.error(
      'Trial start failed',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json(
      { error: 'Could not start your free trial. Refresh to try again.' },
      { status: 500 },
    )
  }
}
