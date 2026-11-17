'use client'

import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { ToastProvider, useToast } from '@/lib/toast'
import { Button, buttonClass } from '@/components/ui'

/**
 * The retry action on the sign-in error page. Starting OAuth can fail (network,
 * provider outage), so the failure is reported in a toast and the button returns
 * to a usable state instead of leaving the reader on a dead end.
 */
export function RetrySignIn() {
  return (
    <ToastProvider>
      <RetrySignInButton />
    </ToastProvider>
  )
}

function RetrySignInButton() {
  const toast = useToast()
  const [pending, setPending] = useState(false)

  const retry = async () => {
    setPending(true)
    try {
      await beginDiscordSignIn('server')
    } catch (caught) {
      setPending(false)
      toast.error(
        'Could not reach Discord',
        caught instanceof Error ? caught.message : 'Check your connection and try again.',
      )
    }
  }

  return (
    <Button size="md" onClick={() => void retry()} loading={pending}>
      {!pending ? <RefreshCw className="h-4 w-4" aria-hidden /> : null}
      Try signing in again
    </Button>
  )
}

/** Plain home link, styled with the same button geometry. */
export function HomeLink() {
  return (
    <a
      href="/"
      className={buttonClass('secondary', 'md')}
    >
      Back to the board
    </a>
  )
}
