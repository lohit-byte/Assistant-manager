'use client'

import { Card, CardBody } from '@/components/ui'
import { FEATURE_HINTS, FEATURE_LABELS, type Feature } from '@/lib/permissions'

/**
 * Shown instead of a feature-gated page when the viewer was not granted that
 * feature. Owner and creator always hold every feature, so they never see this.
 * Captains reach War and Race directly and are handled by those pages.
 */
export function FeatureOnlyPanel({ features }: { features: Feature[] }) {
  const labels = features.map((feature) => FEATURE_LABELS[feature])
  const title =
    labels.length === 1
      ? `You need the ${labels[0]} permission`
      : `You need the ${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]} permission`
  const hint = features.map((feature) => FEATURE_HINTS[feature]).join(' ')

  return (
    <div className="max-w-xl">
      <Card>
        <CardBody className="py-8">
          <p className="text-[13.5px] font-medium text-slate-200">{title}</p>
          <p className="mt-2 text-[12.5px] leading-5 text-slate-500">{hint}</p>
          <p className="mt-3 text-[12px] leading-5 text-slate-500">
            Ask the server owner to grant it under Server setup → Staff appointments. If you run
            a team, the owner can also assign you as its captain instead.
          </p>
        </CardBody>
      </Card>
    </div>
  )
}
