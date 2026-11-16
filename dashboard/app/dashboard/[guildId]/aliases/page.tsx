'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Pencil, Plus, RefreshCw, Search, Trash2, Users, X } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Field,
  PageHeader,
  Spinner,
  TextInput,
} from '@/components/ui'
import { StaffOnlyPanel } from '@/components/staff-only'
import { addAlias, deleteAlias, listAliases, renameAlias } from '@/lib/data'
import { createClient } from '@/lib/supabase/client'
import { isSnowflake } from '@/lib/format'
import { useToast } from '@/lib/toast'
import type { Alias } from '@/lib/types'

export default function AliasesPage() {
  const { isStaff } = useGuild()
  if (!isStaff) return <StaffOnlyPanel area="Alias management" />
  return <AliasesContent />
}

function AliasesContent() {
  const { guildId } = useGuild()
  const toast = useToast()
  const [aliases, setAliases] = useState<Alias[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ tone: 'red'; text: string } | null>(null)

  const [query, setQuery] = useState('')
  const [aliasName, setAliasName] = useState('')
  const [discordId, setDiscordId] = useState('')

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'initial') setLoading(true)
    try { setAliases(await listAliases(createClient(), guildId)) }
    catch (caught) { setFeedback({ tone: 'red', text: 'Could not load aliases.' }) }
    finally { setLoading(false) }
  }, [guildId])

  useEffect(() => { void load() }, [load])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return aliases
    return aliases.filter((alias) => alias.alias_name.toLowerCase().includes(needle) || String(alias.discord_id).includes(needle))
  }, [aliases, query])

  const submit = async () => {
    const name = aliasName.trim().toLowerCase()
    if (!name) return setFeedback({ tone: 'red', text: 'Enter an alias.' })
    if (!isSnowflake(discordId)) return setFeedback({ tone: 'red', text: 'Enter a valid Discord ID (17–20 digits).' })

    setBusy('add'); setFeedback(null)
    try {
      await addAlias(createClient(), guildId, discordId, name)
      setAliases(await listAliases(createClient(), guildId))
      setAliasName(''); setDiscordId('')
      toast.success(`Alias “${name}” saved`)
    } catch (caught) { setFeedback({ tone: 'red', text: 'Could not save alias.' }) }
    finally { setBusy(null) }
  }

  const remove = async (alias: Alias) => {
    if (!window.confirm(`Delete “${alias.alias_name}”? Past war history stays under this name.`)) return
    setBusy(`delete-${alias.id}`); setFeedback(null)
    try {
      await deleteAlias(createClient(), alias.id)
      setAliases((current) => current.filter((item) => item.id !== alias.id))
      toast.success(`Alias “${alias.alias_name}” deleted`)
    } catch (caught) { setFeedback({ tone: 'red', text: 'Could not delete alias.' }) }
    finally { setBusy(null) }
  }

  const startRename = (alias: Alias) => {
    setFeedback(null)
    setEditingId(alias.id)
    setEditName(alias.alias_name)
  }

  const cancelRename = () => {
    setEditingId(null)
    setEditName('')
  }

  const saveRename = async (alias: Alias) => {
    const name = editName.trim()
    if (!name) return setFeedback({ tone: 'red', text: 'Enter a new alias name.' })

    setBusy(`rename-${alias.id}`); setFeedback(null)
    try {
      await renameAlias(createClient(), guildId, alias, name)
      setAliases(await listAliases(createClient(), guildId))
      cancelRename()
      toast.success(`Renamed “${alias.alias_name}” to “${name.toLowerCase()}”`)
    } catch (caught) {
      // A duplicate name comes back as a user-facing message from renameAlias.
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not rename the alias.',
      })
    } finally {
      setBusy(null)
    }
  }

  if (loading) return <div><PageHeader title="Aliases" /><Spinner label="Loading aliases" /></div>

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Aliases"
        description="In-game names used in war lists instead of Discord mentions"
        actions={<Button variant="secondary" size="sm" onClick={() => load('refresh')}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>}
      />

      {feedback && <Alert tone={feedback.tone} className="mb-4" onDismiss={() => setFeedback(null)}>{feedback.text}</Alert>}

      <Card className="mb-4">
        <CardHeader title="Add alias" />
        <CardBody>
          <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <Field label="Discord user ID" htmlFor="alias-discord-id">
              <TextInput id="alias-discord-id" value={discordId} onChange={(event) => setDiscordId(event.target.value)} placeholder="Discord ID" inputMode="numeric" className="data-mono" />
            </Field>
            <Field label="Alias" htmlFor="alias-name">
              <TextInput id="alias-name" value={aliasName} onChange={(event) => setAliasName(event.target.value)} placeholder="Alias" />
            </Field>
            <Button onClick={submit} loading={busy === 'add'} disabled={!aliasName.trim() || !discordId.trim()} className="justify-self-start">
              <Plus className="h-4 w-4" /> Save
            </Button>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Server aliases"
          description={`${aliases.length} ${aliases.length === 1 ? 'alias' : 'aliases'}`}
        />
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label="Search aliases by name or Discord ID" className="pl-9" />
            </div>
            <span className="text-[11.5px] text-slate-500">{query.trim() ? `${filtered.length} of ${aliases.length}` : null}</span>
          </div>

          {filtered.length === 0 ? (
            <EmptyState icon={<Users className="h-7 w-7" />} title={query.trim() ? 'No matching aliases' : 'No aliases yet'}
              description={query.trim() ? 'Try a different name or Discord ID.' : 'Add the first alias above.'} />
          ) : (
            <div className="max-h-[560px] overflow-auto">
              <table className="w-full text-left">
                <thead className="sticky top-0 z-10 bg-ink-800">
                  <tr className="border-b border-white/[0.07] text-[11.5px] text-slate-500">
                    <th className="py-2 pr-3 text-left font-normal">Alias</th>
                    <th className="w-[210px] px-3 py-2 text-left font-normal">Discord ID</th>
                    <th className="w-[84px] py-2 pl-3 text-right font-normal">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((alias) => {
                    const editing = editingId === alias.id
                    return (
                      <tr key={alias.id} className="border-b border-white/[0.07] transition-colors last:border-0 hover:bg-white/[0.02]">
                        <td className="py-2.5 pr-3">
                          {editing ? (
                            <div className="flex items-center gap-2">
                              <TextInput
                                value={editName}
                                onChange={(event) => setEditName(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') void saveRename(alias)
                                  if (event.key === 'Escape') cancelRename()
                                }}
                                aria-label={`New alias name for ${alias.alias_name}`}
                                className="max-w-[220px]"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => void saveRename(alias)}
                                disabled={busy === `rename-${alias.id}`}
                                className="p-1.5 text-sage-300 transition-colors hover:text-sage-200"
                                aria-label="Save alias name"
                              >
                                <Check className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={cancelRename}
                                className="p-1.5 text-slate-500 transition-colors hover:text-slate-200"
                                aria-label="Cancel rename"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-[13px] font-medium text-slate-200">{alias.alias_name}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5"><span className="data-mono text-[12px] text-slate-400">{String(alias.discord_id)}</span></td>
                        <td className="py-2.5 pl-3 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => (editing ? cancelRename() : startRename(alias))}
                              className="p-1.5 text-slate-500 transition-colors hover:text-slate-100"
                              aria-label={`Rename ${alias.alias_name}`}
                              title="Rename — keeps live war counts and lists"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button type="button" onClick={() => remove(alias)} disabled={busy === `delete-${alias.id}`} className="p-1.5 text-slate-500 transition-colors hover:text-danger-300" aria-label={`Delete ${alias.alias_name}`}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
