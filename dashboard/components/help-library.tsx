'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { Badge } from '@/components/ui'
import { HELP_CATEGORIES, categoryById, searchGuides, type HelpCategoryId } from '@/lib/help'
import { HELP_GUIDES } from '@/lib/help-guides'

const CATEGORY_TONE: Record<HelpCategoryId, 'purple' | 'green' | 'red' | 'amber' | 'blue' | 'slate'> = {
  start: 'blue',
  permissions: 'amber',
  war: 'purple',
  race: 'green',
  maze: 'green',
  'player-pass': 'purple',
  dashboard: 'slate',
  billing: 'blue',
  support: 'slate',
}

const CATEGORY_ORDER = new Map(HELP_CATEGORIES.map((category, index) => [category.id, index]))

export default function HelpLibrary({
  initialQuery = '',
  initialCategory = 'all',
}: {
  initialQuery?: string
  initialCategory?: HelpCategoryId | 'all'
}) {
  const [query, setQuery] = useState(initialQuery)
  const [category, setCategory] = useState<HelpCategoryId | 'all'>(initialCategory)

  const results = useMemo(() => {
    const ranked = searchGuides(HELP_GUIDES, query)
    const filtered =
      category === 'all' ? ranked : ranked.filter((result) => result.guide.category === category)

    if (query.trim()) return filtered

    // No query: keep the curated category order instead of search ranking.
    return [...filtered].sort(
      (a, b) =>
        (CATEGORY_ORDER.get(a.guide.category) ?? 0) - (CATEGORY_ORDER.get(b.guide.category) ?? 0) ||
        a.guide.title.localeCompare(b.guide.title),
    )
  }, [category, query])

  const searching = query.trim().length > 0

  return (
    <div>
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
          aria-hidden
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search help: maze pings, permissions, trial, aliases..."
          aria-label="Search help and guides"
          className="well h-12 w-full rounded-sm border border-white/[0.1] pl-10 pr-10 text-[13.5px] text-slate-100 placeholder:text-slate-500 focus:border-accent-500/60 focus:outline-none focus:ring-2 focus:ring-accent-500/20"
        />
        {query ? (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-sm p-1.5 text-slate-500 transition-colors hover:text-slate-200"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by category">
        <CategoryChip
          active={category === 'all'}
          onClick={() => setCategory('all')}
          label="All guides"
          count={HELP_GUIDES.length}
        />
        {HELP_CATEGORIES.map((entry) => (
          <CategoryChip
            key={entry.id}
            active={category === entry.id}
            onClick={() => setCategory(entry.id)}
            label={entry.label}
            count={HELP_GUIDES.filter((guide) => guide.category === entry.id).length}
          />
        ))}
      </div>

      <div className="mt-6 flex items-baseline justify-between gap-4 border-b border-white/[0.08] pb-2">
        <p className="text-[11.5px] uppercase tracking-[0.14em] text-slate-500" aria-live="polite">
          {searching
            ? `${results.length} ${results.length === 1 ? 'guide' : 'guides'} matching "${query.trim()}"`
            : `${results.length} ${results.length === 1 ? 'guide' : 'guides'}`}
        </p>
        {searching ? (
          <button
            type="button"
            onClick={() => {
              setQuery('')
              setCategory('all')
            }}
            className="text-[12px] text-slate-500 transition-colors hover:text-slate-200"
          >
            Reset
          </button>
        ) : null}
      </div>

      {results.length === 0 ? (
        <div className="surface mt-5 p-6">
          <p className="text-[14px] font-medium text-slate-100">No guide matches that search.</p>
          <p className="mt-1.5 max-w-[52ch] text-[13px] leading-6 text-slate-400">
            Try fewer words, or search for the symptom: "no ping", "permission", "trial", "alias".
            If this is a real problem, contact support and we will add a guide for it.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {['pings not arriving', 'permissions', 'war reports', 'trial'].map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => {
                  setCategory('all')
                  setQuery(suggestion)
                }}
                className="btn-elevated btn-press rounded-sm border px-2.5 py-1 text-[12px] text-slate-300"
              >
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {results.map(({ guide }) => {
            const guideCategory = categoryById(guide.category)
            return (
              <li key={guide.slug}>
                <Link
                  href={`/help/${guide.slug}`}
                  className="surface group flex h-full flex-col gap-2 p-4 transition-colors hover:border-white/[0.18]"
                >
                  <span className="flex items-center justify-between gap-3">
                    <Badge tone={CATEGORY_TONE[guide.category]}>{guideCategory.label}</Badge>
                    <ArrowUpRight
                      className="h-4 w-4 text-slate-600 transition-colors group-hover:text-accent-400"
                      aria-hidden
                    />
                  </span>
                  <span className="text-[14px] font-medium leading-5 text-slate-50">{guide.title}</span>
                  <span className="text-[12.5px] leading-5 text-slate-400">{guide.summary}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function CategoryChip({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean
  onClick: () => void
  label: string
  count: number
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-[12px] transition-colors ${
        active
          ? 'border-accent-500/50 bg-accent-500/[0.08] text-slate-50'
          : 'border-white/[0.08] text-slate-400 hover:border-white/[0.16] hover:text-slate-200'
      }`}
    >
      {label}
      <span className={`font-mono text-[10.5px] ${active ? 'text-accent-300' : 'text-slate-600'}`}>
        {count}
      </span>
    </button>
  )
}