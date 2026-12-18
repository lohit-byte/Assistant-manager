'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChevronDown, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { FeatureOnlyPanel } from '@/components/staff-only'
import { ADD_ALIAS_FIRST_LINE, WarAliasPingButton, WarIssueWarningButton } from '@/components/war-row-actions'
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
  type Tone,
} from '@/components/ui'
import { BarChart, BreakdownBar, ChartFrame, type ChartDatum } from '@/components/charts'
import {
  DataTable,
  DataToolbar,
  BulkBar,
  useDataTable,
  type Column,
} from '@/components/data-table'
import { ConfirmDialog, Modal, Tabs } from '@/components/overlays'
import {
  addWarning,
  clampAttacksRequired,
  clearWarning,
  deleteWarning,
  getWar,
  getWarSettings,
  issueWarning,
  listAliases,
  listTeamPlayers,
  listWarnings,
  listWarLogs,
  nextMissingExcluded,
  nextPlayerAttackReset,
  recordStaffAttacks,
  requestApproval,
  resetPlayerAttacks,
  retryWarningPing,
  saveWarSettings,
  saveWarTeamRole,
  sendWarPing,
  updateWar,
  warningStatusRank,
} from '@/lib/data'
import {
  activeAbsences,
  addToMissingBlockReason,
  computeAttendance,
  type AttendanceRow,
  type AttendanceStatus,
} from '@/lib/attendance'
import { computeRatings, type RatingRow } from '@/lib/rating'
import { discordIdFromSession } from '@/lib/discord'
import { createClient } from '@/lib/supabase/client'
import { needsOwnerApproval } from '@/lib/approvals'
import { useToast } from '@/lib/toast'
import {
  DEFAULT_ATTACKS_REQUIRED,
  MAX_ATTACKS_REQUIRED,
  MIN_ATTACKS_REQUIRED,
} from '@/lib/constants'
import {
  formatDateTime,
  formatDuration,
  getWarWindow,
  isSnowflake,
  playerLabel,
  toDate,
  warPhaseLabel,
} from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { RollingClock } from '@/components/rolling-clock'
import { WAR_NAME_MAX, normaliseWarName, warDisplayName } from '@/lib/war-name'
import type { Alias, Id, War, WarEntry, WarLog, WarSettings, Warning } from '@/lib/types'

type WarTab = 'attendance' | 'ratings' | 'warnings' | 'log'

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

/**
 * A warning forwarded at war end is `pending` until staff issue it, then `warned`.
 * `cleared` is staff overturning it — most often because the player did attack in the game but
 * never told the bot.
 */
function warningStatusMeta(status: string | null | undefined): { label: string; tone: Tone } {
  const key = (status ?? '').trim().toLowerCase()
  if (key === 'pending') return { label: 'Pending', tone: 'amber' }
  if (key === 'cleared') return { label: 'Cleared', tone: 'slate' }
  if (key === 'warned' || key === '') return { label: 'Warned', tone: 'green' }
  return { label: status ?? 'Warned', tone: 'slate' }
}

/** Default note stored when staff clear a warning the game proved wrong. */
const ATTACKED_IN_GAME_REASON = 'Attacked in game — never reported to the bot'

/** Two `war_start` spellings for the same instant (`Z` vs `+00:00`), or both missing. */
function sameWarStart(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false
  const a = Date.parse(left)
  const b = Date.parse(right)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return a === b
}

/**
 * The bot's last delivery outcome for a warning ping (`warnings.ping_status`). `null` means the
 * ping has not been queued yet (legacy/manual rows), so the Delivery column stays quiet.
 */
function warningPingMeta(status: string | null | undefined): { label: string; tone: Tone } | null {
  const key = (status ?? '').trim().toLowerCase()
  if (key === 'queued') return { label: 'Queued', tone: 'slate' }
  if (key === 'sent') return { label: 'Sent', tone: 'green' }
  if (key === 'skipped') return { label: 'Skipped', tone: 'amber' }
  if (key === 'failed') return { label: 'Failed', tone: 'red' }
  return null
}

/** Only a skipped or failed delivery can be re-queued (the RPC refuses the rest). */
function warningPingRetryable(status: string | null | undefined): boolean {
  const key = (status ?? '').trim().toLowerCase()
  return key === 'skipped' || key === 'failed'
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
function listMatchesPlayer(entries: unknown, names: Set<string>, discordId: string): boolean {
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

  return (
    <div className="flex items-baseline gap-2">
      <span
        className={
          isCritical ? 'text-danger-300' : isUrgent ? 'text-warn-300' : 'text-slate-50'
        }
      >
        <RollingClock secondsLeft={totalSec} size="lg" label="the war phase end" />
      </span>
      <span className="mono-label text-slate-500">left</span>
    </div>
  )
}

type AddResolution =
  | { ok: true; entry: WarEntry; label: string }
  | { ok: false; reason: string }

export default function WarPage() {
  const { canUseFeature, captainTeamIds } = useGuild()
  // Owners/staff need the War feature; a captain keeps their own team's war board.
  if (!canUseFeature('war') && captainTeamIds.length === 0) {
    return <FeatureOnlyPanel features={['war']} />
  }
  return <WarContent />
}

function WarContent() {
  const { guildId, isStaff, teams, canManageChannel, access } = useGuild()
  const router = useRouter()
  const searchParams = useSearchParams()
  const toast = useToast()

  const channelId = searchParams.get('channel')
  // Staff edit everywhere; a captain only edits the channels of the team they captain.
  const canManage = canManageChannel(channelId)

  const [availableChannels, setAvailableChannels] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [war, setWar] = useState<War | null>(null)
  const warName = war ? warDisplayName(war) : null
  const [warLogs, setWarLogs] = useState<WarLog[]>([])
  const [ratings, setRatings] = useState<RatingRow[]>([])
  const now = useNow(15000)

  const [settings, setSettings] = useState<WarSettings>({
    guild_id: guildId,
    attacks_required: DEFAULT_ATTACKS_REQUIRED,
    exempt_absent: true,
  })
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [aliases, setAliases] = useState<Alias[]>([])
  const [rosterIds, setRosterIds] = useState<string[]>([])
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  const [aliasesLoaded, setAliasesLoaded] = useState(false)
  const [missingAlias, setMissingAlias] = useState('')
  const [pinging, setPinging] = useState<string | null>(null)
  const nudged = useRef(false)
  const [teamRole, setTeamRole] = useState('')
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')

  const [tab, setTab] = useState<WarTab>('attendance')
  const [statusFilter, setStatusFilter] = useState('')
  const [gradeFilter, setGradeFilter] = useState('')
  const [logSourceFilter, setLogSourceFilter] = useState('')

  /* Overlays: one row-action dialog, one warning form, one bulk confirmation. */
  const [rowModal, setRowModal] = useState<AttendanceRow | null>(null)
  const [rowWarnOpen, setRowWarnOpen] = useState(false)
  const [rowWarnReason, setRowWarnReason] = useState('')
  const [rowAttackedOpen, setRowAttackedOpen] = useState(false)
  const [rowAttackedCount, setRowAttackedCount] = useState('')
  const [clearTarget, setClearTarget] = useState<Warning | null>(null)
  const [clearReason, setClearReason] = useState('')
  const [viewerDiscordId, setViewerDiscordId] = useState<string | null>(null)
  const [warningModalOpen, setWarningModalOpen] = useState(false)
  const [warningId, setWarningId] = useState('')
  const [warningReason, setWarningReason] = useState('')
  const [confirmBulkRemove, setConfirmBulkRemove] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  // Load available channels
  useEffect(() => {
    const fetchChannels = async () => {
      const supabase = createClient()
      // Every war row, not just live ones: a finished war's channel must stay reachable so its
      // final board and missing list remain visible until the next war starts.
      const { data } = await supabase.from('wars').select('channel_id').eq('guild_id', guildId)
      if (data) {
        const uniqueIds = Array.from(new Set(data.map((d) => String(d.channel_id))))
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
      else setRefreshing(true)
      setFeedback(null)
      const supabase = createClient()
      try {
        void supabase.auth
          .getSession()
          .then(({ data }) => setViewerDiscordId(discordIdFromSession(data.session?.user)))
          .catch(() => setViewerDiscordId(null))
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
            setCounts(
              Object.fromEntries(
                Object.entries(nextWar.attack_counts ?? {}).map(([name, value]) => [
                  name.toLowerCase(),
                  String(value),
                ]),
              ),
            )
            setTeamRole(nextWar.team_role_id ? String(nextWar.team_role_id) : '')
          }

          const team = teams.find((item) => String(item.war_channel_id) === channelId) ?? null

          const [nextWarLogs, nextRoster] = await Promise.all([
            listWarLogs(supabase, channelId, nextWar?.war_start ?? null, 25).catch(() => []),
            team
              ? listTeamPlayers(supabase, [team.id]).catch(() => [])
              : Promise.resolve([]),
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
        setFeedback(
          caught instanceof Error ? caught.message : 'Could not load war data.',
        )
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [guildId, channelId, teams],
  )

  useEffect(() => {
    void load()
  }, [load])

  const warWindow = getWarWindow(war)
  const missing = useMemo<WarEntry[]>(() => war?.missing_list ?? [], [war])
  const missingExcluded = useMemo<WarEntry[]>(
    () => war?.missing_excluded ?? [],
    [war],
  )
  // Dated absence-channel entries only excuse inside their period; manual
  // entries have no dates and always count.
  const excused = useMemo(() => activeAbsences(war?.absent_list), [war])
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
      attendance.rows
        .filter((row) => row.discordId !== null)
        .map((row) => String(row.discordId)),
    )
    const rowNames = new Set(attendance.rows.map((row) => row.alias.trim().toLowerCase()))
    return aliases.filter(
      (alias) =>
        !rowIds.has(String(alias.discord_id)) &&
        !rowNames.has(alias.alias_name.trim().toLowerCase()),
    )
  }, [aliases, attendance.rows])

  const rowKey = (row: AttendanceRow) =>
    row.discordId !== null ? `id:${String(row.discordId)}` : `name:${row.alias.toLowerCase()}`

  const ratingKey = (row: RatingRow) =>
    row.discordId !== null ? `id:${String(row.discordId)}` : `name:${row.alias.toLowerCase()}`

  const attackChart = useMemo<ChartDatum[]>(() => {
    const start = warWindow.start
    if (!start) return []
    const elapsedHours = Math.max(1, Math.ceil((now.getTime() - start.getTime()) / 3_600_000))
    const totalHours = warWindow.warEnd
      ? Math.max(1, Math.round((warWindow.warEnd.getTime() - start.getTime()) / 3_600_000))
      : 48
    const span = Math.min(totalHours, elapsedHours)
    const buckets = Array.from({ length: span }, (_, index) => ({
      label: `+${index}h`,
      value: 0,
    }))
    for (const log of warLogs) {
      if (log.attacks <= 0) continue
      const created = toDate(log.created_at)
      if (!created) continue
      const offset = Math.floor((created.getTime() - start.getTime()) / 3_600_000)
      if (offset < 0 || offset >= span) continue
      buckets[offset].value += log.attacks
    }
    return buckets
  }, [warWindow.start, warWindow.warEnd, warLogs, now])

  const attackChartTotal = useMemo(
    () => attackChart.reduce((total, bucket) => total + bucket.value, 0),
    [attackChart],
  )

  const attendanceSegments = [
    { label: 'Done', value: attendance.summary.done, tone: 'green' as const },
    { label: 'Partial', value: attendance.summary.partial, tone: 'amber' as const },
    { label: 'Not reported', value: attendance.summary.none, tone: 'red' as const },
    { label: 'Excused', value: attendance.summary.excused, tone: 'blue' as const },
  ]
  const reportedCount = attendance.summary.done + attendance.summary.partial

  /* ------------------------------------------------------------------ writes */

  const applyWar = (patch: Partial<War>) =>
    setWar((current) => (current ? { ...current, ...patch } : current))

  const closeRowModal = () => {
    setRowModal(null)
    setRowWarnOpen(false)
    setRowWarnReason('')
    setRowAttackedOpen(false)
    setRowAttackedCount('')
    setConfirmReset(false)
  }

  const playerNamesFor = (alias: Alias, fallbackName?: string): Set<string> => {
    const names = new Set<string>()
    for (const entry of aliases) {
      if (String(entry.discord_id) === String(alias.discord_id)) {
        names.add(entry.alias_name.trim().toLowerCase())
      }
    }
    if (fallbackName) names.add(fallbackName.trim().toLowerCase())
    names.add(alias.alias_name.trim().toLowerCase())
    return names
  }

  const attacksForNames = (names: Set<string>): number => {
    let attacks = 0
    for (const [name, value] of Object.entries(war?.attack_counts ?? {})) {
      if (!names.has(name.trim().toLowerCase())) continue
      const count = Number(value)
      if (Number.isFinite(count) && count > 0) attacks += count
    }
    return attacks
  }

  /** Mirror of the bot's own refusals, used before any optimistic write. */
  const resolveMissingAdd = (target: {
    alias: string
    discordId: Id | null
  }): AddResolution => {
    if (!war) return { ok: false, reason: 'No war is loaded for this channel.' }
    const alias =
      (target.discordId !== null
        ? aliases.find((entry) => String(entry.discord_id) === String(target.discordId))
        : undefined) ??
      aliases.find((entry) => entry.alias_name.toLowerCase() === target.alias.toLowerCase())
    if (!alias) return { ok: false, reason: 'No alias for this player yet.' }

    const playerNames = playerNamesFor(alias, target.alias)
    const playerId = String(alias.discord_id)
    const attacks = attacksForNames(playerNames)

    if (settings.exempt_absent && listMatchesPlayer(excused, playerNames, playerId)) {
      return { ok: false, reason: `${alias.alias_name} is excused for this war.` }
    }
    if (required > 0 && attacks >= required) {
      return { ok: false, reason: `${alias.alias_name} already reported ${attacks}/${required}.` }
    }
    if (listMatchesPlayer(missing, playerNames, playerId)) {
      return { ok: false, reason: `${alias.alias_name} is already on the missing list.` }
    }
    return {
      ok: true,
      entry: { name: alias.alias_name.toLowerCase(), id: alias.discord_id },
      label: alias.alias_name,
    }
  }

  const restoreMissing = async (list: WarEntry[], excluded: WarEntry[]) => {
    if (!channelId) return
    try {
      await updateWar(createClient(), channelId, {
        missing_list: list,
        missing_excluded: excluded,
      })
      await load('refresh')
      toast.info('Missing list restored.', 'The bot treats the roster exactly as it did before.')
    } catch (caught) {
      toast.error(
        'Could not restore the missing list.',
        caught instanceof Error ? caught.message : undefined,
      )
    }
  }

  /**
   * One writer for the missing list. The list renders immediately (attendance derives from the
   * war row), reconciles against the server, and rolls back on failure. Reversible changes get
   * an Undo that writes the previous list back. `wars.missing_excluded` is written with it so
   * the bot's auto-sync cannot re-add a player staff removed (and re-adds clear it again).
   */
  const commitMissingList = async ({
    next,
    previous,
    nextExcluded,
    previousExcluded,
    message,
    detail,
    undoLabel,
  }: {
    next: WarEntry[]
    previous: WarEntry[]
    nextExcluded: WarEntry[]
    previousExcluded: WarEntry[]
    message: string
    detail?: string
    undoLabel?: string
  }) => {
    if (!channelId) return
    const snapshot = missing
    const snapshotExcluded = missingExcluded
    applyWar({ missing_list: next, missing_excluded: nextExcluded })
    setBusy('missing')
    try {
      await updateWar(createClient(), channelId, {
        missing_list: next,
        missing_excluded: nextExcluded,
      })
      await load('refresh')
      toast.success(
        message,
        detail,
        undoLabel && previous
          ? { label: undoLabel, onClick: () => void restoreMissing(previous, previousExcluded) }
          : undefined,
      )
    } catch (caught) {
      applyWar({ missing_list: snapshot, missing_excluded: snapshotExcluded })
      toast.error(
        'Could not update the missing list.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setBusy(null)
    }
  }

  const addMissing = async (target: { alias: string; discordId: Id | null }) => {
    const resolution = resolveMissingAdd(target)
    if (!resolution.ok) {
      toast.warn('Not added to missing', resolution.reason)
      return
    }
    setMissingAlias('')
    setRowModal(null)
    setRowWarnOpen(false)
    await commitMissingList({
      next: [...missing, resolution.entry],
      previous: missing,
      nextExcluded: nextMissingExcluded(missingExcluded, { added: [resolution.entry] }),
      previousExcluded: missingExcluded,
      message: `${resolution.label} added to the missing list.`,
      detail: 'The bot’s war check now counts them as short.',
      undoLabel: 'Undo',
    })
  }

  const addManyToMissing = async (targets: Array<{ alias: string; discordId: Id | null }>) => {
    const additions: WarEntry[] = []
    let skipped = 0
    for (const target of targets) {
      const resolution = resolveMissingAdd(target)
      if (resolution.ok) additions.push(resolution.entry)
      else skipped += 1
    }
    if (additions.length === 0) {
      toast.warn(
        'Nothing added',
        skipped > 0
          ? `${skipped} could not be added: already listed, excused, or already reported.`
          : 'Select at least one player first.',
      )
      return
    }
    await commitMissingList({
      next: [...missing, ...additions],
      previous: missing,
      nextExcluded: nextMissingExcluded(missingExcluded, { added: additions }),
      previousExcluded: missingExcluded,
      message: `${additions.length} added to the missing list.`,
      detail:
        skipped > 0
          ? `${skipped} skipped: already listed, excused, or already reported.`
          : 'The bot’s war check counts them as short.',
      undoLabel: 'Undo',
    })
  }

  const matchesRowPredicate = (rows: AttendanceRow[]) => {
    const names = new Set<string>()
    const ids = new Set<string>()
    for (const row of rows) {
      names.add(row.alias.trim().toLowerCase())
      if (row.discordId !== null) ids.add(String(row.discordId))
      for (const alias of aliases) {
        if (row.discordId !== null && String(alias.discord_id) === String(row.discordId)) {
          names.add(alias.alias_name.trim().toLowerCase())
        }
      }
    }
    return (entry: unknown): boolean => {
      const name = entryName(entry).trim().toLowerCase()
      if (name && names.has(name)) return true
      const id = entryId(entry)
      return id !== null && ids.has(id)
    }
  }

  const removeMissing = async (rows: AttendanceRow[]) => {
    if (!rows.length) return
    const matches = matchesRowPredicate(rows)
    const removed = missing.filter((entry) => matches(entry))
    if (!removed.length) return
    const next = missing.filter((entry) => !matches(entry))
    setRowModal(null)
    await commitMissingList({
      next,
      previous: missing,
      nextExcluded: nextMissingExcluded(missingExcluded, { removed }),
      previousExcluded: missingExcluded,
      message:
        rows.length === 1
          ? `Removed ${rows[0].alias} from the missing list.`
          : `Removed ${rows.length} players from the missing list.`,
      detail: 'Attack reports stay in the log; the bot stops chasing them.',
      undoLabel: 'Undo',
    })
  }

  /**
   * Staff reset for falsely or abusively reported attacks: every attack count of that player
   * (under all of their aliases) goes back to 0, their missing-list exclusion is cleared, and an
   * active war puts them back on the missing list so the bot chases them again. Optimistic, with
   * a rollback on failure — like the missing-list writer above.
   *
   * The writer records one negative `war_logs` row per alias before touching the war, so ratings
   * and attendance stay in step with the cleared counts; a failed war update rolls the log rows
   * back (live `war_logs_insert` policy: staff of the guild, `source='staff'`).
   */
  const resetAttacks = async (row: AttendanceRow) => {
    if (!channelId || !war) return
    if (!war.is_active) {
      toast.warn(
        'Reset is only available while the war is active.',
        'A finished war’s attack counts and warning row stay unchanged.',
      )
      return
    }
    // Non-owner staff (a captain or war staff) queue the destructive reset; only
    // the owner's own click rewrites the war row directly (Phase 2 approval queue).
    if (needsOwnerApproval(access)) {
      setBusy('reset')
      try {
        await requestApproval({
          guildId,
          kind: 'reset_war_attacks',
          payload: {
            channel_id: String(channelId),
            alias: row.alias,
            discord_id:
              row.discordId === null || row.discordId === undefined
                ? null
                : String(row.discordId),
          },
          summary: `Reset war attacks for ${row.alias}.`,
        })
        setConfirmReset(false)
        closeRowModal()
        toast.info(
          'Reset request sent to the owner',
          'The attack counts stay unchanged until the owner accepts.',
        )
        await load('refresh')
      } catch (caught) {
        setConfirmReset(false)
        toast.error(
          'Could not send the reset request.',
          caught instanceof Error ? caught.message : undefined,
        )
      } finally {
        setBusy(null)
      }
      return
    }
    const next = nextPlayerAttackReset({
      war,
      alias: row.alias,
      discordId: row.discordId,
      aliases,
    })
    const snapshot = war
    applyWar({
      attack_counts: next.attackCounts,
      missing_list: next.missingList,
      missing_excluded: next.missingExcluded,
    })
    setBusy('reset')
    try {
      await resetPlayerAttacks(createClient(), channelId, {
        war,
        alias: row.alias,
        discordId: row.discordId,
        aliases,
      })
      await load('refresh')
      closeRowModal()
      toast.success(
        `Attacks reset for ${row.alias} — 0/${required}${
          next.missingEntry ? ' and back on missing' : ' (already on the missing list)'
        }`,
        'The bot chases them again on its next war check. Reports already in the log stay.',
      )
    } catch (caught) {
      setWar(snapshot)
      setConfirmReset(false)
      toast.error(
        'Could not reset the attacks.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setBusy(null)
    }
  }

  /**
   * Staff correction for "the player attacked in the game but never told the bot": records the
   * attacks with a `source='staff'` audit row, takes them off the missing list (the bot's next war
   * check sees the credited count, so it cannot re-add them) and clears the war-end warning row the
   * bot already forwarded for this war, if there is one.
   */
  const recordAttackedInGame = async (row: AttendanceRow) => {
    if (!channelId || !war) return
    const parsed = Number.parseInt(rowAttackedCount.trim(), 10)
    const attacks = Number.isFinite(parsed) ? Math.max(0, parsed) : required
    // The bot forwarded a warning row only for this war; a rename-safe match needs the start.
    const forwarded = warnings.find(
      (warning) =>
        (warning.status ?? '').trim().toLowerCase() !== 'cleared' &&
        (warning.source ?? '').trim().toLowerCase() === 'war_end' &&
        String(warning.channel_id ?? '') === channelId &&
        String(warning.discord_id ?? '') === String(row.discordId ?? '') &&
        sameWarStart(warning.war_start, war.war_start),
    )
    setBusy('override')
    try {
      const result = await recordStaffAttacks(createClient(), channelId, {
        war,
        alias: row.alias,
        discordId: row.discordId,
        aliases,
        attacks,
        required,
      })
      // The attacks are the correction; a warning row failing to clear afterwards must not
      // make the operator think nothing was saved.
      let warningCleared = false
      if (forwarded) {
        try {
          await clearWarning(createClient(), guildId, forwarded.id, {
            clearedBy: viewerDiscordId,
            reason: ATTACKED_IN_GAME_REASON,
          })
          warningCleared = true
        } catch {
          warningCleared = false
        }
      }
      await load('refresh')
      closeRowModal()
      toast.success(
        `${row.alias}: ${result.attacks}/${required || result.attacks} attacks recorded.`,
        forwarded && !warningCleared
          ? 'Off the missing list, but the pending warning could not be cleared — clear it from the Warnings tab.'
          : forwarded
            ? 'Off the missing list and the pending warning is cleared.'
            : 'Off the missing list — the bot stops chasing them.',
      )
    } catch (caught) {
      toast.error(
        'Could not record the attacks.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setBusy(null)
    }
  }

  /** Clear a warning without deleting its history: who cleared it and why stay on the row. */
  const clearWarningRow = async (warning: Warning) => {
    setBusy(`clear:${warning.id}`)
    try {
      await clearWarning(createClient(), guildId, warning.id, {
        clearedBy: viewerDiscordId,
        reason: clearReason.trim() || ATTACKED_IN_GAME_REASON,
      })
      setWarnings(await listWarnings(createClient(), guildId))
      setClearTarget(null)
      setClearReason('')
      toast.success(
        'Warning cleared.',
        'The row stays in this list with who cleared it and why.',
      )
    } catch (caught) {
      toast.error(
        'Could not clear the warning.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setBusy(null)
    }
  }

  const recordWarning = async (discordId: Id, reason: string, label: string) => {
    const snapshot = warnings
    const optimistic: Warning = {
      id: -Date.now(),
      guild_id: guildId,
      discord_id: discordId,
      reason,
      issued_by: null,
      status: 'warned',
      source: 'manual',
      channel_id: null,
      war_start: null,
      alias_name: null,
      attacks: null,
      required: null,
      warned_at: new Date().toISOString(),
      cleared_at: null,
      cleared_by: null,
      cleared_reason: null,
      ping_status: null,
      ping_status_reason: null,
      pinged_at: null,
      created_at: new Date().toISOString(),
    }
    setWarnings((current) => [optimistic, ...current])
    setBusy('warning')
    try {
      await addWarning(createClient(), guildId, String(discordId), reason, null)
      setWarnings(await listWarnings(createClient(), guildId))
      setWarningId('')
      setWarningReason('')
      setRowWarnOpen(false)
      setRowWarnReason('')
      toast.success(
        'Warning recorded.',
        `${label} · Staff records only; the bot does not message the player automatically.`,
      )
      return true
    } catch (caught) {
      setWarnings(snapshot)
      toast.error(
        'Could not record the warning.',
        caught instanceof Error ? caught.message : undefined,
      )
      return false
    } finally {
      setBusy(null)
    }
  }

  const submitWarning = async () => {
    const target = aliases.find((entry) => String(entry.id) === warningId)
    if (!target) {
      toast.warn('Pick a player', 'Choose who the warning is for.')
      return
    }
    const saved = await recordWarning(target.discord_id, warningReason, target.alias_name)
    if (saved) setWarningModalOpen(false)
  }

  const warnFromRowModal = async () => {
    if (!rowModal || rowModal.discordId === null) return
    await recordWarning(
      rowModal.discordId,
      rowWarnReason,
      playerLabel(rowModal.alias, aliases, rowModal.discordId),
    )
  }

  const removeWarning = async (warning: Warning) => {
    const snapshot = warnings
    setWarnings((current) => current.filter((item) => item.id !== warning.id))
    try {
      await deleteWarning(createClient(), guildId, warning.id)
      toast.success('Warning removed.', 'It is deleted from this server’s warning list.')
    } catch (caught) {
      setWarnings(snapshot)
      toast.error(
        'Could not remove the warning.',
        caught instanceof Error ? caught.message : undefined,
      )
    }
  }

  const saveSettings = async () => {
    setBusy('settings')
    try {
      await saveWarSettings(createClient(), guildId, {
        attacks_required: settings.attacks_required,
        exempt_absent: settings.exempt_absent,
      })
      toast.success(
        'War settings saved.',
        `Every team in this server now needs ${settings.attacks_required} attacks per player to count as complete.`,
      )
    } catch (caught) {
      toast.error(
        'Could not save war settings.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setBusy(null)
    }
  }

  const saveTeamRole = async () => {
    if (!channelId || !war) return
    const roleId = teamRole.trim()
    if (roleId && !isSnowflake(roleId)) {
      toast.warn('Check the role ID', 'Enter a valid Discord role ID (17–20 digits), or leave it empty.')
      return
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
      toast.error(
        'Could not save the team role.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setBusy(null)
    }
  }

  /* A dashboard label only: the war start, phase and clock stay Discord's. */
  const startWarNameEdit = () => {
    setNameDraft(warName ?? '')
    setEditingName(true)
  }

  const saveWarName = async () => {
    if (!channelId || !war || !war.war_start) return
    setBusy('war-name')
    try {
      const name = normaliseWarName(nameDraft)
      // Bind the label to this war's start, so the next war on the channel starts unnamed.
      await updateWar(createClient(), channelId, {
        name,
        name_war_start: name ? war.war_start : null,
      })
      setWar(await getWar(createClient(), channelId))
      setEditingName(false)
      toast.success(name ? 'War name saved.' : 'War name cleared.')
    } catch (caught) {
      toast.error(
        'Could not save the war name.',
        caught instanceof Error ? caught.message : undefined,
      )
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
          warStart: war?.war_start ?? null,
        },
        null,
      )
      setWarnings(await listWarnings(createClient(), guildId))
      toast.success(
        `${row.alias} will be pinged.`,
        'The bot posts an @mention in this war channel within about 20 seconds.',
      )
    } catch (caught) {
      toast.error(
        'Could not send the warning ping.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setPinging(null)
    }
  }

  /* Issue a pending warning from the persistent list: queue the post-war ping, flip the row. */
  const issueWarningFromList = async (warning: Warning) => {
    const key = `warning:${warning.id}`
    setPinging(key)
    try {
      await issueWarning(createClient(), guildId, warning, null)
      setWarnings(await listWarnings(createClient(), guildId))
      toast.success(
        `Warning issued to ${playerLabel(warning.alias_name, aliases, warning.discord_id)}.`,
        'The bot posts the ping in that war’s channel within about 20 seconds, even after the war ended.',
      )
    } catch (caught) {
      toast.error(
        'Could not issue the warning.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setPinging(null)
    }
  }

  /* Re-queue a ping the bot skipped or failed to deliver, then reload its new delivery state. */
  const retryWarningDelivery = async (warning: Warning) => {
    const key = `warning:retry:${warning.id}`
    setPinging(key)
    try {
      await retryWarningPing(createClient(), warning, null)
      setWarnings(await listWarnings(createClient(), guildId))
      toast.success(
        'Warning ping re-queued.',
        'The bot retries that war’s channel within about 20 seconds.',
      )
    } catch (caught) {
      toast.error(
        'Could not retry the warning ping.',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setPinging(null)
    }
  }

  /* --------------------------------------------------------------- tables */

  const attendanceColumns: Column<AttendanceRow>[] = (() => {
    const columns: Column<AttendanceRow>[] = [
      {
        key: 'player',
        header: 'Player',
        sortable: true,
        value: (row) => playerLabel(row.alias, aliases, row.discordId),
        cell: (row) => {
          const key = rowKey(row)
          const showPing =
            warWindow.active &&
            isStaff &&
            row.discordId !== null &&
            (row.status === 'partial' || row.status === 'none')
          return (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate text-slate-200">
                {playerLabel(row.alias, aliases, row.discordId)}
              </span>
              {row.onMissingList ? (
                <span className="shrink-0 text-[11px] text-warn-300">listed</span>
              ) : null}
              {showPing ? (
                <WarAliasPingButton
                  alias={row.alias}
                  busy={pinging === key}
                  onClick={() => void pingFromRow(row)}
                />
              ) : null}
            </span>
          )
        },
      },
      {
        key: 'attacks',
        header: 'Attacks',
        align: 'right',
        sortable: true,
        value: (row) => row.attacks,
        cell: (row) => (
          <span className="data-mono text-[12.5px] text-slate-300">
            {row.attacks}/{row.required}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        value: (row) => row.status,
        cell: (row) => {
          const meta = ATTENDANCE_STATUS[row.status]
          return (
            <Badge tone={meta.tone} dot>
              {meta.label}
            </Badge>
          )
        },
      },
    ]

    if (canManage && warWindow.active) {
      columns.push({
        key: 'actions',
        header: 'Actions',
        align: 'right',
        cell: (row) => (
          <span className="flex items-center justify-end gap-1" data-row-ignore>
            <button
              type="button"
              onClick={() => {
                setRowWarnOpen(false)
                setRowWarnReason('')
                setRowModal(row)
              }}
              aria-label={`Actions for ${playerLabel(row.alias, aliases, row.discordId)}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-slate-500 transition-colors hover:border-white/[0.14] hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
            </button>
            {row.onMissingList ? (
              <button
                type="button"
                onClick={() => void removeMissing([row])}
                aria-label={`Remove ${row.alias} from the missing list`}
                className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-slate-500 transition-colors hover:border-white/[0.14] hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </span>
        ),
      })
    }
    return columns
  })()

  const ratingColumns: Column<RatingRow>[] = [
      {
        key: 'rank',
        header: '#',
        value: (row) => rankedRatings.findIndex((entry) => ratingKey(entry) === ratingKey(row)) + 1,
        cell: (row) => (
          <span className="data-mono text-[11.5px] text-slate-600">
            {rankedRatings.findIndex((entry) => ratingKey(entry) === ratingKey(row)) + 1}
          </span>
        ),
      },
      {
        key: 'player',
        header: 'Player',
        sortable: true,
        value: (row) => playerLabel(row.alias, aliases, row.discordId),
        cell: (row) => (
          <span className="truncate text-slate-200">
            {playerLabel(row.alias, aliases, row.discordId)}
          </span>
        ),
      },
      {
        key: 'score',
        header: 'Score',
        sortable: true,
        value: (row) => row.score,
        cell: (row) => (
          <span className="flex items-center gap-2">
            <span className="data-mono text-[13px] text-slate-100">{row.score}</span>
            <Badge tone={gradeTone(row.grade)}>{row.grade}</Badge>
          </span>
        ),
      },
      {
        key: 'attacks',
        header: 'Attacks',
        align: 'right',
        sortable: true,
        value: (row) => row.attacks,
        cell: (row) => (
          <span className="data-mono text-[12.5px] text-slate-400">
            {row.attacks}/{row.required}
          </span>
        ),
      },
  ]

  /** A staff member's roster alias when they have one; Discord ids are not shown to staff. */
  const staffLabel = (id: Id | null | undefined): string | null => {
    if (id === null || id === undefined || String(id).trim() === '') return null
    const match = aliases.find((alias) => String(alias.discord_id) === String(id))
    return match?.alias_name ?? 'a staff member'
  }

  const warningColumns: Column<Warning>[] = (() => {
    const columns: Column<Warning>[] = [
      {
        key: 'player',
        header: 'Player',
        sortable: true,
        // The row keeps its own alias snapshot, so a renamed player still shows the war's name.
        value: (warning) => playerLabel(warning.alias_name, aliases, warning.discord_id),
        cell: (warning) => (
          <span className="truncate text-slate-200">
            {playerLabel(warning.alias_name, aliases, warning.discord_id)}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        value: (warning) => warningStatusRank(warning.status),
        cell: (warning) => {
          const meta = warningStatusMeta(warning.status)
          const cleared = (warning.status ?? '').trim().toLowerCase() === 'cleared'
          return (
            <span className="flex flex-col gap-0.5">
              <Badge tone={meta.tone} dot={meta.label === 'Pending'}>
                {meta.label}
              </Badge>
              {cleared ? (
                <span className="text-[11.5px] leading-4 text-slate-500">
                  {warning.cleared_reason?.trim() || 'Cleared by staff'}
                  {staffLabel(warning.cleared_by) ? ` · ${staffLabel(warning.cleared_by)}` : ''}
                </span>
              ) : null}
            </span>
          )
        },
      },
      {
        key: 'delivery',
        header: 'Delivery',
        cell: (warning) => {
          const ping = warningPingMeta(warning.ping_status)
          if (!ping) return <span className="text-[12px] text-slate-600">—</span>
          const reason = warning.ping_status_reason?.trim()
          return (
            <span className="flex flex-col gap-0.5">
              <Badge tone={ping.tone}>{ping.label}</Badge>
              {reason ? (
                <span className="text-[12px] leading-4 text-slate-500">{reason}</span>
              ) : null}
            </span>
          )
        },
      },
      {
        key: 'attacks',
        header: 'Attacks',
        align: 'right',
        sortable: true,
        value: (warning) => warning.attacks ?? -1,
        cell: (warning) => (
          <span className="data-mono text-[12.5px] text-slate-300">
            {warning.attacks === null || warning.attacks === undefined
              ? '—'
              : `${warning.attacks}/${warning.required ?? '—'}`}
          </span>
        ),
      },
      {
        key: 'reason',
        header: 'Reason',
        sortable: true,
        value: (warning) => warning.reason ?? '',
        cell: (warning) => (
          <span className="text-slate-400">{warning.reason?.trim() || 'No reason recorded'}</span>
        ),
      },
      {
        key: 'created',
        header: 'Recorded',
        align: 'right',
        sortable: true,
        value: (warning) => (warning.created_at ? new Date(warning.created_at).getTime() : 0),
        cell: (warning) => (
          <span className="data-mono text-[11.5px] text-slate-500">
            {formatDateTime(warning.created_at)}
          </span>
        ),
      },
    ]
    if (isStaff) {
      columns.push({
        key: 'actions',
        header: 'Actions',
        align: 'right',
        cell: (warning) => {
          const player = playerLabel(warning.alias_name, aliases, warning.discord_id)
          const pending = (warning.status ?? '').trim().toLowerCase() === 'pending'
          return (
            <span className="flex items-center justify-end gap-1" data-row-ignore>
              {pending ? (
                <WarIssueWarningButton
                  player={player}
                  busy={pinging === `warning:${warning.id}`}
                  onClick={() => void issueWarningFromList(warning)}
                />
              ) : null}
              {(warning.status ?? '').trim().toLowerCase() !== 'cleared' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setClearTarget(warning)
                    setClearReason(ATTACKED_IN_GAME_REASON)
                  }}
                  loading={busy === `clear:${warning.id}`}
                >
                  Clear
                </Button>
              ) : null}
              {warningPingRetryable(warning.ping_status) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void retryWarningDelivery(warning)}
                  loading={pinging === `warning:retry:${warning.id}`}
                >
                  Retry
                </Button>
              ) : null}
              <button
                type="button"
                onClick={() => void removeWarning(warning)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                aria-label={`Delete warning for ${player}`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </span>
          )
        },
      })
    }
    return columns
  })()

  const logColumns: Column<WarLog>[] = [
      {
        key: 'player',
        header: 'Player',
        sortable: true,
        value: (log) => playerLabel(log.player_name, aliases, log.discord_id),
        cell: (log) => (
          <span className="truncate text-slate-200">
            {playerLabel(log.player_name, aliases, log.discord_id)}
          </span>
        ),
      },
      {
        key: 'attacks',
        header: 'Attacks',
        align: 'right',
        sortable: true,
        value: (log) => log.attacks,
        cell: (log) => (
          <span
            className={`data-mono text-[13px] ${
              log.attacks > 0 ? 'text-sage-300' : 'text-danger-300'
            }`}
          >
            {log.attacks > 0 ? `+${log.attacks}` : log.attacks}
          </span>
        ),
      },
      {
        key: 'source',
        header: 'Source',
        sortable: true,
        value: (log) => sourceLabel(log.source),
        cell: (log) => <span className="text-slate-400">{sourceLabel(log.source)}</span>,
      },
      {
        key: 'when',
        header: 'When',
        align: 'right',
        sortable: true,
        value: (log) => (log.created_at ? new Date(log.created_at).getTime() : 0),
        cell: (log) => (
          <span className="data-mono text-[11.5px] text-slate-500">
            {formatDateTime(log.created_at)}
          </span>
        ),
      },
  ]

  const attendanceRowsByStatus = useMemo(
    () => (statusFilter ? attendance.rows.filter((row) => row.status === statusFilter) : attendance.rows),
    [attendance.rows, statusFilter],
  )

  const attendanceTable = useDataTable<AttendanceRow>({
    rows: attendanceRowsByStatus,
    columns: attendanceColumns,
    getRowId: (row) => rowKey(row),
    searchKeys: (row) => playerLabel(row.alias, aliases, row.discordId),
  })

  const ratingsRowsByGrade = useMemo(
    () => (gradeFilter ? rankedRatings.filter((row) => row.grade === gradeFilter) : rankedRatings),
    [rankedRatings, gradeFilter],
  )

  const ratingsTable = useDataTable<RatingRow>({
    rows: ratingsRowsByGrade,
    columns: ratingColumns,
    getRowId: (row) => ratingKey(row),
    searchKeys: (row) => playerLabel(row.alias, aliases, row.discordId),
  })

  const warningsTable = useDataTable<Warning>({
    rows: warnings,
    columns: warningColumns,
    getRowId: (warning) => warning.id,
    searchKeys: (warning) =>
      `${playerLabel(warning.alias_name, aliases, warning.discord_id)} ${warning.reason ?? ''} ${
        warningStatusMeta(warning.status).label
      }`,
  })

  const logRowsBySource = useMemo(
    () => (logSourceFilter ? warLogs.filter((log) => log.source === logSourceFilter) : warLogs),
    [warLogs, logSourceFilter],
  )

  const logTable = useDataTable<WarLog>({
    rows: logRowsBySource,
    columns: logColumns,
    getRowId: (log) => log.id,
    searchKeys: (log) => playerLabel(log.player_name, aliases, log.discord_id),
  })

  const logSources = useMemo(() => {
    const sources = new Set<string>()
    for (const log of warLogs) sources.add(log.source)
    return Array.from(sources)
  }, [warLogs])

  const selectedAttendanceRows = useMemo(
    () => attendance.rows.filter((row) => attendanceTable.selectedIds.has(rowKey(row))),
    [attendance.rows, attendanceTable.selectedIds],
  )
  const selectedRatingRows = useMemo(
    () => rankedRatings.filter((row) => ratingsTable.selectedIds.has(ratingKey(row))),
    [rankedRatings, ratingsTable.selectedIds],
  )

  const bulkRemovable = selectedAttendanceRows.filter((row) => row.onMissingList)

  const tabs = [
    { id: 'attendance', label: 'Attendance', count: attendance.rows.length },
    { id: 'ratings', label: 'Ratings', count: rankedRatings.length },
    { id: 'warnings', label: 'Warnings', count: warnings.length },
    ...(canManage ? [{ id: 'log', label: 'Log', count: warLogs.length }] : []),
  ]
  const activeTab = tabs.some((entry) => entry.id === tab) ? tab : 'attendance'

  const warSpanMs =
    warWindow.start && warWindow.warEnd
      ? Math.max(1, warWindow.warEnd.getTime() - warWindow.start.getTime())
      : 48 * 3600_000
  const warProgress =
    warWindow.start && warWindow.warEnd
      ? Math.min(
          100,
          Math.max(0, ((now.getTime() - warWindow.start.getTime()) / warSpanMs) * 100),
        )
      : 0
  const warTotalHours = Math.round(warSpanMs / 3_600_000)
  const warDefenceHours =
    warWindow.start && warWindow.defenceEnd
      ? Math.max(
          1,
          Math.round((warWindow.defenceEnd.getTime() - warWindow.start.getTime()) / 3_600_000),
        )
      : 24

  if (loading) {
    return (
      <div>
        <PageHeader title="War" description="War clock, attendance and staff records" />
        <div className="space-y-4">
          <div className="surface p-5">
            <Skeleton lines={6} />
          </div>
          <div className="surface p-5">
            <Skeleton lines={8} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        title="War"
        description="War clock, attendance and staff records"
        actions={
          <div className="flex items-center gap-2">
            {availableChannels.length > 0 ? (
              <div className="relative">
                <select
                  value={channelId || ''}
                  onChange={(e) => router.push(`?channel=${e.target.value}`)}
                  aria-label="War channel"
                  className="field h-9 w-auto max-w-[190px] appearance-none rounded-sm pl-3 pr-8 text-[13px] text-slate-200 sm:max-w-[260px]"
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
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => load('refresh')}
              loading={refreshing}
              aria-label="Refresh war data"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
        }
      />

      {feedback ? (
        <Alert tone="red" className="mb-4" title="Could not load war data">
          <span className="flex flex-wrap items-center gap-3">
            {feedback}
            <Button variant="secondary" size="sm" onClick={() => load()}>
              Try again
            </Button>
          </span>
        </Alert>
      ) : null}

      <div className="grid grid-cols-12 gap-4 lg:items-start">
        {/* Main column: the board, then the tabbed report surfaces. min-w-0 keeps the rating
            table's min-content from widening the grid track on a phone. */}
        <div className="col-span-12 min-w-0 space-y-4 xl:col-span-8">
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
                    <Badge tone="purple" dot>
                      {warPhaseLabel(warWindow.phase)}
                    </Badge>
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
                        {editingName ? (
                          <form
                            className="mb-2 flex flex-wrap items-center gap-2"
                            onSubmit={(event) => {
                              event.preventDefault()
                              void saveWarName()
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') setEditingName(false)
                            }}
                          >
                            <TextInput
                              value={nameDraft}
                              onChange={(event) => setNameDraft(event.target.value)}
                              maxLength={WAR_NAME_MAX}
                              placeholder="Name this war"
                              aria-label="War name"
                              autoFocus
                              className="h-9 w-[220px]"
                            />
                            <Button type="submit" size="sm" loading={busy === 'war-name'}>
                              Save name
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setEditingName(false)}
                            >
                              Cancel
                            </Button>
                          </form>
                        ) : warName || (canManage && war.war_start) ? (
                          <div className="mb-2 flex min-w-0 items-center gap-1.5">
                            <h2
                              className={`truncate text-[18px] font-semibold ${
                                warName ? 'text-slate-100' : 'text-slate-500'
                              }`}
                            >
                              {warName ?? 'Untitled war'}
                            </h2>
                            {canManage && war.war_start ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={startWarNameEdit}
                                aria-label="Edit war name"
                                title="Name this war. The dates and war clock stay on the Discord war."
                                className="px-1.5"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden />
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                        {warWindow.active ? (
                          <LiveTimer endTime={warWindow.warEnd} />
                        ) : (
                          // Ended war (even if the row still says is_active): a stopped clock,
                          // never a LiveTimer stuck ticking at 00:00:00.
                          <div className="flex items-baseline gap-2 text-slate-500">
                            <RollingClock secondsLeft={0} size="lg" />
                            <span className="mono-label text-slate-500">ended</span>
                          </div>
                        )}
                        <p className="mono-label mt-2 text-slate-500">
                          {warWindow.active ? (
                            <>
                              {warWindow.phaseEnd
                                ? `Phase ends ${formatDateTime(warWindow.phaseEnd)}`
                                : 'Phase end not set'}
                              {warWindow.warEnd
                                ? ` / war clock ${formatDuration(
                                    warWindow.warEnd.getTime() - now.getTime(),
                                  )} left`
                                : ''}
                            </>
                          ) : (
                            <>
                              Ended {formatDateTime(warWindow.warEnd)} / start the next one with{' '}
                              <span className="data-mono text-slate-400">
                                !war defence ends 24h
                              </span>
                            </>
                          )}
                        </p>

                        <div className="mt-5">
                          <div className="mb-2 flex items-center justify-between">
                            <span
                              className={`mono-label ${
                                warWindow.phase === 'defence'
                                  ? 'text-steel-300'
                                  : 'text-slate-600'
                              }`}
                            >
                              Defence / {warDefenceHours}h
                            </span>
                            <span
                              className={`mono-label ${
                                warWindow.phase === 'attack'
                                  ? 'text-accent-400'
                                  : 'text-slate-600'
                              }`}
                            >
                              Attack / {warTotalHours - warDefenceHours}h
                            </span>
                          </div>
                          <div
                            className="rail"
                            style={{
                              gridTemplateColumns: `${warDefenceHours}fr ${warTotalHours - warDefenceHours}fr`,
                            }}
                            aria-hidden
                          >
                            <span className="rail__seg rail__seg--defence" />
                            <span className="rail__seg rail__seg--attack" />
                            <span
                              className="rail__marker"
                              style={{ '--p': warProgress } as CSSProperties}
                            />
                          </div>
                          <div className="mt-2 flex items-center justify-between">
                            <span className="mono-label text-slate-600">{warTotalHours}h left</span>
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
                          <p className="board-count__value mt-1 text-steel-400">
                            {excused.length}
                          </p>
                        </div>
                        <div className="board-count">
                          <p
                            className="mono-label text-slate-500"
                            title="Players with at least one logged attack"
                          >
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

              {war ? (
                <>
                  <Tabs
                    tabs={tabs}
                    active={activeTab}
                    onChange={(id) => setTab(id as WarTab)}
                    ariaLabel="War views"
                  />

                  {activeTab === 'attendance' ? (
                    <div className="space-y-4" role="tabpanel" aria-label="Attendance">
                      {!settings.exempt_absent && excused.length > 0 ? (
                        <div className="border border-white/[0.08] border-l-2 border-l-warn-500/70 bg-white/[0.015] px-3.5 py-2.5">
                          <p className="text-[12.5px] font-medium text-warn-300">
                            Absences are not exempt for this server
                          </p>
                          <p className="mt-0.5 text-[12.5px] leading-5 text-slate-400">
                            {excused.length} player{excused.length === 1 ? ' is' : 's are'} on the
                            excused list but still count toward the roster. Turn on “excused players
                            are exempt” in war settings, or remove the entries from the absent list.
                          </p>
                        </div>
                      ) : null}

                      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                        <ChartFrame
                          title="Attacks logged over the war"
                          description="Hourly bins from the war start"
                          summary={
                            <>
                              <span className="data-mono text-slate-300">{attackChartTotal}</span>{' '}
                              attacks · {warLogs.filter((log) => log.attacks > 0).length} reports in
                              view
                            </>
                          }
                          footer="Most recent 25 reports. Positive reports only; staff undos are in the Log tab."
                        >
                          <BarChart
                            data={attackChart}
                            height={150}
                            tone="purple"
                            ariaLabel="Attacks logged per hour since the war started"
                          />
                        </ChartFrame>

                        <ChartFrame
                          title="Attendance"
                          description={`${required} attacks required per player`}
                          summary={
                            <>
                              <span className="data-mono text-slate-300">
                                {reportedCount}/{attendance.summary.total}
                              </span>{' '}
                              reported ·{' '}
                              <span className="data-mono text-warn-300">
                                {attendance.summary.none}
                              </span>{' '}
                              not reported
                            </>
                          }
                        >
                          <BreakdownBar
                            segments={attendanceSegments}
                            ariaLabel="Attendance composition: done, partial, not reported, excused"
                          />
                          <p className="mt-3 text-[11.5px] leading-4 text-slate-500">
                            {attendance.summary.excused > 0
                              ? `${attendance.summary.excused} excused ${
                                  settings.exempt_absent ? 'and not counted as missing' : 'but still counted'
                                }.`
                              : 'No excused players for this war.'}
                          </p>
                        </ChartFrame>
                      </div>

                      <Card>
                        <CardHeader
                          title="Attendance"
                          description={
                            hasRoster
                              ? 'Team roster, folded by Discord user'
                              : 'No team roster — every alias in the server is listed'
                          }
                          action={
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setWarningId('')
                                setWarningReason('')
                                setWarningModalOpen(true)
                              }}
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden />
                              Add warning
                            </Button>
                          }
                        />
                        <DataToolbar
                          query={attendanceTable.query}
                          onQueryChange={attendanceTable.setQuery}
                          placeholder="Search players"
                          filters={[
                            {
                              id: 'status',
                              label: 'status',
                              value: statusFilter,
                              options: [
                                { value: '', label: 'All statuses' },
                                { value: 'none', label: 'Not reported' },
                                { value: 'partial', label: 'Partial' },
                                { value: 'done', label: 'Done' },
                                { value: 'excused', label: 'Excused' },
                              ],
                              onChange: setStatusFilter,
                            },
                          ]}
                          resultCount={attendanceTable.rows.length}
                          totalCount={attendanceTable.totalCount}
                          actions={
                            canManage && warWindow.active && aliasesWithoutRow.length > 0 ? (
                              <div className="flex items-center gap-1.5" data-row-ignore>
                                <div className="w-[170px]">
                                <Select
                                  value={missingAlias}
                                  onChange={(event) => setMissingAlias(event.target.value)}
                                  aria-label="Add someone not in this list"
                                  className="h-8 py-1 text-[12.5px]"
                                >
                                  <option value="" disabled>
                                    Add someone not listed
                                  </option>
                                  {aliasesWithoutRow.map((alias) => (
                                    <option key={alias.id} value={alias.alias_name.toLowerCase()}>
                                      {alias.alias_name}
                                    </option>
                                  ))}
                                </Select>
                                </div>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={!missingAlias}
                                  onClick={() =>
                                    void addMissing({ alias: missingAlias, discordId: null })
                                  }
                                  loading={busy === 'missing' && rowModal === null}
                                >
                                  Add
                                </Button>
                              </div>
                            ) : undefined
                          }
                        />
                        {attendanceTable.selectedIds.size > 0 ? (
                          <BulkBar
                            count={attendanceTable.selectedIds.size}
                            onClear={attendanceTable.clearSelection}
                          >
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                void addManyToMissing(
                                  selectedAttendanceRows.map((row) => ({
                                    alias: row.alias,
                                    discordId: row.discordId,
                                  })),
                                )
                              }
                              loading={busy === 'missing'}
                            >
                              Add to missing
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={bulkRemovable.length === 0}
                              onClick={() => setConfirmBulkRemove(true)}
                            >
                              Remove from missing
                            </Button>
                          </BulkBar>
                        ) : null}
                        <DataTable
                          rows={attendanceTable.rows}
                          columns={attendanceColumns}
                          getRowId={(row) => rowKey(row)}
                          selectable={canManage && warWindow.active}
                          selectedIds={attendanceTable.selectedIds}
                          onSelectedChange={attendanceTable.setSelectedIds}
                          density="compact"
                          ariaLabel="War attendance"
                          query={attendanceTable.query}
                          onClearQuery={() => attendanceTable.setQuery('')}
                          empty={
                            <EmptyState
                              title={aliases.length === 0 ? 'No aliases yet' : 'No players in this roster'}
                              description={
                                aliases.length === 0
                                  ? 'Players show by alias, not Discord ID. Add them with !alias add @user <name>, then refresh.'
                                  : 'No player in this team’s roster has an alias yet. Add one on the Aliases page.'
                              }
                              action={
                                <Link
                                  href={`/dashboard/${guildId}/aliases`}
                                  className={buttonClass('secondary', 'sm')}
                                >
                                  Open aliases
                                </Link>
                              }
                            />
                          }
                        />
                      </Card>
                    </div>
                  ) : null}

                  {activeTab === 'ratings' ? (
                    <div role="tabpanel" aria-label="Ratings">
                      <Card>
                        <CardHeader
                          title="Team rating"
                          description={`${rankedRatings.length} ranked · score is capped at the required attacks`}
                        />
                        <DataToolbar
                          query={ratingsTable.query}
                          onQueryChange={ratingsTable.setQuery}
                          placeholder="Search players"
                          filters={[
                            {
                              id: 'grade',
                              label: 'grade',
                              value: gradeFilter,
                              options: [
                                { value: '', label: 'All grades' },
                                { value: 'A+', label: 'A+' },
                                { value: 'A', label: 'A' },
                                { value: 'B', label: 'B' },
                                { value: 'C', label: 'C' },
                                { value: 'D', label: 'D' },
                              ],
                              onChange: setGradeFilter,
                            },
                          ]}
                          resultCount={ratingsTable.rows.length}
                          totalCount={ratingsTable.totalCount}
                        />
                        {ratingsTable.selectedIds.size > 0 ? (
                          <BulkBar
                            count={ratingsTable.selectedIds.size}
                            onClear={ratingsTable.clearSelection}
                          >
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                void addManyToMissing(
                                  selectedRatingRows.map((row) => ({
                                    alias: row.alias,
                                    discordId: row.discordId,
                                  })),
                                )
                              }
                              loading={busy === 'missing'}
                            >
                              Add to missing
                            </Button>
                          </BulkBar>
                        ) : null}
                        <DataTable
                          rows={ratingsTable.rows}
                          columns={ratingColumns}
                          getRowId={(row) => ratingKey(row)}
                          selectable={canManage && warWindow.active}
                          selectedIds={ratingsTable.selectedIds}
                          onSelectedChange={ratingsTable.setSelectedIds}
                          density="compact"
                          ariaLabel="Team war rating"
                          query={ratingsTable.query}
                          onClearQuery={() => ratingsTable.setQuery('')}
                          empty={
                            <EmptyState
                              title="No rating yet"
                              description="Attack counts appear here after players report for this team."
                              action={
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => void load('refresh')}
                                >
                                  Refresh ratings
                                </Button>
                              }
                            />
                          }
                        />
                        {excusedRatings.length > 0 ? (
                          <div className="border-t border-white/[0.07] px-5 pb-4 pt-3">
                            <p className="mono-label">Excused ({excusedRatings.length})</p>
                            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                              {excusedRatings.map((row) => (
                                <Badge key={ratingKey(row)} tone="blue">
                                  {playerLabel(row.alias, aliases, row.discordId)}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </Card>
                    </div>
                  ) : null}

                  {activeTab === 'warnings' ? (
                    <div role="tabpanel" aria-label="Warnings">
                      <Card>
                        <CardHeader
                          title="Warnings"
                          description={
                            isStaff
                              ? 'Pending warnings from ended wars first — issue one to ping the player in the team war channel'
                              : 'Warnings issued for this server'
                          }
                          action={
                            isStaff ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setWarningId('')
                                  setWarningReason('')
                                  setWarningModalOpen(true)
                                }}
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden />
                                Add warning
                              </Button>
                            ) : undefined
                          }
                        />
                        <DataToolbar
                          query={warningsTable.query}
                          onQueryChange={warningsTable.setQuery}
                          placeholder="Search player or reason"
                          resultCount={warningsTable.rows.length}
                          totalCount={warningsTable.totalCount}
                        />
                        <DataTable
                          rows={warningsTable.rows}
                          columns={warningColumns}
                          getRowId={(warning) => warning.id}
                          density="compact"
                          ariaLabel="Recorded warnings"
                          query={warningsTable.query}
                          onClearQuery={() => warningsTable.setQuery('')}
                          empty={
                            <EmptyState
                              title="No warnings yet"
                              description={
                                isStaff
                                  ? 'When a war ends, every player still missing attacks is added here as Pending. Issue a warning to have the bot ping them in their team war channel, even after the war ended.'
                                  : 'Players still missing attacks when a war ends appear here once staff issue a warning.'
                              }
                              action={
                                isStaff ? (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => setWarningModalOpen(true)}
                                  >
                                    Record the first warning
                                  </Button>
                                ) : undefined
                              }
                            />
                          }
                        />
                      </Card>
                    </div>
                  ) : null}

                  {activeTab === 'log' && canManage ? (
                    <div role="tabpanel" aria-label="Attack log">
                      <Card>
                        <CardHeader
                          title="Attack log"
                          description={`${warLogs.length} reports since the war started`}
                        />
                        <DataToolbar
                          query={logTable.query}
                          onQueryChange={logTable.setQuery}
                          placeholder="Search players"
                          filters={
                            logSources.length > 0
                              ? [
                                  {
                                    id: 'source',
                                    label: 'source',
                                    value: logSourceFilter,
                                    options: [
                                      { value: '', label: 'All sources' },
                                      ...logSources.map((source) => ({
                                        value: source,
                                        label: sourceLabel(source),
                                      })),
                                    ],
                                    onChange: setLogSourceFilter,
                                  },
                                ]
                              : undefined
                          }
                          resultCount={logTable.rows.length}
                          totalCount={logTable.totalCount}
                        />
                        <DataTable
                          rows={logTable.rows}
                          columns={logColumns}
                          getRowId={(log) => log.id}
                          density="compact"
                          ariaLabel="War attack log"
                          query={logTable.query}
                          onClearQuery={() => logTable.setQuery('')}
                          empty={
                            <EmptyState
                              title="No attack reports logged"
                              description="The bot writes one row per report and per staff undo. Reports appear after players use the attack button."
                              action={
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => void load('refresh')}
                                >
                                  Refresh log
                                </Button>
                              }
                            />
                          }
                        />
                      </Card>
                    </div>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </div>

        {/* Right rail: server-wide settings, then the channel's team role. */}
        <div className="col-span-12 min-w-0 space-y-4 xl:col-span-4 xl:sticky xl:top-16">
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
                  hint={`${MIN_ATTACKS_REQUIRED}–${MAX_ATTACKS_REQUIRED} per player`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={MIN_ATTACKS_REQUIRED}
                      max={MAX_ATTACKS_REQUIRED}
                      value={settings.attacks_required}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          attacks_required: clampAttacksRequired(parseInt(e.target.value, 10)),
                        })
                      }
                      aria-label="Required attacks per player"
                      className="h-1 w-full accent-accent-500"
                    />
                    <span className="data-mono well flex h-9 w-10 shrink-0 items-center justify-center text-[14px] text-slate-100">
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
        </div>
      </div>

      {/* Row actions: the inline drawer is now a dialog so the data table can own the row. */}
      <Modal
        open={rowModal !== null}
        onClose={closeRowModal}
        title={
          rowModal
            ? `Actions · ${playerLabel(rowModal.alias, aliases, rowModal.discordId)}`
            : 'Player actions'
        }
        description="Everything here writes the same rows the bot reads."
        size="sm"
        footer={
          <Button variant="secondary" onClick={closeRowModal}>
            Close
          </Button>
        }
      >
        {rowModal ? (
          <div className="space-y-3">
            {rowModal.discordId === null ? (
              <Alert tone="amber" title="Add an alias first">
                {ADD_ALIAS_FIRST_LINE}
              </Alert>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void addMissing({ alias: rowModal.alias, discordId: rowModal.discordId })
                    }
                    disabled={addToMissingBlockReason(rowModal) !== null}
                    loading={busy === 'missing'}
                  >
                    Add to missing
                  </Button>
                  {isStaff ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setRowWarnOpen(false)
                        setRowAttackedOpen((open) => !open)
                        setRowAttackedCount(String(required || ''))
                      }}
                      aria-expanded={rowAttackedOpen}
                    >
                      Attacked in game
                    </Button>
                  ) : null}
                  {isStaff ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setRowWarnOpen((open) => !open)}
                      aria-expanded={rowWarnOpen}
                    >
                      Warn player
                    </Button>
                  ) : null}
                  {rowModal.onMissingList ? (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => void removeMissing([rowModal])}
                      loading={busy === 'missing'}
                    >
                      Remove from missing
                    </Button>
                  ) : null}
                  {isStaff && war?.is_active ? (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => setConfirmReset(true)}
                      disabled={busy === 'reset'}
                    >
                      Reset attacks
                    </Button>
                  ) : null}
                </div>
                {addToMissingBlockReason(rowModal) ? (
                  <p className="text-[11.5px] leading-4 text-slate-500">
                    Cannot add: {addToMissingBlockReason(rowModal)}
                  </p>
                ) : null}
                {isStaff && rowAttackedOpen ? (
                  <div className="space-y-2 border-t border-white/[0.07] pt-3">
                    <Field
                      label="Attacks done in the game"
                      hint="For a player who attacked but never told the bot. It credits the attacks, takes them off the missing list and clears the pending warning for this war."
                    >
                      <TextInput
                        inputMode="numeric"
                        value={rowAttackedCount}
                        onChange={(event) => setRowAttackedCount(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            if (rowModal) void recordAttackedInGame(rowModal)
                          }
                        }}
                        placeholder={String(required || 1)}
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        onClick={() => void recordAttackedInGame(rowModal)}
                        loading={busy === 'override'}
                      >
                        Record attacks
                      </Button>
                    </div>
                  </div>
                ) : null}
                {isStaff && rowWarnOpen ? (
                  <div className="space-y-2 border-t border-white/[0.07] pt-3">
                    <Field
                      label="Reason"
                      hint="Staff record only; the bot does not message the player."
                    >
                      <TextInput
                        value={rowWarnReason}
                        onChange={(event) => setRowWarnReason(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            void warnFromRowModal()
                          }
                        }}
                        placeholder="Missed attacks in the attack phase"
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        onClick={() => void warnFromRowModal()}
                        loading={busy === 'warning'}
                      >
                        Record warning
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </Modal>

      {/* Warning form: player + reason, out of the rail so it does not crowd the roster. */}
      <Modal
        open={warningModalOpen}
        onClose={() => setWarningModalOpen(false)}
        title="Record a warning"
        description="Staff records for this server. The bot does not message the player automatically."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setWarningModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submitWarning()} loading={busy === 'warning'}>
              Record warning
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Player" htmlFor="war-warning-player">
            <Select
              id="war-warning-player"
              value={warningId}
              onChange={(event) => setWarningId(event.target.value)}
            >
              <option value="" disabled>
                Select a player
              </option>
              {aliases.map((alias) => (
                <option key={alias.id} value={String(alias.id)}>
                  {alias.alias_name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reason" htmlFor="war-warning-reason" hint="Optional, but useful later.">
            <TextInput
              id="war-warning-reason"
              placeholder="Missed attacks"
              value={warningReason}
              onChange={(event) => setWarningReason(event.target.value)}
            />
          </Field>
          {aliases.length === 0 ? (
            <p className="text-[11.5px] leading-4 text-warn-300">
              No aliases yet — add players with !alias add first.
            </p>
          ) : null}
        </div>
      </Modal>

      {/* Clear a warning in place: the row stays, with who cleared it and why. */}
      <Modal
        open={clearTarget !== null}
        onClose={() => setClearTarget(null)}
        title={
          clearTarget
            ? `Clear warning for ${playerLabel(clearTarget.alias_name, aliases, clearTarget.discord_id)}?`
            : 'Clear warning'
        }
        description="Use this when the warning is wrong — most often because the player attacked in the game but never told the bot. The row stays in this list as history."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setClearTarget(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => clearTarget && void clearWarningRow(clearTarget)}
              loading={clearTarget !== null && busy === `clear:${clearTarget.id}`}
            >
              Clear warning
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field
            label="Why is it being cleared?"
            hint="Kept on the row beside the original reason, so the correction is auditable."
          >
            <TextInput
              value={clearReason}
              onChange={(event) => setClearReason(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (clearTarget) void clearWarningRow(clearTarget)
                }
              }}
              placeholder={ATTACKED_IN_GAME_REASON}
            />
          </Field>
          {clearTarget?.status === 'pending' ? (
            <p className="text-[11.5px] leading-4 text-slate-500">
              This one was never issued, so no ping goes out — and any ping still queued is dropped.
            </p>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmReset && rowModal !== null}
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          if (rowModal) void resetAttacks(rowModal)
        }}
        title={
          rowModal
            ? `Reset attacks for ${playerLabel(rowModal.alias, aliases, rowModal.discordId)}?`
            : 'Reset attacks?'
        }
        description="Every attack count for this player, under all of their aliases, goes back to 0. Their missing-list exclusion is cleared and, because this war is active, they go back on the missing list so the bot chases them again. Reports already in the log stay; this cannot be undone here."
        confirmLabel="Reset attacks"
        tone="danger"
        loading={busy === 'reset'}
      />

      <ConfirmDialog
        open={confirmBulkRemove}
        onClose={() => setConfirmBulkRemove(false)}
        onConfirm={() => {
          setConfirmBulkRemove(false)
          void removeMissing(bulkRemovable)
          attendanceTable.clearSelection()
        }}
        title={`Remove ${bulkRemovable.length} from the missing list?`}
        description="Their attack reports stay in the log. The bot stops chasing them on its next war check, and you can undo it straight away."
        confirmLabel="Remove from missing"
        tone="danger"
      />
    </div>
  )
}
