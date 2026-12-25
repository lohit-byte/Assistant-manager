import type { Metadata } from 'next'
import PremiumPricing from '@/components/premium-pricing'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Plans and pricing',
  description:
    'Compare the free server plan, Team and Alliance automations, and the Player Pass. See every feature and start checkout on one page.',
}

export default async function PricingPage({
  searchParams,
}: {
  searchParams?: Promise<{ plan?: string; cadence?: string }>
}) {
  const sp = (await searchParams) ?? {}
  return (
    <PremiumPricing
      initialPlan={typeof sp.plan === 'string' ? sp.plan : null}
      initialCadence={sp.cadence === 'year' ? 'year' : 'month'}
    />
  )
}
