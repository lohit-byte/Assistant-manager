'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Plus, RefreshCw, ShieldOff } from 'lucide-react'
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
import { formatDateTime, isSnowflake } from '@/lib/format'
import { BulkBar, DataTable, DataToolbar, useDataTable, type Column } from '@/components/data-table'
import { ConfirmDialog } from '@/components/overlays'
import { ToastProvider, useToast } from '@/lib/toast'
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
  return (
    <ToastProvider>
      <AdminGuard>
        <main
          id="main"
          className="mx-auto w-full max-w-[1400px] px-4 pb-16 pt-8 sm:px-6 lg:px-8"
        >
          <PassesContent />
        </main>
      </AdminGuard>
    </ToastProvider>
  )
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
