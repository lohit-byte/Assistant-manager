'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, BadgeDollarSign, Plus, RefreshCw, ShieldOff } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import {
  grantPass,
  listAllPasses,
  revokePass,
  type PlayerPassRow,
} from '@/lib/player-data'
import { PLAYER_PLANS, PLAYER_PLAN_KEYS, type PlayerPlanKey } from '@/lib/player-pricing'
import { isTrialPass } from '@/lib/player-trial'
import { formatDate, formatDateTime, isSnowflake } from '@/lib/format'
import { BulkBar, DataTable, DataToolbar, useDataTable, type Column } from '@/components/data-table'
import { ConfirmDialog, Modal } from '@/components/overlays'
import { useToast } from '@/lib/toast'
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
  Skeleton,
  TextInput,
  buttonClass,
} from '@/components/ui'

type StatusFilter = 'all' | 'active' | 'inactive'

export default function AdminPassesPage() {
  return <PassesContent />
}

function PassesContent() {
  const toast = useToast()
  const [passes, setPasses] = useState<PlayerPassRow[]>([])
  const [loading, setLoading] = useState(true)
  const [reloading, setReloading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')

  const [discordId, setDiscordId] = useState('')
  const [kind, setKind] = useState<PlayerPlanKey>('player_yearly')
  const [expiresAt, setExpiresAt] = useState('')
  const [idError, setIdError] = useState<string | null>(null)

  const [revokeTarget, setRevokeTarget] = useState<PlayerPassRow[] | null>(null)
  const [revoking, setRevoking] = useState(false)

  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (options?.silent) setReloading(true)
    else setLoading(true)
    setLoadError(null)
    try {
      setPasses(await listAllPasses(createClient()))
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : 'Could not load passes')
    } finally {
      setLoading(false)
      setReloading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const grant = async () => {
    if (!isSnowflake(discordId)) {
      setIdError('Enter a valid Discord user ID (17–20 digits).')
      toast.warn('Discord ID needed', 'A manual grant is keyed to a Discord user ID.')
      return
    }
    setIdError(null)
    setBusy('grant')
    try {
      await grantPass(createClient(), {
        discordId,
        kind,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
      })
      toast.success(
        'Pass granted',
        `${PLAYER_PLANS[kind].label} pass active for ${discordId}.`,
      )
      setDiscordId('')
      setExpiresAt('')
      await load({ silent: true })
    } catch (caught) {
      toast.error('Could not grant the pass', caught instanceof Error ? caught.message : undefined)
    } finally {
      setBusy(null)
    }
  }

  const revoke = async () => {
    if (!revokeTarget || revokeTarget.length === 0) return
    setRevoking(true)
    const ids = revokeTarget.map((pass) => pass.id)
    try {
      for (const pass of revokeTarget) {
        await revokePass(createClient(), pass.id)
      }
      setPasses((current) =>
        current.map((pass) =>
          ids.includes(pass.id) ? { ...pass, status: 'revoked' as const } : pass,
        ),
      )
      toast.success(
        ids.length === 1 ? 'Pass revoked' : `${ids.length} passes revoked`,
        'Access ends now. The record stays as history.',
      )
      setRevokeTarget(null)
    } catch (caught) {
      toast.error('Could not revoke', caught instanceof Error ? caught.message : undefined)
      // A bulk revoke can fail midway: reread the list so the table matches the server.
      void load({ silent: true })
    } finally {
      setRevoking(false)
    }
  }

  const isCurrent = useCallback(
    (pass: PlayerPassRow) =>
      pass.status === 'active' &&
      (!pass.expires_at || new Date(pass.expires_at).getTime() > Date.now()),
    [],
  )

  const rows = useMemo(
    () =>
      passes.filter((pass) =>
        statusFilter === 'all' ? true : statusFilter === 'active' ? isCurrent(pass) : !isCurrent(pass),
      ),
    [passes, statusFilter, isCurrent],
  )

  const activeCount = passes.filter(isCurrent).length
  const inactiveCount = passes.length - activeCount

  const columns = useMemo<Column<PlayerPassRow>[]>(
    () => [
      {
        key: 'discord',
        header: 'Discord ID',
        value: (pass) => String(pass.discord_id),
        sortable: true,
        cell: (pass) => (
          <span className="data-mono text-[12px] text-slate-300">{String(pass.discord_id)}</span>
        ),
      },
      {
        key: 'plan',
        header: 'Plan',
        value: (pass) => PLAYER_PLANS[pass.kind]?.label ?? pass.kind,
        sortable: true,
        cell: (pass) => (
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="text-slate-200">
              {PLAYER_PLANS[pass.kind]?.label ?? pass.kind}
            </span>
            {isTrialPass(pass) ? <Badge tone="purple">Trial</Badge> : null}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        value: (pass) => (isCurrent(pass) ? 'active' : pass.status),
        sortable: true,
        cell: (pass) => (
          <Badge
            dot
            tone={
              isCurrent(pass)
                ? 'green'
                : pass.status === 'revoked'
                  ? 'red'
                  : pass.status === 'active'
                    ? 'amber'
                    : 'slate'
            }
          >
            {isCurrent(pass) ? 'Active' : pass.status === 'active' ? 'Expired' : pass.status}
          </Badge>
        ),
      },
      {
        key: 'source',
        header: 'Source',
        value: (pass) => pass.source,
        sortable: true,
        hideBelow: 'md',
        cell: (pass) => <span className="capitalize text-slate-400">{pass.source}</span>,
      },
      {
        key: 'starts',
        header: 'Started',
        value: (pass) => new Date(pass.starts_at).getTime(),
        sortable: true,
        hideBelow: 'lg',
        cell: (pass) => (
          <span className="data-mono whitespace-nowrap text-[12px] text-slate-400">
            {formatDateTime(pass.starts_at)}
          </span>
        ),
      },
      {
        key: 'expires',
        header: 'Expires',
        value: (pass) => (pass.expires_at ? new Date(pass.expires_at).getTime() : 0),
        sortable: true,
        cell: (pass) => (
          <span className="data-mono whitespace-nowrap text-[12px] text-slate-300">
            {pass.expires_at ? formatDateTime(pass.expires_at) : 'No expiry'}
          </span>
        ),
      },
      {
        key: 'actions',
        header: '',
        align: 'right',
        cell: (pass) =>
          pass.status === 'active' ? (
            <button
              type="button"
              onClick={() => setRevokeTarget([pass])}
              disabled={busy !== null}
              className="btn-elevated btn-press inline-flex h-7 items-center gap-1 rounded-sm border px-2 text-[11.5px] font-medium text-danger-300 hover:border-danger-500/80 hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70 disabled:opacity-50"
              aria-label={`Revoke the ${PLAYER_PLANS[pass.kind]?.label ?? pass.kind} pass for ${pass.discord_id}`}
            >
              <ShieldOff className="h-3.5 w-3.5" aria-hidden />
              Revoke
            </button>
          ) : (
            <span className="text-[11.5px] text-slate-600">Ended</span>
          ),
      },
    ],
    [busy, isCurrent],
  )

  const table = useDataTable<PlayerPassRow>({
    rows,
    columns,
    getRowId: (pass) => pass.id,
    searchKeys: (pass) =>
      `${pass.discord_id} ${pass.kind} ${pass.status} ${pass.source}`,
    initialSortKey: 'expires',
    initialSortDirection: 'desc',
  })

  const selectedActive = Array.from(table.selectedIds)
    .map((id) => passes.find((pass) => pass.id === id))
    .filter((pass): pass is PlayerPassRow => Boolean(pass) && pass?.status === 'active')

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operator"
        title="Passes & grants"
        description="Manual grants for support and comps. Paddle purchases activate automatically."
        actions={
          <>
            <Button variant="ghost" onClick={() => void load()} loading={reloading}>
              <RefreshCw className="h-4 w-4" aria-hidden />
              Refresh
            </Button>
            <Link href="/operator" className={buttonClass('secondary')}>
              <ArrowLeft className="h-4 w-4" aria-hidden />
              Admin home
            </Link>
          </>
        }
      />

      {loadError ? (
        <Alert tone="red" title="Could not load passes">
          <div className="flex flex-wrap items-center gap-3">
            <span>{loadError}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Try again
            </Button>
          </div>
        </Alert>
      ) : null}

      <Card>
        <CardHeader
          title="Grant a pass"
          description="Creates a manual pass with the plan's duration. Paddle purchases activate automatically."
          icon={<Plus className="h-4 w-4" aria-hidden />}
        />
        <CardBody className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,170px)_minmax(0,190px)_auto] lg:items-end">
          <Field label="Discord user ID" error={idError ?? undefined}>
            <TextInput
              value={discordId}
              onChange={(change) => {
                setDiscordId(change.target.value)
                if (idError) setIdError(null)
              }}
              placeholder="123456789012345678"
              inputMode="numeric"
              aria-invalid={idError ? true : undefined}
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
          <Button
            onClick={() => void grant()}
            loading={busy === 'grant'}
            className="sm:col-span-2 sm:justify-self-end lg:col-span-1 lg:justify-self-stretch"
          >
            Grant pass
          </Button>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Passes"
          description={`${activeCount} active · ${inactiveCount} inactive. Manual grants and paid purchases share this list.`}
        />
        {loading ? (
          <div className="px-5 py-4" aria-busy="true" aria-label="Loading passes">
            <Skeleton lines={8} />
          </div>
        ) : (
          <>
            <DataToolbar
              query={table.query}
              onQueryChange={table.setQuery}
              placeholder="Search by Discord ID, plan or source"
              filters={[
                {
                  id: 'status',
                  label: 'Status',
                  value: statusFilter,
                  options: [
                    { value: 'all', label: 'All passes' },
                    { value: 'active', label: 'Active now' },
                    { value: 'inactive', label: 'Expired or revoked' },
                  ],
                  onChange: (value) => setStatusFilter(value as StatusFilter),
                },
              ]}
              resultCount={table.rows.length}
              totalCount={table.totalCount}
            />
            {table.selectedIds.size > 0 ? (
              <BulkBar count={table.selectedIds.size} onClear={table.clearSelection}>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={selectedActive.length === 0}
                  onClick={() => setRevokeTarget(selectedActive)}
                >
                  <ShieldOff className="h-3.5 w-3.5" aria-hidden />
                  {selectedActive.length > 0
                    ? `Revoke ${selectedActive.length} active`
                    : 'Revoke active only'}
                </Button>
              </BulkBar>
            ) : null}
            <DataTable
              rows={table.rows}
              columns={columns}
              getRowId={(pass) => pass.id}
              selectable
              selectedIds={table.selectedIds}
              onSelectedChange={table.setSelectedIds}
              query={table.query}
              onClearQuery={() => table.setQuery('')}
              ariaLabel="Player passes"
              empty={
                table.query.trim() || statusFilter !== 'all' ? undefined : (
                  <EmptyState
                    title="No passes yet"
                    description="Paddle purchases and manual grants appear here. Nothing to revoke until the first one lands."
                  />
                )
              }
            />
          </>
        )}
      </Card>

      <CouponDebtsCard />

      <ConfirmDialog
        open={revokeTarget !== null}
        onClose={() => {
          if (!revoking) setRevokeTarget(null)
        }}
        onConfirm={() => void revoke()}
        title={
          revokeTarget && revokeTarget.length > 1
            ? `Revoke ${revokeTarget.length} passes?`
            : 'Revoke this pass?'
        }
        description="Access ends immediately. The pass record stays in the list as history and cannot be reactivated — grant a new pass instead."
        confirmLabel={revokeTarget && revokeTarget.length > 1 ? `Revoke ${revokeTarget.length}` : 'Revoke pass'}
        tone="danger"
        loading={revoking}
      />
    </div>
  )
}

interface CouponDebtRow {
  id: string
  discord_id: string
  coupon_id: string | null
  external_ref: string | null
  order_id: string | null
  plan_id: string | null
  amount_usd: number
  reason: string
  detail: Record<string, unknown> | null
  created_at: string
}

interface SettleTarget {
  discordId: string
  amountUsd: number
  count: number
}

/**
 * Open coupon debts from refunded gifted months. Read through the operator API so
 * the table's RLS policy decides what this page may see; settling is a write the
 * database re-checks. A quiet "Operators only" note replaces the list for staff
 * who are not platform operators.
 */
function CouponDebtsCard() {
  const toast = useToast()
  const [debts, setDebts] = useState<CouponDebtRow[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'forbidden' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloading, setReloading] = useState(false)
  const [settleTarget, setSettleTarget] = useState<SettleTarget | null>(null)
  const [note, setNote] = useState('')
  const [settling, setSettling] = useState(false)

  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (options?.silent) setReloading(true)
    else setStatus('loading')
    setLoadError(null)
    try {
      const response = await fetch('/api/operator/coupon-debt', { cache: 'no-store' })
      if (response.status === 403) {
        setDebts([])
        setStatus('forbidden')
        return
      }
      const payload = (await response.json().catch(() => null)) as
        | { debts?: CouponDebtRow[]; error?: string }
        | null
      if (!response.ok) throw new Error(payload?.error ?? 'Could not load the coupon debts')
      setDebts(Array.isArray(payload?.debts) ? payload.debts : [])
      setStatus('ready')
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : 'Could not load the coupon debts')
      setStatus('error')
    } finally {
      setReloading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const byAccount = useMemo(() => {
    const accounts = new Map<string, { amountUsd: number; count: number }>()
    for (const debt of debts) {
      const current = accounts.get(debt.discord_id) ?? { amountUsd: 0, count: 0 }
      current.amountUsd += Number.isFinite(debt.amount_usd) ? debt.amount_usd : 0
      current.count += 1
      accounts.set(debt.discord_id, current)
    }
    return accounts
  }, [debts])

  const totalUsd = useMemo(
    () =>
      debts.reduce(
        (sum, debt) => sum + (Number.isFinite(debt.amount_usd) ? debt.amount_usd : 0),
        0,
      ),
    [debts],
  )

  const openSettle = (debt: CouponDebtRow) => {
    const account = byAccount.get(debt.discord_id)
    setNote('')
    setSettleTarget({
      discordId: debt.discord_id,
      amountUsd: Math.round((account?.amountUsd ?? debt.amount_usd) * 100) / 100,
      count: account?.count ?? 1,
    })
  }

  const closeSettle = () => {
    if (settling) return
    setSettleTarget(null)
    setNote('')
  }

  const settle = async () => {
    if (!settleTarget) return
    setSettling(true)
    try {
      const response = await fetch('/api/operator/coupon-debt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discordId: settleTarget.discordId,
          note: note.trim() ? note.trim() : undefined,
        }),
      })
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; settled?: number; amountUsd?: number; error?: string }
        | null
      if (!response.ok) throw new Error(payload?.error ?? 'Could not settle the coupon debt')
      const settled = payload?.settled ?? settleTarget.count
      toast.success(
        settled === 1 ? 'Coupon debt settled' : `${settled} coupon debts settled`,
        `${settleTarget.discordId} is clear again. $${settleTarget.amountUsd.toFixed(2)} was marked recovered.`,
      )
      setSettleTarget(null)
      setNote('')
      await load({ silent: true })
    } catch (caught) {
      toast.error('Could not settle the debt', caught instanceof Error ? caught.message : undefined)
    } finally {
      setSettling(false)
    }
  }

  const headerDescription =
    status === 'ready'
      ? `${debts.length === 1 ? '1 open debt' : `${debts.length} open debts`} · $${totalUsd.toFixed(2)} outstanding. Settle an account only after the money is actually recovered.`
      : 'Refunds that could not claw back a gifted coupon month leave a balance here until an operator settles it.'

  return (
    <Card>
      <CardHeader
        title="Coupon debts"
        description={headerDescription}
        icon={<BadgeDollarSign className="h-4 w-4" aria-hidden />}
        action={
          <div className="flex items-center gap-3">
            {status === 'ready' ? (
              <div className="text-right">
                <p className="data-mono text-[15px] leading-5 text-slate-100">
                  $${totalUsd.toFixed(2)}
                </p>
                <p className="text-[11px] leading-4 text-slate-500">Open balance</p>
              </div>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void load({ silent: true })}
              loading={reloading}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Refresh
            </Button>
          </div>
        }
      />
      {status === 'loading' ? (
        <div className="px-5 py-4" aria-busy="true" aria-label="Loading coupon debts">
          <Skeleton lines={4} />
        </div>
      ) : status === 'forbidden' ? (
        <CardBody>
          <p className="text-[12.5px] leading-5 text-slate-500">
            Operators only. The coupon debt console is restricted to the platform operator
            account.
          </p>
        </CardBody>
      ) : status === 'error' ? (
        <CardBody>
          <Alert tone="red" title="Could not load coupon debts">
            <div className="flex flex-wrap items-center gap-3">
              <span>{loadError}</span>
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                Try again
              </Button>
            </div>
          </Alert>
        </CardBody>
      ) : debts.length === 0 ? (
        <CardBody>
          <EmptyState
            title="No open coupon debts"
            description="A refunded coupon month that could not be taken back shows up here until an operator settles it."
          />
        </CardBody>
      ) : (
        <div className="divide-y divide-white/[0.06]">
          {debts.map((debt) => {
            const account = byAccount.get(debt.discord_id)
            return (
              <div
                key={debt.id}
                className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="data-mono text-[12px] text-slate-100">{debt.discord_id}</span>
                    <Badge tone="red">$${debt.amount_usd.toFixed(2)}</Badge>
                    <span className="text-[11px] text-slate-500">USD</span>
                    {account && account.count > 1 ? (
                      <span className="text-[11.5px] text-slate-500">
                        {account.count} open debts on this account
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[12.5px] leading-5 text-slate-300">
                    {debt.reason || 'Coupon refund shortfall'}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-4 text-slate-500">
                    {debt.order_id ? (
                      <span>
                        Order <span className="data-mono text-slate-400">{debt.order_id}</span>
                      </span>
                    ) : null}
                    {debt.coupon_id ? (
                      <span>
                        Coupon <span className="data-mono text-slate-400">{debt.coupon_id}</span>
                      </span>
                    ) : null}
                    <span>{formatDate(debt.created_at)}</span>
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => openSettle(debt)}>
                  Settle
                </Button>
              </div>
            )
          })}
        </div>
      )}

      <Modal
        open={settleTarget !== null}
        onClose={closeSettle}
        title="Settle this coupon debt?"
        description="The debt stays open until the money is actually recovered; settling records that it was."
        size="sm"
        dismissOnBackdrop={!settling}
        footer={
          <>
            <Button variant="secondary" onClick={closeSettle} disabled={settling}>
              Cancel
            </Button>
            <Button variant="danger" loading={settling} onClick={() => void settle()}>
              {settleTarget && settleTarget.count > 1
                ? `Settle ${settleTarget.count} debts`
                : 'Settle debt'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <span className="data-mono text-slate-200">{settleTarget?.discordId}</span>
            <span className="data-mono text-slate-200">$${settleTarget?.amountUsd.toFixed(2)}</span>
          </div>
          <p className="text-[12.5px] leading-5 text-slate-400">
            {settleTarget && settleTarget.count > 1
              ? `This clears all ${settleTarget.count} open debts for this Discord account, not just one row. `
              : null}
            The player can redeem coupons and start a plan again only once this is settled. This
            cannot be undone.
          </p>
          <Field
            label="Recovery note (optional)"
            hint="How the money was recovered. Stored with the settlement."
          >
            <TextInput
              value={note}
              onChange={(change) => setNote(change.target.value)}
              placeholder="e.g. Refund completed in Paddle, balance recovered"
              maxLength={500}
            />
          </Field>
        </div>
      </Modal>
    </Card>
  )
}

