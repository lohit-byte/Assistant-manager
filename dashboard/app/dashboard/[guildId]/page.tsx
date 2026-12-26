'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, BookOpen, RefreshCw, Sparkles } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { effectiveTeamLimit } from '@/lib/plans'
import { Skeleton } from '@/components/ui'
import {
  FreshnessPopover,
  MazeIcon,
  RaceFeed,
  RosterCard,
  ScheduleList,
  ScreenHeader,
  SectionHead,
  Segmented,
  Card,
} from '@/components/overview-v2'
import { OverviewStudio } from '@/components/overview-studio'
import { activeAbsences, computeAttendance } from '@/lib/attendance'
import { attackProgress } from '@/lib/overview'
import { listRaceEvents } from '@/lib/race'
import { getGuildSummary, type GuildSummary } from '@/lib/data'
import { buildSetupSummary } from '@/lib/setup'
import { createClient } from '@/lib/supabase/client'
import { PLAN_META, TRIAL_DAYS, trialReminderAt } from '@/lib/constants'
import { effectivePlanStatus } from '@/lib/plans'
import type { RaceEvent } from '@/lib/types'
import {
  currentMazeMoment,
  formatDate,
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

export default function OverviewPage() {
  const { guildId, guild, teams, isStaff, canUseFeature } = useGuild()
  const toast = useToast()
  const now = useNow()
  const [summary, setSummary] = useState<GuildSummary | null>(null)
  const [raceEvents, setRaceEvents] = useState<RaceEvent[]>([])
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
        const client = createClient()
        // The feed is a best-effort read: listRaceEvents returns [] on error (the
        // race_events table may not exist yet), so it never blocks the overview.
        const [next, events] = await Promise.all([
          getGuildSummary(client, guildId),
          listRaceEvents(client, guildId),
        ])
        setSummary(next)
        setRaceEvents(events)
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

  const planStatus = effectivePlanStatus(guild)
  const plan = PLAN_META[planStatus] ?? PLAN_META.expired
  const isTrial = planStatus === 'trial'
  const isPremium = planStatus === 'premium'

  const trialEnd = toDate(guild.trial_ends_at)
  const trialStart = trialEnd ? new Date(trialEnd.getTime() - TRIAL_DAYS * TRIAL_DAY_MS) : null
  const trialReminder = trialStart ? trialReminderAt(trialStart) : null
  const trialDays = trialEnd
    ? Math.max(0, Math.ceil((trialEnd.getTime() - now.getTime()) / DAY_MS))
    : 0
  const trialElapsedDays = trialStart
    ? Math.min(TRIAL_DAYS, Math.max(0, (now.getTime() - trialStart.getTime()) / DAY_MS))
    : 0
  const trialUrgent = isTrial && trialDays <= 3

  const required = summary?.settings.attacks_required ?? 6
  const war = summary?.war ?? null
  const warWindow = getWarWindow(war)
  const warStartMs = warWindow.start?.getTime() ?? null
  const warEndMs = warWindow.warEnd?.getTime() ?? null
  const warLeftMs = warEndMs !== null ? Math.max(0, warEndMs - now.getTime()) : null

  const attendance = useMemo(
    () =>
      computeAttendance({
        war,
        required,
        aliases: summary?.aliases ?? [],
        exemptAbsent: summary?.settings.exempt_absent ?? true,
      }),
    [war, required, summary?.aliases, summary?.settings.exempt_absent],
  )

  const progress = useMemo(
    () => attackProgress(attendance.summary, attendance.rows, required),
    [attendance, required],
  )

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
  const nextMoment = liveMoment ?? nextMazeMoment(moments)
  // Staff are appointed from the alias list now, so the checklist is the two
  // channels plus the first team.
  const setup = buildSetupSummary({
    teamCount: teams.length,
    maxTeams: effectiveTeamLimit(guild),
    mazeChannelId: guild.maze_channel_id,
    absenceChannelId: guild.absence_channel_id,
  })

  const updatedLabel = lastLoadedAt
    ? `${formatDuration(now.getTime() - lastLoadedAt.getTime())} ago`
    : 'not yet'

  const dateLabel = now.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })

  const headerMeta = war
    ? [
        dateLabel,
        `${progress.owed} attacks missing`,
        `${progress.playersOwing} ${progress.playersOwing === 1 ? 'player owes' : 'players owe'}`,
        warWindow.active && warLeftMs !== null
          ? `war ends in ${formatDuration(warLeftMs)}`
          : 'war ended',
      ].join(' · ')
    : `${dateLabel} · no war on the board yet`

  // The setup tab is a shortcut into the gated setup page, so it follows the same
  // Server setup / Teams rule instead of "any staff capability".
  const canOpenSetup = canUseFeature('server_setup') || canUseFeature('teams')
  const tabs = [
    { id: 'live', label: 'Live' },
    { id: 'schedule', label: 'Schedule' },
    ...(canOpenSetup
      ? [{ id: 'setup', label: 'Setup', count: setup.total - setup.configured || undefined }]
      : []),
  ]

  const header = (
    <ScreenHeader
      title="Overview"
      meta={headerMeta}
      actions={
        <>
          <FreshnessPopover
            updatedLabel={updatedLabel}
            lastLoadedAt={lastLoadedAt}
            onRefresh={() => load('refresh')}
          />
          <button
            type="button"
            className="d2-btn d2-btn--ghost d2-btn--sm"
            onClick={() => load('refresh')}
            disabled={refreshing}
          >
            <RefreshCw size={14} strokeWidth={1.7} aria-hidden className={refreshing ? 'animate-spin' : undefined} />
            {refreshing ? 'Refreshing' : 'Refresh'}
          </button>
          <Link href={`/dashboard/${guildId}/war`} className="d2-btn d2-btn--primary">
            Open war
            <ArrowUpRight size={15} strokeWidth={1.7} aria-hidden />
          </Link>
        </>
      }
    />
  )

  if (loading && !summary) {
    return (
      <div className="dash2">
        {header}
        <div className="mt-6 grid grid-cols-1 gap-3.5 lg:grid-cols-12">
          <div className="min-w-0 space-y-3.5 lg:col-span-8">
            <div className="d2-card d2-pad">
              <Skeleton lines={5} />
            </div>
            <div className="d2-card d2-pad">
              <Skeleton lines={7} />
            </div>
          </div>
          <div className="min-w-0 space-y-3.5 lg:col-span-4">
            <div className="d2-card d2-pad">
              <Skeleton lines={4} />
            </div>
            <div className="d2-card d2-pad">
              <Skeleton lines={3} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="dash2">
      {header}

      {guild.is_blacklisted ? (
        <div className="mt-4 rounded-[10px] border border-danger-500/40 bg-danger-500/[0.06] px-3.5 py-2.5 text-[12.5px] leading-5 text-danger-300">
          <span className="font-medium">Server blacklisted.</span> The bot ignores this server until
          staff remove it from the blacklist.
        </div>
      ) : null}

      {error ? (
        <div className="mt-4 rounded-[10px] border border-danger-500/40 bg-danger-500/[0.06] px-3.5 py-2.5 text-[12.5px] leading-5 text-danger-300">
          <span className="font-medium">Could not load the overview.</span> {error}{' '}
          <button type="button" className="underline" onClick={() => load()}>
            Try again
          </button>
        </div>
      ) : null}

      <div className="mt-5">
        <Segmented
          value={tab}
          onChange={setTab}
          label="Overview sections"
          options={tabs.map((item) => ({
            value: item.id as OverviewTab,
            label: item.count ? `${item.label} · ${item.count}` : item.label,
          }))}
        />
      </div>

      {tab === 'live' ? (
        <div role="tabpanel" aria-label="Live">
          <OverviewStudio
            guildId={guildId}
            isStaff={isStaff}
            required={required}
            exemptAbsent={summary?.settings.exempt_absent ?? true}
            progress={progress}
            attendance={attendance}
            warnings={summary?.warnings ?? []}
            totalWarnings={summary?.warningCount ?? 0}
            nextMoment={nextMoment}
            warActive={warWindow.active}
            warPhase={warWindow.phase}
            warStartMs={warStartMs}
            warEndMs={warEndMs}
          />

          <div className="mt-3.5 grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            <PlanCard
              guildId={guildId}
              isTrial={isTrial}
              isPremium={isPremium}
              planLabel={plan.label}
              planDescription={plan.description}
              premiumEndsAt={guild.premium_ends_at}
              trialDays={trialDays}
              trialElapsedDays={trialElapsedDays}
              trialStart={trialStart}
              trialReminder={trialReminder}
              trialEnd={trialEnd}
              trialUrgent={trialUrgent}
              nowMs={now.getTime()}
            />

            <RosterCard
              guildId={guildId}
              aliasCount={summary?.aliasCount ?? null}
              warningCount={summary?.warningCount ?? null}
              blacklisted={Boolean(guild.is_blacklisted)}
            />
          </div>

          <RaceFeed guildId={guildId} events={raceEvents} />

          <div className="mt-5 flex flex-wrap gap-x-6 gap-y-1.5 px-1 text-[11px] text-slate-600">
            <span>
              Guild <span className="d2-mono">{guildId}</span>
            </span>
            <span>Times in your local timezone</span>
          </div>
        </div>
      ) : null}

      {tab === 'schedule' ? (
        <div role="tabpanel" aria-label="Schedule" className="mt-3.5">
          <Card className="d2-pad" delay={40}>
            <SectionHead
              title="Maze schedule"
              meta={
                mazeEvent && mazeEnd
                  ? `Ends ${formatDate(mazeEnd)} · pings ${maze?.ping_enabled_global ? 'on' : 'off'}`
                  : 'Shared calendar'
              }
              right={
                mazeEvent ? (
                  <span className={`d2-chip ${mazeEvent.status === 'confirmed' ? '' : 'd2-chip--accent'}`}>
                    {mazeEvent.status === 'confirmed' ? 'Confirmed' : 'Predicted'}
                  </span>
                ) : undefined
              }
            />
            {mazeEvent && mazeEnd ? (
              <div className="mt-3">
                <ScheduleList moments={moments} nowMs={now.getTime()} />
                <div className="mt-4">
                  <Link
                    href={`/dashboard/${guildId}/maze`}
                    className="d2-btn d2-btn--ghost d2-btn--sm"
                  >
                    <MazeIcon />
                    Open maze
                  </Link>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-start gap-2 py-4">
                <p className="text-[13px] font-medium">No maze on the shared calendar</p>
                <p className="d2-label max-w-md">
                  Discount windows appear here once a maze week is scheduled.
                </p>
                <Link
                  href={`/dashboard/${guildId}/maze`}
                  className="d2-btn d2-btn--ghost d2-btn--sm mt-1"
                >
                  <MazeIcon />
                  Open maze
                </Link>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {tab === 'setup' && canOpenSetup ? (
        <div role="tabpanel" aria-label="Setup" className="mt-3.5">
          <Card className="d2-pad" delay={40}>
            <SectionHead
              title="Server setup"
              meta={`${setup.configured} of ${setup.total} set`}
              right={
                <Link
                  href={`/dashboard/${guildId}/setup`}
                  className="d2-btn d2-btn--sm d2-btn--ghost"
                >
                  Open setup
                  <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
                </Link>
              }
            />
            <div className="mt-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="d2-label">Setup progress</span>
                <span className="d2-mono text-[12px]">
                  {setup.configured}/{setup.total}
                </span>
              </div>
              <div className="mt-2">
                <span className="d2-bar">
                  <span
                    style={{ width: `${(setup.configured / Math.max(1, setup.total)) * 100}%` }}
                    data-tone={setup.complete ? 'sage' : 'accent'}
                  />
                </span>
              </div>
              <p className="d2-label mt-2">
                {setup.complete
                  ? `All ${setup.total} settings are saved. The bot reads them on its next command.`
                  : `${setup.total - setup.configured} left. Each one is a paste into the setup page.`}
              </p>
            </div>
            {setup.next ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-y border-white/[0.07] py-2.5">
                <span className="text-[12.5px] text-slate-300">
                  Next: <span className="text-slate-100">{setup.next.label}</span>
                </span>
                <span className="d2-chip" style={{ height: 22, fontSize: 10.5 }}>
                  {setup.next.key === 'teams' ? '1 team, 1 minute' : '1 field, 20 seconds'}
                </span>
              </div>
            ) : null}
            <ul className="mt-1 divide-y divide-white/[0.07]">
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
            <p className="mt-3 border-t border-white/[0.07] pt-3 text-[12px] leading-5 text-slate-400">
              Staff access is appointment-based now.{' '}
              <Link
                href={`/dashboard/${guildId}/setup#setup-staff`}
                className="font-medium text-accent-300 hover:text-accent-200"
              >
                Appoint staff under Server setup → Staff appointments
              </Link>
              . The server owner and platform creators always hold every feature.
            </p>
          </Card>
        </div>
      ) : null}

      <Link
        href="/help"
        className="surface group mt-4 flex flex-wrap items-center justify-between gap-3 p-4 transition-colors hover:border-white/[0.18]"
      >
        <span className="flex min-w-0 items-start gap-3">
          <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden />
          <span>
            <span className="block text-[13px] font-medium text-slate-100">
              Need a guide or stuck on a permission?
            </span>
            <span className="mt-0.5 block text-[12px] leading-5 text-slate-400">
              Search the help library for setup, war, maze pings, aliases and billing, or contact
              support. Most "the bot is silent" cases are a missing View Channel or Send Messages
              permission on that one channel.
            </span>
          </span>
        </span>
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent-300 group-hover:text-accent-200">
          Open help and guides
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
        </span>
      </Link>
    </div>
  )
}

function PlanCard({
  guildId,
  isTrial,
  isPremium,
  planLabel,
  planDescription,
  premiumEndsAt,
  trialDays,
  trialElapsedDays,
  trialStart,
  trialReminder,
  trialEnd,
  trialUrgent,
  nowMs,
}: {
  guildId: string
  isTrial: boolean
  isPremium: boolean
  planLabel: string
  planDescription: string
  premiumEndsAt: string | null
  trialDays: number
  trialElapsedDays: number
  trialStart: Date | null
  trialReminder: Date | null
  trialEnd: Date | null
  trialUrgent: boolean
  nowMs: number
}) {
  return (
    <Card className="d2-pad" delay={280}>
      <SectionHead
        title="Plan"
        meta={isTrial ? 'Free trial' : isPremium ? 'Premium' : 'Free'}
        right={
          <span className={`d2-chip ${isTrial ? 'd2-chip--accent' : ''}`}>{planLabel}</span>
        }
      />
      <div className="mt-4 space-y-3">
        {isTrial ? (
          <>
            <div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="d2-label">Trial progress</span>
                <span className="d2-mono text-[12px]">{trialDays} of {TRIAL_DAYS} days left</span>
              </div>
              <div className="mt-2">
                <span className="d2-bar">
                  <span
                    style={{ width: `${(trialElapsedDays / TRIAL_DAYS) * 100}%` }}
                    data-tone="sage"
                  />
                </span>
              </div>
            </div>
            <div className="space-y-1.5 border-t border-white/[0.07] pt-3">
              <PlanRow
                when={trialStart ? formatDate(trialStart) : '—'}
                title="Trial starts"
                detail={`${TRIAL_DAYS} days of full access, no card`}
                done
              />
              <PlanRow
                when={trialReminder ? formatDate(trialReminder) : '—'}
                title="Reminder"
                detail="Billing flags the plan picker; nothing is charged"
                active={Boolean(trialReminder && nowMs >= trialReminder.getTime())}
              />
              <PlanRow
                when={trialEnd ? formatDate(trialEnd) : '—'}
                title="Trial ends"
                detail="Paid automations stop; war tracking and reminders stay free"
                active={!trialReminder || nowMs < trialReminder.getTime()}
              />
            </div>
            {trialUrgent ? (
              <p className="rounded-[8px] border border-warn-400/25 bg-warn-400/[0.05] px-3 py-2 text-[11.5px] leading-4 text-warn-300">
                Live board refreshes, warnings, absence and race or maze stop when the trial
                ends. War tracking, reminders, aliases, one team and all history stay in Discord.
              </p>
            ) : null}
            <Link
              href={`/dashboard/${guildId}/billing`}
              className="d2-btn d2-btn--ghost d2-btn--sm w-full"
            >
              {trialUrgent ? 'Pick a plan' : 'See plans'}
              <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
            </Link>
          </>
        ) : isPremium ? (
          <>
            <p className="text-[12.5px] leading-5 text-slate-400">{planDescription}</p>
            <p className="text-[11.5px] leading-4 text-slate-500">
              {premiumEndsAt ? (
                <>
                  Paid through{' '}
                  <span className="d2-mono text-slate-300">{formatDate(premiumEndsAt)}</span>
                </>
              ) : (
                'No renewal date stored.'
              )}
            </p>
            <Link
              href={`/dashboard/${guildId}/billing`}
              className="d2-btn d2-btn--ghost d2-btn--sm w-full"
            >
              Manage plan
              <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
            </Link>
          </>
        ) : (
          <>
            <p className="rounded-[8px] border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[11.5px] leading-4 text-slate-400">
              War tracking, reminders, aliases and one team are free in Discord. The dashboard, live board
              refreshes, warnings, absence and race or maze need a paid plan.
            </p>
            <Link
              href={`/dashboard/${guildId}/billing`}
              className="d2-btn d2-btn--ghost d2-btn--sm w-full"
            >
              See plans
              <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
            </Link>
          </>
        )}
      </div>
    </Card>
  )
}

function PlanRow({
  when,
  title,
  detail,
  done = false,
  active = false,
}: {
  when: string
  title: string
  detail: string
  done?: boolean
  active?: boolean
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[12px] text-slate-200">
          {done ? (
            <Sparkles size={12} strokeWidth={1.7} className="text-sage-400" aria-hidden />
          ) : active ? (
            <span className="h-1.5 w-1.5 rounded-full bg-accent-500" aria-hidden />
          ) : (
            <span className="h-1.5 w-1.5 rounded-full border border-white/20" aria-hidden />
          )}
          {title}
        </p>
        <p className="d2-label">{detail}</p>
      </div>
      <span className="d2-mono shrink-0 text-[10.5px] text-slate-500">{when}</span>
    </div>
  )
}
