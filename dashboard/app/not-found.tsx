import Link from 'next/link'
import { ArrowRight, Home, Mail } from 'lucide-react'
import { BrandMark } from '@/components/brand'
import { SUPPORT_EMAIL } from '@/lib/constants'

/**
 * 404. Same board language as the landing page: the mark, a mono coordinate stamp,
 * the heading, and two real ways out — no dead end, no bare "page not found".
 */
export default function NotFound() {
  return (
    <main id="main" className="relative flex min-h-screen flex-col bg-ink-950">
      <div className="frame flex flex-1 flex-col justify-center py-20">
        <BrandMark className="h-10 w-10" />
        <div className="mt-10 flex flex-wrap items-center gap-3">
          <p className="mono-label text-slate-500">404 / no such page</p>
          <span className="h-px w-10 bg-white/[0.14]" aria-hidden />
          <p className="mono-label text-slate-600">Legends Assistant</p>
        </div>
        <h1 className="display mt-2 max-w-[18ch] text-[clamp(2.2rem,5.5vw,4rem)] text-slate-50">
          Page not found
        </h1>
        <p className="mt-3 max-w-[46ch] text-[13.5px] leading-6 text-slate-400">
          This link is not part of the dashboard. It may have moved, or the server it pointed at
          may no longer be available to your account.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-2">
          <Link
            href="/"
            className="btn-paper inline-flex items-center gap-2 border px-4 py-2.5 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <Home className="h-4 w-4" aria-hidden />
            Back to the board
          </Link>
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-2 border border-white/[0.16] px-4 py-2.5 text-[13px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            My servers
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
          <a
            href={`mailto:${SUPPORT_EMAIL}?subject=Broken%20link`}
            className="inline-flex items-center gap-2 border border-white/[0.16] px-4 py-2.5 text-[13px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <Mail className="h-4 w-4" aria-hidden />
            Report it
          </a>
        </div>
        <p className="mt-6 max-w-[52ch] text-[11.5px] leading-4 text-slate-600">
          If a server page used to work, your Discord permissions or the bot&apos;s access may have
          changed. Signing out and back in refreshes the server list.
        </p>
      </div>
    </main>
  )
}
