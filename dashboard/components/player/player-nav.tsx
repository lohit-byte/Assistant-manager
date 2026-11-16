'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { LogOut, Moon, Sun } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/lib/theme'
import { boardButtonClass } from '@/components/player/player-sheet'
import { Wordmark } from '@/components/brand'
import { cn } from '@/lib/format'

const LINKS = [
  { href: '/player', label: 'Overview' },
  { href: '/player/maze', label: 'Maze' },
  { href: '/player/islands', label: 'Islands' },
]

/**
 * Quiet chrome for the individual product: the board header, one size down. No glass, no
 * glow; the only colour is the square that marks the current page.
 */
export default function PlayerNav() {
  const pathname = usePathname()
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const { resolved, setTheme } = useTheme()

  useEffect(() => {
    const supabase = createClient()
    void supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)))
  }, [])

  const signOut = async () => {
    await createClient().auth.signOut()
    window.location.href = '/player'
  }

  const isActive = (href: string) =>
    href === '/player' ? pathname === '/player' : pathname.startsWith(href)

  return (
    <header className="border-b border-white/[0.1] bg-ink-950">
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3">
          <div className="flex min-w-0 items-center gap-5">
            <Wordmark href="/player" subtitle="Player pass" />
            <nav aria-label="Player" className="hidden items-center gap-1 sm:flex">
              {LINKS.map((link) => {
                const active = isActive(link.href)
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'relative px-2.5 py-2 text-[13px] font-medium transition-colors',
                      active ? 'text-slate-50' : 'text-slate-400 hover:text-slate-100',
                    )}
                  >
                    {link.label}
                    <span
                      aria-hidden
                      className={cn(
                        'absolute inset-x-2.5 -bottom-px h-px',
                        active ? 'bg-accent-500' : 'bg-transparent',
                      )}
                    />
                  </Link>
                )
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5">
            {signedIn ? (
              <>
                <Link href="/player/hub" className={boardButtonClass('sm')}>
                  My Player Hub
                </Link>
                <button
                  type="button"
                  onClick={signOut}
                  className="inline-flex h-9 w-9 items-center justify-center border border-white/[0.14] text-slate-400 transition-colors hover:border-white/[0.24] hover:text-slate-100"
                  aria-label="Sign out"
                >
                  <LogOut className="h-4 w-4" aria-hidden />
                </button>
              </>
            ) : (
              <Link href="/player/hub" className={boardButtonClass('sm')}>
                Sign in
              </Link>
            )}
            <button
              type="button"
              onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
              className="inline-flex h-9 w-9 items-center justify-center border border-white/[0.14] text-slate-400 transition-colors hover:border-white/[0.24] hover:text-slate-100"
              aria-label={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {resolved === 'dark' ? (
                <Sun className="h-4 w-4" aria-hidden />
              ) : (
                <Moon className="h-4 w-4" aria-hidden />
              )}
            </button>
            <Link
              href="/dashboard"
              className="hidden px-2 py-2 text-[12px] font-medium text-slate-500 transition-colors hover:text-slate-200 sm:inline-flex"
            >
              Team dashboard
            </Link>
          </div>
        </div>

        <nav
          aria-label="Player sections"
          className="-mx-1 flex items-center gap-1 overflow-x-auto pb-2 sm:hidden"
        >
          {LINKS.map((link) => {
            const active = isActive(link.href)
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'whitespace-nowrap border px-2.5 py-1.5 text-[12.5px] font-medium transition-colors',
                  active
                    ? 'border-white/[0.16] text-slate-50'
                    : 'border-transparent text-slate-400 hover:text-slate-200',
                )}
              >
                {link.label}
              </Link>
            )
          })}
        </nav>
      </div>
    </header>
  )
}
