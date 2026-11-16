import Link from 'next/link'
import { BrandMark } from '@/components/brand'

export default function NotFound() {
  return (
    <main id="main" className="relative flex min-h-screen flex-col bg-ink-950">
      <div className="frame flex flex-1 flex-col justify-center py-20">
        <BrandMark className="h-10 w-10" />
        <p className="mt-10 text-[12.5px] text-slate-500">404</p>
        <h1 className="display mt-2 max-w-[18ch] text-[clamp(2.4rem,6vw,4.5rem)] text-slate-50">
          Page not found
        </h1>
        <p className="mt-3 max-w-[46ch] text-[13.5px] leading-6 text-slate-400">
          This link is not part of the dashboard. It may have moved.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2 border border-paper bg-paper px-4 py-2.5 text-[13px] font-medium text-ink-950 transition-colors hover:border-slate-200 hover:bg-slate-200"
          >
            Back
          </Link>
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-2 border border-white/[0.16] px-4 py-2.5 text-[13px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50"
          >
            Dashboard
          </Link>
        </div>
      </div>
    </main>
  )
}
