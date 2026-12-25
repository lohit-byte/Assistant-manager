'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { load as loadCashfree } from '@cashfreepayments/cashfree-js'
import { initializePaddle, type Paddle } from '@paddle/paddle-js'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui'
import { sheetButtonClass } from '@/components/player/player-sheet'
import { ConfirmDialog } from '@/components/overlays'
import { formatDate } from '@/lib/format'
import { PLAYER_PLANS, type PlayerPlanKey } from '@/lib/player-pricing'
import type { Currency } from '@/lib/pricing'
import { PLAN_CHANGE_CONFIRMATION_CODE } from '@/lib/stacking'

interface PassChangeNotice {
  currentPlan: PlayerPlanKey | null
  currentExpiresAt: string | null
  newPlan: PlayerPlanKey
  newExpiresAt: string | null
  changesPlan: boolean
  endsEarlier: boolean
}

// Paddle is initialised once per page; every plan on the page shares it.
let paddlePromise: Promise<Paddle | undefined> | null = null

function getPaddle(): Promise<Paddle | undefined> {
  if (!paddlePromise) {
    paddlePromise = initializePaddle({
      environment: (process.env.NEXT_PUBLIC_PADDLE_ENV as 'sandbox' | 'production') || 'sandbox',
      token: process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN || '',
    }).catch(() => undefined)
  }
  return paddlePromise
}

/**
 * Starts the checkout for the selected Player Pass: Cashfree for INR, Paddle for
 * USD (the same provider split the server plans use). Falls back to the Discord
 * sign-in flow when the visitor is not authenticated.
 */
export default function BuyButton({
  planKey,
  currency,
  label,
  className,
  variant = 'primary',
  appearance = 'board',
  signInNext = '/player/hub',
}: {
  planKey: PlayerPlanKey
  currency: Currency
  label: string
  className?: string
  variant?: 'primary' | 'secondary'
  /** `board` is the dark console; `sheet` is the paper Player Pass surface. */
  appearance?: 'board' | 'sheet'
  /** Where the visitor returns after the Discord sign-in this button triggers. */
  signInNext?: string
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmChange, setConfirmChange] = useState<PassChangeNotice | null>(null)

  const signIn = async () => {
    const supabase = createClient()
    await supabase.auth.signInWithOAuth({
      provider: 'discord',
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(signInNext)}`,
        scopes: 'identify',
      },
    })
  }

  const start = async (confirmPlanChange = false) => {
    setLoading(true)
    setError(null)

    try {
      const response = await fetch(
        currency === 'INR' ? '/api/cashfree/player-order' : '/api/paddle/checkout',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ planKey, currency, confirmPlanChange }),
        },
      )

      if (response.status === 401) {
        await signIn()
        return
      }

      const payload = (await response.json().catch(() => ({}))) as {
        url?: string
        transaction_id?: string
        payment_session_id?: string
        error?: string
        code?: string
        preview?: PassChangeNotice
      }
      if (!response.ok) {
        if (payload.code === PLAN_CHANGE_CONFIRMATION_CODE && payload.preview) {
          setConfirmChange(payload.preview)
          return
        }
        setError(payload.error ?? 'Could not open checkout. Please try again.')
        return
      }

      if (currency === 'INR') {
        if (!payload.payment_session_id) {
          setError('Could not open checkout. Please try again.')
          return
        }
        const cashfree = await loadCashfree({
          mode: process.env.NEXT_PUBLIC_CASHFREE_ENV === 'sandbox' ? 'sandbox' : 'production',
        })
        cashfree.checkout({
          paymentSessionId: payload.payment_session_id,
          redirectTarget: '_modal',
        })
        return
      }

      // USD: open Paddle's overlay on this page, with our own successUrl, so a
      // completed payment returns to the Player Hub instead of Paddle's default
      // payment-link page.
      if (payload.transaction_id) {
        const paddle = await getPaddle()
        if (paddle) {
          paddle.Checkout.open({
            transactionId: payload.transaction_id,
            settings: {
              displayMode: 'overlay',
              successUrl: `${window.location.origin}/player/hub?checkout=success`,
            },
          })
          return
        }
      }

      if (!payload.url) {
        setError('Could not open checkout. Please try again.')
        return
      }
      window.location.href = payload.url
    } catch {
      setError('Could not reach the payment service. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const confirmationText = (() => {
    if (!confirmChange) return ''
    const currentLabel = confirmChange.currentPlan
      ? PLAYER_PLANS[confirmChange.currentPlan].label
      : 'current'
    const newLabel = PLAYER_PLANS[confirmChange.newPlan].label
    const parts: string[] = [
      confirmChange.currentExpiresAt
        ? `Your ${currentLabel} pass runs until ${formatDate(confirmChange.currentExpiresAt)}.`
        : `Your ${currentLabel} pass has no end date.`,
      `Switching to ${newLabel} starts immediately and ends ${formatDate(confirmChange.newExpiresAt)}.`,
    ]
    if (confirmChange.endsEarlier) {
      parts.push(
        `This ends earlier than your current pass because the remaining value converts at the new plan's daily rate.`,
      )
    }
    return parts.join(' ')
  })()

  return (
    <div>
      {appearance === 'sheet' ? (
        <button
          type="button"
          onClick={() => void start()}
          disabled={loading}
          className={sheetButtonClass('quiet', 'md', className)}
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {label}
        </button>
      ) : (
        <Button onClick={() => void start()} loading={loading} className={className} variant={variant}>
          {label}
        </Button>
      )}
      {error ? (
        <p className="mt-2 text-[12px] leading-5 text-danger-400" role="alert">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmChange !== null}
        onClose={() => setConfirmChange(null)}
        onConfirm={() => {
          setConfirmChange(null)
          void start(true)
        }}
        title={confirmChange?.endsEarlier ? 'This shortens your pass' : 'Change pass?'}
        description={confirmationText}
        confirmLabel="Switch pass"
        tone={confirmChange?.endsEarlier ? 'danger' : 'primary'}
        loading={loading}
      />
    </div>
  )
}
