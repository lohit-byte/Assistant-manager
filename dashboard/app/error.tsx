'use client'

import Link from 'next/link'
import { AlertTriangle, Home, Mail, RefreshCw } from 'lucide-react'
import { SUPPORT_EMAIL } from '@/lib/constants'
import { Button, buttonClass } from '@/components/ui'

/**
 * Route error boundary. Same surface and type scale as the rest of the board:
 * one icon, one heading, what happened, and three ways out (retry, servers, home).
 * The digest is printed in mono so a support email can reference it exactly.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <main
      id="main"
      className="flex min-h-screen items-center justify-center bg-ink-950 px-4 py-12"
    >
      <div className="surface w-full max-w-md">
        <div className="border-b border-white/[0.07] px-5 py-3.5">
          <p className="mono-label text-slate-600">Error / the board did not load</p>
        </div>
        <div className="space-y-4 px-5 py-6">
          <div className="flex h-9 w-9 items-center justify-center border border-white/[0.1] text-danger-300">
            <AlertTriangle className="h-4 w-4" aria-hidden />
          </div>
          <div>
            <h1 className="display text-[19px] text-slate-50">The board did not load</h1>
            <p className="mt-1.5 text-[12.5px] leading-5 text-slate-400">
              Nothing was saved or lost. Retry the page; if it keeps happening, open the server
              list and pick your server again.
            </p>
            {error.digest ? (
              <p className="data-mono mt-3 text-[11px] text-slate-600">
                Reference {error.digest}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-4">
            <Button size="sm" onClick={reset}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Retry
            </Button>
            <Link href="/dashboard" className={buttonClass('secondary', 'sm')}>
              Servers
            </Link>
            <Link href="/" className={buttonClass('ghost', 'sm')}>
              <Home className="h-3.5 w-3.5" aria-hidden />
              Home
            </Link>
          </div>
          <a
            href={`mailto:${SUPPORT_EMAIL}?subject=Dashboard%20error${
              error.digest ? `%20${encodeURIComponent(error.digest)}` : ''
            }`}
            className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-500 transition-colors hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Email {SUPPORT_EMAIL}
          </a>
        </div>
      </div>
    </main>
  )
}
