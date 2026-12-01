'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Sparkles } from 'lucide-react'
import { sheetButtonClass } from '@/components/player/player-sheet'

/**
 * The one explicit way the player page starts the one-time 14-day trial. A GET never starts it
 * (prefetchers and crawlers would burn a player's only trial); this button POSTs the session-
 * scoped route, then refreshes the server component so the pass sheet shows the new pass.
 */
export default function TrialStartButton() {
  const router = useRouter()
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const start = async () => {
    setStarting(true)
    setError(null)
    try {
      const response = await fetch('/api/player/trial', { method: 'POST' })
      const payload = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) {
        setError(payload.error ?? 'Could not start your free trial. Please try again.')
        return
      }
      router.refresh()
    } catch {
      setError('Could not reach the server. Please try again.')
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={() => void start()}
        disabled={starting}
        className={sheetButtonClass('ink', 'md')}
      >
        {starting ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="h-4 w-4" aria-hidden />
        )}
        Start my free trial
      </button>
      {error ? (
        <p className="mt-2 text-[12px] leading-5 text-danger-400" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
