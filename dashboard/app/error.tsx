'use client'

import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button, Card, CardBody } from '@/components/ui'

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <main id="main" className="flex min-h-screen items-center justify-center bg-ink-950 p-6">
      <Card className="w-full max-w-md">
        <CardBody className="space-y-4 text-center">
          <div className="mx-auto flex h-9 w-9 items-center justify-center border border-white/[0.1] text-danger-300">
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div>
            <h1 className="display text-[19px] text-slate-50">Dashboard error</h1>
            <p className="mt-1.5 text-[12.5px] leading-5 text-slate-400">
              The page failed to load. Retry, or go back to the server list.
            </p>
            <pre className="mt-3 overflow-x-auto border border-white/[0.08] bg-ink-950 p-2.5 text-left font-mono text-[11px] leading-4 text-slate-400">
              {error.message}
            </pre>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={reset}>
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
            <a
              href="/dashboard"
              className="inline-flex items-center justify-center border border-white/[0.16] px-3 py-1.5 text-[12px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50"
            >
              Servers
            </a>
          </div>
        </CardBody>
      </Card>
    </main>
  )
}
