'use client'

import { createClient } from '@/lib/supabase/client'

export type SignInMode = 'player' | 'server'

/**
 * The two front doors. `mode` only sets the post-login intent:
 *  - player: go straight to the Player Hub (maze + Progressive Islands);
 *  - server: the callback checks Discord roles and sends staff to the
 *    two-door chooser, everyone else to the Player Hub.
 */
export function signInNextPath(mode: SignInMode): string {
  return mode === 'player' ? '/player/hub' : '/choose'
}

export async function beginDiscordSignIn(mode: SignInMode): Promise<void> {
  const supabase = createClient()
  const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(
    signInNextPath(mode),
  )}`
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'discord',
    options: { redirectTo, scopes: 'identify guilds' },
  })
  if (error) throw new Error(error.message)
}
