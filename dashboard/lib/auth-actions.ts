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
