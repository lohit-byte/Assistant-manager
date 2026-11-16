'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, Map, RefreshCw } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { effectiveTeamLimit } from '@/lib/plans'
import { WarSpine } from '@/components/war-spine'
import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  PageHeader,
  ProgressBar,
  Spinner,
  buttonClass,
} from '@/components/ui'
import { getGuildSummary, type GuildSummary } from '@/lib/data'
import { buildSetupSummary } from '@/lib/setup'
import { createClient } from '@/lib/supabase/client'
import { PLAN_META, TRIAL_DAYS } from '@/lib/constants'
import {
  currentMazeMoment,
  formatDateTime,
  formatDuration,
  getWarWindow,
  mazeMoments,
  nextMazeMoment,
  toDate,
} from '@/lib/format'
import { useNow } from '@/lib/hooks'

export default function OverviewPage() {
  const { guildId, guild, teams, isStaff } = useGuild()
  const now = useNow()
  const [summary, setSummary] = useState<GuildSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') setRefreshing(true)
      else setLoading(true)
      setError(null)

      try {
        setSummary(await getGuildSummary(createClient(), guildId))
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not load the overview.')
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

  const plan = PLAN_META[guild.premium_status ?? ''] ?? PLAN_META.expired
  const trialDays = useMemo(() => {
    const end = toDate(guild.trial_ends_at)
    if (!end) return 0
    return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86_400_000))
  }, [guild.trial_ends_at, now])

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
  })

  const mazeHint = liveMoment
    ? `Ends in ${formatDuration(liveMoment.end.getTime() - now.getTime())}`
    : upcoming
      ? `Starts in ${formatDuration(upcoming.start.getTime() - now.getTime())}`
      : 'No schedule'

  return (
    <div>
      <PageHeader
        title="Server snapshot"
        description="War, maze and roster, read from the same tables the bot writes."
        actions={
          <Button variant="secondary" onClick={() => load('refresh')} loading={refreshing}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        }
      />

      {guild.is_blacklisted ? (
        <Alert tone="red" className="mb-4" title="Server blacklisted">
          The bot ignores this server until staff remove it from the blacklist.
        </Alert>
      ) : null}

      {error ? (
        <Alert tone="red" className="mb-4" title="Could not load the overview">
          {error}
        </Alert>
      ) : null}

      <WarSpine
        guildId={guildId}
        war={warWindow}
        counts={{ missing: warMissing, excused: warExcused, logged: warLogged }}
      />

      <div className="space-y-4">
        <section
          aria-label="Current state"
          className="surface grid grid-cols-1 divide-y divide-white/[0.07] sm:grid-cols-2 sm:divide-x sm:divide-y-0"
        >
          <div className="px-4 py-3">
            <p className="mono-label">Plan</p>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-[15px] text-slate-100">{plan.label}</span>
              {guild.premium_status === 'trial' ? (
                <span className="data-mono text-[11.5px] text-slate-500">
                  {trialDays} of {TRIAL_DAYS} days left
                </span>
              ) : null}
            </div>
            {guild.premium_status === 'trial' ? (
              <ProgressBar
                className="mt-2.5"
                value={trialDays}
                max={TRIAL_DAYS}
                tone={plan.tone}
                size="sm"
              />
            ) : (
              <p className="mt-1 text-[11.5px] text-slate-500">{plan.description}</p>
            )}
          </div>

          <div className="px-4 py-3">
            <p className="mono-label">Next maze discount</p>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="data-mono text-[15px] text-slate-100">
                {liveMoment
                  ? `${liveMoment.percent} live`
                  : upcoming
                    ? upcoming.percent
                    : '—'}
              </span>
              <span className="text-[11.5px] text-slate-500">{mazeHint}</span>
            </div>
            {upcomingChunks.length > 1 ? (
              <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-slate-500">
                <span className="mono-label">Next</span>
                {upcomingChunks.slice(0, 3).map((moment) => (
                  <span key={moment.start.toISOString()} className="data-mono text-slate-300">
                    {moment.percent}
                  </span>
                ))}
              </p>
            ) : null}
          </div>
        </section>

        <Card>
          <CardHeader
            title="Maze schedule"
            description={mazeEvent && mazeEnd ? `Ends ${formatDateTime(mazeEnd)}` : undefined}
            action={
              <Link
                href={`/dashboard/${guildId}/maze`}
                className="inline-flex items-center gap-1 text-[12px] text-slate-400 transition-colors hover:text-slate-100"
              >
                Maze
                <ArrowUpRight className="h-3 w-3" aria-hidden />
              </Link>
            }
          />
          <CardBody>
            {loading ? (
              <Spinner label="Loading" />
            ) : mazeEvent && mazeEnd ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-slate-500">
                  <span className={mazeEvent.status === 'confirmed' ? 'text-sage-400' : 'text-warn-300'}>
                    {mazeEvent.status === 'confirmed' ? 'Confirmed' : 'Predicted'}
                  </span>
                  <span>
                    Pings{' '}
                    <span className={maze && maze.ping_enabled_global ? 'text-sage-400' : 'text-slate-500'}>
                      {maze && maze.ping_enabled_global ? 'on' : 'off'}
                    </span>
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3 lg:grid-cols-6">
                  {moments.map((moment) => {
                    const isNext =
                      liveMoment?.start.getTime() === moment.start.getTime() ||
                      upcoming?.start.getTime() === moment.start.getTime()
                    return (
                      <div
                        key={`${moment.percent}-${moment.start.toISOString()}`}
                        className="border-t border-white/[0.07] py-2.5"
                      >
                        <p
                          className={`data-mono text-[15px] leading-5 ${
                            moment.past
                              ? 'text-slate-600'
                              : isNext
                                ? 'text-accent-300'
                                : 'text-slate-200'
                          }`}
                        >
                          {moment.percent}
                        </p>
                        <p className="mt-0.5 truncate text-[11.5px] leading-4 text-slate-500">
                          {moment.past ? 'Passed' : formatDateTime(moment.start)}
                        </p>
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 border border-white/[0.08] px-3.5 py-3">
                <span className="flex items-center gap-2 text-[12.5px] text-slate-400">
                  <Map className="h-4 w-4 text-slate-500" aria-hidden />
                  No maze on the shared calendar
                </span>
                <Link
                  href={`/dashboard/${guildId}/maze`}
                  className={buttonClass('secondary', 'sm')}
                >
                  Open maze
                </Link>
              </div>
            )}
          </CardBody>
        </Card>

        <div className="grid items-start gap-4 lg:grid-cols-12">
          {isStaff ? (
            <Card className="lg:col-span-7">
              <CardHeader
                title="Server setup"
                description={`${setup.configured} of ${setup.total} set`}
                action={
                  <Link
                    href={`/dashboard/${guildId}/setup`}
                    className={buttonClass('secondary', 'sm')}
                  >
                    Open setup
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                }
              />
              <div className="px-5 py-1">
                {setup.tasks.map((task) => (
                  <div
                    key={task.key}
                    className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px] last:border-b-0"
                  >
                    <span className="text-slate-300">{task.label}</span>
                    <span className={task.configured ? 'text-slate-400' : 'text-warn-300'}>
                      {task.value}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

          <Card className={isStaff ? 'lg:col-span-5' : 'lg:col-span-12'}>
            <CardHeader title="Roster" />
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
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-1.5 text-[11.5px] text-slate-600">
          <span>
            Guild <span className="data-mono">{guildId}</span>
          </span>
          <span>Times in your local timezone</span>
        </div>
      </div>
    </div>
  )
}
