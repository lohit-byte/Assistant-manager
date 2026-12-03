'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, LogIn, Moon, RefreshCw, Server } from 'lucide-react'
import { Wordmark } from '@/components/brand'
import { Alert, Spinner, buttonClass } from '@/components/ui'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { canManageGuild, DiscordApiError } from '@/lib/discord'
import { createClient } from '@/lib/supabase/client'
import { getDiscordGuildsCached, syncGuildMembershipCached } from '@/lib/discord-session'

type Check = 'checking' | 'staff' | 'player' | 'unknown'

/** The two doors, written once so both panels carry identical weight and structure. */
const DOORS = [
  {
    id: 'server',
    href: '/dashboard',
    label: 'For alliance staff',
    title: 'Server dashboard',
    body: 'The alliance war board: war calls, attendance, teams, aliases and the server plan.',
    icon: Server,
    cta: 'Open my dashboard',
  },
  {
    id: 'player',
    href: '/player/hub',
    label: 'For players',
    title: 'Player Hub',
    body: 'Maze discount DMs and Progressive Islands skip-time pings. Your first 14 days are free.',
    icon: Moon,
    cta: 'Open my hub',
  },
] as const

/**
 * The two-door chooser after the Server login.
 *
 * The Discord role check runs here, in the browser, because the OAuth provider
 * token that `/users/@me/guilds` needs is reliably available only in the client
 * session — the same mechanism the existing server picker uses. Outcomes:
 *  - staff: both doors;
 *  - definitely no manageable bot server: straight to the Player Hub;
 *  - check could not run (expired token, Discord/DB error): show both doors plus
 *    a "sign in again" route, never a dead end and never a wrong redirect.
 */
export default function ChoosePage() {
  const router = useRouter()
  const [check, setCheck] = useState<Check>('checking')

  useEffect(() => {
    let cancelled = false

    const run = async () => {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) {
        router.replace('/')
        return
      }

      const {
        data: { session },
      } = await supabase.auth.getSession()
      const providerToken = session?.provider_token
      if (!providerToken) {
        if (!cancelled) setCheck('unknown')
        return
      }

      try {
        // RLS scopes `guilds` to the caller's servers, so record this login's
        // Discord memberships first or a first-time staff member would look like
        // a player and be sent to the Player Hub.
        // The Discord list does not depend on the sync, so run them together; the
        // `guilds` read below still waits for the sync to finish.
        const [guilds] = await Promise.all([
          getDiscordGuildsCached(providerToken, user.id),
          syncGuildMembershipCached(providerToken, user.id),
        ])
        const manageableIds = guilds.filter(canManageGuild).map((guild) => guild.id)
        if (manageableIds.length === 0) {
          if (!cancelled) setCheck('player')
          return
        }

        const { data, error } = await supabase
          .from('guilds')
          .select('guild_id')
          .in('guild_id', manageableIds)
        if (error) {
          if (!cancelled) setCheck('unknown')
          return
        }

        const botGuildIds = new Set((data ?? []).map((row) => String(row.guild_id)))
        const isStaff = manageableIds.some((guildId) => botGuildIds.has(guildId))
        if (!cancelled) setCheck(isStaff ? 'staff' : 'player')
      } catch (error) {
        // DiscordApiError with 401 means the token expired: ask for a fresh sign-in.
        if (!cancelled) setCheck('unknown')
        if (error instanceof DiscordApiError && error.status !== 401) {
          console.error('Staff check failed', error.message)
        }
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [router])

  useEffect(() => {
    if (check === 'player') router.replace('/player/hub')
  }, [check, router])

  if (check === 'checking' || check === 'player') {
    return (
      <main className="winter-content frame flex min-h-screen flex-col items-center justify-center gap-4">
        <Spinner />
        <p className="text-[12.5px] leading-5 text-slate-500">
          {check === 'checking' ? 'Checking your Discord roles…' : 'Taking you to the Player Hub…'}
        </p>
      </main>
    )
  }

  return (
    <main id="main" className="winter-content frame relative isolate flex min-h-screen flex-col">
      <div className="winter-hero-glow" aria-hidden />
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.09] py-4">
        <Wordmark subtitle="Pick a door" />
        <Link href="/" className={buttonClass('ghost', 'sm')}>
          Back to site
        </Link>
      </header>

      <div className="relative z-10 flex flex-1 flex-col justify-center py-10 sm:py-14">
        <div className="mx-auto w-full max-w-3xl">
          <p className="mono-label text-slate-500">Two doors, one assistant</p>
          <h1 className="display display-tight mt-3 text-[clamp(1.9rem,4vw,2.6rem)] text-slate-50">
            Where do you want to go
          </h1>
          <p className="mt-3 max-w-xl text-[13px] leading-5 text-slate-400">
            Choose where to go — both doors use the Discord sign-in you just made.
          </p>

          {check === 'unknown' ? (
            <Alert tone="amber" className="mt-6" title="Could not check your Discord roles">
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  The Discord session may have expired. Both doors still work; sign in again to
                  confirm your server permissions.
                </span>
                <button
                  type="button"
                  className={buttonClass('secondary', 'sm')}
                  onClick={() => void beginDiscordSignIn('server')}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden />
                  Sign in again
                </button>
              </div>
            </Alert>
          ) : null}

          {/* Strict two-panel grid: same surface, same padding, same structure, same weight. */}
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {DOORS.map((door, index) => {
              const Icon = door.icon
              return (
                <Link
                  key={door.id}
                  href={door.href}
                  className="surface surface-lift group flex h-full flex-col p-5 transition-colors hover:border-accent-500/40 focus:outline-none sm:p-6"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-baseline gap-2.5">
                      <span className="data-mono text-[11px] leading-none text-slate-500">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="h-3 w-px self-center bg-white/[0.14]" aria-hidden />
                      <span className="mono-label text-slate-400">{door.label}</span>
                    </div>
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden />
                  </div>

                  <h2 className="display display-tight mt-5 text-xl text-slate-50">{door.title}</h2>
                  <p className="mt-2 text-[13px] leading-5 text-slate-400">{door.body}</p>

                  <div className="mt-auto pt-6">
                    <span className="btn-paper btn-press inline-flex w-full items-center justify-between gap-3 rounded-sm border px-4 py-2.5 text-[13px] font-medium transition-colors">
                      {door.cta}
                      <ArrowRight
                        className="h-4 w-4 shrink-0 opacity-60 transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-accent-500 group-hover:opacity-100"
                        aria-hidden
                      />
                    </span>
                  </div>
                </Link>
              )
            })}
          </div>

          <p className="mt-5 flex items-center gap-2 text-[11.5px] leading-4 text-slate-500">
            <LogIn className="h-3.5 w-3.5" aria-hidden />
            Signed in with Discord. Roles are read once when this page opens.
          </p>
        </div>
      </div>
    </main>
  )
}
