import Link from 'next/link'
import type { Metadata } from 'next'
import { ShieldAlert } from 'lucide-react'

export const metadata: Metadata = {
  title: 'Discord sign-in failed',
  description: 'The Discord sign-in did not complete. Return to the board and try again.',
  robots: { index: false, follow: false },
}

export default function AuthErrorPage() {
  return (
    <main
      id="main"
      className="flex min-h-screen flex-col items-center justify-center gap-4 bg-ink-950 px-6 text-center"
    >
      <div className="flex h-9 w-9 items-center justify-center border border-white/[0.1] text-danger-300">
        <ShieldAlert className="h-4 w-4" />
      </div>
      <h1 className="display text-[19px] text-slate-50">Sign-in failed</h1>
      <p className="max-w-sm text-[12.5px] leading-5 text-slate-400">
        Discord did not complete the sign-in. Try again, or check that this deployment allows the
        OAuth redirect.
      </p>
      <Link
        href="/"
        className="mt-1 inline-flex items-center border border-paper bg-paper px-4 py-2 text-[13px] font-medium text-ink-950 transition-colors hover:border-slate-200 hover:bg-slate-200"
      >
        Try again
      </Link>
    </main>
  )
}
