'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Plus, ShieldOff } from 'lucide-react'
import AdminGuard from '@/components/player/admin-guard'
import { createClient } from '@/lib/supabase/client'
import {
  grantPass,
  listAllPasses,
  revokePass,
  type PlayerPassRow,
} from '@/lib/player-data'
import { PLAYER_PLANS, PLAYER_PLAN_KEYS, type PlayerPlanKey } from '@/lib/player-pricing'
import { isTrialPass } from '@/lib/player-trial'
import { formatDate } from '@/lib/format'
import { isSnowflake } from '@/lib/format'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Field,
  PageHeader,
  Select,
  Spinner,
  TextInput,
  buttonClass,
} from '@/components/ui'

export default function AdminPassesPage() {
  return (
    <AdminGuard>
      <PassesContent />
    </AdminGuard>
  )
}

function PassesContent() {
  const [passes, setPasses] = useState<PlayerPassRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [discordId, setDiscordId] = useState('')
  const [kind, setKind] = useState<PlayerPlanKey>('player_yearly')
  const [expiresAt, setExpiresAt] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setPasses(await listAllPasses(createClient()))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load passes')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const grant = async () => {
    setError(null)
    setFeedback(null)
    if (!isSnowflake(discordId)) {
      setError('Enter a valid Discord user ID (17–20 digits).')
      return
    }
    setBusy('grant')
    try {
      await grantPass(createClient(), {
        discordId,
        kind,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
      })
      setFeedback(`Pass granted to ${discordId}.`)
      setDiscordId('')
      setExpiresAt('')
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not grant the pass')
    } finally {
      setBusy(null)
    }
  }

  const revoke = async (pass: PlayerPassRow) => {
    if (!window.confirm(`Revoke the ${pass.kind} pass for ${pass.discord_id}?`)) return
    setBusy(`revoke-${pass.id}`)
    try {
      await revokePass(createClient(), pass.id)
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not revoke the pass')
    } finally {
      setBusy(null)
    }
  }

  const isCurrent = (pass: PlayerPassRow) =>
    pass.status === 'active' &&
    (!pass.expires_at || new Date(pass.expires_at).getTime() > Date.now())
  const active = passes.filter(isCurrent)
  const inactive = passes.filter((pass) => !isCurrent(pass))

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operator"
        title="Passes & grants"
        description="Manual grants for support and comps. Paddle purchases activate automatically."
        actions={
          <Link href="/operator" className={buttonClass('secondary')}>
            <ArrowLeft className="h-4 w-4" />
            Admin home
          </Link>
        }
      />

      {feedback ? (
        <Alert tone="green" onDismiss={() => setFeedback(null)}>
          {feedback}
        </Alert>
      ) : null}
      {error ? (
        <Alert tone="red" title="Something went wrong" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      <Card>
        <CardHeader title="Grant a pass" description="Creates a manual pass with the plan's duration" icon={<Plus className="h-4 w-4" />} />
        <CardBody className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,170px)_minmax(0,190px)_auto] sm:items-end">
          <Field label="Discord user ID">
            <TextInput
              value={discordId}
              onChange={(change) => setDiscordId(change.target.value)}
              placeholder="123456789012345678"
              inputMode="numeric"
            />
          </Field>
          <Field label="Plan">
            <Select value={kind} onChange={(change) => setKind(change.target.value as PlayerPlanKey)}>
              {PLAYER_PLAN_KEYS.map((key) => (
                <option key={key} value={key}>
                  {PLAYER_PLANS[key].label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Expires (optional)" hint="Defaults to the plan duration">
            <TextInput
              type="date"
              value={expiresAt}
              onChange={(change) => setExpiresAt(change.target.value)}
            />
          </Field>
          <Button onClick={grant} loading={busy === 'grant'} className="sm:col-span-2 sm:justify-self-end lg:col-span-1 lg:justify-self-stretch">
            Grant
          </Button>
        </CardBody>
      </Card>

      {loading ? (
        <Spinner label="Loading passes…" />
      ) : (
        <Card>
          <CardHeader
            title="Passes"
            description={`${active.length} active · ${inactive.length} inactive`}
          />
          <CardBody>
            {passes.length === 0 ? (
              <EmptyState title="No passes yet" description="Paddle purchases and manual grants appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="text-[10px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-2 py-2 font-medium">Discord ID</th>
                      <th className="px-2 py-2 font-medium">Plan</th>
                      <th className="px-2 py-2 font-medium">Status</th>
                      <th className="px-2 py-2 font-medium">Source</th>
                      <th className="px-2 py-2 font-medium">Expires</th>
                      <th className="px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.04]">
                    {passes.map((pass) => (
                      <tr key={pass.id}>
                        <td className="px-2 py-2 font-mono text-xs text-slate-300">
                          {String(pass.discord_id)}
                        </td>
                        <td className="px-2 py-2 text-slate-300">
                          {isTrialPass(pass) ? (
                            <span className="inline-flex items-center gap-2">
                              Free trial
                              <Badge tone="purple">Trial</Badge>
                            </span>
                          ) : (
                            PLAYER_PLANS[pass.kind]?.label ?? pass.kind
                          )}
                        </td>
                        <td className="px-2 py-2">
                          <Badge
                            tone={
                              pass.status === 'active'
                                ? 'green'
                                : pass.status === 'revoked'
                                  ? 'red'
                                  : 'slate'
                            }
                          >
                            {pass.status}
                          </Badge>
                        </td>
                        <td className="px-2 py-2 text-slate-500">{pass.source}</td>
                        <td className="px-2 py-2 text-slate-400">{formatDate(pass.expires_at)}</td>
                        <td className="px-2 py-2 text-right">
                          {pass.status === 'active' ? (
                            <button
                              type="button"
                              onClick={() => void revoke(pass)}
                              disabled={busy === `revoke-${pass.id}`}
                              className="inline-flex items-center gap-1 rounded border border-white/[0.1] px-2 py-1 text-xs text-slate-300 hover:border-rose-400/40 hover:text-rose-300 disabled:opacity-50"
                            >
                              <ShieldOff className="h-3.5 w-3.5" />
                              Revoke
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  )
}
