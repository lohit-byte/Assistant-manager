'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { usePathname } from 'next/navigation'
import { ChevronDown, LogOut, Moon, Sun, User } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { getDiscordUserId } from '@/lib/discord'
import { listMyPasses } from '@/lib/player-data'
import { isPassActive, isTrialPass, trialDaysLeft } from '@/lib/player-trial'
import { useTheme } from '@/lib/theme'
import { Badge } from '@/components/ui'
import { Popover } from '@/components/overlays'
import { boardButtonClass } from '@/components/player/player-sheet'
import { Wordmark } from '@/components/brand'
import { cn } from '@/lib/format'
import { readLastServer, serverConsoleHref, type LastServer } from '@/lib/last-server'

const LINKS = [
  { href: '/player', label: 'Overview' },
  { href: '/player/maze', label: 'Maze' },
  { href: '/player/islands', label: 'Islands' },
] as const

interface PassStatus {
  trial: boolean
  daysLeft: number | null
}

/**
 * The player app bar. Same board as the console, one size down: brand left, the player's
 * pages as a tab rail on the same hairline as the header, status and account on the right.
 * Navigation stays plain links (no client routing side effects); only the account menu is a
 * popover, because it is a menu, not a page.
 */
export default function PlayerNav() {
  const pathname = usePathname()
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [status, setStatus] = useState<PassStatus | null | undefined>(undefined)
  const [lastServer, setLastServer] = useState<LastServer | null>(null)
  const { resolved, setTheme } = useTheme()

  useEffect(() => {
    setLastServer(readLastServer())
  }, [])

  useEffect(() => {
    let cancelled = false
    const supabase = createClient()

    void (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (cancelled) return
      setSignedIn(Boolean(user))

      const discordId = getDiscordUserId(user)
      if (!discordId) {
        setStatus(null)
        return
      }
      try {
        const passes = await listMyPasses(supabase, discordId)
        if (cancelled) return
        const now = new Date()
        const active = passes
          .filter((pass) => isPassActive(pass, now))
          .sort((a, b) => (a.expires_at ?? '').localeCompare(b.expires_at ?? ''))
          .at(-1)
        setStatus(
          active
            ? { trial: isTrialPass(active), daysLeft: trialDaysLeft(active.expires_at, now) }
            : null,
        )
      } catch {
        if (!cancelled) setStatus(null)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [pathname])

  const signOut = async () => {
    await createClient().auth.signOut()
    window.location.href = '/player'
  }

  const isActive = (href: string) =>
    href === '/player' ? pathname === '/player' : pathname.startsWith(href)

  const statusBadge = useMemo(() => {
    if (status === undefined || signedIn === null) return null
    if (!signedIn) return null
    if (!status) return <Badge tone="slate" dot>Pass paused</Badge>
    if (status.trial) {
      return (
        <Badge tone="purple" dot>
          Trial{status.daysLeft !== null ? ` · ${status.daysLeft}d left` : ''}
        </Badge>
      )
    }
    return (
      <Badge tone="green" dot>
        Pass active
      </Badge>
    )
  }, [signedIn, status])

  const themeToggle = (
    <button
      type="button"
      onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
      className="btn-elevated btn-press inline-flex h-9 w-9 items-center justify-center rounded-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
      aria-label={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      {resolved === 'dark' ? (
        <Sun className="h-4 w-4" aria-hidden />
      ) : (
        <Moon className="h-4 w-4" aria-hidden />
      )}
    </button>
  )

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.1] bg-ink-950">
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        <div className="flex h-14 items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-5">
            <Wordmark href="/player" subtitle="Player pass" />
            <nav aria-label="Player pages" className="hidden min-w-0 md:block">
              <ul className="flex h-14 items-stretch">
                {LINKS.map((link) => {
                  const active = isActive(link.href)
                  return (
                    <li key={link.href} className="flex">
                      <Link
                        href={link.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn('tab-item', active && 'text-slate-100')}
                      >
                        {link.label}
                        {active ? (
                          <span
                            aria-hidden
                            className="absolute inset-x-2 -bottom-px h-0.5 bg-accent-500"
                          />
                        ) : null}
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {statusBadge ? <span className="hidden sm:inline-flex">{statusBadge}</span> : null}
            {themeToggle}
            {signedIn ? (
              <Popover
                label="Account menu"
                align="end"
                trigger={
                  <button
                    type="button"
                    className="btn-elevated btn-press inline-flex h-9 items-center gap-2 rounded-sm border px-2.5 text-[12px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                  >
                    <User className="h-4 w-4 text-slate-500" aria-hidden />
                    <span className="hidden sm:inline">Account</span>
                    <ChevronDown className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                  </button>
                }
              >
                {(close) => (
                  <div className="py-1">
                    <p className="mono-label px-3 py-1.5">Account</p>
                    <Link
                      href="/player/hub"
                      onClick={close}
                      className="flex items-center px-3 py-2 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.04] hover:text-slate-50 focus:outline-none focus-visible:bg-white/[0.04]"
                    >
                      Player Hub
                    </Link>
                    <Link
                      href={serverConsoleHref(lastServer)}
                      onClick={close}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.04] hover:text-slate-50 focus:outline-none focus-visible:bg-white/[0.04]"
                    >
                      <span>Server console</span>
                      {lastServer?.name ? (
                        <span className="max-w-[140px] truncate text-[11px] text-slate-500">
                          {lastServer.name}
                        </span>
                      ) : null}
                    </Link>
                    <div className="my-1 h-px bg-white/[0.07]" aria-hidden />
                    <button
                      type="button"
                      onClick={() => {
                        close()
                        void signOut()
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.04] hover:text-slate-50 focus:outline-none focus-visible:bg-white/[0.04]"
                    >
                      <LogOut className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      Sign out
                    </button>
                  </div>
                )}
              </Popover>
            ) : (
              <Link href="/player/hub" className={boardButtonClass('sm')}>
                {signedIn === false ? 'Sign in' : 'Player Hub'}
              </Link>
            )}
          </div>
        </div>

        <nav
          aria-label="Player pages"
          className="-mx-4 overflow-x-auto border-t border-white/[0.07] px-4 md:hidden"
        >
          <ul className="flex items-stretch">
            {LINKS.map((link) => {
              const active = isActive(link.href)
              return (
                <li key={link.href} className="flex">
                  <Link
                    href={link.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn('tab-item', active && 'text-slate-100')}
                  >
                    {link.label}
                    {active ? (
                      <span
                        aria-hidden
                        className="absolute inset-x-2 -bottom-px h-0.5 bg-accent-500"
                      />
                    ) : null}
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>
      </div>
    </header>
  )
}
