'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2, Users } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  EffortBadge,
  Field,
  PageHeader,
  Spinner,
  TextInput,
} from '@/components/ui'
import {
  BulkBar,
  DataTable,
  DataToolbar,
  useDataTable,
  type Column,
} from '@/components/data-table'
import { Modal } from '@/components/overlays'
import { FeatureOnlyPanel } from '@/components/staff-only'
import { addAlias, deleteAlias, listAliases, renameAlias, requestApproval } from '@/lib/data'
import { needsOwnerApproval } from '@/lib/approvals'
import { createClient } from '@/lib/supabase/client'
import { isSnowflake } from '@/lib/format'
import { useToast } from '@/lib/toast'
import type { Alias } from '@/lib/types'

export default function AliasesPage() {
  const { canUseFeature } = useGuild()
  if (!canUseFeature('aliases')) return <FeatureOnlyPanel features={['aliases']} />
  return <AliasesContent />
}

type DialogState = { mode: 'create' } | { mode: 'edit'; alias: Alias } | null

function AliasesContent() {
  const { guildId, access } = useGuild()
  const toast = useToast()
  const [aliases, setAliases] = useState<Alias[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ tone: 'red'; text: string } | null>(null)

  // Bulk claim: link several selected aliases to one Discord user via the alias upsert.
  const [claimOpen, setClaimOpen] = useState(false)
  const [claimId, setClaimId] = useState('')
  const [claimError, setClaimError] = useState<string | null>(null)
  const [claimBusy, setClaimBusy] = useState(false)

  const [dialog, setDialog] = useState<DialogState>(null)
  const [formName, setFormName] = useState('')
  const [formDiscordId, setFormDiscordId] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  // Filter: aliases whose Discord id is a real snowflake are "claimed"; the rest need a fix.
  const [linking, setLinking] = useState('')

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') setLoading(true)
      try {
        setAliases(await listAliases(createClient(), guildId))
        setFeedback(null)
      } catch {
        setFeedback({ tone: 'red', text: 'Could not load aliases.' })
      } finally {
        setLoading(false)
      }
    },
    [guildId],
  )

  useEffect(() => {
    void load()
  }, [load])

  const linked = useCallback((alias: Alias) => isSnowflake(String(alias.discord_id ?? '')), [])

  const filteredRows = useMemo(
    () =>
      aliases.filter((alias) => {
        if (!linking) return true
        return linking === 'linked' ? linked(alias) : !linked(alias)
      }),
    [aliases, linking, linked],
  )

  const openCreate = useCallback(() => {
    setFormName('')
    setFormDiscordId('')
    setFormError(null)
    setDialog({ mode: 'create' })
  }, [])

  const openEdit = useCallback((alias: Alias) => {
    setFormName(alias.alias_name)
    setFormDiscordId(alias.discord_id !== null && alias.discord_id !== undefined ? String(alias.discord_id) : '')
    setFormError(null)
    setDialog({ mode: 'edit', alias })
  }, [])

  const closeDialog = useCallback(() => {
    if (busy) return
    setDialog(null)
    setFormError(null)
  }, [busy])

  /** Re-insert is the only restore path the API offers after a hard delete. */
  const restore = useCallback(
    async (removed: Alias[], detail: string) => {
      setBusy('restore')
      try {
        for (const alias of removed) {
          await addAlias(createClient(), guildId, String(alias.discord_id ?? ''), alias.alias_name)
        }
        setAliases(await listAliases(createClient(), guildId))
        toast.success(
          removed.length === 1 ? `Alias “${removed[0]?.alias_name ?? ''}” restored` : `${removed.length} aliases restored`,
          detail,
        )
      } catch {
        toast.error('Could not restore', 'The alias was removed from the server. Add it again from “Add alias”.')
        void load('refresh')
      } finally {
        setBusy(null)
      }
    },
    [guildId, load, toast],
  )

  const remove = useCallback(
    async (alias: Alias) => {
      const snapshot = aliases
      // Optimistic: the row leaves immediately, the write reconciles or rolls back.
      setAliases((current) => current.filter((item) => item.id !== alias.id))
      setFeedback(null)
      try {
        await deleteAlias(createClient(), guildId, alias)
        toast.success(
          `Alias “${alias.alias_name}” deleted`,
          'Past war history stays under this name.',
          { label: 'Undo', onClick: () => void restore([alias], 'The alias is back in the list.') },
        )
      } catch (caught) {
        setAliases(snapshot)
        toast.error(
          'Could not delete alias',
          caught instanceof Error ? caught.message : 'Nothing was changed.',
        )
      }
    },
    [aliases, restore, toast],
  )

  const columns = useMemo<Column<Alias>[]>(
    () => [
      {
        key: 'alias',
        header: 'Alias',
        sortable: true,
        value: (alias) => alias.alias_name,
        cell: (alias) => (
          <span className="font-medium text-slate-200">{alias.alias_name}</span>
        ),
      },
      {
        key: 'discord',
        header: 'Discord ID',
        sortable: true,
        hideBelow: 'sm',
        value: (alias) => String(alias.discord_id ?? ''),
        cell: (alias) =>
          linked(alias) ? (
            <span className="data-mono text-[12px] text-slate-400">
              {String(alias.discord_id)}
            </span>
          ) : (
            <Badge tone="amber" dot>
              Unclaimed
            </Badge>
          ),
      },
      {
        key: 'actions',
        header: 'Actions',
        align: 'right',
        cell: (alias) => (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={() => openEdit(alias)}
              className="p-1.5 text-slate-500 transition-colors hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Rename ${alias.alias_name}`}
              title="Rename — keeps live war counts and lists"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => void remove(alias)}
              className="p-1.5 text-slate-500 transition-colors hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Delete ${alias.alias_name}`}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        ),
      },
    ],
    [linked, openEdit, remove],
  )

  const table = useDataTable<Alias>({
    rows: filteredRows,
    columns,
    getRowId: (alias) => alias.id,
    searchKeys: (alias) => `${alias.alias_name} ${String(alias.discord_id ?? '')}`,
    initialSortKey: 'alias',
  })

  // A deleted row must not linger in the selection count while its write is in flight.
  useEffect(() => {
    if (table.selectedIds.size === 0) return
    const live = new Set(aliases.map((alias) => alias.id))
    const stale = Array.from(table.selectedIds).some((id) => !live.has(Number(id)))
    if (!stale) return
    table.setSelectedIds(
      new Set(Array.from(table.selectedIds).filter((id) => live.has(Number(id)))),
    )
  }, [aliases, table.selectedIds, table.setSelectedIds])

  const bulkRemove = async () => {
    const ids = new Set(Array.from(table.selectedIds).map(Number))
    const removed = aliases.filter((alias) => ids.has(alias.id))
    if (removed.length === 0) return
    if (needsOwnerApproval(access)) {
      // Non-owner staff: one queued alias_bulk row for the whole selection. The
      // rows stay until the owner accepts, so nothing is removed optimistically.
      setBusy('bulk-remove')
      try {
        await requestApproval({
          guildId,
          kind: 'alias_bulk',
          payload: {
            action: 'remove',
            aliases: removed.map((alias) => ({
              discord_id:
                alias.discord_id === null || alias.discord_id === undefined
                  ? null
                  : String(alias.discord_id),
              alias_name: alias.alias_name,
            })),
          },
          summary: `Remove ${removed.length} alias${removed.length === 1 ? '' : 'es'}: ${removed
            .map((alias) => alias.alias_name)
            .join(', ')}.`,
        })
        table.clearSelection()
        toast.info(
          `${removed.length} alias removal${removed.length === 1 ? '' : 's'} sent to the owner`,
          'The aliases stay until the owner accepts.',
        )
        await load('refresh')
      } catch (caught) {
        toast.error(
          'Could not send the removal request',
          caught instanceof Error ? caught.message : 'Nothing was changed.',
        )
      } finally {
        setBusy(null)
      }
      return
    }
    const snapshot = aliases
    setAliases((current) => current.filter((alias) => !ids.has(alias.id)))
    table.clearSelection()
    try {
      // Sequential: each delete rewrites the same live war rows, so parallel
      // read-modify-write calls could drop each other's edits.
      for (const alias of removed) {
        await deleteAlias(createClient(), guildId, alias)
      }
      toast.success(
        `${removed.length} alias${removed.length === 1 ? '' : 'es'} deleted`,
        'Past war history stays under those names.',
        { label: 'Undo', onClick: () => void restore(removed, 'The aliases are back in the list.') },
      )
    } catch (caught) {
      setAliases(snapshot)
      toast.error(
        'Could not delete every alias',
        caught instanceof Error ? caught.message : 'The list was restored.',
      )
      void load('refresh')
    }
  }

  /** The alias upsert accepts an existing (guild_id, alias_name), so a bulk claim is one call per row. */
  const bulkClaim = async () => {
    const clean = claimId.trim()
    if (!isSnowflake(clean)) {
      setClaimError('Enter a valid Discord ID (17–20 digits).')
      return
    }
    const targets = aliases.filter((alias) => table.selectedIds.has(alias.id))
    if (targets.length === 0) return
    setClaimBusy(true)
    setClaimError(null)
    try {
      for (const alias of targets) {
        await addAlias(createClient(), guildId, clean, alias.alias_name)
      }
      setAliases(await listAliases(createClient(), guildId))
      toast.success(
        `${targets.length} alias${targets.length === 1 ? '' : 'es'} claimed`,
        `Now linked to Discord ID ${clean}.`,
      )
      setClaimOpen(false)
      setClaimId('')
      table.clearSelection()
    } catch (caught) {
      setClaimError(
        caught instanceof Error ? caught.message : 'Could not claim these aliases.',
      )
      void load('refresh')
    } finally {
      setClaimBusy(false)
    }
  }

  const submitDialog = async () => {
    if (!dialog) return
    if (dialog.mode === 'create') {
      const name = formName.trim().toLowerCase()
      if (!name) return setFormError('Enter an alias.')
      if (!isSnowflake(formDiscordId)) {
        return setFormError('Enter a valid Discord ID (17–20 digits).')
      }
      setBusy('create')
      setFormError(null)
      try {
        await addAlias(createClient(), guildId, formDiscordId, name)
        setAliases(await listAliases(createClient(), guildId))
        setDialog(null)
        toast.success(`Alias “${name}” saved`, 'The bot sees the change immediately.')
      } catch (caught) {
        setFormError(
          caught instanceof Error
            ? caught.message
            : 'Could not save alias. Check the Discord ID and that the name is new.',
        )
      } finally {
        setBusy(null)
      }
      return
    }

    const alias = dialog.alias
    const name = formName.trim()
    if (!name) return setFormError('Enter a new alias name.')
    setBusy(`edit-${alias.id}`)
    setFormError(null)
    try {
      await renameAlias(createClient(), guildId, alias, name)
      setAliases(await listAliases(createClient(), guildId))
      setDialog(null)
      toast.success(`Renamed “${alias.alias_name}” to “${name.toLowerCase()}”`, 'Live war counts and lists move with it.')
    } catch (caught) {
      // A duplicate name comes back as a user-facing message from renameAlias.
      setFormError(caught instanceof Error ? caught.message : 'Could not rename the alias.')
    } finally {
      setBusy(null)
    }
  }

  if (loading) {
    return (
      <div>
        <PageHeader title="Aliases" />
        <Spinner label="Loading aliases" />
      </div>
    )
  }

  const editing = dialog?.mode === 'edit'
  const saving = editing
    ? busy === `edit-${dialog?.mode === 'edit' ? dialog.alias.id : ''}`
    : busy === 'create'
  const nothingYet = aliases.length === 0
  const selectedAliases = aliases.filter((alias) => table.selectedIds.has(alias.id))
  const unclaimedSelected = selectedAliases.filter((alias) => !linked(alias)).length

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Aliases"
        description="In-game names used in war lists instead of Discord mentions"
        actions={
          <>
            <EffortBadge text="2 fields · 15 seconds" />
            <Button variant="secondary" size="sm" onClick={() => void load('refresh')}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Refresh
            </Button>
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5" aria-hidden />
              Add alias
            </Button>
          </>
        }
      />

      {feedback ? (
        <Alert tone={feedback.tone} className="mb-4" onDismiss={() => setFeedback(null)}>
          {feedback.text}
        </Alert>
      ) : null}

      <Card>
        <DataToolbar
          query={table.query}
          onQueryChange={table.setQuery}
          placeholder="Search by alias or Discord ID"
          filters={[
            {
              id: 'linking',
              label: 'aliases',
              value: linking,
              onChange: setLinking,
              options: [
                { value: 'linked', label: 'Claimed (has Discord ID)' },
                { value: 'unclaimed', label: 'Unclaimed' },
              ],
            },
          ]}
          resultCount={table.rows.length}
          totalCount={aliases.length}
          actions={
            <Button variant="secondary" size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5" aria-hidden />
              Add
            </Button>
          }
        />

        {table.selectedIds.size > 0 ? (
          <BulkBar count={table.selectedIds.size} onClear={table.clearSelection}>
            {unclaimedSelected > 0 ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setClaimError(null)
                  setClaimId('')
                  setClaimOpen(true)
                }}
              >
                Claim {unclaimedSelected}
              </Button>
            ) : null}
            <Button
              variant="danger"
              size="sm"
              onClick={() => void bulkRemove()}
              loading={busy === 'bulk-remove'}
              disabled={busy !== null && busy !== 'bulk-remove'}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Delete selected
            </Button>
          </BulkBar>
        ) : null}

        <DataTable
          rows={table.rows}
          columns={columns}
          getRowId={(alias) => alias.id}
          selectable
          selectedIds={table.selectedIds}
          onSelectedChange={table.setSelectedIds}
          empty={
            nothingYet ? (
              <EmptyState
                icon={<Users className="h-7 w-7" aria-hidden />}
                title="No aliases yet"
                description="Add the in-game names your staff type in war lists. Two fields, checked before saving."
                action={
                  <Button size="sm" onClick={openCreate}>
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    Add my first alias
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={<Users className="h-7 w-7" aria-hidden />}
                title="No matching aliases"
                description="Try a different name or Discord ID, or clear the filter."
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      table.setQuery('')
                      setLinking('')
                    }}
                  >
                    Clear search and filters
                  </Button>
                }
              />
            )
          }
          ariaLabel="Server aliases"
        />
      </Card>

      <Modal
        open={dialog !== null}
        onClose={closeDialog}
        title={editing ? 'Rename alias' : 'Add alias'}
        description={
          editing
            ? 'Renaming keeps live war counts and lists; the bot picks it up immediately.'
            : 'One Discord user, one in-game name. Stored lower-case.'
        }
        size="sm"
        dismissOnBackdrop={!busy}
        footer={
          <>
            <Button variant="secondary" onClick={closeDialog} disabled={Boolean(busy)}>
              Cancel
            </Button>
            <Button
              onClick={() => void submitDialog()}
              loading={saving}
              disabled={!formName.trim() || (!editing && !formDiscordId.trim())}
            >
              {editing ? 'Save name' : 'Save alias'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {editing ? (
            <p className="text-[12px] leading-5 text-slate-500">
              Discord ID{' '}
              <span className="data-mono text-slate-300">{formDiscordId || '—'}</span>
            </p>
          ) : (
            <Field
              label="Discord user ID"
              htmlFor="alias-discord-id"
              hint="17–20 digits. Right-click the user in Discord → Copy User ID."
            >
              <TextInput
                id="alias-discord-id"
                value={formDiscordId}
                onChange={(event) => {
                  setFormDiscordId(event.target.value)
                  setFormError(null)
                }}
                placeholder="Discord ID"
                inputMode="numeric"
                autoComplete="off"
                className="data-mono"
              />
            </Field>
          )}

          <Field
            label={editing ? 'New alias name' : 'Alias'}
            htmlFor="alias-name"
            hint={editing ? undefined : 'The in-game name your staff will see.'}
          >
            <TextInput
              id="alias-name"
              value={formName}
              onChange={(event) => {
                setFormName(event.target.value)
                setFormError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitDialog()
              }}
              placeholder="Alias"
              autoComplete="off"
            />
          </Field>

          {formError ? (
            <p className="text-[11.5px] text-danger-300" role="alert">
              {formError}
            </p>
          ) : null}

          <EffortBadge
            text={editing ? '1 field · 5 seconds' : '2 fields · 15 seconds'}
          />
        </div>
      </Modal>

      <Modal
        open={claimOpen}
        onClose={() => {
          if (claimBusy) return
          setClaimOpen(false)
          setClaimError(null)
        }}
        title={`Claim ${unclaimedSelected || selectedAliases.length} alias${
          (unclaimedSelected || selectedAliases.length) === 1 ? '' : 'es'
        }`}
        description="Link the selected aliases to one Discord user. Names stay the same; the bot starts resolving them to that player."
        size="sm"
        dismissOnBackdrop={!claimBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setClaimOpen(false)}
              disabled={claimBusy}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void bulkClaim()}
              loading={claimBusy}
              disabled={!claimId.trim()}
            >
              Claim aliases
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label="Discord user ID"
            htmlFor="claim-discord-id"
            hint="17–20 digits. All selected names point at this user."
          >
            <TextInput
              id="claim-discord-id"
              value={claimId}
              onChange={(event) => {
                setClaimId(event.target.value)
                setClaimError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void bulkClaim()
              }}
              placeholder="Discord ID"
              inputMode="numeric"
              autoComplete="off"
              className="data-mono"
            />
          </Field>
          {claimError ? (
            <p className="text-[11.5px] text-danger-300" role="alert">
              {claimError}
            </p>
          ) : null}
        </div>
      </Modal>
    </div>
  )
}
