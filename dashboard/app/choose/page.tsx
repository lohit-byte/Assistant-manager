'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, LogIn, Moon, RefreshCw, Server } from 'lucide-react'
import { Wordmark } from '@/components/brand'
import { Alert, Spinner, buttonClass } from '@/components/ui'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { canManageGuild, DiscordApiError, fetchDiscordGuilds } from '@/lib/discord'
import { createClient } from '@/lib/supabase/client'
import { syncGuildMembership } from '@/lib/guild-sync'

type Check = 'checking' | 'staff' | 'player' | 'unknown'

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
        await syncGuildMembership(providerToken)

        const guilds = await fetchDiscordGuilds(providerToken)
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
      <main className="frame flex min-h-screen flex-col items-center justify-center gap-4">
        <Spinner />
        <p className="text-[13px] text-slate-500">
          {check === 'checking' ? 'Checking your Discord roles…' : 'Taking you to the Player Hub…'}
        </p>
      </main>
    )
  }

  return (
    <main className="frame min-h-screen py-10">
      <div className="mb-8 flex items-center justify-between border-b border-white/[0.09] pb-4">
        <Wordmark subtitle="Pick a door" />
        <Link href="/" className={buttonClass('ghost', 'sm')}>
          Back to site
        </Link>
      </div>

      <div className="mx-auto max-w-3xl">
        <p className="mono-label text-accent-400">Two doors, one assistant</p>
        <h1 className="display mt-3 text-3xl text-slate-50">Where do you want to go</h1>
        <p className="mt-3 max-w-xl text-[14px] leading-6 text-slate-400">
          Your Discord account manages at least one server with the bot. Open the staff
          dashboard for that server, or take your Player Pass alerts.
        </p>

        {check === 'unknown' ? (
          <Alert tone="amber" className="mt-6" title="Could not check your Discord roles">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                The Discord session may have expired. Sign in again to confirm your server
                permissions.
              </span>
              <button
                type="button"
                className={buttonClass('secondary', 'sm')}
                onClick={() => void beginDiscordSignIn('server')}
              >
                <RefreshCw className="h-4 w-4" />
                Sign in again
              </button>
            </div>
          </Alert>
        ) : null}

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <Link
            href="/dashboard"
            className="surface group flex flex-col justify-between p-6 transition-colors hover:border-white/[0.18] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400/70"
          >
            <div>
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-sm border border-white/[0.12] bg-white/[0.03]">
                <Server className="h-5 w-5 text-slate-300" />
              </span>
              <h2 className="display mt-4 text-xl text-slate-50">Server dashboard</h2>
              <p className="mt-2 text-[13px] leading-5 text-slate-400">
                The alliance war board: war calls, attendance, teams, aliases and the server plan.
              </p>
            </div>
            <span className="mt-6 inline-flex items-center gap-1 text-[13px] font-medium text-slate-200 group-hover:text-white">
              Open dashboard
              <ArrowRight className="h-4 w-4" />
            </span>
          </Link>

          <Link
            href="/player/hub"
            className="surface group flex flex-col justify-between p-6 transition-colors hover:border-white/[0.18] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400/70"
          >
            <div>
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-sm border border-white/[0.12] bg-white/[0.03]">
                <Moon className="h-5 w-5 text-slate-300" />
              </span>
              <h2 className="display mt-4 text-xl text-slate-50">Player Hub</h2>
              <p className="mt-2 text-[13px] leading-5 text-slate-400">
                Maze discount DMs and Progressive Islands skip-time pings. Your first 7 days are
                free.
              </p>
            </div>
            <span className="mt-6 inline-flex items-center gap-1 text-[13px] font-medium text-slate-200 group-hover:text-white">
              Open Player Hub
              <ArrowRight className="h-4 w-4" />
            </span>
          </Link>
        </div>

        <p className="mt-6 flex items-center gap-2 text-[12px] text-slate-500">
          <LogIn className="h-4 w-4" aria-hidden />
          Signed in with Discord. Roles are read once when this page opens.
        </p>
      </div>
    </main>
  )
}
