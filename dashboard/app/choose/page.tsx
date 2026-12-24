'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, LogIn, Moon, RefreshCw, Server } from 'lucide-react'
import { Wordmark } from '@/components/brand'
import { Alert, Spinner, buttonClass } from '@/components/ui'
import { reconnectDiscord } from '@/lib/auth-actions'
import { createClient } from '@/lib/supabase/client'
import { getMyGuildsCached, syncGuildMembershipCached } from '@/lib/discord-session'
import { readLastServer } from '@/lib/last-server'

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
 * The chooser after a server sign-in.
 *
 * The staff check runs here, in the browser, against `guild_members` (via
 * `/api/guild/mine`) — the same rows RLS authorizes against — so it needs no Discord
 * provider token and cannot expire. Outcomes:
 *  - staff (bot marked any server `is_staff`): both doors;
 *  - no staff server: straight to the Player Hub;
 *  - check could not run (session/DB error): show both doors plus a one-click
 *    reconnect, never a dead end and never a wrong redirect.
 */
export default function ChoosePage() {
  const router = useRouter()
  const [check, setCheck] = useState<Check>('checking')
  const [serverHref, setServerHref] = useState('/dashboard')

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

      try {
        // Freshness only: while the OAuth provider token is still around, record this
        // login's Discord memberships before reading them. Without it the bot's
        // five-minute pass is the source, so nothing here depends on the token.
        const {
          data: { session },
        } = await supabase.auth.getSession()
        const providerToken = session?.provider_token
        if (providerToken) await syncGuildMembershipCached(providerToken, user.id)

        const guilds = await getMyGuildsCached(user.id)
        const staffGuilds = guilds.filter((guild) => guild.is_staff)
        if (cancelled) return
        if (staffGuilds.length === 0) {
          setCheck('player')
          return
        }
        // Skip the picker when the destination is obvious: the server last
        // worked in, or the only staff server. Multiple servers stay a choice.
        const remembered = readLastServer()
        const target =
          staffGuilds.find((guild) => guild.id === remembered?.id) ??
          (staffGuilds.length === 1 ? staffGuilds[0] : null)
        setServerHref(target ? `/dashboard/${target.id}` : '/dashboard')
        setCheck('staff')
      } catch (error) {
        console.error('Staff check failed', error instanceof Error ? error.message : error)
        if (!cancelled) setCheck('unknown')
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
                  We could not read your server access. Both doors still work; reconnecting
                  Discord confirms your permissions in one step.
                </span>
                <button
                  type="button"
                  className={buttonClass('secondary', 'sm')}
                  onClick={() => void reconnectDiscord('/choose')}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden />
                  Reconnect Discord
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
                  href={door.id === 'server' ? serverHref : door.href}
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
                        className="h-4 w-4 shrink-0 opacity-60 transition-[transform,color,opacity] duration-150 group-hover:translate-x-0.5 group-hover:text-accent-500 group-hover:opacity-100"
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
            Signed in with Discord. Server access is read once when this page opens.
          </p>
        </div>
      </div>
    </main>
  )
}
