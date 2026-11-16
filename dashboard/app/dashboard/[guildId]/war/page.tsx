'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChevronDown, RefreshCw, Trash2 } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { WarAliasPingButton, WarRowActionsCell, WarRowDrawer } from '@/components/war-row-actions'
import {
  Alert, Badge, Button, Card, CardBody, CardHeader, EmptyState,
  Field, PageHeader, Spinner, TextInput, type Tone,
} from '@/components/ui'
import {
  addWarning, deleteWarning, getWar, getWarSettings, listAliases, listTeamPlayers,
  listWarnings, listWarLogs, saveWarSettings, saveWarTeamRole, sendWarPing, updateWar,
} from '@/lib/data'
import {
  addToMissingBlockReason, computeAttendance, type AttendanceRow, type AttendanceStatus,
} from '@/lib/attendance'
import { computeRatings, type RatingRow } from '@/lib/rating'
import { createClient } from '@/lib/supabase/client'
import { useToast } from '@/lib/toast'
import { DEFAULT_ATTACKS_REQUIRED, MAX_ATTACKS_REQUIRED } from '@/lib/constants'
import {
  formatDateTime, formatDuration, getWarWindow, isSnowflake, playerLabel, warPhaseLabel,
} from '@/lib/format'
import { useNow } from '@/lib/hooks'
import type { War, WarLog, WarSettings, Warning, Alias } from '@/lib/types'

type Feedback = { tone: 'green' | 'red'; text: string } | null

function gradeTone(grade: string): Tone {
  switch (grade) {
    case 'A+':
    case 'A':
      return 'green'
    case 'B':
      return 'blue'
    case 'C':
      return 'amber'
    default:
      return 'red'
  }
}

function sourceLabel(source: string): string {
  switch (source) {
    case 'self':
      return 'Self report'
    case 'staff':
      return 'Staff'
    case 'undo':
      return 'Undo'
    default:
      return source
  }
}

const ATTENDANCE_STATUS: Record<AttendanceStatus, { label: string; tone: Tone }> = {
  done: { label: 'Done', tone: 'green' },
  partial: { label: 'Partial', tone: 'amber' },
  none: { label: 'Not reported', tone: 'red' },
  excused: { label: 'Excused', tone: 'blue' },
}

/** War list entries are `{ name, id }` objects now, but old rows may still hold plain strings. */
function entryName(entry: unknown): string {
  if (typeof entry === 'string') return entry
  if (entry && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string') {
    return (entry as { name: string }).name
  }
  return ''
}

function entryId(entry: unknown): string | null {
  if (!entry || typeof entry !== 'object') return null
  const id = (entry as { id?: unknown }).id
  return id === null || id === undefined || String(id).trim() === '' ? null : String(id).trim()
}

/** Name or Discord-id match against a war list, tolerant of legacy plain-string entries. */
function listMatchesPlayer(
  entries: unknown,
  names: Set<string>,
  discordId: string,
): boolean {
  if (!Array.isArray(entries)) return false
  return entries.some((entry) => {
    const name = entryName(entry).trim().toLowerCase()
    return (name !== '' && names.has(name)) || entryId(entry) === discordId
  })
}

function LiveTimer({ endTime }: { endTime: Date | null }) {
  const [timeLeft, setTimeLeft] = useState<number>(0)
  useEffect(() => {
    if (!endTime) return
    const updateTimer = () => setTimeLeft(Math.max(0, endTime.getTime() - Date.now()))
    updateTimer()
    const interval = setInterval(updateTimer, 1000)
    return () => clearInterval(interval)
  }, [endTime])

  if (!endTime) return null
  const isUrgent = timeLeft < 3600_000 && timeLeft > 0
  const isCritical = timeLeft < 600_000 && timeLeft > 0
  const totalSec = Math.floor(timeLeft / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60

  return (
    <p
      className={`board-clock board-clock--page ${
        isCritical ? 'text-danger-300' : isUrgent ? 'text-warn-300' : 'text-slate-50'
      }`}
    >
      {String(h).padStart(2, '0')}:{String(m).padStart(2, '0')}:{String(s).padStart(2, '0')}
      <small>left</small>
    </p>
  )
}

export default function WarPage() {
  const { guildId, isStaff, teams, canManageChannel } = useGuild()
  const router = useRouter()
  const searchParams = useSearchParams()
  const toast = useToast()

  const channelId = searchParams.get('channel')
  // Staff edit everywhere; a captain only edits the channels of the team they captain.
  const canManage = canManageChannel(channelId)

  const [availableChannels, setAvailableChannels] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [war, setWar] = useState<War | null>(null)
  const [warLogs, setWarLogs] = useState<WarLog[]>([])
  const [ratings, setRatings] = useState<RatingRow[]>([])
  const now = useNow(15000)

  const [settings, setSettings] = useState<WarSettings>({ guild_id: guildId, attacks_required: DEFAULT_ATTACKS_REQUIRED, exempt_absent: true })
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [aliases, setAliases] = useState<Alias[]>([])
  const [rosterIds, setRosterIds] = useState<string[]>([])
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)

  const [aliasesLoaded, setAliasesLoaded] = useState(false)
  const [missingAlias, setMissingAlias] = useState('')
  // The one open row drawer (by player key, never rendered) and its in-progress warning.
  const [drawer, setDrawer] = useState<{ key: string; warn: boolean } | null>(null)
  const [drawerReason, setDrawerReason] = useState('')
  // The one row whose warning ping is in flight (by player key, never rendered).
  const [pinging, setPinging] = useState<string | null>(null)
  const nudged = useRef(false)
  const [teamRole, setTeamRole] = useState('')
  const [warningId, setWarningId] = useState('')
  const [warningReason, setWarningReason] = useState('')

  // Load available channels
  useEffect(() => {
    const fetchChannels = async () => {
      const supabase = createClient()
      // Every war row, not just live ones: a finished war's channel must stay reachable so its
      // final board and missing list remain visible until the next war starts.
      const { data } = await supabase.from('wars').select('channel_id').eq('guild_id', guildId)
      if (data) {
        const uniqueIds = Array.from(new Set(data.map(d => String(d.channel_id))))
        setAvailableChannels(uniqueIds)
        if (!channelId && uniqueIds.length > 0) router.replace(`?channel=${uniqueIds[0]}`)
      }
      setLoading(false)
    }
    fetchChannels()
  }, [guildId, channelId, router])

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') setLoading(true)
      const supabase = createClient()
      try {
        // Fetch Global Settings, Warnings, and Aliases
        const [nextSettings, nextWarnings, nextAliases] = await Promise.all([
          getWarSettings(supabase, guildId),
          listWarnings(supabase, guildId),
          listAliases(supabase, guildId),
        ])
        setSettings(nextSettings)
        setWarnings(nextWarnings)
        setAliases(nextAliases)
        setAliasesLoaded(true)

        // Fetch Channel-specific War Data
        if (channelId) {
          const nextWar = await getWar(supabase, channelId)
          setWar(nextWar)
          if (nextWar) {
            setCounts(Object.fromEntries(Object.entries(nextWar.attack_counts ?? {}).map(([name, value]) => [name.toLowerCase(), String(value)])))
            setTeamRole(nextWar.team_role_id ? String(nextWar.team_role_id) : '')
          }

          const team = teams.find((item) => String(item.war_channel_id) === channelId) ?? null

          const [nextWarLogs, nextRoster] = await Promise.all([
            listWarLogs(supabase, channelId, nextWar?.war_start ?? null, 25).catch(() => []),
            team ? listTeamPlayers(supabase, [team.id]).catch(() => []) : Promise.resolve([]),
          ])
          setWarLogs(nextWarLogs)
          setRosterIds(nextRoster.map((player) => String(player.discord_id)))
          setRatings(
            computeRatings({
              war: nextWar,
              warSettings: nextSettings,
              aliases: nextAliases,
            }),
          )
        } else {
          setWarLogs([])
          setRatings([])
          setRosterIds([])
        }
      } catch (caught) {
        setFeedback({ tone: 'red', text: 'Could not load war data.' })
      } finally {
        setLoading(false)
      }
    },
    [guildId, channelId, teams],
  )

  useEffect(() => { void load() }, [load])

  const warWindow = getWarWindow(war)
  const missing = war?.missing_list ?? []
  const excused = war?.absent_list ?? []
  const required = settings.attacks_required
  const attendance = useMemo(
    () =>
      computeAttendance({
        war,
        required,
        aliases,
        rosterIds,
        exemptAbsent: settings.exempt_absent,
      }),
    [war, required, aliases, rosterIds, settings.exempt_absent],
  )
  const hasRoster = rosterIds.length > 0
  const rankedRatings = useMemo(() => ratings.filter((row) => !row.excused), [ratings])
  const excusedRatings = useMemo(() => ratings.filter((row) => row.excused), [ratings])
  const ratingTeam = useMemo(
    () => teams.find((item) => String(item.war_channel_id) === channelId) ?? null,
    [channelId, teams],
  )

  // Staff-only nudge, once per visit: without aliases every player would show as "No alias".
  useEffect(() => {
    if (!aliasesLoaded || !isStaff || aliases.length > 0 || nudged.current) return
    nudged.current = true
    toast.warn(
      'No aliases yet — players show by alias, not Discord ID.',
      '!alias add @user <name> or the Aliases page',
    )
  }, [aliasesLoaded, isStaff, aliases.length, toast])

  // Aliases whose player has no row in the attendance table (guests, loans, roster changes).
  const aliasesWithoutRow = useMemo(() => {
    const rowIds = new Set(
      attendance.rows.filter((row) => row.discordId !== null).map((row) => String(row.discordId)),
    )
    const rowNames = new Set(attendance.rows.map((row) => row.alias.trim().toLowerCase()))
    return aliases.filter(
      (alias) =>
        !rowIds.has(String(alias.discord_id)) && !rowNames.has(alias.alias_name.trim().toLowerCase()),
    )
  }, [aliases, attendance.rows])

  const saveSettings = async () => {
    setBusy('settings')
    try {
      await saveWarSettings(createClient(), guildId, { attacks_required: settings.attacks_required, exempt_absent: settings.exempt_absent })
      toast.success(
        'War settings saved.',
        `Every team in this server now needs ${settings.attacks_required} attacks per player to count as complete.`,
      )
    } catch (caught) { setFeedback({ tone: 'red', text: 'Could not save.' }) } finally { setBusy(null) }
  }

  const saveTeamRole = async () => {
    if (!channelId || !war) return
    const roleId = teamRole.trim()
    if (roleId && !isSnowflake(roleId)) {
      return setFeedback({ tone: 'red', text: 'Enter a valid Discord role ID (17–20 digits), or leave it empty.' })
    }
    setBusy('team-role')
    try {
      // Keep `teams.team_role_id` (the Setup source of truth) in sync with the war row the bot
      // reads, so both editors agree.
      await saveWarTeamRole(createClient(), channelId, ratingTeam?.id ?? null, roleId || null)
      setWar(await getWar(createClient(), channelId))
      if (roleId) {
        toast.success(
          'Team role saved.',
          ratingTeam
            ? 'Announcements in this channel ping it, and the team setup shows the same role.'
            : 'Announcements in this channel ping it instead of @here.',
        )
      } else {
        toast.success('Team role cleared.', 'Announcements in this channel fall back to @here.')
      }
    } catch (caught) {
      setFeedback({ tone: 'red', text: 'Could not save the team role.' })
    } finally {
      setBusy(null)
    }
  }

  const addMissing = async (target: { alias: string; discordId: string | number | null }) => {
    if (!war || !channelId) return
    const alias =
      (target.discordId !== null
        ? aliases.find((entry) => String(entry.discord_id) === String(target.discordId))
        : undefined) ?? aliases.find((entry) => entry.alias_name.toLowerCase() === target.alias.toLowerCase())
    if (!alias) return
    // Look at every alias of that player so a second alias row cannot slip a reported player in.
    const playerAliases = aliases.filter((entry) => String(entry.discord_id) === String(alias.discord_id))
    const playerNames = new Set(playerAliases.map((entry) => entry.alias_name.toLowerCase()))
    playerNames.add(target.alias.toLowerCase())
    const playerId = String(alias.discord_id)
    let attacks = 0
    for (const [name, value] of Object.entries(war.attack_counts ?? {})) {
      if (!playerNames.has(name.trim().toLowerCase())) continue
      const count = Number(value)
      if (Number.isFinite(count) && count > 0) attacks += count
    }
    // Never add a player the bot would not consider short: excused players and players who
    // already reported enough attacks are refused before any write.
    if (settings.exempt_absent && listMatchesPlayer(excused, playerNames, playerId)) {
      return setFeedback({ tone: 'red', text: `${alias.alias_name} is excused for this war — not added to missing.` })
    }
    if (required > 0 && attacks >= required) {
      return setFeedback({ tone: 'red', text: `${alias.alias_name} already reported ${attacks}/${required} — not added to missing.` })
    }
    if (listMatchesPlayer(missing, playerNames, playerId)) {
      return setFeedback({ tone: 'red', text: `${alias.alias_name} is already on the missing list.` })
    }
    setBusy('missing')
    try {
      const nextMissing = [...missing, { name: alias.alias_name.toLowerCase(), id: alias.discord_id }]
      await updateWar(createClient(), channelId, { missing_list: nextMissing })
      setMissingAlias('')
      setDrawer(null)
      await load('refresh')
      toast.success(
        `${alias.alias_name} added to the missing list.`,
        'The bot’s war check now counts them as short.',
      )
    } catch (caught) {
      setFeedback({ tone: 'red', text: 'Could not update the missing list.' })
    } finally {
      setBusy(null)
    }
  }

  const removeMissing = async (row: AttendanceRow) => {
    if (!channelId) return
    const playerAliases = aliases.filter(
      (entry) => row.discordId !== null && String(entry.discord_id) === String(row.discordId),
    )
    const playerNames = new Set(playerAliases.map((entry) => entry.alias_name.toLowerCase()))
    playerNames.add(row.alias.toLowerCase())
    const playerId = row.discordId !== null ? String(row.discordId) : null
    // A player can sit on the list under another alias of theirs, so match names and id.
    const matchesRow = (entry: unknown): boolean => {
      const name = entryName(entry).trim().toLowerCase()
      if (name !== '' && playerNames.has(name)) return true
      return playerId !== null && entryId(entry) === playerId
    }
    setBusy(`missing-${row.alias}`)
    try {
      await updateWar(createClient(), channelId, {
        missing_list: missing.filter((entry) => !matchesRow(entry)),
      })
      await load('refresh')
      toast.success(
        `Removed ${row.alias} from the missing list.`,
        'This only edits the missing list; attack reports stay in the log.',
      )
    } catch (caught) {
      setFeedback({ tone: 'red', text: 'Could not update the missing list.' })
    } finally {
      setBusy(null)
    }
  }

  const submitWarning = async () => {
    const target = aliases.find((entry) => String(entry.id) === warningId)
    if (!target) return setFeedback({ tone: 'red', text: 'Please select a player to warn.' })
    setBusy('warning')
    try {
      await addWarning(createClient(), guildId, String(target.discord_id), warningReason, null)
      setWarnings(await listWarnings(createClient(), guildId))
      setWarningId(''); setWarningReason('')
      toast.success(
        'Warning recorded.',
        'Appears in Recorded warnings below. The bot does not message the player automatically.',
      )
    } catch (e) { setFeedback({ tone: 'red', text: 'Could not record warning.' }) } finally { setBusy(null) }
  }

  /* Row drawer: one open at a time, keyed by player (never rendered or used as a DOM id). */
  const rowKey = (row: AttendanceRow) =>
    row.discordId !== null ? `id:${String(row.discordId)}` : `name:${row.alias.toLowerCase()}`

  const closeDrawer = (returnFocusTo?: string) => {
    setDrawer(null)
    setDrawerReason('')
    if (returnFocusTo) {
      requestAnimationFrame(() => document.getElementById(returnFocusTo)?.focus())
    }
  }

  const toggleDrawer = (row: AttendanceRow, plusId: string) => {
    if (drawer?.key === rowKey(row)) return closeDrawer(plusId)
    setDrawer({ key: rowKey(row), warn: false })
    setDrawerReason('')
    if (row.discordId === null) {
      // A legacy name-only row has no Discord user behind it: nothing to act on until it has one.
      toast.warn('Add an alias first', '!alias add @user <name>')
    }
  }

  const warnFromRow = async (row: AttendanceRow, plusId: string) => {
    if (row.discordId === null) return
    setBusy('row-warning')
    try {
      await addWarning(createClient(), guildId, String(row.discordId), drawerReason, null)
      setWarnings(await listWarnings(createClient(), guildId))
      closeDrawer(plusId)
      toast.success(
        'Warning recorded.',
        'Appears in Recorded warnings. The bot does not message the player automatically.',
      )
    } catch (e) {
      setFeedback({ tone: 'red', text: 'Could not record warning.' })
    } finally {
      setBusy(null)
    }
  }

  /* Warning ping from beside the alias: record the warning, queue the bot's @mention. */
  const pingFromRow = async (row: AttendanceRow) => {
    if (!channelId || row.discordId === null) return
    const key = rowKey(row)
    setPinging(key)
    try {
      await sendWarPing(
        createClient(),
        guildId,
        {
          channelId,
          discordId: row.discordId,
          aliasName: row.alias,
          attacks: row.attacks,
          required: row.required,
        },
        null,
      )
      setWarnings(await listWarnings(createClient(), guildId))
      toast.success(
        `${row.alias} will be pinged.`,
        'The bot posts an @mention in this war channel within about 20 seconds.',
      )
    } catch (e) {
      setFeedback({ tone: 'red', text: 'Could not send the warning ping.' })
    } finally {
      setPinging(null)
    }
  }

  const removeWarning = async (id: number) => {
    setBusy(`warn-${id}`)
    try {
      await deleteWarning(createClient(), guildId, id)
      setWarnings((current) => current.filter((w) => w.id !== id))
      toast.success('Warning removed.', 'It is deleted from this server’s warning list.')
    } finally {
      setBusy(null)
    }
  }


  const warProgress =
    warWindow.start && warWindow.warEnd
      ? Math.min(
          100,
          Math.max(0, ((now.getTime() - warWindow.start.getTime()) / (48 * 3600_000)) * 100),
        )
      : 0

  if (loading) return <div><PageHeader title="War" /><Spinner label="Loading…" /></div>

  return (
    <div>
      <PageHeader
        title="War"
        description="Team war clock, attendance and staff records"
        actions={
          <div className="flex items-center gap-2">
            {availableChannels.length > 0 && (
              <div className="relative">
                <select
                  value={channelId || ''}
                  onChange={(e) => router.push(`?channel=${e.target.value}`)}
                  aria-label="War channel"
                  className="h-9 max-w-[190px] appearance-none rounded-sm border border-white/[0.12] bg-ink-950/40 pl-3 pr-8 text-[13px] text-slate-200 transition-colors focus:border-accent-500/60 focus:outline-none focus:ring-1 focus:ring-accent-500/30 sm:max-w-[260px]"
                >
                  {availableChannels.map((id, index) => {
                    const owner = teams.find((item) => String(item.war_channel_id) === id)
                    return (
                      <option key={id} value={id}>
                        {owner ? owner.name : `Channel ${index + 1}`}
                      </option>
                    )
                  })}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
                  aria-hidden
                />
              </div>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => load('refresh')}
              aria-label="Refresh war data"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} className="mb-4" onDismiss={() => setFeedback(null)}>
          {feedback.text}
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        {/* Main column: the board, then the report tables. min-w-0 keeps the rating
            table's min-content from widening the grid track on a phone. */}
        <div className="min-w-0 space-y-4">
          {availableChannels.length === 0 ? (
            <Card>
              <CardBody>
                <EmptyState
                  title="No active wars"
                  description="Start one in Discord with !war defence ends 24h"
                />
              </CardBody>
            </Card>
          ) : (
            <>
              <div className="war-board before:hidden after:hidden">
                <div className="board-head flex-wrap">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={warWindow.active ? 'live-dot' : 'live-dot opacity-40'}
                      aria-hidden
                    />
                    <span className="mono-label whitespace-nowrap text-slate-400">War board</span>
                    <span className="mono-label hidden truncate text-slate-600 sm:inline">
                      / {ratingTeam ? ratingTeam.name : channelId}
                    </span>
                  </div>
                  {war && warWindow.active ? (
                    <Badge tone="purple" dot>{warPhaseLabel(warWindow.phase)}</Badge>
                  ) : (
                    <span className="mono-label text-slate-600">
                      {war && warWindow.phase === 'ended' ? 'Ended' : 'Idle'}
                    </span>
                  )}
                </div>

                {war && warWindow.phase !== 'unknown' ? (
                  <>
                    <div className="grid gap-6 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                      <div className="min-w-0">
                        {warWindow.active ? (
                          <LiveTimer endTime={warWindow.warEnd} />
                        ) : (
                          // Ended war (even if the row still says is_active): a stopped clock,
                          // never a LiveTimer stuck ticking at 00:00:00.
                          <p className="board-clock board-clock--page text-slate-400">
                            00:00:00<small>ended</small>
                          </p>
                        )}
                        <p className="mono-label mt-2 text-slate-500">
                          {warWindow.active ? (
                            <>
                              {warWindow.phaseEnd
                                ? `Phase ends ${formatDateTime(warWindow.phaseEnd)}`
                                : 'Phase end not set'}
                              {warWindow.warEnd
                                ? ` / war clock ${formatDuration(warWindow.warEnd.getTime() - now.getTime())} left`
                                : ''}
                            </>
                          ) : (
                            <>
                              Ended {formatDateTime(warWindow.warEnd)} / start the next one with{' '}
                              <span className="data-mono text-slate-400">!war defence ends 24h</span>
                            </>
                          )}
                        </p>

                        <div className="mt-5">
                          <div className="mb-2 flex items-center justify-between">
                            <span
                              className={`mono-label ${
                                warWindow.phase === 'defence' ? 'text-steel-300' : 'text-slate-600'
                              }`}
                            >
                              Defence / 24h
                            </span>
                            <span
                              className={`mono-label ${
                                warWindow.phase === 'attack' ? 'text-accent-400' : 'text-slate-600'
                              }`}
                            >
                              Attack / 24h
                            </span>
                          </div>
                          <div className="rail" aria-hidden>
                            <span className="rail__seg rail__seg--defence" />
                            <span className="rail__seg rail__seg--attack" />
                            <span
                              className="rail__marker"
                              style={{ '--p': warProgress } as CSSProperties}
                            />
                          </div>
                          <div className="mt-2 flex items-center justify-between">
                            <span className="mono-label text-slate-600">48h left</span>
                            <span className="mono-label text-slate-600">24h left</span>
                            <span className="mono-label text-slate-600">0h</span>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2 lg:w-[300px]">
                        <div className="board-count">
                          <p className="mono-label text-slate-500">Missing</p>
                          <p
                            className={`board-count__value mt-1 ${
                              missing.length > 0 ? 'text-warn-300' : ''
                            }`}
                          >
                            {missing.length}
                          </p>
                        </div>
                        <div className="board-count">
                          <p className="mono-label text-slate-500">Excused</p>
                          <p className="board-count__value mt-1 text-steel-400">{excused.length}</p>
                        </div>
                        <div className="board-count">
                          <p className="mono-label text-slate-500" title="Players with at least one logged attack">
                            Logged
                          </p>
                          <p className="board-count__value mt-1">{Object.keys(counts).length}</p>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] px-4 py-2.5 sm:px-5">
                      <span className="mono-label text-slate-500">
                        Started {formatDateTime(warWindow.start)}
                      </span>
                      <span className="mono-label text-slate-500">
                        {warWindow.active ? 'Ends' : 'Ended'} {formatDateTime(warWindow.warEnd)}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="p-4 sm:p-5">
                    <p className="text-[13px] text-slate-500">
                      No active war for this channel. Start one in Discord with{' '}
                      <span className="data-mono text-slate-400">!war defence ends 24h</span>.
                    </p>
                  </div>
                )}
              </div>

              {war && (
                <>
                  <Card>
                    <CardHeader
                      title="Attendance"
                      description={`${required} attacks required per player`}
                      action={
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <Badge tone="green" dot>Done {attendance.summary.done}</Badge>
                          <Badge tone="amber" dot>Partial {attendance.summary.partial}</Badge>
                          <Badge tone="red" dot>Not reported {attendance.summary.none}</Badge>
                          <Badge tone="blue" dot>Excused {attendance.summary.excused}</Badge>
                        </div>
                      }
                    />
                    <CardBody className="!p-0">
                      {!hasRoster && aliases.length > 0 ? (
                        <p className="px-5 pt-3 text-[11.5px] text-slate-500">
                          No team roster — every alias in the server is listed
                        </p>
                      ) : null}
                      {attendance.rows.length === 0 ? (
                        <p className="px-5 py-4 text-[13px] text-slate-500">
                          {aliases.length === 0
                            ? 'Add players with !alias add in Discord first'
                            : 'No player in this team’s roster has an alias yet'}
                        </p>
                      ) : (
                        <div className="max-h-[380px] overflow-x-auto overflow-y-auto">
                          <table className="w-full text-left">
                            <thead>
                              <tr className="border-b border-white/[0.09] text-[11.5px] text-slate-500">
                                <th className="py-2.5 pl-5 pr-2 font-medium">Player</th>
                                <th className="px-2 py-2.5 text-right font-medium">Attacks</th>
                                <th className="px-2 py-2.5 font-medium">Status</th>
                                {canManage && warWindow.active ? (
                                  <th className="py-2.5 pl-2 pr-5">
                                    <span className="sr-only">Actions</span>
                                  </th>
                                ) : null}
                              </tr>
                            </thead>
                            <tbody>
                              {attendance.rows.map((row, index) => {
                                const meta = ATTENDANCE_STATUS[row.status]
                                const label = playerLabel(row.alias, aliases, row.discordId)
                                const key = rowKey(row)
                                const plusId = `war-row-plus-${index}`
                                const drawerId = `war-row-drawer-${index}`
                                const expanded = drawer?.key === key
                                return (
                                  <Fragment key={key}>
                                    <tr className="h-10 border-b border-white/[0.05] hover:bg-white/[0.02]">
                                      <td className="w-full max-w-0 truncate py-2 pl-5 pr-2 text-[13px] text-slate-200">
                                        <span className="flex w-full min-w-0 items-center gap-1.5">
                                          <span className="min-w-0 truncate">{label}</span>
                                          {warWindow.active &&
                                          isStaff &&
                                          row.discordId !== null &&
                                          (row.status === 'partial' || row.status === 'none') ? (
                                            <WarAliasPingButton
                                              alias={row.alias}
                                              busy={pinging === key}
                                              onClick={() => void pingFromRow(row)}
                                            />
                                          ) : null}
                                        </span>
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-2 text-right">
                                        <span className="data-mono text-[12.5px] text-slate-300">
                                          {row.attacks}/{row.required}
                                        </span>
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-2">
                                        <Badge tone={meta.tone} dot>{meta.label}</Badge>
                                      </td>
                                      {canManage && warWindow.active ? (
                                        <WarRowActionsCell
                                          alias={label}
                                          plusId={plusId}
                                          drawerId={drawerId}
                                          expanded={expanded}
                                          onToggle={() => toggleDrawer(row, plusId)}
                                          canRemove={row.onMissingList}
                                          removing={busy === `missing-${row.alias}`}
                                          onRemove={() => removeMissing(row)}
                                        />
                                      ) : null}
                                    </tr>
                                    {canManage && warWindow.active && expanded ? (
                                      <WarRowDrawer
                                        id={drawerId}
                                        colSpan={4}
                                        alias={label}
                                        hasDiscordId={row.discordId !== null}
                                        addBlockedReason={addToMissingBlockReason(row)}
                                        canWarn={isStaff}
                                        warnOpen={drawer?.warn === true}
                                        warnReason={drawerReason}
                                        busy={
                                          busy === 'missing' ? 'add' : busy === 'row-warning' ? 'warn' : null
                                        }
                                        onAdd={() => void addMissing({ alias: row.alias, discordId: row.discordId })}
                                        onWarnOpen={() =>
                                          setDrawer((current) => (current ? { ...current, warn: !current.warn } : current))
                                        }
                                        onWarnReasonChange={setDrawerReason}
                                        onWarnSubmit={() => void warnFromRow(row, plusId)}
                                        onClose={() => closeDrawer(plusId)}
                                      />
                                    ) : null}
                                  </Fragment>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {canManage && warWindow.active && aliasesWithoutRow.length > 0 ? (
                        <div className="flex items-center gap-2 border-t border-white/[0.07] px-5 py-3">
                          <select
                            value={missingAlias}
                            onChange={(e) => setMissingAlias(e.target.value)}
                            aria-label="Add someone not in this list"
                            className="h-9 min-w-0 flex-1 rounded-sm border border-white/[0.12] bg-ink-950/40 px-3 text-[13px] text-slate-200 transition-colors focus:border-accent-500/60 focus:outline-none focus:ring-1 focus:ring-accent-500/30"
                          >
                            <option value="" disabled>Add someone not in this list</option>
                            {aliasesWithoutRow.map((alias) => (
                              <option key={alias.id} value={alias.alias_name.toLowerCase()}>
                                {alias.alias_name}
                              </option>
                            ))}
                          </select>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="shrink-0"
                            disabled={!missingAlias}
                            onClick={() => void addMissing({ alias: missingAlias, discordId: null })}
                            loading={busy === 'missing' && drawer === null}
                          >
                            Add
                          </Button>
                        </div>
                      ) : null}
                    </CardBody>
                  </Card>

                  {canManage ? (
                    <Card>
                      <CardHeader
                        title="Attack log"
                        action={<span className="mono-label">{warLogs.length} reports</span>}
                      />
                      <CardBody className="!p-0">
                        {warLogs.length === 0 ? (
                          <p className="px-5 py-5 text-[13px] text-slate-500">
                            No attack reports logged for this war
                          </p>
                        ) : (
                          <ul className="max-h-[360px] divide-y divide-white/[0.05] overflow-y-auto">
                            {warLogs.map((log) => (
                              <li
                                key={log.id}
                                className="flex items-center justify-between gap-3 px-5 py-2.5"
                              >
                                <div className="min-w-0">
                                  <p className="truncate text-[13px] text-slate-200">
                                    {playerLabel(log.player_name, aliases, log.discord_id)}
                                  </p>
                                  <p className="mono-label mt-0.5">
                                    {formatDateTime(log.created_at)} / {sourceLabel(log.source)}
                                  </p>
                                </div>
                                <span
                                  className={`data-mono shrink-0 text-[13px] ${
                                    log.attacks > 0 ? 'text-sage-300' : 'text-danger-300'
                                  }`}
                                >
                                  {log.attacks > 0 ? `+${log.attacks}` : log.attacks}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </CardBody>
                    </Card>
                  ) : null}

                  {canManage ? (
                    <Card>
                      <CardHeader
                        title="Team rating"
                        action={<span className="mono-label">{rankedRatings.length} ranked</span>}
                      />
                      <CardBody className="!p-0">
                        {ratings.length === 0 ? (
                          <div className="p-5">
                            <EmptyState
                              title="No rating yet"
                              description="Attack counts appear here after players report for this team"
                            />
                          </div>
                        ) : (
                          <>
                            <div className="overflow-x-auto">
                              <table className="w-full text-left">
                                <thead>
                                  <tr className="border-b border-white/[0.09] text-[11.5px] text-slate-500">
                                    <th className="py-2.5 pl-5 pr-2 font-medium">#</th>
                                    <th className="px-2 py-2.5 font-medium">Player</th>
                                    <th className="px-2 py-2.5 font-medium">Score</th>
                                    <th className="py-2.5 pl-2 pr-5 text-right font-medium">Attacks</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {rankedRatings.map((row, index) => (
                                    <tr
                                      key={row.discordId ? String(row.discordId) : `${row.alias}-${index}`}
                                      className="h-10 border-b border-white/[0.05] hover:bg-white/[0.02]"
                                    >
                                      <td className="py-2 pl-5 pr-2">
                                        <span className="data-mono text-[11.5px] text-slate-600">
                                          {index + 1}
                                        </span>
                                      </td>
                                      <td className="w-full max-w-0 truncate px-2 py-2 text-[13px] text-slate-200">
                                        {playerLabel(row.alias, aliases, row.discordId)}
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-2">
                                        <span className="data-mono text-[13px] text-slate-100">{row.score}</span>{' '}
                                        <Badge tone={gradeTone(row.grade)}>{row.grade}</Badge>
                                      </td>
                                      <td className="whitespace-nowrap py-2 pl-2 pr-5 text-right">
                                        <span className="data-mono text-[12.5px] text-slate-400">
                                          {row.attacks}/{row.required}
                                        </span>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            {excusedRatings.length > 0 ? (
                              <div className="border-t border-white/[0.07] px-5 pb-4 pt-3">
                                <p className="mono-label">Excused ({excusedRatings.length})</p>
                                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                                  {excusedRatings.map((row, index) => (
                                    <Badge
                                      key={row.discordId ? String(row.discordId) : `${row.alias}-${index}`}
                                      tone="blue"
                                    >
                                      {playerLabel(row.alias, aliases, row.discordId)}
                                    </Badge>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </>
                        )}
                      </CardBody>
                    </Card>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>

        {/* Right rail: server-wide settings, then the channel's team role and warnings. */}
        <div className="min-w-0 space-y-4 lg:sticky lg:top-16">
          {!isStaff ? (
            <Card>
              <CardHeader title="War settings" description="Every team in this server" />
              <CardBody className="space-y-2">
                <p className="text-[13px] text-slate-300">
                  Required attacks per player:{' '}
                  <span className="data-mono text-slate-50">{settings.attacks_required}</span>
                </p>
                <p className="text-[11.5px] text-slate-500">Only staff can change war settings</p>
              </CardBody>
            </Card>
          ) : (
            <Card>
              <CardHeader title="War settings" description="Every team in this server" />
              <CardBody className="space-y-4">
                <Field
                  label="Required attacks"
                  hint={`1–${MAX_ATTACKS_REQUIRED} per player`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min="1"
                      max={MAX_ATTACKS_REQUIRED}
                      value={settings.attacks_required}
                      onChange={(e) => setSettings({...settings, attacks_required: parseInt(e.target.value)})}
                      aria-label="Required attacks per player"
                      className="h-1 w-full accent-accent-500"
                    />
                    <span className="data-mono flex h-9 w-10 shrink-0 items-center justify-center border border-white/[0.12] text-[14px] text-slate-100">
                      {settings.attacks_required}
                    </span>
                  </div>
                </Field>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={saveSettings}
                    loading={busy === 'settings'}
                  >
                    Save settings
                  </Button>
                </div>
              </CardBody>
            </Card>
          )}

          {war && war.is_active ? (
            <Card>
              <CardHeader
                title="Team role"
                description="War announcements ping this role instead of @here"
              />
              <CardBody className="space-y-3">
                {canManage ? (
                  <>
                    <Field label="Role ID" hint="IDs from Discord">
                      <TextInput
                        value={teamRole}
                        onChange={(e) => setTeamRole(e.target.value)}
                        placeholder="123456789012345678"
                        inputMode="numeric"
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={saveTeamRole}
                        loading={busy === 'team-role'}
                      >
                        Save role
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="text-[13px] text-slate-400">
                    Team role: {war.team_role_id ? 'set' : 'none — @here fallback'}
                  </p>
                )}
              </CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHeader
              title="Warnings"
              description={isStaff ? 'Recorded for this server' : 'Staff records for this server'}
            />
            <CardBody className="space-y-4">
              {isStaff ? (
                <div className="space-y-2.5">
                  <select
                    value={warningId}
                    onChange={(e) => setWarningId(e.target.value)}
                    aria-label="Player to warn"
                    className="h-9 w-full rounded-sm border border-white/[0.12] bg-ink-950/40 px-3 text-[13px] text-slate-200 transition-colors focus:border-accent-500/60 focus:outline-none focus:ring-1 focus:ring-accent-500/30"
                  >
                    <option value="" disabled>Select a player</option>
                    {aliases.map(a => (
                      <option key={a.id} value={String(a.id)}>
                        {a.alias_name}
                      </option>
                    ))}
                  </select>

                  <TextInput
                    placeholder="Reason"
                    aria-label="Reason for warning"
                    value={warningReason}
                    onChange={e => setWarningReason(e.target.value)}
                  />

                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={submitWarning}
                      loading={busy === 'warning'}
                    >
                      Add warning
                    </Button>
                  </div>
                </div>
              ) : null}

              <div>
                <p className="mono-label">Recorded</p>
                {warnings.length === 0 ? (
                  <p className="mt-2 text-[12.5px] text-slate-500">No warnings recorded</p>
                ) : (
                  <ul className="mt-1">
                    {warnings.map(w => {
                      const displayName = playerLabel(null, aliases, w.discord_id)
                      return (
                        <li
                          key={w.id}
                          className="flex items-start justify-between gap-3 border-t border-white/[0.07] py-2.5 first:border-t-0"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-[12.5px] text-slate-200">{displayName}</p>
                            <p className="mt-0.5 text-[11.5px] leading-4 text-slate-500">{w.reason}</p>
                          </div>
                          {isStaff ? (
                            <button
                              type="button"
                              onClick={() => removeWarning(w.id)}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-slate-500 transition-colors hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                              aria-label={`Delete warning for ${displayName}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            </button>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
