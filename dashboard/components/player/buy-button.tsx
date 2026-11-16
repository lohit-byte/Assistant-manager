'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui'
import type { PlayerPlanKey } from '@/lib/player-pricing'

/**
 * Starts the Paddle hosted checkout for the selected plan. Falls back to the
 * Discord sign-in flow when the visitor is not authenticated.
 */
export default function BuyButton({
  planKey,
  label,
  className,
  variant = 'primary',
}: {
  planKey: PlayerPlanKey
  label: string
  className?: string
  variant?: 'primary' | 'secondary'
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const start = async () => {
    setLoading(true)
    setError(null)

    try {
      const response = await fetch('/api/paddle/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planKey }),
      })

      if (response.status === 401) {
        const supabase = createClient()
        await supabase.auth.signInWithOAuth({
          provider: 'discord',
          options: {
            redirectTo: `${window.location.origin}/auth/callback?next=/player/hub`,
            scopes: 'identify',
          },
        })
        return
      }

      const payload = (await response.json().catch(() => ({}))) as { url?: string; error?: string }
      if (!response.ok || !payload.url) {
        setError(payload.error ?? 'Could not open checkout. Please try again.')
        return
      }
      window.location.href = payload.url
    } catch {
      setError('Could not reach the payment service. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <Button onClick={start} loading={loading} className={className} variant={variant}>
        {label}
      </Button>
      {error ? <p className="mt-2 text-xs text-rose-300">{error}</p> : null}
    </div>
  )
}
