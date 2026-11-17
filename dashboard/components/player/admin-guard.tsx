'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { isPlayerAdmin } from '@/lib/player-data'
import { Card, CardBody, Spinner } from '@/components/ui'

export default function AdminGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const [state, setState] = useState<'loading' | 'allowed' | 'denied'>('loading')

  useEffect(() => {
    const supabase = createClient()
    void supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) {
        router.replace('/')
        return
      }
      const allowed = await isPlayerAdmin(supabase)
      setState(allowed ? 'allowed' : 'denied')
    })
  }, [router])

  if (state === 'loading') {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner label="Checking operator access…" />
      </div>
    )
  }

  if (state === 'denied') {
    return (
      <Card>
        <CardBody className="space-y-3 py-12 text-center">
          <ShieldAlert className="mx-auto h-8 w-8 text-danger-300" />
          <p className="text-[13.5px] font-medium text-slate-100">Not an operator account</p>
          <p className="mx-auto max-w-md text-[13px] text-slate-400">
            Event publishing is limited to the operator allowlist (normal players never see /operator). To grant access, run this once in
            the Supabase SQL editor with your Discord ID:
          </p>
          <code className="mx-auto block max-w-lg rounded-sm border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-xs text-sage-300">
            INSERT INTO player_admins (discord_id) VALUES (YOUR_DISCORD_ID) ON CONFLICT DO NOTHING;
          </code>
        </CardBody>
      </Card>
    )
  }

  return <>{children}</>
}
