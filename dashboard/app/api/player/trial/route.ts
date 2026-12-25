import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { ACCOUNT_BLACKLISTED_MESSAGE } from '@/lib/blacklist'
import { ensurePlayerTrial } from '@/lib/player-trial-server'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Starts the one-time 14-day Player Pass trial for the signed-in player.
 *
 * The Discord id comes from the session only — never from the request body —
 * so this can only ever create a trial for the caller. Blacklisted accounts
 * are refused; the shared helper is idempotent and race-safe.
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
    const result = await ensurePlayerTrial(createServiceClient(), discordId)
    if (result.reason === 'blacklisted') {
      return NextResponse.json(
        { started: false, reason: 'blacklisted', error: ACCOUNT_BLACKLISTED_MESSAGE },
        { status: 403 },
      )
    }
    if (result.reason === 'error') {
      return NextResponse.json(
        { started: false, reason: 'error', error: 'Could not start your free trial. Refresh to try again.' },
        { status: 500 },
      )
    }
    return NextResponse.json(result)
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
