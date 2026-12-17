'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { CalendarOff, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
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
} from '@/components/ui'
import { ConfirmDialog, Modal } from '@/components/overlays'
import { FeatureOnlyPanel } from '@/components/staff-only'
import {
  absenceStatus,
  absenceTeamName,
  addAbsenceEntry,
  dateRangeToUtc,
  effectiveTimezone,
  listAbsences,
  normaliseAbsenceEntries,
  removeAbsenceEntry,
  sameAbsencePlayer,
  todayInZone,
  type AbsenceRow,
  type AbsenceSource,
  type AbsenceStatus,
} from '@/lib/absences'
import { getWar, listAliases, listWarRows, updateWar } from '@/lib/data'
import { useNow } from '@/lib/hooks'
import { createClient } from '@/lib/supabase/client'
import { useToast } from '@/lib/toast'
import type { Alias, War, WarEntry } from '@/lib/types'

const PAGE_DESCRIPTION =
  'Leave posted in the absence channel, plus anything staff add here. A running absence excuses the player from the missing list and reminders.'

const STATUS_TONE: Record<AbsenceStatus, 'blue' | 'amber' | 'slate'> = {
  active: 'blue',
  upcoming: 'amber',
  manual: 'slate',
  ended: 'slate',
}

const STATUS_LABEL: Record<AbsenceStatus, string> = {
  active: 'Active',
  upcoming: 'Upcoming',
  manual: 'Manual',
  ended: 'Ended',
}

const SOURCE_LABEL: Record<AbsenceSource, string> = {
  discord: 'From Discord',
  dashboard: 'Added here',
  manual: 'Manual',
}

export default function AbsencesPage() {
  const { canUseFeature, captainTeamIds } = useGuild()
  // Staff need the war feature; team captains keep their own team's absences.
  if (!canUseFeature('war') && captainTeamIds.length === 0) {
    return <FeatureOnlyPanel features={['war']} />
  }
  return <AbsencesContent />
}

function AbsencesContent() {
  const { guildId, guild, teams, canManageChannel } = useGuild()
  const toast = useToast()
  const now = useNow(60_000)
  const tz = effectiveTimezone(guild.timezone)

  const [wars, setWars] = useState<War[]>([])
  const [aliases, setAliases] = useState<Alias[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [addOpen, setAddOpen] = useState(false)
  const [addBusy, setAddBusy] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [teamChannel, setTeamChannel] = useState('')
  const [playerId, setPlayerId] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  const [removing, setRemoving] = useState<AbsenceRow | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') setLoading(true)
      else setRefreshing(true)
      try {
        const client = createClient()
        const [warRows, aliasRows] = await Promise.all([
          listWarRows(client, guildId),
          listAliases(client, guildId),
        ])
        setWars(warRows)
        setAliases(aliasRows)
        setLoadError(null)
      } catch (caught) {
        setLoadError(caught instanceof Error ? caught.message : 'Could not load absences.')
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

  const rows = useMemo(() => listAbsences({ wars, teams, now, tz }), [wars, teams, now, tz])
  // Staff see every team; a captain sees only the channels they can manage.
  const visibleRows = useMemo(
    () => rows.filter((row) => canManageChannel(row.channelId)),
    [rows, canManageChannel],
  )
  const activeCount = visibleRows.filter((row) => row.status === 'active').length
  const upcomingCount = visibleRows.filter((row) => row.status === 'upcoming').length

  // Captains can only add to their own team's war channel; staff can add anywhere.
  const manageableWars = useMemo(
    () =>
      wars
        .map((war) => ({
          war,
          channelId:
            war.channel_id === null || war.channel_id === undefined ? '' : String(war.channel_id),
          label: absenceTeamName(war.channel_id, teams),
        }))
        .filter(({ channelId }) => channelId !== '' && canManageChannel(channelId))
        .sort((a, b) => {
          if (a.label !== b.label) return a.label < b.label ? -1 : 1
          if (a.channelId !== b.channelId) return a.channelId < b.channelId ? -1 : 1
          return 0
        }),
    [wars, teams, canManageChannel],
  )
  const canManageAny = manageableWars.length > 0

  const playerAliases = useMemo(
    () =>
      [...aliases].sort((a, b) => {
        const left = a.alias_name.toLowerCase()
        const right = b.alias_name.toLowerCase()
        return left < right ? -1 : left > right ? 1 : 0
      }),
    [aliases],
  )

  const preview = useMemo<{ days: number | null; error: string | null }>(() => {
    if (!fromDate || !toDate) return { days: null, error: null }
    const range = dateRangeToUtc(fromDate, toDate, tz)
    if (!range) return { days: null, error: 'The end date must be on or after the start date.' }
    if (Date.parse(range.end) < now.getTime()) {
      return { days: null, error: 'That period has already ended. Choose dates from today onward.' }
    }
    return { days: range.days, error: null }
  }, [fromDate, toDate, tz, now])

  const canSubmitAdd =
    !addBusy &&
    teamChannel !== '' &&
    playerId !== '' &&
    fromDate !== '' &&
    toDate !== '' &&
    preview.days !== null &&
    preview.error === null

  const openAdd = () => {
    const today = todayInZone(tz)
    setTeamChannel(manageableWars[0]?.channelId ?? '')
    setPlayerId('')
    setFromDate(today)
    setToDate(today)
    setAddError(null)
    setAddOpen(true)
  }

  const closeAdd = () => {
    if (addBusy) return
    setAddOpen(false)
    setAddError(null)
  }

  const submitAdd = async () => {
    if (addBusy) return
    const war = manageableWars.find((item) => item.channelId === teamChannel)?.war
    if (!war) {
      setAddError('Choose a team.')
      return
    }
    const alias = playerAliases.find((item) => String(item.id) === playerId)
    if (!alias) {
      setAddError('Choose a player.')
      return
    }
    if (!fromDate || !toDate) {
      setAddError('Choose both a start and an end date.')
      return
    }
    const range = dateRangeToUtc(fromDate, toDate, tz)
    if (!range) {
      setAddError('The end date must be on or after the start date.')
      return
    }
    if (Date.parse(range.end) < now.getTime()) {
      setAddError('That period has already ended. Choose dates from today onward.')
      return
    }

    const entry: WarEntry = {
      name: alias.alias_name,
      id: alias.discord_id,
      start: range.start,
      end: range.end,
      raw: 'Added in dashboard',
    }
    // Only a window that is running right now takes the player off the missing list.
    const activeNow = absenceStatus(entry, now) === 'active'
    setAddBusy(true)
    setAddError(null)
    try {
      const client = createClient()
      // Re-read the row right before patching so a Discord post that arrived
      // since the page loaded is not dropped by this write.
      const fresh = await getWar(client, String(war.channel_id))
      if (!fresh) throw new Error('That team\'s war row is no longer available. Refresh and try again.')
      const absent_list = addAbsenceEntry(normaliseAbsenceEntries(fresh.absent_list), entry)
      const patch: Partial<Omit<War, 'channel_id'>> = { absent_list }
      if (activeNow) {
        patch.missing_list = (fresh.missing_list ?? []).filter(
          (item) => !sameAbsencePlayer(item, entry),
        )
      }
      await updateWar(client, String(war.channel_id), patch)
      await load('refresh')
      setAddOpen(false)
      toast.success(
        `${alias.alias_name} marked absent`,
        activeNow
          ? 'They are excused from the missing list until the period ends.'
          : 'The absence starts on the chosen date.',
      )
    } catch (caught) {
      setAddError(caught instanceof Error ? caught.message : 'Could not save the absence.')
    } finally {
      setAddBusy(false)
    }
  }

  const closeRemove = () => {
    if (removeBusy) return
    setRemoving(null)
  }

  const confirmRemove = async () => {
    if (!removing || removeBusy) return
    const target = removing
    const war = wars.find((item) => String(item.channel_id) === target.channelId)
    if (!war) {
      toast.error(
        'Could not remove the absence',
        'That team\'s war row is no longer loaded. Refresh and try again.',
      )
      setRemoving(null)
      return
    }
    setRemoveBusy(true)
    try {
      const client = createClient()
      // Re-read the row so a concurrent Discord post is not dropped, and touch
      // absent_list only: the bot re-adds to missing_list on its next sync.
      const fresh = await getWar(client, target.channelId)
      if (!fresh) throw new Error('That team\'s war row is no longer available. Refresh and try again.')
      const absent_list = removeAbsenceEntry(
        normaliseAbsenceEntries(fresh.absent_list),
        target.entry,
      )
      await updateWar(client, target.channelId, { absent_list })
      await load('refresh')
      toast.success(`Absence removed for ${target.name}`)
      setRemoving(null)
    } catch (caught) {
      toast.error(
        'Could not remove the absence',
        caught instanceof Error ? caught.message : 'Nothing was changed.',
      )
      setRemoving(null)
    } finally {
      setRemoveBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="max-w-4xl">
        <PageHeader title="Absences" description={PAGE_DESCRIPTION} />
        <Card>
          <CardBody>
            <Skeleton lines={4} />
          </CardBody>
        </Card>
      </div>
    )
  }

  const absenceChannelMissing =
    guild.absence_channel_id === null ||
    guild.absence_channel_id === undefined ||
    String(guild.absence_channel_id).trim() === ''

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Absences"
        description={PAGE_DESCRIPTION}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void load('refresh')}
            loading={refreshing}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            Refresh
          </Button>
        }
      />

      {absenceChannelMissing ? (
        <Alert tone="amber" className="mb-4" title="No absence channel is linked yet">
          Players can't post leave in Discord until an absence channel is set. Staff can still add
          absences here.{' '}
          <Link
            href={`/dashboard/${guildId}/setup`}
            className="underline underline-offset-2 hover:text-slate-100"
          >
            Open Server setup
          </Link>
        </Alert>
      ) : null}

      {loadError ? (
        <Alert tone="red" className="mb-4" title="Could not load absences">
          <p>{loadError}</p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => void load('initial')}
          >
            Try again
          </Button>
        </Alert>
      ) : null}

      {loadError && wars.length === 0 ? null : (
        <Card>
          <CardHeader
            title="Current and upcoming"
            description={`${activeCount} active · ${upcomingCount} upcoming`}
            action={
              canManageAny ? (
                <Button size="sm" onClick={openAdd}>
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  Add absence
                </Button>
              ) : null
            }
          />
          {visibleRows.length === 0 ? (
            <CardBody>
              <EmptyState
                icon={<CalendarOff className="h-7 w-7" aria-hidden />}
                title="No absences"
                description="Nobody is marked absent right now. Post in the absence channel, or add one here for a player."
              />
            </CardBody>
          ) : (
            <CardBody className="py-0">
              <ul className="divide-y divide-white/[0.07]" aria-label="Current and upcoming absences">
                {visibleRows.map((row, index) => {
                  const canRemove = canManageChannel(row.channelId)
                  return (
                    <li
                      key={`${row.channelId}:${row.discordId ?? row.name}:${index}`}
                      className="flex items-start justify-between gap-3 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="min-w-0 break-words text-[13px] font-medium leading-5 text-slate-200">
                            {row.name}
                          </span>
                          <Badge tone={STATUS_TONE[row.status]} dot>
                            {STATUS_LABEL[row.status]}
                          </Badge>
                        </div>
                        <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] leading-5 text-slate-400">
                          <span className="min-w-0 break-words">{row.teamName}</span>
                          {row.period ? (
                            <>
                              <span aria-hidden className="text-slate-600">
                                ·
                              </span>
                              <span>{row.period}</span>
                            </>
                          ) : null}
                          {row.days !== null ? (
                            <>
                              <span aria-hidden className="text-slate-600">
                                ·
                              </span>
                              <span>
                                {row.days} day{row.days === 1 ? '' : 's'}
                              </span>
                            </>
                          ) : null}
                          <span aria-hidden className="text-slate-600">
                            ·
                          </span>
                          <span>{SOURCE_LABEL[row.source]}</span>
                        </p>
                      </div>
                      {canRemove ? (
                        <button
                          type="button"
                          onClick={() => setRemoving(row)}
                          className="shrink-0 p-1.5 text-slate-500 transition-colors hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                          aria-label={`Remove absence for ${row.name}`}
                          title={`Remove ${row.name}'s absence`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </CardBody>
          )}
        </Card>
      )}

      <Modal
        open={addOpen}
        onClose={closeAdd}
        title="Add absence"
        description="Excuse a player from the missing list for a date range."
        size="sm"
        dismissOnBackdrop={!addBusy}
        footer={
          <>
            <Button variant="secondary" onClick={closeAdd} disabled={addBusy}>
              Cancel
            </Button>
            <Button onClick={() => void submitAdd()} loading={addBusy} disabled={!canSubmitAdd}>
              Add absence
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Team" htmlFor="absence-team">
            <Select
              id="absence-team"
              value={teamChannel}
              onChange={(event) => {
                setTeamChannel(event.target.value)
                setAddError(null)
              }}
            >
              {manageableWars.length === 0 ? (
                <option value="">No teams you can manage</option>
              ) : null}
              {manageableWars.map(({ channelId, label }) => (
                <option key={channelId} value={channelId}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>

          <Field
            label="Player"
            htmlFor="absence-player"
            hint={
              playerAliases.length === 0
                ? 'No aliases yet. Add the player under Aliases first.'
                : undefined
            }
          >
            <Select
              id="absence-player"
              value={playerId}
              onChange={(event) => {
                setPlayerId(event.target.value)
                setAddError(null)
              }}
              disabled={playerAliases.length === 0}
            >
              <option value="">Choose a player</option>
              {playerAliases.map((alias) => (
                <option key={alias.id} value={String(alias.id)}>
                  {alias.alias_name}
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From" htmlFor="absence-from">
              <TextInput
                id="absence-from"
                type="date"
                value={fromDate}
                onChange={(event) => {
                  setFromDate(event.target.value)
                  setAddError(null)
                }}
              />
            </Field>
            <Field label="To" htmlFor="absence-to">
              <TextInput
                id="absence-to"
                type="date"
                value={toDate}
                onChange={(event) => {
                  setToDate(event.target.value)
                  setAddError(null)
                }}
              />
            </Field>
          </div>

          <p className="text-[11.5px] leading-4 text-slate-500">Dates are read in {tz}.</p>

          {preview.error ? (
            <p role="alert" className="text-[11.5px] text-danger-300">
              {preview.error}
            </p>
          ) : preview.days !== null ? (
            <p className="text-[12px] leading-5 text-slate-400">
              {preview.days} day{preview.days === 1 ? '' : 's'}
            </p>
          ) : null}

          {addError ? (
            <p role="alert" className="text-[11.5px] text-danger-300">
              {addError}
            </p>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={removing !== null}
        onClose={closeRemove}
        onConfirm={() => void confirmRemove()}
        title={`Remove absence for ${removing?.name ?? 'player'}?`}
        description={
          removing
            ? `This removes ${removing.name}'s entry from ${removing.teamName}. If this came from a Discord post, edit or delete that post too so it isn't restored by a later backfill.`
            : ''
        }
        confirmLabel="Remove absence"
        loading={removeBusy}
      />
    </div>
  )
}
