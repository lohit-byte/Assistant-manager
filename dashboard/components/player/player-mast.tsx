import type { ReactNode } from 'react'

/**
 * The mast for every individual page: one display heading, one plain sentence, and the pass
 * terms as a ruled strip. It replaces the dashboard PageHeader on player routes so the
 * individual product reads as its own calm schedule, not a second console.
 */
export function PlayerMast({
  label,
  title,
  lede,
  actions,
  terms,
}: {
  label: string
  title: string
  lede: ReactNode
  actions?: ReactNode
  terms?: Array<{ term: string; value: ReactNode }>
}) {
  return (
    <header className="mb-10">
      <p className="text-[11.5px] font-medium leading-4 text-slate-500">{label}</p>
      <div className="mt-2.5 flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
        <div className="min-w-0">
          <h1 className="display max-w-[24ch] text-[clamp(1.9rem,4.2vw,2.9rem)] text-slate-50">
            {title}
          </h1>
          <p className="mt-4 max-w-[56ch] text-[15px] leading-6 text-slate-400">{lede}</p>
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 pb-1">{actions}</div>
        ) : null}
      </div>
      {terms && terms.length > 0 ? (
        <dl className="mt-8 grid grid-cols-2 gap-px border-y border-white/[0.12] bg-white/[0.08] lg:grid-cols-4">
          {terms.map((item) => (
            <div key={item.term} className="bg-ink-950 py-3.5 pr-4 sm:py-4">
              <dt className="text-[11px] font-medium leading-4 text-slate-500">{item.term}</dt>
              <dd className="mt-1 text-[13px] leading-5 text-slate-200">{item.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </header>
  )
}

/** The standard pass terms. One source for every individual page. */
export const PLAYER_TERMS = [
  { term: 'Trial', value: '7 days free, full access' },
  { term: 'Card', value: 'not needed for the trial' },
  {
    term: 'Then',
    value: (
      <>
        $6/mo or $49/yr
        <span className="block text-slate-500">₹299/mo or ₹2499/yr</span>
      </>
    ),
  },
  { term: 'Day 8', value: 'paused until you pay' },
] as const
