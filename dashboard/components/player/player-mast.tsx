import type { ReactNode } from 'react'
import { PageHeader } from '@/components/ui'
import {
  PLAYER_PLANS,
  playerPlanPrice,
} from '@/lib/player-pricing'
import { TRIAL_DAYS } from '@/lib/player-trial'
import { formatPrice, type Currency } from '@/lib/pricing'

/**
 * The mast for every individual page: the standard `PageHeader` (one heading, one sentence,
 * actions) plus the pass terms as a ruled strip. The strip is the paper-sheet language in one
 * row; prices and the trial length come from `lib/player-pricing.ts` / `lib/player-trial.ts`,
 * never from literal text in a page.
 */
export function PlayerMast({
  label,
  title,
  lede,
  actions,
  terms = PLAYER_TERMS,
}: {
  label: string
  title: string
  lede: ReactNode
  actions?: ReactNode
  terms?: Array<{ term: string; value: ReactNode }>
}) {
  return (
    <header className="mb-8">
      <PageHeader eyebrow={label} title={title} description={lede} actions={actions} />
      {terms.length > 0 ? (
        <dl className="-mt-6 grid grid-cols-2 gap-px border-b border-white/[0.12] bg-white/[0.08] lg:grid-cols-4">
          {terms.map((item) => (
            <div key={item.term} className="bg-ink-950 py-3 pr-4 sm:py-3.5">
              <dt className="mono-label">{item.term}</dt>
              <dd className="mt-1 text-[13px] leading-5 text-slate-200">{item.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </header>
  )
}

/** "USD $1.99/mo, $14.99/yr · INR ₹99/mo, ₹699/yr", built from the pricing source. */
function planLine(currency: Currency): string {
  return `${formatPrice(PLAYER_PLANS.player_monthly.prices[currency], currency)}/mo, ${playerPlanPrice(
    'player_yearly',
    currency,
  )}/yr`
}

/** The standard pass terms. One source for every individual page. */
export const PLAYER_TERMS: Array<{ term: string; value: ReactNode }> = [
  { term: 'Trial', value: `${TRIAL_DAYS} days free, full access` },
  { term: 'Card', value: 'not needed for the trial' },
  {
    term: 'Then',
    value: (
      <>
        {planLine('USD')}
        <span className="mt-0.5 block text-[11.5px] leading-4 text-slate-500">
          {planLine('INR')}
        </span>
      </>
    ),
  },
  { term: 'After trial', value: 'paused until you pay' },
]
