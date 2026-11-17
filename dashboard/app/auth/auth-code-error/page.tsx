import type { Metadata } from 'next'
import { Mail, ShieldAlert } from 'lucide-react'
import { SUPPORT_EMAIL } from '@/lib/constants'
import { HomeLink, RetrySignIn } from './retry'

export const metadata: Metadata = {
  title: 'Discord sign-in failed',
  description: 'The Discord sign-in did not complete. Return to the board and try again.',
  robots: { index: false, follow: false },
}

/**
 * The OAuth callback's error surface. One cause, one retry, one escape hatch and
 * the support address — no dead end, and the retry reports its own failure.
 */
export default function AuthErrorPage() {
  return (
    <main
      id="main"
      className="flex min-h-screen flex-col items-center justify-center bg-ink-950 px-4 py-12"
    >
      <div className="surface w-full max-w-sm">
        <div className="border-b border-white/[0.07] px-5 py-3.5">
          <p className="mono-label text-slate-600">Sign-in / Discord</p>
        </div>
        <div className="space-y-3 px-5 py-6 text-center">
          <div className="mx-auto flex h-9 w-9 items-center justify-center border border-white/[0.1] text-danger-300">
            <ShieldAlert className="h-4 w-4" aria-hidden />
          </div>
          <h1 className="display text-[19px] text-slate-50">Sign-in failed</h1>
          <p className="mx-auto max-w-xs text-[12.5px] leading-5 text-slate-400">
            Discord did not complete the sign-in. Try again. If it keeps failing, email{' '}
            <a
              href={`mailto:${SUPPORT_EMAIL}?subject=Discord%20sign-in%20failed`}
              className="text-slate-300 underline decoration-white/20 underline-offset-4 transition-colors hover:text-slate-100"
            >
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <RetrySignIn />
            <HomeLink />
          </div>
          <p className="pt-1 text-[11.5px] leading-4 text-slate-600">
            Signing in only asks Discord for your identity and the servers you manage. Nothing is
            posted on your behalf.
          </p>
          <a
            href={`mailto:${SUPPORT_EMAIL}?subject=Discord%20sign-in%20failed`}
            className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-500 transition-colors hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Email support
          </a>
        </div>
      </div>
    </main>
  )
}
