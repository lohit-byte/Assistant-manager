'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { LogOut, ShieldAlert, Sparkles } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { buttonClass } from '@/components/ui'
import { cn } from '@/lib/format'

const LINKS = [
  { href: '/player', label: 'Overview' },
  { href: '/player/maze', label: 'Maze' },
  { href: '/player/islands', label: 'Islands' },
]

export default function PlayerNav({ active }: { active?: string }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null)

  useEffect(() => {
    const supabase = createClient()
    void supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)))
  }, [])

  const signOut = async () => {
    await createClient().auth.signOut()
    window.location.href = '/player'
  }

  return (
    <header className="border-b border-white/[0.06] bg-ink-950/80 backdrop-blur-xl">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-4">
          <Link href="/player" className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.08] bg-gradient-to-b from-indigo-400/25 to-indigo-600/10 text-indigo-200">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-white">Player Pass</span>
          </Link>
          <nav className="hidden items-center gap-1 sm:flex">
            {LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                  active === link.href
                    ? 'bg-white/[0.07] text-white'
                    : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200',
                )}
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {signedIn ? (
            <>
              <Link href="/player/hub" className={buttonClass('primary', 'sm')}>
                My Player Hub
              </Link>
              <button
                type="button"
                onClick={signOut}
                className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-white"
                aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </>
          ) : (
            <Link href="/player/hub" className={buttonClass('secondary', 'sm')}>
              Sign in
            </Link>
          )}
          <Link
            href="/dashboard"
            className="hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-white sm:inline-flex"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Team dashboard
          </Link>
        </div>
      </div>
    </header>
  )
}
