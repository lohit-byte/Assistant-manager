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
import { StaffOnlyPanel } from '@/components/staff-only'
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
  Spinner,
  TextInput,
  Toggle,
} from '@/components/ui'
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

/**
 * The maze as the player experiences it: discount spans and the discount-free spans between them.
 * The bot pings at the start of each discount span only.
 */
function DiscountTimeline({ moments }: { moments: MazeMoment[] }) {
  const live = currentMazeMoment(moments)

  const rows: Array<
    | { kind: 'discount'; key: string; moment: MazeMoment }
    | { kind: 'gap'; key: string; start: Date; end: Date }
  > = []
  let cursor: Date | null = null
  for (const moment of moments) {
    if (cursor && moment.start.getTime() > cursor.getTime()) {
      rows.push({
        kind: 'gap',
        key: `gap-${cursor.toISOString()}`,
        start: cursor,
        end: moment.start,
      })
    }
    rows.push({ kind: 'discount', key: moment.start.toISOString(), moment })
    cursor = moment.end
  }

  const now = Date.now()

  return (
    <ol className="divide-y divide-white/[0.06] border-y border-white/[0.07]">
      {rows.map((row) => {
        if (row.kind === 'gap') {
          return (
            <li
              key={row.key}
              className="flex items-center justify-between gap-3 py-2.5 text-[12.5px]"
            >
              <span className="text-slate-500">No discount</span>
              <span className="data-mono shrink-0 text-[11.5px] text-slate-600">
                {formatDuration(row.end.getTime() - row.start.getTime())}
              </span>
            </li>
          )
        }
        const { moment } = row
        const isLive = live?.start.getTime() === moment.start.getTime()
        return (
          <li key={row.key} className="flex items-center justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[12.5px]">
                <span
                  className={`data-mono ${
                    isLive ? 'text-accent-300' : moment.past ? 'text-slate-600' : 'text-slate-200'
                  }`}
                >
                  {moment.percent}
                </span>
                <span className={moment.past ? 'text-slate-600' : 'text-slate-300'}>off moves</span>
                {isLive ? (
                  <Badge tone="purple" dot>
                    Live
                  </Badge>
                ) : null}
              </p>
              <p className="data-mono mt-0.5 truncate text-[11.5px] text-slate-500">
                {formatDateTime(moment.start)} → {formatDateTime(moment.end)}
              </p>
            </div>
            <span
              className={`data-mono shrink-0 text-[11.5px] ${
                isLive ? 'text-accent-300' : moment.past ? 'text-slate-600' : 'text-slate-400'
              }`}
            >
              {moment.past
                ? 'Ended'
                : isLive
                  ? `Ends in ${formatDuration(moment.end.getTime() - now)}`
                  : `in ${formatDuration(moment.start.getTime() - now)}`}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export default function MazePage() {
  const { guildId, guild, isStaff } = useGuild()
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
    const resolvedChannel = channelId.trim() || (guild.maze_channel_id ? String(guild.maze_channel_id) : '')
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
    if (!window.confirm('Turn maze alerts off for this server?')) return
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
        .map((entry) => ({ ...entry, delta: Math.abs(entry.start.getTime() - estimatedStart.getTime()) }))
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
      await load('refresh')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not add the maze.')
    } finally {
      setBusy(null)
    }
  }

  const removeFromCalendar = async (id: MazeEvent['id']) => {
    if (!window.confirm('Remove this maze from the shared calendar?')) return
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
    if (!window.confirm('Restore the built-in discount schedule?')) return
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

  if (loading) {
    return (
      <div>
        <PageHeader title="Maze" description="Shared maze schedule and discount pings" />
        <Spinner label="Loading maze…" />
      </div>
    )
  }

  if (!isStaff) {
    return (
      <div>
        <PageHeader title="Maze" description="Shared maze schedule and discount pings" />
        <StaffOnlyPanel area="Maze alerts" />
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
          <Button variant="secondary" onClick={() => load('refresh')}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        }
      />

      {error ? (
        <Alert tone="red" className="mb-4" title="That did not work" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="space-y-4">
          <Card>
            <CardHeader
              title="Shared maze"
              action={status ? <Badge tone={status.tone} dot>{status.label}</Badge> : undefined}
            />
            <CardBody className="space-y-4">
              {event && eventStart && eventEnd ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="data-mono text-[12.5px] text-slate-200">
                      {formatDateTime(eventStart)} → {formatDateTime(eventEnd)}
                    </span>
                    {event.confirmed_by_guild ? (
                      <span className="text-[11.5px] text-slate-500">
                        confirmed by server {String(event.confirmed_by_guild)}
                      </span>
                    ) : null}
                  </div>
                  <DiscountTimeline moments={moments} />
                </>
              ) : (
                <EmptyState
                  title="No maze scheduled"
                  description="Add the dates from the in-game calendar"
                />
              )}
            </CardBody>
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
                    <Check className="h-4 w-4" />
                    Confirm for every server
                  </Button>
                ) : (
                  <p className="text-center text-[11.5px] leading-4 text-slate-500">
                    The shared maze start is set by the platform owner. Ask them to correct it,
                    or use <span className="data-mono text-slate-400">!maze cal</span>.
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
              action={
                <Badge tone="slate">{savedWindows ? 'Edited' : 'Built-in'}</Badge>
              }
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
                      onClick={() =>
                        setWindowDraft((current) =>
                          current.filter((_, itemIndex) => itemIndex !== index),
                        )
                      }
                      disabled={windowDraft.length === 1}
                      aria-label={`Remove window ${index + 1}`}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>

              <Button
                variant="ghost"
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
                <Plus className="h-4 w-4" />
                Add window
              </Button>

              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={saveLadder}
                  loading={busy === 'ladder'}
                  className="flex-1"
                >
                  <Save className="h-4 w-4" />
                  Save schedule
                </Button>
                {savedWindows ? (
                  <Button
                    variant="ghost"
                    onClick={resetLadder}
                    loading={busy === 'reset-ladder'}
                  >
                    <RotateCcw className="h-4 w-4" />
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
                action={<Badge tone="slate">Platform</Badge>}
              />
              <CardBody className="space-y-4">
                {events.length ? (
                  <ul className="divide-y divide-white/[0.06] border-y border-white/[0.07]">
                    {events.map((item) => {
                      const start = toDate(item.event_start)
                      const end = toDate(item.event_end)
                      const meta = STATUS_META[item.status]
                      return (
                        <li
                          key={String(item.id)}
                          className="flex items-center justify-between gap-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="data-mono truncate text-[12.5px] text-slate-200">
                              {formatDateTime(start)} → {formatDateTime(end)}
                            </p>
                            <p className="text-[11.5px] text-slate-500">
                              {meta ? meta.label : item.status}
                              {item.confirmed_by_guild
                                ? ` · server ${String(item.confirmed_by_guild)}`
                                : ''}
                            </p>
                          </div>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => removeFromCalendar(item.id)}
                            loading={busy === `calendar-${item.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <p className="text-[12.5px] text-slate-500">No maze weeks in the calendar.</p>
                )}

                <div className="border-t border-white/[0.07] pt-4">
                  <p className="mono-label mb-3">Add a maze week</p>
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
                  <p className="data-mono mt-3 text-center text-[11.5px] text-slate-500">
                    {formatDateTime(calendarStart)} → {formatDateTime(calendarEnd)}
                  </p>
                  <Button
                    variant="secondary"
                    onClick={addToCalendar}
                    loading={busy === 'calendar'}
                    className="mt-3 w-full"
                  >
                    <CalendarPlus className="h-4 w-4" />
                    Add to calendar
                  </Button>
                </div>
              </CardBody>
            </Card>
          ) : null}
        </div>

        <div className="space-y-4 lg:sticky lg:top-16">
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
                  <Save className="h-4 w-4" />
                  Save
                </Button>
                {settings ? (
                  <Button variant="danger" onClick={removeAlerts} loading={busy === 'remove'}>
                    <Trash2 className="h-4 w-4" />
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
                <Send className="h-4 w-4" />
                Send ping
              </Button>
              <p className="text-[11.5px] leading-4 text-slate-500">Posts within about 20 seconds.</p>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
