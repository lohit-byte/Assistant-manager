import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, ArrowUpRight, BookOpen } from 'lucide-react'
import HelpLibrary from '@/components/help-library'
import { SupportContact } from '@/components/help-blocks'
import { Wordmark } from '@/components/brand'
import { SUPPORT_EMAIL } from '@/lib/constants'
import { HELP_CATEGORIES, guideBySlug, type HelpCategoryId } from '@/lib/help'
import { HELP_GUIDES } from '@/lib/help-guides'

export const metadata: Metadata = {
  title: 'Help and guides',
  description:
    'Search guides for the Legends Assistant Discord bot and dashboard: permissions, war reports, maze pings, Player Pass, billing and troubleshooting.',
}

const START_HERE = ['getting-started', 'bot-permissions', 'pings-not-arriving', 'discord-commands']

const CATEGORY_IDS = new Set(HELP_CATEGORIES.map((category) => category.id))

function parseCategory(value: string | undefined) {
  return value && CATEGORY_IDS.has(value as never) ? (value as HelpCategoryId) : 'all'
}

export default async function HelpHomePage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; category?: string }>
}) {
  const sp = (await searchParams) ?? {}
  const startHere = START_HERE.map((slug) => guideBySlug(HELP_GUIDES, slug)).filter(
    (guide): guide is NonNullable<typeof guide> => Boolean(guide),
  )

  return (
    <div className="min-h-screen bg-ink-950">
      <header className="border-b border-white/[0.08]">
        <div className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Wordmark subtitle="Help and guides" />
          <div className="flex items-center gap-4 text-[12.5px] text-slate-400">
            <Link className="inline-flex items-center gap-1.5 hover:text-slate-100" href="/dashboard">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              Dashboard
            </Link>
            <Link className="hidden hover:text-slate-100 sm:inline" href="/">
              Home
            </Link>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-[1080px] px-5 pb-16 pt-10 sm:px-8">
        <p className="mono-label text-slate-500">Help centre</p>
        <h1 className="display display-tight mt-3 text-[clamp(2.1rem,5vw,3.4rem)] text-slate-50">
          Help and guides
        </h1>
        <p className="mt-4 max-w-[58ch] text-[13.5px] leading-6 text-slate-400">
          Everything the bot and dashboard do, plus the fixes for the things that usually go wrong.
          Search by the problem you see, or browse a category. Every guide is one page and links to
          the next step.
        </p>

        {startHere.length ? (
          <div className="mt-8">
            <p className="mono-label text-slate-500">Start here</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {startHere.map((guide) => (
                <Link
                  key={guide.slug}
                  href={`/help/${guide.slug}`}
                  className="surface group flex items-start justify-between gap-3 p-3.5 transition-colors hover:border-white/[0.18]"
                >
                  <span>
                    <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-slate-100">
                      <BookOpen className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      {guide.title}
                    </span>
                    <span className="mt-1 block text-[11.5px] leading-5 text-slate-500">
                      {guide.summary}
                    </span>
                  </span>
                  <ArrowUpRight
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600 group-hover:text-accent-400"
                    aria-hidden
                  />
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        <div className="mt-10">
          <HelpLibrary
            initialQuery={sp.q ?? ''}
            initialCategory={parseCategory(sp.category)}
          />
        </div>

        <div className="mt-10">
          <SupportContact />
        </div>
      </main>

      <footer className="border-t border-white/[0.08]">
        <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-3 px-5 py-6 text-[12px] text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>Legends Assistant. Community project, not affiliated with Monster Legends.</p>
          <nav aria-label="Help footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link className="hover:text-slate-200" href="/legal">
              Terms and privacy
            </Link>
            <a className="break-words hover:text-slate-200" href={`mailto:${SUPPORT_EMAIL}`}>
              {SUPPORT_EMAIL}
            </a>
            <span>Discord lohit2884</span>
          </nav>
        </div>
      </footer>
    </div>
  )
}
