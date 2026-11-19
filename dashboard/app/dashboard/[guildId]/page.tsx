'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, Clock, Map as MapIcon, RefreshCw } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { effectiveTeamLimit } from '@/lib/plans'
import { WarSpine } from '@/components/war-spine'
import { BarChart, BreakdownBar, ChartFrame, type ChartDatum } from '@/components/charts'
import { Popover, Tabs } from '@/components/overlays'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EffortBadge,
  EmptyState,
  GoalProgress,
  LossNotice,
  MilestoneTimeline,
  PageHeader,
  Reassurance,
  Skeleton,
  buttonClass,
} from '@/components/ui'
import { getGuildSummary, type GuildSummary } from '@/lib/data'
import { buildSetupSummary } from '@/lib/setup'
import { createClient } from '@/lib/supabase/client'
import { PLAN_META, TRIAL_DAYS } from '@/lib/constants'
import {
  currentMazeMoment,
  formatDate,
  formatDateTime,
  formatDuration,
  getWarWindow,
  mazeMoments,
  nextMazeMoment,
  toDate,
} from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { useToast } from '@/lib/toast'

const DAY_MS = 86_400_000
const TRIAL_DAY_MS = 86_400_000

type OverviewTab = 'live' | 'schedule' | 'setup'

/** War list entries are `{ name, id }` objects, but legacy rows may still hold plain strings. */
function entryName(entry: unknown): string {
  if (typeof entry === 'string') return entry
  if (entry && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string') {
    return (entry as { name: string }).name
  }
  return ''
}

interface CompositionPlayer {
  label: string
  attacks: number
}

interface Composition {
  reported: number
  none: number
  excused: number
  total: number
  players: CompositionPlayer[]
}

export default function OverviewPage() {
  const { guildId, guild, teams, isStaff } = useGuild()
  const toast = useToast()
  const now = useNow()
  const [summary, setSummary] = useState<GuildSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null)
  const [tab, setTab] = useState<OverviewTab>('live')

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') setRefreshing(true)
      else setLoading(true)
      setError(null)

      try {
        const next = await getGuildSummary(createClient(), guildId)
        setSummary(next)
        setLastLoadedAt(new Date())
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : 'Could not load the overview.'
        // A refresh is a deliberate action: confirm failure beside the button, not in a banner
        // that pushes the whole board down.
        if (mode === 'refresh') toast.error('Could not refresh', message)
        else setError(message)
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [guildId, toast],
  )

  useEffect(() => {
    void load()
  }, [load])

  const plan = PLAN_META[guild.premium_status ?? ''] ?? PLAN_META.expired
  const isTrial = guild.premium_status === 'trial'
  const isPremium = guild.premium_status === 'premium'

  const trialEnd = toDate(guild.trial_ends_at)
  const trialStart = trialEnd ? new Date(trialEnd.getTime() - TRIAL_DAYS * TRIAL_DAY_MS) : null
  const trialReminder = trialStart ? new Date(trialStart.getTime() + 5 * TRIAL_DAY_MS) : null
  const trialDays = trialEnd
    ? Math.max(0, Math.ceil((trialEnd.getTime() - now.getTime()) / DAY_MS))
    : 0
  const trialElapsedDays = trialStart
    ? Math.min(TRIAL_DAYS, Math.max(0, (now.getTime() - trialStart.getTime()) / DAY_MS))
    : 0
  const trialUrgent = isTrial && trialDays <= 3

  const warWindow = getWarWindow(summary?.war ?? null)
  const warMissing = summary?.war?.missing_list?.length ?? 0
  const warExcused = summary?.war?.absent_list?.length ?? 0
  const warLogged = Object.keys(summary?.war?.attack_counts ?? {}).length

  const maze = summary?.maze
  const mazeEvent = summary?.mazeEvent
  const mazeStart = toDate(mazeEvent?.event_start)
  const mazeEnd = toDate(mazeEvent?.event_end)
  const mazeWindows = summary?.mazeWindows ?? undefined
  const moments = useMemo(
    () => mazeMoments(mazeStart, now, mazeWindows),
    [mazeStart, now, mazeWindows],
  )
  const liveMoment = currentMazeMoment(moments)
  const upcoming = nextMazeMoment(moments)
  const upcomingChunks = useMemo(() => moments.filter((moment) => !moment.past), [moments])

  const setup = buildSetupSummary({
    teamCount: teams.length,
    maxTeams: effectiveTeamLimit(guild),
    leaderRoleId: guild.leader_role_id,
    coleadRoleId: guild.colead_role_id,
    staffRoleId: guild.staff_role_id,
    mazeChannelId: guild.maze_channel_id,
    absenceChannelId: guild.absence_channel_id,
  })

  /*
   * War attendance composition. The overview does not load the roster or the live war setting,
   * so the universe is every name the bot has written for this war and the split is the one that
   * is honestly derivable from that: reported, not reported, excused. The done/partial split
   * needs the attack target and lives on the War page.
   */
  const composition = useMemo<Composition | null>(() => {
    const war = summary?.war
    if (!war) return null

    const players = new Map<string, CompositionPlayer>()
    for (const [rawName, rawCount] of Object.entries(war.attack_counts ?? {})) {
      const label = rawName.trim()
      const count = Number(rawCount)
      if (!label || !Number.isFinite(count) || count <= 0) continue
      const key = label.toLowerCase()
      const existing = players.get(key)
      if (existing) existing.attacks += count
      else players.set(key, { label, attacks: count })
    }

    const namesOf = (entries: unknown): Set<string> => {
      if (!Array.isArray(entries)) return new Set<string>()
      const names = new Set<string>()
      for (const entry of entries) {
        const name = entryName(entry).trim().toLowerCase()
        if (name) names.add(name)
      }
      return names
    }
    const missingNames = namesOf(war.missing_list)
    const absentNames = namesOf(war.absent_list)
    const universe = new Set<string>([
      ...Array.from(players.keys()),
      ...Array.from(missingNames),
      ...Array.from(absentNames),
    ])

    let reported = 0
    let none = 0
    let excused = 0
    for (const key of Array.from(universe)) {
      if (absentNames.has(key)) excused += 1
      else if (players.has(key)) reported += 1
      else none += 1
    }

    return {
      reported,
      none,
      excused,
      total: universe.size,
      players: Array.from(players.values()).sort((left, right) => right.attacks - left.attacks),
    }
  }, [summary?.war])

  const attacksChart: ChartDatum[] = useMemo(
    () =>
      (composition?.players ?? []).slice(0, 10).map((player) => ({
        label: player.label,
        value: player.attacks,
      })),
    [composition],
  )

  const compositionSegments = composition
    ? [
        { label: 'Reported', value: composition.reported, tone: 'green' as const },
        { label: 'Not reported', value: composition.none, tone: 'red' as const },
        { label: 'Excused', value: composition.excused, tone: 'blue' as const },
      ]
    : []

  const reportedCount = composition?.reported ?? 0
  const scheduleState = mazeEvent
    ? mazeEvent.status === 'confirmed'
      ? { label: 'Confirmed', tone: 'green' as const }
      : { label: 'Predicted', tone: 'amber' as const }
    : null

  const tabs = [
    { id: 'live', label: 'Live' },
    { id: 'schedule', label: 'Schedule' },
    ...(isStaff
      ? [{ id: 'setup', label: 'Setup', count: setup.total - setup.configured || undefined }]
      : []),
  ]

  const updatedLabel = lastLoadedAt ? `${formatDuration(now.getTime() - lastLoadedAt.getTime())} ago` : 'not yet'

  const refreshButton = (
    <Button variant="secondary" size="sm" onClick={() => load('refresh')} loading={refreshing}>
      <RefreshCw className="h-3.5 w-3.5" aria-hidden />
      Refresh
    </Button>
  )

  const header = (
    <PageHeader
      eyebrow="Overview"
      title="Server snapshot"
      description="War, maze and roster, read from the same tables the bot writes."
      actions={
        <div className="flex items-center gap-2">
          <Popover
            label="Data freshness"
            align="end"
            trigger={
              <button type="button" className={buttonClass('ghost', 'sm')}>
                <Clock className="h-3.5 w-3.5" aria-hidden />
                <span className="data-mono text-[11px]">{updatedLabel}</span>
              </button>
            }
          >
            {(close) => (
              <div className="w-72 px-3.5 py-3">
                <p className="mono-label">Freshness</p>
                <p className="mt-1.5 text-[12.5px] leading-5 text-slate-300">
                  {lastLoadedAt
                    ? `Read ${formatDuration(now.getTime() - lastLoadedAt.getTime())} ago, at ${formatDateTime(lastLoadedAt)}.`
                    : 'Not loaded yet.'}
                </p>
                <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
                  Read from the wars, aliases, warnings and maze_events tables the bot writes.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-2.5 w-full"
                  onClick={() => {
                    close()
                    void load('refresh')
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                  Refresh now
                </Button>
              </div>
            )}
          </Popover>
          {refreshButton}
        </div>
      }
    />
  )

  if (loading && !summary) {
    return (
      <div>
        {header}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="min-w-0 space-y-4 lg:col-span-8">
            <div className="surface p-5">
              <Skeleton lines={5} />
            </div>
            <div className="surface p-5">
              <Skeleton lines={7} />
            </div>
          </div>
          <div className="min-w-0 space-y-4 lg:col-span-4">
            <div className="surface p-5">
              <Skeleton lines={4} />
            </div>
            <div className="surface p-5">
              <Skeleton lines={3} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div>
      {header}

      {guild.is_blacklisted ? (
        <Alert tone="red" className="mb-4" title="Server blacklisted">
          The bot ignores this server until staff remove it from the blacklist.
        </Alert>
      ) : null}

      {error ? (
        <Alert tone="red" className="mb-4" title="Could not load the overview">
          <span className="flex flex-wrap items-center gap-3">
            {error}
            <Button variant="secondary" size="sm" onClick={() => load()}>
              Try again
            </Button>
          </span>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <WarSpine
            guildId={guildId}
            war={warWindow}
            counts={{ missing: warMissing, excused: warExcused, logged: warLogged }}
          />

          <div>
            <Tabs
              tabs={tabs}
              active={tab}
              onChange={(id) => setTab(id as OverviewTab)}
              ariaLabel="Overview sections"
            />
          </div>

          {tab === 'live' ? (
            <div className="space-y-4" role="tabpanel" aria-label="Live">
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <ChartFrame
                  title="Attendance composition"
                  description="Names the bot has written for this war"
                  summary={
                    composition && composition.total > 0 ? (
                      <>
                        <span className="data-mono text-slate-300">
                          {reportedCount}/{composition.total}
                        </span>{' '}
                        reported ·{' '}
                        <span className="data-mono text-warn-300">{composition.none}</span> not
                        reported
                      </>
                    ) : undefined
                  }
                  footer="Exact counters, missing list and excused list — no estimates. The done/partial split is on the War page, which reads the live attack target."
                >
                  {composition && composition.total > 0 ? (
                    <>
                      <BreakdownBar
                        segments={compositionSegments}
                        ariaLabel="Attendance composition this war: reported, not reported, excused"
                      />
                      <p className="mt-3 text-[11.5px] leading-4 text-slate-500">
                        {composition.excused > 0
                          ? `${composition.excused} excused ${
                              composition.excused === 1 ? 'name is' : 'names are'
                            } excluded from the chase list.`
                          : 'No excused names for this war.'}
                      </p>
                    </>
                  ) : (
                    <p className="text-[12.5px] leading-5 text-slate-500">
                      No attacks or war lists written yet for this war.
                    </p>
                  )}
                </ChartFrame>

                <ChartFrame
                  title="Attacks by player"
                  description="Top 10 reported this war"
                  footer="Exact bot counters; this summary does not carry a per-day series, so nothing is interpolated."
                >
                  <BarChart
                    data={attacksChart}
                    height={140}
                    ariaLabel="Attacks reported per player this war"
                  />
                </ChartFrame>
              </div>

              <Card>
                <CardHeader
                  title="Needs attention"
                  description="Players the bot is currently chasing"
                />
                <div className="px-5 py-3">
                  {(summary?.war?.missing_list ?? []).length > 0 ? (
                    <>
                      <div className="flex flex-wrap gap-x-2 gap-y-1.5">
                        {(summary?.war?.missing_list ?? []).slice(0, 12).map((entry, index) => {
                          const name = entryName(entry)
                          return (
                            <span
                              key={`${name}-${index}`}
                              className="border border-white/[0.1] px-2 py-0.5 text-[11.5px] leading-4 text-slate-300"
                            >
                              {name || 'Unnamed entry'}
                            </span>
                          )
                        })}
                        {(summary?.war?.missing_list ?? []).length > 12 ? (
                          <span className="data-mono px-2 py-0.5 text-[11.5px] text-slate-500">
                            +{(summary?.war?.missing_list ?? []).length - 12} more
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-3">
                        <Link href={`/dashboard/${guildId}/war`} className={buttonClass('secondary', 'sm')}>
                          Open the war board
                          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                        </Link>
                      </div>
                    </>
                  ) : (
                    <p className="text-[12.5px] leading-5 text-slate-500">
                      No one is on the missing list. Every listed player has reported for this war.
                    </p>
                  )}
                </div>
              </Card>
            </div>
          ) : null}

          {tab === 'schedule' ? (
            <div role="tabpanel" aria-label="Schedule">
            <Card>
              <CardHeader
                title="Maze schedule"
                description={
                  mazeEvent && mazeEnd
                    ? `Ends ${formatDateTime(mazeEnd)} · pings ${
                        maze?.ping_enabled_global ? 'on' : 'off'
                      }`
                    : 'Shared calendar'
                }
                action={
                  scheduleState ? (
                    <Badge tone={scheduleState.tone} dot>
                      {scheduleState.label}
                    </Badge>
                  ) : undefined
                }
              />
              <CardBody>
                {mazeEvent && mazeEnd ? (
                  <div className="space-y-3">
                    <div className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
                      {moments.map((moment) => {
                        const isLive = liveMoment?.start.getTime() === moment.start.getTime()
                        const isNext = upcoming?.start.getTime() === moment.start.getTime()
                        return (
                          <div
                            key={`${moment.percent}-${moment.start.toISOString()}`}
                            className="flex items-baseline justify-between gap-3 border-b border-white/[0.07] py-2.5"
                          >
                            <span
                              className={`data-mono text-[13px] ${
                                isLive
                                  ? 'text-accent-300'
                                  : moment.past
                                    ? 'text-slate-600'
                                    : 'text-slate-200'
                              }`}
                            >
                              {moment.percent}
                            </span>
                            <span className="truncate text-[11.5px] leading-4 text-slate-500">
                              {moment.past ? (
                                'Passed'
                              ) : isLive ? (
                                <span className="text-accent-300">
                                  ends in {formatDuration(moment.end.getTime() - now.getTime())}
                                </span>
                              ) : isNext ? (
                                <span className="data-mono text-slate-300">
                                  in {formatDuration(moment.start.getTime() - now.getTime())}
                                </span>
                              ) : (
                                formatDateTime(moment.start)
                              )}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                    {upcomingChunks.length > 1 ? (
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-slate-500">
                        <span className="mono-label">Next</span>
                        {upcomingChunks.slice(0, 3).map((moment) => (
                          <span key={moment.start.toISOString()} className="data-mono text-slate-300">
                            {moment.percent}
                          </span>
                        ))}
                      </p>
                    ) : null}
                    <div>
                      <Link href={`/dashboard/${guildId}/maze`} className={buttonClass('secondary', 'sm')}>
                        Open maze
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                      </Link>
                    </div>
                  </div>
                ) : (
                  <EmptyState
                    icon={<MapIcon className="h-4 w-4" aria-hidden />}
                    title="No maze on the shared calendar"
                    description="Discount windows appear here once a maze week is scheduled."
                    action={
                      <Link href={`/dashboard/${guildId}/maze`} className={buttonClass('secondary', 'sm')}>
                        Open maze
                      </Link>
                    }
                  />
                )}
              </CardBody>
            </Card>
            </div>
          ) : null}

          {tab === 'setup' && isStaff ? (
            <div role="tabpanel" aria-label="Setup">
            <Card>
              <CardHeader
                title="Server setup"
                description={`${setup.configured} of ${setup.total} set`}
                action={
                  <Link href={`/dashboard/${guildId}/setup`} className={buttonClass('secondary', 'sm')}>
                    Open setup
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                }
              />
              <CardBody className="space-y-4">
                <GoalProgress
                  value={setup.configured}
                  max={setup.total}
                  label="Setup progress"
                  tone={setup.complete ? 'green' : 'purple'}
                  hint={
                    setup.complete
                      ? `All ${setup.total} settings are saved. The bot reads them on its next command.`
                      : `${setup.total - setup.configured} left. Each one is a paste into the setup page.`
                  }
                />
                {setup.next ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-y border-white/[0.07] py-2.5">
                    <span className="text-[12.5px] text-slate-300">
                      Next: <span className="text-slate-100">{setup.next.label}</span>
                    </span>
                    <EffortBadge
                      text={setup.next.key === 'teams' ? '1 team, 1 minute' : '1 field, 20 seconds'}
                    />
                  </div>
                ) : null}
                <ul className="divide-y divide-white/[0.07]">
                  {setup.tasks.map((task) => (
                    <li
                      key={task.key}
                      className="flex items-center justify-between gap-4 py-2.5 text-[12.5px]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-1 w-1 shrink-0 rounded-full ${
                            task.configured ? 'bg-sage-500' : 'bg-white/[0.2]'
                          }`}
                          aria-hidden
                        />
                        <span className="truncate text-slate-300">{task.label}</span>
                      </span>
                      <span className={task.configured ? 'text-slate-400' : 'text-warn-300'}>
                        {task.value}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 space-y-4 lg:col-span-4">
          <Card>
            <CardHeader
              title="Plan"
              description={isTrial ? 'Free trial' : isPremium ? 'Premium' : 'Expired'}
              action={<Badge tone={plan.tone}>{plan.label}</Badge>}
            />
            <CardBody className="space-y-4">
              {isTrial ? (
                <>
                  <GoalProgress
                    value={trialElapsedDays}
                    max={TRIAL_DAYS}
                    label="Trial progress"
                    tone="green"
                    hint={`${trialDays} of ${TRIAL_DAYS} days left`}
                  />
                  <MilestoneTimeline
                    rows={[
                      {
                        when: trialStart ? formatDate(trialStart) : '—',
                        title: 'Trial starts',
                        detail: `${TRIAL_DAYS} days of full access, no card`,
                        state: 'done',
                      },
                      {
                        when: trialReminder ? formatDate(trialReminder) : '—',
                        title: 'Reminder',
                        detail: 'Billing flags the plan picker; nothing is charged',
                        state: trialReminder && now >= trialReminder ? 'done' : 'now',
                      },
                      {
                        when: trialEnd ? formatDate(trialEnd) : '—',
                        title: 'Trial ends',
                        detail: 'Tracking pauses; every record is kept',
                        state: trialDays <= 1 ? 'now' : 'next',
                      },
                    ]}
                  />
                  {trialUrgent ? (
                    <LossNotice title="When the trial ends, tracking pauses">
                      New attacks stop being counted until a plan is active. Aliases, war history and
                      warnings stay exactly as they are.
                    </LossNotice>
                  ) : null}
                  <Reassurance items={['No card needed', 'Tracking pauses, data kept']} />
                  <Link
                    href={`/dashboard/${guildId}/billing`}
                    className={buttonClass('secondary', 'sm', 'w-full')}
                  >
                    {trialUrgent ? 'Pick a plan' : 'See plans'}
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </>
              ) : isPremium ? (
                <>
                  <p className="text-[12.5px] leading-5 text-slate-400">{plan.description}</p>
                  <p className="text-[11.5px] leading-4 text-slate-500">
                    {guild.premium_ends_at ? (
                      <>
                        Paid through{' '}
                        <span className="data-mono text-slate-300">
                          {formatDate(guild.premium_ends_at)}
                        </span>
                      </>
                    ) : (
                      'No renewal date stored.'
                    )}
                  </p>
                  <Link
                    href={`/dashboard/${guildId}/billing`}
                    className={buttonClass('secondary', 'sm', 'w-full')}
                  >
                    Manage plan
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </>
              ) : (
                <>
                  <LossNotice title="The bot is paused for this server">
                    Changes cannot be saved and new attacks are not counted until a plan is active.
                    Existing history is kept.
                  </LossNotice>
                  <Link
                    href={`/dashboard/${guildId}/billing`}
                    className={buttonClass('secondary', 'sm', 'w-full')}
                  >
                    Reactivate on Billing
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Roster" description="Aliases and records" />
            <div className="px-5 py-1">
              <Link
                href={`/dashboard/${guildId}/aliases`}
                className="group flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px] transition-colors"
              >
                <span className="text-slate-300 transition-colors group-hover:text-slate-100">
                  Aliases
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="data-mono text-slate-300">
                    {summary ? summary.aliasCount : '—'}
                  </span>
                  <ArrowUpRight
                    className="h-3.5 w-3.5 text-slate-600 transition-colors group-hover:text-slate-300"
                    aria-hidden
                  />
                </span>
              </Link>
              <Link
                href={`/dashboard/${guildId}/war`}
                className="group flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px] transition-colors"
              >
                <span className="text-slate-300 transition-colors group-hover:text-slate-100">
                  Warnings
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="data-mono text-slate-300">
                    {summary ? summary.warningCount : '—'}
                  </span>
                  <ArrowUpRight
                    className="h-3.5 w-3.5 text-slate-600 transition-colors group-hover:text-slate-300"
                    aria-hidden
                  />
                </span>
              </Link>
              <div className="flex items-center justify-between gap-4 py-2.5 text-[12.5px]">
                <span className="text-slate-300">Blacklist</span>
                <span className={guild.is_blacklisted ? 'text-danger-300' : 'text-slate-400'}>
                  {guild.is_blacklisted ? 'Yes' : 'No'}
                </span>
              </div>
            </div>
          </Card>

          <div className="flex flex-wrap gap-x-6 gap-y-1.5 px-1 text-[11.5px] text-slate-600">
            <span>
              Guild <span className="data-mono">{guildId}</span>
            </span>
            <span>Times in your local timezone</span>
          </div>
        </div>
      </div>
    </div>
  )
}
