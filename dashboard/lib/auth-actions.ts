'use client'

import { createClient } from '@/lib/supabase/client'

export type SignInMode = 'player' | 'server'

/**
 * The two front doors. `mode` only sets the post-login intent:
 *  - player: land on the individual page (`/player`), which offers the explicit
 *    "Start my free trial" action (the trial never starts on a GET) and is the page
 *    the bot's DM onboarding points at;
 *  - server: the callback checks Discord roles and sends staff to the
 *    two-door chooser, everyone else to the Player Hub.
 *
 * `next` overrides the destination (the Player Hub's schedule CTAs use it to
 * keep the visitor on the hub).
 */
export function signInNextPath(mode: SignInMode): string {
  return mode === 'player' ? '/player' : '/choose'
}

export async function beginDiscordSignIn(mode: SignInMode, next?: string): Promise<void> {
  const supabase = createClient()
  const target = next ?? signInNextPath(mode)
  const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(target)}`
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'discord',
    options: { redirectTo, scopes: 'identify guilds' },
  })
  if (error) throw new Error(error.message)
}

/**
 * Silent re-authorization for a signed-in user whose Discord link is missing or stale.
 *
 * `prompt=none` tells Discord to skip the consent screen and bounce straight back with a
 * fresh code when the app is still authorized, so a reconnect costs one redirect instead
 * of a click-through. If Discord no longer holds the grant it answers with an OAuth error
 * and the callback shows the normal sign-in path — never a loop.
 */
export async function reconnectDiscord(next?: string): Promise<void> {
  const supabase = createClient()
  const target = next ?? window.location.pathname
  const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(target)}`
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'discord',
    options: {
      redirectTo,
      scopes: 'identify guilds',
      queryParams: { prompt: 'none' },
    },
  })
  if (error) throw new Error(error.message)
}
