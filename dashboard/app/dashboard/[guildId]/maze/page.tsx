'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CalendarPlus,
  Check,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { FeatureOnlyPanel } from '@/components/staff-only'
import { Wheel } from '@/components/wheel-picker'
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
  Toggle,
} from '@/components/ui'
import { BarChart, type ChartDatum } from '@/components/charts'
import {
  DataTable,
  DataToolbar,
  useDataTable,
  type Column,
} from '@/components/data-table'
import { ConfirmDialog, Modal, Tabs } from '@/components/overlays'
import {
  addMazeEvent,
  cancelMazeEvent,
  confirmMazeEvent,
  deleteMazeSchedule,
  getActiveMazeEvent,
  getMazeSchedule,
  getMazeSettings,
  listMazeEvents,
  requestMazePing,
  saveMazeSchedule,
  saveMazeWindows,
} from '@/lib/data'
import { isPlayerAdmin } from '@/lib/player-data'
import { createClient } from '@/lib/supabase/client'
import {
  MAZE_DURATION_DAYS,
  MAZE_DURATION_HOURS,
  MAZE_WINDOW_PERCENTS,
  MAZE_WINDOWS,
  type MazeWindow,
} from '@/lib/constants'
import { discordIdFromSession } from '@/lib/discord'
import {
  currentMazeMoment,
  formatDateTime,
  formatDuration,
  isSnowflake,
  mazeMoments,
  nextMazeMoment,
  toDate,
} from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { useToast } from '@/lib/toast'
import type { MazeMoment } from '@/lib/format'
import type { MazeEvent, MazePingMention, MazeSchedule } from '@/lib/types'

const MENTION_OPTIONS: Array<{ value: MazePingMention; label: string }> = [
  { value: 'here', label: '@here' },
  { value: 'everyone', label: '@everyone' },
  { value: 'role', label: 'A role' },
  { value: 'none', label: 'No mention' },
]

const DAYS_LEFT = Array.from({ length: 8 }, (_, index) => index)
const HOURS = Array.from({ length: 24 }, (_, index) => index)
const MINUTES = Array.from({ length: 60 }, (_, index) => index)
const DAYS_AHEAD = Array.from({ length: 61 }, (_, index) => index)

const WINDOW_OPTIONS = [
  { id: 'first3', label: 'First 3 days' },
  { id: 'full', label: 'Full 7 days' },
]

/** Same rules the bot applies: ordered, inside the maze, real percentages. */
function validateWindows(windows: MazeWindow[]): string | null {
  if (!windows.length) return 'Add at least one discount window.'
  let previousEnd = 0
  for (const window of windows) {
    if (!Number.isFinite(window.start) || !Number.isFinite(window.end)) {
      return 'Every window needs a start and an end hour.'
    }
    if (window.start < previousEnd) {
      return `${window.percent} starts at ${window.start}h, before the previous discount ends at ${previousEnd}h.`
    }
    if (window.end <= window.start) {
      return `${window.percent} ends at ${window.end}h, not after its start.`
    }
    if (window.end > MAZE_DURATION_HOURS) {
      return `${window.percent} ends after the ${MAZE_DURATION_DAYS}-day maze.`
    }
    previousEnd = window.end
  }
  return null
}

const STATUS_META: Record<string, { label: string; tone: 'green' | 'amber' }> = {
  confirmed: { label: 'Confirmed', tone: 'green' },
  scheduled: { label: 'Predicted', tone: 'amber' },
}

type ScheduleState = 'live' | 'upcoming' | 'past'

interface ScheduleRow {
  id: string
  kind: 'discount' | 'gap'
  percent: string | null
  start: Date
  end: Date
  state: ScheduleState
}

/**
 * The maze as the player experiences it: discount spans and the discount-free spans between them.
 * The bot pings at the start of each discount span only, so the gaps are real schedule information.
 */
function buildScheduleRows(moments: MazeMoment[], now: Date): ScheduleRow[] {
  const rows: ScheduleRow[] = []
  let cursor: Date | null = null
  for (const moment of moments) {
    if (cursor && moment.start.getTime() > cursor.getTime()) {
      rows.push({
        id: `gap-${cursor.toISOString()}`,
        kind: 'gap',
        percent: null,
        start: cursor,
        end: moment.start,
        state:
          now.getTime() >= moment.start.getTime()
            ? 'past'
            : now.getTime() >= cursor.getTime()
              ? 'live'
              : 'upcoming',
      })
    }
    rows.push({
      id: moment.start.toISOString(),
      kind: 'discount',
      percent: moment.percent,
      start: moment.start,
      end: moment.end,
      state: moment.past ? 'past' : moment.active ? 'live' : 'upcoming',
    })
    cursor = moment.end
  }
  return rows
}

function rowStateLabel(row: ScheduleRow, now: Date): string {
  if (row.state === 'past') return 'Passed'
  if (row.state === 'live') {
    return `ends in ${formatDuration(row.end.getTime() - now.getTime())}`
  }
  return `in ${formatDuration(row.start.getTime() - now.getTime())}`
}

export default function MazePage() {
  const { guildId, guild, canUseFeature } = useGuild()
  const toast = useToast()
  const now = useNow(30_000)

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [event, setEvent] = useState<MazeEvent | null>(null)
  const [events, setEvents] = useState<MazeEvent[]>([])
  const [settings, setSettings] = useState<MazeSchedule | null>(null)
  const [savedWindows, setSavedWindows] = useState<MazeWindow[] | null>(null)
  const [windowDraft, setWindowDraft] = useState<MazeWindow[]>(MAZE_WINDOWS)
  const [pingPercent, setPingPercent] = useState('20%')
  const [discordId, setDiscordId] = useState<string | null>(null)
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false)

  const [channelId, setChannelId] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [mention, setMention] = useState<MazePingMention>('here')
  const [roleId, setRoleId] = useState('')

  const [leftDays, setLeftDays] = useState(7)
  const [leftHours, setLeftHours] = useState(0)
  const [leftMinutes, setLeftMinutes] = useState(0)

  const [aheadDays, setAheadDays] = useState(3)
  const [aheadHour, setAheadHour] = useState(16)
  const [aheadMinute, setAheadMinute] = useState(30)

  /* Presentation state: window tabs, table filters and the dialogs. */
  const [windowView, setWindowView] = useState('full')
  const [statusFilter, setStatusFilter] = useState('')
  const [calendarFilter, setCalendarFilter] = useState('')
  const [addCalendarOpen, setAddCalendarOpen] = useState(false)
  const [confirmRemoveAlerts, setConfirmRemoveAlerts] = useState(false)
  const [confirmResetLadder, setConfirmResetLadder] = useState(false)
  const [calendarRemove, setCalendarRemove] = useState<MazeEvent | null>(null)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') setLoading(true)
      setError(null)
      const supabase = createClient()
      try {
        const [active, all, row, ladder, session, admin] = await Promise.all([
          getActiveMazeEvent(supabase),
          listMazeEvents(supabase),
          getMazeSchedule(supabase, guildId),
          getMazeSettings(supabase),
          supabase.auth.getSession(),
          isPlayerAdmin(supabase),
        ])
        setEvent(active)
        setEvents(all)
        setSettings(row)
        setSavedWindows(ladder.windows)
        setWindowDraft(ladder.windows ?? MAZE_WINDOWS)
        setDiscordId(discordIdFromSession(session.data.session?.user))
        setIsPlatformAdmin(admin)
        setChannelId(row?.channel_id ? String(row.channel_id) : '')
        setEnabled(row?.ping_enabled_global ?? true)
        setMention(
          row?.ping_mention === 'everyone' ||
            row?.ping_mention === 'role' ||
            row?.ping_mention === 'none'
            ? row.ping_mention
            : 'here',
        )
        setRoleId(row?.ping_role_id ? String(row.ping_role_id) : '')
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not load the maze.')
      } finally {
        setLoading(false)
      }
    },
    [guildId],
  )

  useEffect(() => {
    void load()
  }, [load])

  const eventStart = toDate(event?.event_start)
  const eventEnd = toDate(event?.event_end)
  const ladder = savedWindows ?? MAZE_WINDOWS
  const moments = useMemo(() => mazeMoments(eventStart, now, ladder), [eventStart, now, ladder])
  const liveMoment = currentMazeMoment(moments)
  const upcoming = nextMazeMoment(moments)

  const scheduleRows = useMemo(
    () => buildScheduleRows(moments, now),
    [moments, now],
  )
  const visibleRows = useMemo(
    () =>
      windowView === 'first3' && eventStart
        ? scheduleRows.filter(
            (row) => row.start.getTime() - eventStart.getTime() < 3 * 24 * 3_600_000,
          )
        : scheduleRows,
    [scheduleRows, windowView, eventStart],
  )

  const windowChart = useMemo<ChartDatum[]>(
    () =>
      ladder.map((window) => ({
        label: window.percent,
        value: Math.max(0, window.end - window.start),
        sublabel: `${window.start}–${window.end}h after the start`,
      })),
    [ladder],
  )
  const discountedHours = useMemo(
    () => ladder.reduce((total, window) => total + Math.max(0, window.end - window.start), 0),
    [ladder],
  )

  // "The maze started" is entered as the in-game countdown, because that is what the
  // player can read; the start is the end minus the 7-day length.
  const remainingMinutes = leftDays * 1440 + leftHours * 60 + leftMinutes
  const estimatedEnd = new Date(now.getTime() + remainingMinutes * 60_000)
  const estimatedStart = new Date(
    estimatedEnd.getTime() - MAZE_DURATION_DAYS * 24 * 3600_000,
  )
  const estimatedMoments = mazeMoments(estimatedStart, now)
  const estimatedNext = nextMazeMoment(estimatedMoments)
  const needsCorrection = Boolean(
    event &&
      eventStart &&
      Math.abs(estimatedStart.getTime() - eventStart.getTime()) > 15 * 60_000,
  )

  const calendarStart = useMemo(() => {
    const start = new Date(now)
    start.setDate(start.getDate() + aheadDays)
    start.setHours(aheadHour, aheadMinute, 0, 0)
    return start
  }, [now, aheadDays, aheadHour, aheadMinute])
  const calendarEnd = new Date(calendarStart.getTime() + MAZE_DURATION_DAYS * 24 * 3600_000)

  const saveAlerts = async () => {
    if (channelId.trim() && !isSnowflake(channelId)) {
      setError('The alert channel must be a Discord channel ID (17–20 digits).')
      return
    }
    // maze_schedules.channel_id is NOT NULL in the live database, so fall back to the
    // server's configured maze channel instead of writing null.
    const resolvedChannel =
      channelId.trim() || (guild.maze_channel_id ? String(guild.maze_channel_id) : '')
    if (!resolvedChannel) {
      setError(
        'Pick an alert channel ID — or set this server\'s maze channel on the Server setup page first.',
      )
      return
    }
    if (mention === 'role' && roleId.trim() && !isSnowflake(roleId)) {
      setError('The ping role must be a Discord role ID (17–20 digits).')
      return
    }
    setBusy('alerts')
    setError(null)
    try {
      await saveMazeSchedule(createClient(), guildId, {
        channel_id: resolvedChannel,
        ping_enabled_global: enabled,
        ping_mention: mention,
        ping_role_id: roleId.trim() || null,
      })
      toast.success('Maze alerts saved.')
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the maze alerts.')
    } finally {
      setBusy(null)
    }
  }

  const removeAlerts = async () => {
    setConfirmRemoveAlerts(false)
    setBusy('remove')
    setError(null)
    try {
      await deleteMazeSchedule(createClient(), guildId)
      toast.success('Alerts off for this server.')
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not turn the alerts off.')
    } finally {
      setBusy(null)
    }
  }

  const confirmStart = async () => {
    if (remainingMinutes <= 0) {
      setError('Set the countdown you see in game, e.g. 6 days 21 hours 47 minutes.')
      return
    }
    if (remainingMinutes > (MAZE_DURATION_DAYS + 1) * 1440) {
      setError('That countdown is longer than a maze event. Check the days and hours.')
      return
    }
    setBusy('confirm')
    setError(null)
    try {
      // Correct the closest existing event within a day instead of adding a second row.
      const nearby = events
        .map((item) => ({ item, start: toDate(item.event_start) }))
        .filter((entry): entry is { item: MazeEvent; start: Date } => entry.start !== null)
        .map((entry) => ({
          ...entry,
          delta: Math.abs(entry.start.getTime() - estimatedStart.getTime()),
        }))
        .filter((entry) => entry.delta <= 24 * 3600_000)
        .sort((a, b) => a.delta - b.delta)
      const existing = nearby.length ? nearby[0].item : null
      await confirmMazeEvent(createClient(), guildId, discordId, {
        event_start: estimatedStart.toISOString(),
        event_end: estimatedEnd.toISOString(),
        existing,
      })
      toast.success('Shared maze start confirmed.')
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not confirm the maze.')
    } finally {
      setBusy(null)
    }
  }

  const addToCalendar = async () => {
    setBusy('calendar')
    setError(null)
    try {
      await addMazeEvent(createClient(), {
        event_start: calendarStart.toISOString(),
        event_end: calendarEnd.toISOString(),
      })
      toast.success('Maze added to the calendar.')
      setAddCalendarOpen(false)
      await load('refresh')
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Could not add the maze.'
      toast.error('Could not add the maze.', message)
      setError(message)
    } finally {
      setBusy(null)
    }
  }

  const removeFromCalendar = async (id: MazeEvent['id']) => {
    setCalendarRemove(null)
    setBusy(`calendar-${id}`)
    setError(null)
    try {
      await cancelMazeEvent(createClient(), id)
      toast.success('Maze removed from the calendar.')
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove the maze.')
    } finally {
      setBusy(null)
    }
  }

  const saveLadder = async () => {
    const problem = validateWindows(windowDraft)
    if (problem) {
      setError(problem)
      return
    }
    setBusy('ladder')
    setError(null)
    try {
      await saveMazeWindows(createClient(), windowDraft, discordId)
      toast.success('Discount schedule saved.')
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the schedule.')
    } finally {
      setBusy(null)
    }
  }

  const resetLadder = async () => {
    setConfirmResetLadder(false)
    setBusy('reset-ladder')
    setError(null)
    try {
      await saveMazeWindows(createClient(), null, discordId)
      toast.success('Built-in schedule restored.')
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not reset the schedule.')
    } finally {
      setBusy(null)
    }
  }

  const sendPing = async () => {
    setBusy('ping')
    setError(null)
    try {
      await requestMazePing(createClient(), guildId, pingPercent, discordId)
      toast.success('Ping queued.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not queue the ping.')
    } finally {
      setBusy(null)
    }
  }

  /* ---------------------------------------------------------------- tables */

  const scheduleColumns = useMemo<Column<ScheduleRow>[]>(
    () => [
      {
        key: 'window',
        header: 'Window',
        sortable: true,
        value: (row) =>
          row.kind === 'gap' ? -1 : Number.parseFloat(row.percent ?? '0'),
        cell: (row) =>
          row.kind === 'gap' ? (
            <span className="text-slate-500">No discount</span>
          ) : (
            <span className="flex items-center gap-2">
              <span className="data-mono text-[12.5px] text-slate-100">{row.percent}</span>
              {row.state === 'live' ? (
                <Badge tone="purple" dot>
                  Live
                </Badge>
              ) : null}
            </span>
          ),
      },
      {
        key: 'starts',
        header: 'Starts',
        sortable: true,
        value: (row) => row.start.getTime(),
        cell: (row) => (
          <span className="data-mono text-[11.5px] text-slate-400">
            {formatDateTime(row.start)}
          </span>
        ),
      },
      {
        key: 'ends',
        header: 'Ends',
        sortable: true,
        value: (row) => row.end.getTime(),
        cell: (row) => (
          <span className="data-mono text-[11.5px] text-slate-400">
            {formatDateTime(row.end)}
          </span>
        ),
      },
      {
        key: 'duration',
        header: 'Duration',
        align: 'right',
        sortable: true,
        value: (row) => row.end.getTime() - row.start.getTime(),
        cell: (row) => (
          <span className="data-mono text-[11.5px] text-slate-400">
            {formatDuration(row.end.getTime() - row.start.getTime())}
          </span>
        ),
      },
      {
        key: 'state',
        header: 'State',
        align: 'right',
        sortable: true,
        value: (row) => (row.state === 'past' ? 0 : row.state === 'live' ? 1 : 2),
        cell: (row) => (
          <span
            className={`data-mono text-[11.5px] ${
              row.state === 'live'
                ? 'text-accent-300'
                : row.state === 'past'
                  ? 'text-slate-600'
                  : 'text-slate-400'
            }`}
          >
            {rowStateLabel(row, now)}
          </span>
        ),
      },
    ],
    [now],
  )

  const scheduleRowsByState = useMemo(
    () => (statusFilter ? visibleRows.filter((row) => row.state === statusFilter) : visibleRows),
    [visibleRows, statusFilter],
  )

  const scheduleTable = useDataTable<ScheduleRow>({
    rows: scheduleRowsByState,
    columns: scheduleColumns,
    getRowId: (row) => row.id,
    searchKeys: (row) =>
      `${row.percent ?? 'no discount'} ${formatDateTime(row.start)} ${formatDateTime(row.end)}`,
  })

  const eventColumns = useMemo<Column<MazeEvent>[]>(
    () => [
      {
        key: 'starts',
        header: 'Starts',
        sortable: true,
        value: (item) => (item.event_start ? new Date(item.event_start).getTime() : 0),
        cell: (item) => (
          <span className="data-mono text-[12px] text-slate-200">
            {formatDateTime(item.event_start)}
          </span>
        ),
      },
      {
        key: 'ends',
        header: 'Ends',
        sortable: true,
        value: (item) => (item.event_end ? new Date(item.event_end).getTime() : 0),
        cell: (item) => (
          <span className="data-mono text-[12px] text-slate-400">
            {formatDateTime(item.event_end)}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        value: (item) => item.status,
        cell: (item) => {
          const meta = STATUS_META[item.status]
          return meta ? (
            <Badge tone={meta.tone} dot>
              {meta.label}
            </Badge>
          ) : (
            <span className="text-slate-400">{item.status}</span>
          )
        },
      },
      {
        key: 'source',
        header: 'Source',
        sortable: true,
        value: (item) =>
          item.confirmed_by_guild ? `server ${String(item.confirmed_by_guild)}` : item.source,
        cell: (item) => (
          <span className="text-[11.5px] text-slate-500">
            {item.confirmed_by_guild
              ? `server ${String(item.confirmed_by_guild)}`
              : item.source}
          </span>
        ),
      },
      {
        key: 'actions',
        header: 'Actions',
        align: 'right',
        cell: (item) => (
          <button
            type="button"
            onClick={() => setCalendarRemove(item)}
            aria-label={`Remove maze starting ${formatDateTime(item.event_start)}`}
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        ),
      },
    ],
    [],
  )

  const calendarRowsByStatus = useMemo(
    () => (calendarFilter ? events.filter((item) => item.status === calendarFilter) : events),
    [events, calendarFilter],
  )
  const calendarTable = useDataTable<MazeEvent>({
    rows: calendarRowsByStatus,
    columns: eventColumns,
    getRowId: (item) => item.id,
    searchKeys: (item) => `${item.status} ${item.source} ${formatDateTime(item.event_start)}`,
  })

  const eventStatuses = useMemo(() => {
    const statuses = new Set<string>()
    for (const item of events) statuses.add(item.status)
    return Array.from(statuses)
  }, [events])

  if (loading) {
    return (
      <div>
        <PageHeader title="Maze" description="Shared maze schedule and discount pings" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <div className="surface p-5">
              <Skeleton lines={6} />
            </div>
            <div className="surface p-5">
              <Skeleton lines={5} />
            </div>
          </div>
          <div className="space-y-4 lg:col-span-4">
            <div className="surface p-5">
              <Skeleton lines={4} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!canUseFeature('maze')) {
    return (
      <div>
        <PageHeader title="Maze" description="Shared maze schedule and discount pings" />
        <FeatureOnlyPanel features={['maze']} />
      </div>
    )
  }

  const status = event?.status ? STATUS_META[event.status] : null

  return (
    <div>
      <PageHeader
        title="Maze"
        description="Shared maze schedule and discount pings"
        actions={
          <Button variant="secondary" size="sm" onClick={() => load('refresh')}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            Refresh
          </Button>
        }
      />

      {error ? (
        <Alert
          tone="red"
          className="mb-4"
          title="That did not work"
          onDismiss={() => setError(null)}
        >
          {error}
        </Alert>
      ) : null}

      <div className="grid grid-cols-12 gap-4 lg:items-start">
        <div className="col-span-12 min-w-0 space-y-4 xl:col-span-8">
          <Card>
            <CardHeader
              title="Shared maze"
              description={
                event && eventStart && eventEnd
                  ? `${formatDateTime(eventStart)} → ${formatDateTime(eventEnd)}`
                  : 'Shared calendar'
              }
              action={
                status ? (
                  <Badge tone={status.tone} dot>
                    {status.label}
                  </Badge>
                ) : undefined
              }
            />
            {event && eventStart && eventEnd ? (
              <>
                <div className="well grid grid-cols-3 divide-x divide-white/[0.07]">
                  <div className="px-4 py-3 sm:px-5">
                    <p className="mono-label">Live now</p>
                    <p className="data-mono mt-1 text-[18px] leading-none text-slate-50">
                      {liveMoment ? liveMoment.percent : '—'}
                    </p>
                    <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
                      {liveMoment
                        ? `ends in ${formatDuration(liveMoment.end.getTime() - now.getTime())}`
                        : 'No live window'}
                    </p>
                  </div>
                  <div className="px-4 py-3 sm:px-5">
                    <p className="mono-label">Next discount</p>
                    <p className="data-mono mt-1 text-[18px] leading-none text-slate-50">
                      {upcoming ? upcoming.percent : '—'}
                    </p>
                    <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
                      {upcoming
                        ? `in ${formatDuration(upcoming.start.getTime() - now.getTime())}`
                        : 'No windows left'}
                    </p>
                  </div>
                  <div className="px-4 py-3 sm:px-5">
                    <p className="mono-label">Discount time</p>
                    <p className="data-mono mt-1 text-[18px] leading-none text-slate-50">
                      {discountedHours}h
                    </p>
                    <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
                      of {MAZE_DURATION_HOURS}h in the maze
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-1 sm:px-5">
                  <Tabs
                    tabs={WINDOW_OPTIONS}
                    active={windowView}
                    onChange={setWindowView}
                    ariaLabel="Maze schedule window"
                  />
                  <span className="mono-label">
                    {scheduleTable.totalCount} windows &amp; gaps
                  </span>
                </div>

                <div role="tabpanel" aria-label="Maze discount schedule">
                <div className="border-b border-white/[0.07] px-4 py-4 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <div>
                      <h3 className="text-[12.5px] font-medium text-slate-200">
                        Discount windows by duration
                      </h3>
                      <p className="mt-0.5 text-[11.5px] leading-4 text-slate-500">
                        Hours after the maze start · {ladder.length} windows
                      </p>
                    </div>
                    <span className="data-mono text-[11.5px] text-slate-400">
                      {discountedHours}/{MAZE_DURATION_HOURS}h discounted
                    </span>
                  </div>
                  <div className="mt-2">
                    <BarChart
                      data={windowChart}
                      height={130}
                      tone="green"
                      valueFormat={(value) => `${value}h`}
                      ariaLabel="Discount windows by duration in hours"
                    />
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-slate-500">
                    {savedWindows ? 'Custom schedule' : 'Built-in schedule'} · the bot pings at the
                    start of each window, never in the gaps.
                  </p>
                </div>

                <DataToolbar
                  query={scheduleTable.query}
                  onQueryChange={scheduleTable.setQuery}
                  placeholder="Search windows"
                  filters={[
                    {
                      id: 'state',
                      label: 'state',
                      value: statusFilter,
                      options: [
                        { value: '', label: 'All states' },
                        { value: 'live', label: 'Live' },
                        { value: 'upcoming', label: 'Upcoming' },
                        { value: 'past', label: 'Passed' },
                      ],
                      onChange: setStatusFilter,
                    },
                  ]}
                  resultCount={scheduleTable.rows.length}
                  totalCount={scheduleTable.totalCount}
                />
                <DataTable
                  rows={scheduleTable.rows}
                  columns={scheduleColumns}
                  getRowId={(row) => row.id}
                  density="compact"
                  ariaLabel="Maze discount schedule"
                  query={scheduleTable.query}
                  onClearQuery={() => scheduleTable.setQuery('')}
                  empty={
                    <EmptyState
                      title="No windows in this range"
                      description="Change the 3-day / 7-day view, or add a maze week from the calendar."
                    />
                  }
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] px-4 py-2.5 sm:px-5">
                  <span className="text-[11.5px] leading-4 text-slate-500">
                    {event.confirmed_by_guild
                      ? `Confirmed by server ${String(event.confirmed_by_guild)}`
                      : `Predicted from the in-game calendar`}
                  </span>
                  <span className="text-[11.5px] leading-4 text-slate-500">
                    Same schedule for every server
                  </span>
                </div>
                </div>
              </>
            ) : (
              <CardBody>
                <EmptyState
                  title="No maze scheduled"
                  description={
                    isPlatformAdmin
                      ? 'Add the dates from the in-game calendar, or confirm the countdown in the start card.'
                      : 'The shared maze start is set by the platform owner. Ask them to add it, or use !maze cal.'
                  }
                  action={
                    isPlatformAdmin ? (
                      <Button size="sm" variant="secondary" onClick={() => setAddCalendarOpen(true)}>
                        <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
                        Add a maze week
                      </Button>
                    ) : undefined
                  }
                />
              </CardBody>
            )}
          </Card>

          <Card>
            <CardHeader title="Maze start" description="Match the in-game countdown" />
            <CardBody className="space-y-4">
              <div className="flex items-start justify-center gap-6 sm:gap-10">
                <div className="flex flex-col items-center gap-2">
                  <Wheel values={DAYS_LEFT} value={leftDays} onChange={setLeftDays} label="Days" />
                  <span className="mono-label">days</span>
                </div>
                <div className="flex flex-col items-center gap-2">
                  <Wheel values={HOURS} value={leftHours} onChange={setLeftHours} label="Hours" />
                  <span className="mono-label">hours</span>
                </div>
                <div className="flex flex-col items-center gap-2">
                  <Wheel
                    values={MINUTES}
                    value={leftMinutes}
                    onChange={setLeftMinutes}
                    label="Minutes"
                  />
                  <span className="mono-label">minutes</span>
                </div>
              </div>

              <div className="mx-auto w-full max-w-sm space-y-1 text-center">
                <p className="text-[11.5px] text-slate-500">
                  Starts{' '}
                  <span className="data-mono text-slate-300">{formatDateTime(estimatedStart)}</span>
                </p>
                <p className="text-[11.5px] text-slate-500">
                  Ends <span className="data-mono text-slate-300">{formatDateTime(estimatedEnd)}</span>
                </p>
                <p className="text-[12.5px] text-slate-400">
                  {estimatedNext ? (
                    <>
                      Next discount{' '}
                      <span className="data-mono text-slate-200">{estimatedNext.percent}</span> in{' '}
                      <span className="data-mono text-slate-200">
                        {formatDuration(estimatedNext.start.getTime() - now.getTime())}
                      </span>
                    </>
                  ) : (
                    'No discounts left in this maze'
                  )}
                </p>
              </div>

              {needsCorrection ? (
                <Alert tone="amber" title="Corrects the shared schedule">
                  Differs from the current event by more than 15 minutes.
                </Alert>
              ) : null}

              <div className="mx-auto w-full max-w-sm">
                {isPlatformAdmin ? (
                  <Button onClick={confirmStart} loading={busy === 'confirm'} className="w-full">
                    <Check className="h-3.5 w-3.5" aria-hidden />
                    Confirm for every server
                  </Button>
                ) : (
                  <p className="text-center text-[11.5px] leading-4 text-slate-500">
                    The shared maze start is set by the platform owner. Ask them to correct it, or
                    use <span className="data-mono text-slate-400">!maze cal</span>.
                  </p>
                )}
              </div>
            </CardBody>
          </Card>

          {isPlatformAdmin ? (
            <Card>
              <CardHeader
                title="Discount schedule"
                description="Hours after the maze start"
                action={<Badge tone="slate">{savedWindows ? 'Edited' : 'Built-in'}</Badge>}
              />
              <CardBody className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 px-1">
                    <span className="mono-label w-16">Start</span>
                    <span className="mono-label w-16">End</span>
                    <span className="mono-label flex-1">Discount</span>
                    <span className="w-9" />
                  </div>
                  {windowDraft.map((window, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <div className="w-16">
                        <TextInput
                          type="number"
                          min={0}
                          max={MAZE_DURATION_HOURS}
                          value={Number.isFinite(window.start) ? window.start : ''}
                          onChange={(event) =>
                            setWindowDraft((current) =>
                              current.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, start: Number(event.target.value) }
                                  : item,
                              ),
                            )
                          }
                          aria-label={`Window ${index + 1} start hour`}
                          className="px-2 py-1.5"
                        />
                      </div>
                      <div className="w-16">
                        <TextInput
                          type="number"
                          min={0}
                          max={MAZE_DURATION_HOURS}
                          value={Number.isFinite(window.end) ? window.end : ''}
                          onChange={(event) =>
                            setWindowDraft((current) =>
                              current.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, end: Number(event.target.value) }
                                  : item,
                              ),
                            )
                          }
                          aria-label={`Window ${index + 1} end hour`}
                          className="px-2 py-1.5"
                        />
                      </div>
                      <div className="flex-1">
                        <Select
                          value={window.percent}
                          onChange={(event) =>
                            setWindowDraft((current) =>
                              current.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, percent: event.target.value }
                                  : item,
                              ),
                            )
                          }
                          aria-label={`Window ${index + 1} discount`}
                          className="px-2 py-1.5"
                        >
                          {Array.from(new Set([...MAZE_WINDOW_PERCENTS, window.percent])).map(
                            (percent) => (
                              <option key={percent} value={percent}>
                                {percent}
                              </option>
                            ),
                          )}
                        </Select>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setWindowDraft((current) =>
                            current.filter((_, itemIndex) => itemIndex !== index),
                          )
                        }
                        disabled={windowDraft.length === 1}
                        aria-label={`Remove window ${index + 1}`}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </div>
                  ))}
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() =>
                    setWindowDraft((current) => {
                      const lastEnd = current.length ? current[current.length - 1].end : 0
                      return [
                        ...current,
                        {
                          start: lastEnd,
                          end: Math.min(lastEnd + 6, MAZE_DURATION_HOURS),
                          percent: '10%',
                        },
                      ]
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  Add window
                </Button>

                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={saveLadder}
                    loading={busy === 'ladder'}
                    className="flex-1"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden />
                    Save schedule
                  </Button>
                  {savedWindows ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmResetLadder(true)}
                      loading={busy === 'reset-ladder'}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                      Built-in
                    </Button>
                  ) : null}
                </div>

                <div className="text-[11.5px] leading-4 text-slate-500">
                  <p>Same for every server.</p>
                  <p className="data-mono mt-0.5 text-slate-400">
                    !maze windows set 0-5:50 5-13:20
                  </p>
                </div>
              </CardBody>
            </Card>
          ) : null}

          {isPlatformAdmin ? (
            <Card>
              <CardHeader
                title="Calendar"
                description="Shared maze weeks"
                action={
                  <Button size="sm" variant="secondary" onClick={() => setAddCalendarOpen(true)}>
                    <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
                    Add week
                  </Button>
                }
              />
              <DataToolbar
                query={calendarTable.query}
                onQueryChange={calendarTable.setQuery}
                placeholder="Search weeks"
                filters={
                  eventStatuses.length > 0
                    ? [
                        {
                          id: 'status',
                          label: 'status',
                          value: calendarFilter,
                          options: [
                            { value: '', label: 'All statuses' },
                            ...eventStatuses.map((status) => ({
                              value: status,
                              label: STATUS_META[status]?.label ?? status,
                            })),
                          ],
                          onChange: setCalendarFilter,
                        },
                      ]
                    : undefined
                }
                resultCount={calendarTable.rows.length}
                totalCount={calendarTable.totalCount}
                actions={
                  <span className="mono-label">Platform</span>
                }
              />
              <DataTable
                rows={calendarTable.rows}
                columns={eventColumns}
                getRowId={(item) => item.id}
                density="compact"
                ariaLabel="Shared maze calendar"
                query={calendarTable.query}
                onClearQuery={() => calendarTable.setQuery('')}
                empty={
                  <EmptyState
                    title="No maze weeks in the calendar"
                    description="Add the next maze week and every server sees the same schedule."
                    action={
                      <Button size="sm" variant="secondary" onClick={() => setAddCalendarOpen(true)}>
                        Add a maze week
                      </Button>
                    }
                  />
                }
              />
            </Card>
          ) : null}
        </div>

        <div className="col-span-12 min-w-0 space-y-4 xl:col-span-4 xl:sticky xl:top-16">
          <Card>
            <CardHeader
              title="Alerts"
              action={
                <Badge tone={settings?.ping_enabled_global ? 'green' : 'slate'} dot>
                  {settings ? (settings.ping_enabled_global ? 'On' : 'Off') : 'Not set up'}
                </Badge>
              }
            />
            <CardBody className="space-y-5">
              <Toggle
                checked={enabled}
                onChange={setEnabled}
                label="Discount pings"
                description="Post when a discount window opens"
              />

              <Field
                label="Alert channel ID"
                hint={
                  guild.maze_channel_id
                    ? 'Blank uses the maze channel from Server setup.'
                    : 'Required until a maze channel is set in Server setup.'
                }
              >
                <TextInput
                  value={channelId}
                  onChange={(event) => setChannelId(event.target.value)}
                  placeholder="e.g. 123456789012345678"
                  inputMode="numeric"
                />
              </Field>

              <Field label="Mention">
                <Select
                  value={mention}
                  onChange={(event) => setMention(event.target.value as MazePingMention)}
                >
                  {MENTION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </Field>

              {mention === 'role' ? (
                <Field label="Role ID">
                  <TextInput
                    value={roleId}
                    onChange={(event) => setRoleId(event.target.value)}
                    placeholder="e.g. 123456789012345678"
                    inputMode="numeric"
                  />
                </Field>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button onClick={saveAlerts} loading={busy === 'alerts'} className="flex-1">
                  <Save className="h-3.5 w-3.5" aria-hidden />
                  Save
                </Button>
                {settings ? (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => setConfirmRemoveAlerts(true)}
                    loading={busy === 'remove'}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    Turn off
                  </Button>
                ) : null}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Manual ping" />
            <CardBody className="space-y-4">
              <Field label="Discount">
                <Select
                  value={pingPercent}
                  onChange={(event) => setPingPercent(event.target.value)}
                >
                  {MAZE_WINDOW_PERCENTS.map((percent) => (
                    <option key={percent} value={percent}>
                      {percent}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                onClick={sendPing}
                loading={busy === 'ping'}
                className="w-full"
              >
                <Send className="h-3.5 w-3.5" aria-hidden />
                Send ping
              </Button>
              <p className="text-[11.5px] leading-4 text-slate-500">
                Posts within about 20 seconds.
              </p>
            </CardBody>
          </Card>
        </div>
      </div>

      <Modal
        open={addCalendarOpen}
        onClose={() => setAddCalendarOpen(false)}
        title="Add a maze week"
        description="Every server shares this calendar. Pick when the maze starts in your local time."
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAddCalendarOpen(false)}>
              Cancel
            </Button>
            <Button onClick={addToCalendar} loading={busy === 'calendar'}>
              <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
              Add to calendar
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-start justify-center gap-6 sm:gap-10">
            <div className="flex flex-col items-center gap-2">
              <Wheel
                values={DAYS_AHEAD}
                value={aheadDays}
                onChange={setAheadDays}
                label="Days from today"
              />
              <span className="mono-label">days ahead</span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <Wheel values={HOURS} value={aheadHour} onChange={setAheadHour} label="Hours" />
              <span className="mono-label">hours</span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <Wheel
                values={MINUTES}
                value={aheadMinute}
                onChange={setAheadMinute}
                label="Minutes"
              />
              <span className="mono-label">minutes</span>
            </div>
          </div>
          <div className="space-y-1 border-t border-white/[0.07] pt-3 text-center">
            <p className="text-[11.5px] text-slate-500">
              Starts{' '}
              <span className="data-mono text-slate-200">{formatDateTime(calendarStart)}</span>
            </p>
            <p className="text-[11.5px] text-slate-500">
              Ends <span className="data-mono text-slate-200">{formatDateTime(calendarEnd)}</span>
            </p>
            <p className="mono-label pt-1">Runs {MAZE_DURATION_DAYS} days</p>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmRemoveAlerts}
        onClose={() => setConfirmRemoveAlerts(false)}
        onConfirm={() => void removeAlerts()}
        title="Turn maze alerts off for this server?"
        description="Discount pings stop immediately. The shared maze schedule stays visible; you can set alerts up again any time."
        confirmLabel="Turn off alerts"
        loading={busy === 'remove'}
      />

      <ConfirmDialog
        open={confirmResetLadder}
        onClose={() => setConfirmResetLadder(false)}
        onConfirm={() => void resetLadder()}
        title="Restore the built-in discount schedule?"
        description="Your edited windows are replaced with the built-in schedule for every server. This cannot be undone."
        confirmLabel="Restore built-in"
        loading={busy === 'reset-ladder'}
      />

      <ConfirmDialog
        open={calendarRemove !== null}
        onClose={() => setCalendarRemove(null)}
        onConfirm={() => {
          if (calendarRemove) void removeFromCalendar(calendarRemove.id)
        }}
        title="Remove this maze week?"
        description={
          calendarRemove
            ? `${formatDateTime(calendarRemove.event_start)} → ${formatDateTime(
                calendarRemove.event_end,
              )} is removed from the shared calendar for every server.`
            : ''
        }
        confirmLabel="Remove week"
        loading={calendarRemove !== null && busy === `calendar-${calendarRemove.id}`}
      />
    </div>
  )
}
