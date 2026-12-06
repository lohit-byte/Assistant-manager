'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, History, RefreshCw, ShieldCheck, X } from 'lucide-react'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Spinner,
  type Tone,
} from '@/components/ui'
import { decideApproval, listApprovals } from '@/lib/data'
import {
  APPROVAL_KIND_LABELS,
  APPROVAL_STATUS_LABELS,
  type ApprovalStatus,
  type PendingChange,
} from '@/lib/approvals'
import { aliasForDiscordId, formatDateTime, formatDuration, toDate } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { useToast } from '@/lib/toast'
import type { Alias } from '@/lib/types'

export interface ApprovalsPanelProps {
  guildId: string
  /** Alias list, so requests name people instead of showing Discord ids. */
  aliases?: Alias[]
}

const STATUS_TONES: Record<ApprovalStatus, Tone> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
  expired: 'slate',
  failed: 'red',
}

/** "3h 20m ago" for a pending request; settled rows show their decision time. */
function ageLabel(value: string | null, now: Date): string {
  const date = toDate(value)
  if (!date) return 'just now'
  const ms = now.getTime() - date.getTime()
  if (ms < 60_000) return 'just now'
  return `${formatDuration(ms)} ago`
}

/**
 * Owner-only Approvals card (Server setup): the queue of sensitive staff actions
 * waiting for a decision, then the collapsed audit trail of what happened. The
 * bot sends the owner DM and applies approved rows; this card only decides.
 */
export function ApprovalsPanel({ guildId, aliases = [] }: ApprovalsPanelProps) {
  const [pending, setPending] = useState<PendingChange[]>([])
  const [history, setHistory] = useState<PendingChange[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const now = useNow(30_000)
  const toast = useToast()

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') setLoading(true)
      else setRefreshing(true)
      setError(null)
      try {
        const snapshot = await listApprovals(guildId)
        setPending(snapshot.pending)
        setHistory(snapshot.history)
      } catch (caught) {
        setError(
          caught instanceof Error ? caught.message : 'Could not load the approval queue.',
        )
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [guildId],
  )

  useEffect(() => {
    void load()
  }, [load])

  const decide = async (change: PendingChange, decision: 'approve' | 'reject') => {
    setBusy(`${decision}-${change.id}`)
    setError(null)
    try {
      await decideApproval({ guildId, id: change.id, decision })
      toast.success(
        decision === 'approve' ? 'Request approved' : 'Request rejected',
        decision === 'approve'
          ? 'The bot applies the change within about half a minute and records the result here.'
          : 'Nothing was changed.',
      )
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save that decision.')
      await load('refresh')
    } finally {
      setBusy(null)
    }
  }

  const actorLabel = (discordId: string) =>
    aliasForDiscordId(aliases, discordId) ?? `Discord ${discordId}`

  const describeRow = (change: PendingChange) => {
    const decided = formatDateTime(change.decidedAt)
    const applied = formatDateTime(change.appliedAt)
    if (change.status === 'approved') {
      return change.appliedAt
        ? `Applied ${applied}`
        : 'Waiting for the bot to apply it'
    }
    if (change.status === 'rejected') return `Rejected ${decided}`
    if (change.status === 'expired')
      return 'Expired after 48 hours without a decision — nothing was changed'
    if (change.status === 'failed') return `Apply failed ${applied}`
    return `Decided ${decided}`
  }

  return (
    <section id="setup-approvals" className="scroll-mt-20">
      <Card>
        <CardHeader
          title="Approvals"
          description="Sensitive staff actions wait here for your decision. The bot DMs you each request and applies an approved change within about half a minute."
          action={
            <div className="flex items-center gap-2">
              {pending.length > 0 ? (
                <Badge tone="amber" dot>
                  {pending.length} waiting
                </Badge>
              ) : (
                <Badge tone="green">Clear</Badge>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void load('refresh')}
                loading={refreshing}
                aria-label="Refresh approvals"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                Refresh
              </Button>
            </div>
          }
        />
        <CardBody className="space-y-4">
          {error ? (
            <Alert tone="red" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          ) : null}

          {loading ? (
            <Spinner label="Loading approval requests" />
          ) : pending.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck className="h-7 w-7" aria-hidden />}
              title="No requests waiting"
              description="When staff ask for a destructive change — deleting a team, a bulk alias removal, a war-attack reset — it shows up here first."
            />
          ) : (
            <ul className="space-y-2.5">
              {pending.map((change) => (
                <li
                  key={change.id}
                  className="border border-white/[0.07] bg-white/[0.02] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-slate-200">
                        <Badge tone="amber">{APPROVAL_KIND_LABELS[change.kind]}</Badge>
                        <span className="text-[11.5px] font-normal text-slate-500">
                          {ageLabel(change.createdAt, now)}
                        </span>
                      </p>
                      <p className="mt-1.5 text-[12.5px] leading-5 text-slate-300">
                        {change.summary}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Requested by {actorLabel(change.actorDiscordId)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => void decide(change, 'approve')}
                        loading={busy === `approve-${change.id}`}
                        disabled={busy !== null}
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden />
                        Accept
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void decide(change, 'reject')}
                        loading={busy === `reject-${change.id}`}
                        disabled={busy !== null}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden />
                        Reject
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="border-t border-white/[0.07] pt-3">
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-2 text-left text-[12px] text-slate-400 transition-colors hover:text-slate-200"
              aria-expanded={historyOpen}
            >
              <span className="flex items-center gap-2">
                <History className="h-3.5 w-3.5" aria-hidden />
                History / audit trail
                <span className="text-slate-500">({history.length})</span>
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${historyOpen ? 'rotate-180' : ''}`}
                aria-hidden
              />
            </button>

            {historyOpen ? (
              history.length === 0 ? (
                <p className="mt-3 text-[11.5px] text-slate-500">
                  Nothing decided yet. Accept or Reject a request and its outcome is recorded here.
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {history.map((change) => (
                    <li key={change.id} className="border border-white/[0.06] p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="flex flex-wrap items-center gap-2 text-[12px] text-slate-300">
                          <Badge tone={STATUS_TONES[change.status]}>
                            {APPROVAL_STATUS_LABELS[change.status]}
                          </Badge>
                          <span className="font-medium">
                            {APPROVAL_KIND_LABELS[change.kind]}
                          </span>
                        </p>
                        <span className="text-[11px] text-slate-500">
                          {formatDateTime(change.decidedAt ?? change.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11.5px] leading-5 text-slate-400">
                        {change.summary}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                        <span>Requested by {actorLabel(change.actorDiscordId)}</span>
                        {change.decidedBy ? (
                          <span>Decided by {actorLabel(change.decidedBy)}</span>
                        ) : null}
                        <span>{describeRow(change)}</span>
                      </p>
                      {change.status === 'failed' && change.error ? (
                        <p className="mt-1 text-[11px] text-danger-300">{change.error}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        </CardBody>
      </Card>
    </section>
  )
}
