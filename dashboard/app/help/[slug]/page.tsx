import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ArrowUpRight, BookOpen } from 'lucide-react'
import { Badge } from '@/components/ui'
import { HelpSectionView, SupportContact, slugify } from '@/components/help-blocks'
import { Wordmark } from '@/components/brand'
import { SUPPORT_EMAIL } from '@/lib/constants'
import { categoryById, guideBySlug, relatedGuides, type HelpGuide } from '@/lib/help'
import { HELP_GUIDES } from '@/lib/help-guides'

export function generateStaticParams() {
  return HELP_GUIDES.map((guide) => ({ slug: guide.slug }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const guide = guideBySlug(HELP_GUIDES, (await params).slug)
  if (!guide) return { title: 'Guide not found' }
  return {
    title: `${guide.title} | Help`,
    description: guide.summary,
  }
}

function GuideLinks({ guide }: { guide: HelpGuide }) {
  if (!guide.links?.length) return null

  return (
    <section className="mt-10">
      <h2 className="mono-label text-slate-500">Where to go next</h2>
      <div className="mt-3 flex flex-wrap gap-2">
        {guide.links.map((link) =>
          link.external ? (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-elevated btn-press inline-flex items-center gap-1.5 rounded-sm border px-3 py-1.5 text-[12.5px] text-slate-200"
            >
              {link.label}
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </a>
          ) : (
            <Link
              key={link.href}
              href={link.href}
              className="btn-elevated btn-press inline-flex items-center gap-1.5 rounded-sm border px-3 py-1.5 text-[12.5px] text-slate-200"
            >
              {link.label}
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          ),
        )}
      </div>
    </section>
  )
}

export default async function HelpGuidePage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const guide = guideBySlug(HELP_GUIDES, (await params).slug)
  if (!guide) notFound()

  const category = categoryById(guide.category)
  const related = relatedGuides(HELP_GUIDES, guide)

  return (
    <div className="min-h-screen bg-ink-950">
      <header className="border-b border-white/[0.08]">
        <div className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Wordmark subtitle="Help and guides" />
          <div className="flex items-center gap-4 text-[12.5px] text-slate-400">
            <Link className="inline-flex items-center gap-1.5 hover:text-slate-100" href="/help">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              All guides
            </Link>
            <Link className="hidden hover:text-slate-100 sm:inline" href="/dashboard">
              Dashboard
            </Link>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-[1080px] px-5 pb-16 pt-8 sm:px-8">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
          <Link className="hover:text-slate-200" href="/help">
            Help
          </Link>
          <span aria-hidden>/</span>
          <Link className="hover:text-slate-200" href={`/help?category=${guide.category}`}>
            {category.label}
          </Link>
        </nav>

        <div className="mt-5 grid gap-10 lg:grid-cols-[minmax(0,1fr)_240px]">
          <article>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="slate">{category.label}</Badge>
              {guide.updated ? (
                <span className="text-[11.5px] text-slate-500">Reviewed {guide.updated}</span>
              ) : null}
            </div>
            <h1 className="display display-tight mt-3 text-[clamp(1.8rem,4vw,2.7rem)] text-slate-50">
              {guide.title}
            </h1>
            <p className="mt-3 max-w-[62ch] text-[13.5px] leading-6 text-slate-400">{guide.summary}</p>

            <div className="mt-8 space-y-8 border-t border-white/[0.08] pt-8">
              {guide.sections.map((section) => (
                <HelpSectionView
                  key={section.heading}
                  heading={section.heading}
                  blocks={section.blocks}
                />
              ))}
            </div>

            <GuideLinks guide={guide} />

            {related.length ? (
              <section className="mt-10 border-t border-white/[0.08] pt-8">
                <h2 className="mono-label text-slate-500">Related guides</h2>
                <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                  {related.map((entry) => (
                    <li key={entry.slug}>
                      <Link
                        href={`/help/${entry.slug}`}
                        className="surface group flex items-start justify-between gap-3 p-3.5 transition-colors hover:border-white/[0.18]"
                      >
                        <span>
                          <span className="text-[13px] font-medium text-slate-100">{entry.title}</span>
                          <span className="mt-0.5 block text-[11.5px] leading-5 text-slate-500">
                            {entry.summary}
                          </span>
                        </span>
                        <ArrowUpRight
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600 group-hover:text-accent-400"
                          aria-hidden
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <div className="mt-10">
              <SupportContact />
            </div>

            <p className="mt-6 text-[11.5px] text-slate-600">
              Spotted something out of date in this guide? Email{' '}
              <a className="text-slate-400 underline-offset-2 hover:underline" href={`mailto:${SUPPORT_EMAIL}`}>
                {SUPPORT_EMAIL}
              </a>{' '}
              or message Discord <span className="font-mono text-slate-400">lohit2884</span>.
            </p>
          </article>

          <aside className="hidden lg:block">
            <div className="sticky top-6 space-y-6">
              <div className="surface p-4">
                <p className="mono-label text-slate-500">On this page</p>
                <ul className="mt-3 space-y-2">
                  {guide.sections.map((section) => (
                    <li key={section.heading}>
                      <a
                        href={`#${slugify(section.heading)}`}
                        className="block text-[12.5px] leading-5 text-slate-400 transition-colors hover:text-slate-100"
                      >
                        {section.heading}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="surface p-4">
                <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-slate-100">
                  <BookOpen className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                  Browse the library
                </p>
                <Link
                  href="/help"
                  className="mt-2 inline-block text-[12px] text-accent-300 hover:text-accent-200"
                >
                  All help and guides
                </Link>
              </div>
            </div>
          </aside>
        </div>
      </main>

      <footer className="border-t border-white/[0.08]">
        <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-3 px-5 py-6 text-[12px] text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>Legends Assistant. Community project, not affiliated with Monster Legends.</p>
          <nav aria-label="Help footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link className="hover:text-slate-200" href="/help">
              Help and guides
            </Link>
            <Link className="hover:text-slate-200" href="/legal">
              Terms and privacy
            </Link>
            <span>Discord lohit2884</span>
          </nav>
        </div>
      </footer>
    </div>
  )
}
