'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  Lock,
  Map,
  Moon,
  Settings,
  Sparkles,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { getDiscordUserId } from '@/lib/discord'
import {
  isPlayerAdmin,
  listMyIslandPlans,
  listMyMazeSubscriptions,
  listMyPasses,
  listPublishedIslandEvents,
  getMazeWindows,
  listPublishedMazeEvents,
  upsertMazeSubscription,
  type IslandEventRow,
  type IslandPlanRow,
  type MazeEventRow,
  type MazeSubscriptionRow,
  type PlayerPassRow,
} from '@/lib/player-data'
import { buildMazeMoments, upcomingMazeMoments, type MazeMoment } from '@/lib/maze'
import { MAZE_WINDOWS, type MazeWindow } from '@/lib/constants'
import { formatDate, formatDateTime } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { isPassActive, isTrialPass, trialDaysLeft, TRIAL_DAYS } from '@/lib/player-trial'
import PlanPicker from '@/components/player/plan-picker'
import { RedeemCouponCard } from '@/components/pass-coupons'
import MazeTimeline from '@/components/player/maze-timeline'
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
  Toggle,
  buttonClass,
} from '@/components/ui'
import { Tabs } from '@/components/overlays'
import { BarChart, BreakdownBar, ChartFrame, type ChartDatum } from '@/components/charts'
import { useToast } from '@/lib/toast'

const DAY_MS = 86_400_000

type MilestoneRow = {
  when: string
  title: string
  detail?: string
  state: 'done' | 'now' | 'next'
}

/**
 * First visit for a signed-in player: the server starts the one-time 14-day trial
 * (service role). Idempotent, so a failed or repeated call is harmless.
 */
async function startTrial(): Promise<boolean> {
  try {
    const response = await fetch('/api/player/trial', { method: 'POST' })
    return response.ok
  } catch {
    return false
  }
}

/** The next DM of a saved island plan, in local time, or null when none is ahead. */
function nextPlanPing(plan: IslandPlanRow | null | undefined, now: Date): Date | null {
  if (!plan) return null
  const start = new Date(plan.plan_started_at).getTime()
  if (!Number.isFinite(start)) return null
  const upcoming = (plan.steps ?? [])
    .map((step) => ({
      step,
      at: new Date(start + (Number(step.at_minutes) + 2) * 60_000),
    }))
    .filter((entry) => entry.at.getTime() > now.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime())
  return upcoming[0]?.at ?? null
}

function planTargetLabel(event: IslandEventRow, plan: IslandPlanRow | null | undefined): string {
  if (!plan) return 'no target'
  const nodes = (event.ladder?.nodes ?? []).filter((node) => !node.ignored)
  return nodes[plan.target_index - 1]?.label ?? `node ${plan.target_index}`
}

/** The trial (or paid pass) as a schedule, with the real dates stored on the pass. */
function passMilestones(
  pass: PlayerPassRow | undefined,
  now: Date,
  active: boolean,
): MilestoneRow[] {
  const day = DAY_MS
  const start = pass ? new Date(pass.starts_at) : now
  const end = pass?.expires_at
    ? new Date(pass.expires_at)
    : new Date(start.getTime() + TRIAL_DAYS * day)
  const reminderAt = new Date(start.getTime() + Math.max(0, TRIAL_DAYS - 2) * day)
  const trial = pass ? isTrialPass(pass) : true

  if (!active) {
    return [
      {
        when: pass ? formatDate(pass.starts_at) : 'Today',
        title: 'Pass started',
        state: 'done',
      },
      {
        when: pass ? formatDate(pass.expires_at) : '—',
        title: 'DMs paused',
        detail: 'Maze discount DMs and island skip pings stop here.',
        state: 'done',
      },
      {
        when: 'Next',
        title: 'Pick a pass to resume',
        detail: 'Your targets and plans are kept.',
        state: 'now',
      },
    ]
  }

  if (pass && !trial) {
    return [
      {
        when: formatDate(pass.starts_at),
        title: 'Pass started',
        state: 'done',
      },
      {
        when: formatDate(pass.expires_at),
        title: 'Renews',
        detail: 'Access runs to the end of the paid period. Cancel before this date.',
        state: 'next',
      },
    ]
  }

  const rows: MilestoneRow[] = [
    {
      when: formatDate(start),
      title: 'Trial started',
      detail: `Full access for ${TRIAL_DAYS} days, no card`,
      state: 'done',
    },
    {
      when: formatDate(reminderAt),
      title: 'Reminder DM',
      detail: 'One message before anything changes',
      state: now.getTime() >= reminderAt.getTime() ? 'done' : 'now',
    },
    {
      when: formatDate(end),
      title: 'Trial ends',
      detail: 'The pass pauses until you pay. Nothing charges automatically.',
      state: now.getTime() >= end.getTime() ? 'done' : 'next',
    },
  ]

  return rows
}

export default function PlayerHubPage() {
  const now = useNow(30_000)
  const toast = useToast()

  const [loading, setLoading] = useState(true)
  const [signedOut, setSignedOut] = useState(false)
  const [checkoutAttempts, setCheckoutAttempts] = useState(0)
  const [discordId, setDiscordId] = useState<string | null>(null)
  const [admin, setAdmin] = useState(false)
  const [passes, setPasses] = useState<PlayerPassRow[]>([])
  const [mazeEvents, setMazeEvents] = useState<MazeEventRow[]>([])
  const [mazeWindows, setMazeWindows] = useState<MazeWindow[]>(MAZE_WINDOWS)
  const [islandEvents, setIslandEvents] = useState<IslandEventRow[]>([])
  const [islandPlans, setIslandPlans] = useState<Record<number, IslandPlanRow | null>>({})
  const [mazeSubs, setMazeSubs] = useState<MazeSubscriptionRow[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'today' | 'schedule' | 'plan'>('today')

  const load = useCallback(async () => {
    const supabase = createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      setSignedOut(true)
      setLoading(false)
      return
    }

    const id = getDiscordUserId(user)
    setDiscordId(id)
    if (!id) {
      setError('Could not read your Discord ID from the session. Sign out and in again.')
      setLoading(false)
      return
    }

    try {
      // A player with no pass rows gets the free trial on this first visit. Read
      // passes first so the trial is only requested when there is no history.
      let passRows = await listMyPasses(supabase, id)
      if (passRows.length === 0) {
        const trialStarted = await startTrial()
        passRows = await listMyPasses(supabase, id)
        if (!trialStarted && passRows.length === 0) {
          setError('Your free trial could not start. Refresh to try again, or use a paid pass below.')
        }
      }

      const [adminFlag, mazeRows, islandRows, mazeSubRows, islandPlanRows, windows] =
        await Promise.all([
          isPlayerAdmin(supabase),
          listPublishedMazeEvents(supabase),
          listPublishedIslandEvents(supabase),
          listMyMazeSubscriptions(supabase, id),
          listMyIslandPlans(supabase, id),
          getMazeWindows(supabase),
        ])
      setMazeWindows(windows)

      const upcomingIsland = islandRows.filter(
        (event) => new Date(event.event_end).getTime() >= Date.now(),
      )
      const plans: Record<number, IslandPlanRow | null> = {}
      for (const plan of islandPlanRows) plans[plan.event_id] = plan

      setPasses(passRows)
      setAdmin(adminFlag)
      setMazeEvents(mazeRows)
      setIslandEvents(upcomingIsland)
      setIslandPlans(plans)
      setMazeSubs(mazeSubRows)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load your Player Hub.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('checkout') !== 'success') return
    setNotice('Payment received — activating your pass (usually under a minute).')
  }, [])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('checkout') !== 'success') return
    if (checkoutAttempts >= 6) return
    if (passes.some((pass) => isPassActive(pass, new Date()))) {
      setNotice('Your Player Pass is active. Alerts are ready in your Player Hub.')
      return
    }
    const timer = window.setTimeout(() => {
      setCheckoutAttempts((count) => count + 1)
      void load()
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [checkoutAttempts, load, passes])

  useEffect(() => {
    if (
      checkoutAttempts >= 6 &&
      !passes.some((pass) => isPassActive(pass, new Date())) &&
      new URLSearchParams(window.location.search).get('checkout') === 'success'
    ) {
      setNotice('Payment received, but activation is taking longer than usual. Contact support with your receipt.')
    }
  }, [checkoutAttempts, passes])

  // The furthest-reaching active pass wins; a paid pass always outlives a trial.
  const activePass = useMemo(
    () =>
      passes
        .filter((pass) => isPassActive(pass, now))
        .sort((a, b) => (a.expires_at ?? '').localeCompare(b.expires_at ?? ''))
        .at(-1),
    [passes, now],
  )
  const trialActive = Boolean(activePass && isTrialPass(activePass))
  const trialLeft = trialActive ? trialDaysLeft(activePass?.expires_at, now) : null
  const trialHistory = useMemo(() => passes.some(isTrialPass), [passes])
  // No active pass means the trial (or a paid pass) ran out: the hub locks.
  const locked = !loading && !activePass

  const liveMaze = useMemo(() => {
    return mazeEvents.find((event) => new Date(event.event_end).getTime() > Date.now()) ?? null
  }, [mazeEvents])

  const mazeMoments: MazeMoment[] = useMemo(
    () =>
      liveMaze
        ? buildMazeMoments(liveMaze.event_start, liveMaze.event_end, liveMaze.maze_type, mazeWindows)
        : [],
    [liveMaze, mazeWindows],
  )
  const nextMaze = upcomingMazeMoments(mazeMoments, new Date(), 3)

  const toggleMaze = async (eventId: number, enabled: boolean) => {
    if (!discordId || locked) return
    const snapshot = mazeSubs
    // Optimistic: the switch flips now; the write reconciles in the background.
    setMazeSubs((current) => {
      const existing = current.find((row) => row.event_id === eventId)
      if (existing) {
        return current.map((row) =>
          row.event_id === eventId ? { ...row, alerts_enabled: enabled } : row,
        )
      }
      return [
        ...current,
        {
          id: -1,
          discord_id: discordId,
          event_id: eventId,
          alerts_enabled: enabled,
          sent_moments: [],
          last_error: null,
          created_at: new Date().toISOString(),
        },
      ]
    })
    setBusy(`maze-${eventId}`)
    try {
      await upsertMazeSubscription(createClient(), { discordId, eventId, alertsEnabled: enabled })
      toast.success(
        enabled ? 'Maze alerts on' : 'Maze alerts off',
        enabled ? 'You will get a DM at every discount window.' : 'The switch is saved; turn it back on any time.',
      )
    } catch (caught) {
      setMazeSubs(snapshot)
      toast.error(
        'Could not save maze alerts',
        caught instanceof Error ? caught.message : 'The switch was put back.',
      )
    } finally {
      setBusy(null)
    }
  }

  const togglePlanPings = async (eventId: number, enabled: boolean) => {
    if (!discordId || locked) return
    const snapshot = islandPlans
    // Optimistic: the switch flips now; the write reconciles in the background.
    setIslandPlans((current) => {
      const existing = current[eventId]
      if (!existing) return current
      return { ...current, [eventId]: { ...existing, pings_enabled: enabled } }
    })
    setBusy(`island-${eventId}`)
    try {
      const response = await fetch('/api/player/plan', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, enabled }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        throw new Error(payload.message ?? 'Could not save your ping setting.')
      }
      toast.success(
        enabled ? 'Island pings on' : 'Island pings off',
        enabled ? 'The bot pings at every step in this plan.' : 'Your plan is kept; pings stay off.',
      )
    } catch (caught) {
      setIslandPlans(snapshot)
      toast.error(
        'Could not save your ping setting',
        caught instanceof Error ? caught.message : 'The switch was put back.',
      )
    } finally {
      setBusy(null)
    }
  }

  const mazeSub = liveMaze ? mazeSubs.find((row) => row.event_id === liveMaze.id) : undefined
  const hasPlan = Object.values(islandPlans).some(Boolean)
  const completedSteps = [hasPlan, Boolean(activePass)].filter(Boolean).length

  const milestones = useMemo(
    () => passMilestones(activePass ?? passes[0], now, Boolean(activePass)),
    [activePass, passes, now],
  )

  /** Upcoming DMs per local day for the next week: maze windows plus saved island steps. */
  const pingsByDay: ChartDatum[] = useMemo(() => {
    const dayStart = new Date(now)
    dayStart.setHours(0, 0, 0, 0)
    const counts = new Array<number>(7).fill(0)
    const add = (at: Date) => {
      const offset = Math.floor((at.getTime() - dayStart.getTime()) / DAY_MS)
      if (at.getTime() > now.getTime() && offset >= 0 && offset < 7) counts[offset] += 1
    }
    for (const moment of mazeMoments) add(new Date(moment.at))
    for (const plan of Object.values(islandPlans)) {
      if (!plan?.steps) continue
      const base = new Date(plan.plan_started_at).getTime()
      if (!Number.isFinite(base)) continue
      for (const step of plan.steps) add(new Date(base + (Number(step.at_minutes) + 2) * 60_000))
    }
    return counts.map((value, index) => {
      const date = new Date(dayStart.getTime() + index * DAY_MS)
      return {
        label: date.toLocaleDateString(undefined, { weekday: 'short' }),
        sublabel: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        value,
      }
    })
  }, [islandPlans, mazeMoments, now])

  const pingTotal = pingsByDay.reduce((sum, datum) => sum + datum.value, 0)

  /** Saved-plan progress: pings the bot has already sent vs the rest of the plan. */
  const planProgress = useMemo(() => {
    let sent = 0
    let queued = 0
    for (const plan of Object.values(islandPlans)) {
      if (!plan) continue
      const steps = plan.steps ?? []
      const prefix = `${plan.revision}:`
      const done = (plan.sent_pings ?? []).filter((key) => key.startsWith(prefix)).length
      sent += Math.min(done, steps.length)
      queued += Math.max(0, steps.length - done)
    }
    return { sent, queued, total: sent + queued }
  }, [islandPlans])

  // One loss notice per page, and only when something really is at risk.
  const endingSoon = trialActive && trialLeft !== null && trialLeft <= 2
  const expired = !loading && !activePass && trialHistory
  const showLossNotice = endingSoon || expired

  if (signedOut) {
    return (
      <Card>
        <CardBody className="py-12">
          <EmptyState
            icon={<Sparkles className="h-6 w-6" />}
            title="Sign in to open your Player Hub"
            description="One Discord sign-in. Your pass, schedule picks and alert toggles live here."
            action={
              <Button
                onClick={() =>
                  void createClient().auth.signInWithOAuth({
                    provider: 'discord',
                    options: {
                      redirectTo: `${window.location.origin}/auth/callback?next=/player/hub`,
                      scopes: 'identify',
                    },
                  })
                }
              >
                Continue with Discord
              </Button>
            }
          />
        </CardBody>
      </Card>
    )
  }

  if (loading) {
    return (
      <div className="space-y-8">
        <div>
          <Skeleton lines={1} className="max-w-[220px]" />
          <Skeleton lines={1} className="mt-3 max-w-[420px]" />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="surface p-4">
            <Skeleton lines={3} />
          </div>
          <div className="surface p-4">
            <Skeleton lines={3} />
          </div>
          <div className="surface p-4">
            <Skeleton lines={3} />
          </div>
        </div>
        <div className="surface p-4">
          <Skeleton lines={5} />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Player Hub"
        title={
          trialActive
            ? 'Your free trial is active'
            : activePass
              ? 'Your pass is active'
              : trialHistory
                ? 'Your trial has ended'
                : 'Set up your alerts'
        }
        description="Maze discounts and Progressive Islands pings, in your local time, delivered by DM."
        actions={
          admin ? (
            <Link href="/operator" className={buttonClass('secondary')}>
              <Settings className="h-4 w-4" aria-hidden />
              Operator
            </Link>
          ) : undefined
        }
      />

      {notice ? (
        <Alert tone="green" title="Checkout" onDismiss={() => setNotice(null)}>
          {notice}
        </Alert>
      ) : null}
      {error ? (
        <Alert tone="red" title="Something went wrong" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      <Tabs
        ariaLabel="Player Hub sections"
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'today', label: 'Today' },
          { id: 'schedule', label: 'Schedule' },
          { id: 'plan', label: 'Plan' },
        ]}
      />

      {tab === 'today' ? (
        <div role="tabpanel" id="hub-today" aria-label="Today" className="space-y-6">
          {trialActive ? (
            <Alert
              tone="green"
              title={
                trialLeft !== null ? `Free trial · ${trialLeft} days left` : 'Free trial active'
              }
            >
              Everything is unlocked — maze alerts, island pings and schedule picks. No card needed
              and no automatic charge; your trial ends {formatDate(activePass?.expires_at)}.
            </Alert>
          ) : null}
          {locked && !trialHistory ? (
            <Alert tone="amber" title="Premium features are paused">
              <span className="flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5" aria-hidden />
                Your plans are saved. DMs and new plans resume as soon as a Player Pass is active.
              </span>
            </Alert>
          ) : null}

          {showLossNotice ? (
            <LossNotice
              title={
                endingSoon
                  ? `Your trial ends in ${trialLeft} ${trialLeft === 1 ? 'day' : 'days'}`
                  : 'DMs are paused until a pass is active'
              }
            >
              Maze discount DMs and island skip pings stop on{' '}
              {formatDate(activePass?.expires_at)}. Your targets, plans and schedule picks stay
              saved.
            </LossNotice>
          ) : null}

          <Card>
            <CardHeader
              title="Getting set up"
              description="You are already partway there"
              icon={<CheckCircle2 className="h-4 w-4" aria-hidden />}
              action={
                <Badge tone="purple">{completedSteps} of 2 steps done</Badge>
              }
            />
            <CardBody>
              <div className="grid gap-6 lg:grid-cols-2 lg:gap-10">
                <div className="space-y-4">
                  <GoalProgress
                    value={completedSteps}
                    max={2}
                    label="Setup progress"
                    hint="Arriving already counts: the bar starts at a credited head start, not zero."
                    tone="purple"
                  />
                  <div className="grid gap-2 sm:grid-cols-2">
                    {[
                      { key: 'schedule', label: 'Set a target node', done: hasPlan },
                      { key: 'pass', label: 'Pass active', done: Boolean(activePass) },
                    ].map((step) => (
                      <div
                        key={step.key}
                        className="well flex items-center gap-2 px-3 py-2.5 text-[12.5px] leading-4"
                      >
                        {step.done ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-sage-400" aria-hidden />
                        ) : (
                          <Circle className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden />
                        )}
                        <span className={step.done ? 'text-slate-200' : 'text-slate-400'}>
                          {step.label}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="max-w-[48ch] text-[11.5px] leading-4 text-slate-500">
                      The bot must share a Discord server with you to send DMs.{" "}
                      {process.env.NEXT_PUBLIC_ISLANDS_DISCORD_INVITE ? (
                        <a
                          href={process.env.NEXT_PUBLIC_ISLANDS_DISCORD_INVITE}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-accent-300 hover:text-accent-200"
                        >
                          Join the Discord server →
                        </a>
                      ) : (
                        "Ask the operator for the invite link."
                      )}
                    </p>
                    <Link href="/player/islands" className={buttonClass('secondary', 'sm')}>
                      <Map className="h-3.5 w-3.5" aria-hidden />
                      Set my target node
                    </Link>
                  </div>
                  <EffortBadge
                    text="Two steps: pick a target, save the plan"
                    className="w-fit"
                  />
                  <Reassurance
                    items={[
                      'No card needed',
                      activePass
                        ? activePass.source === 'paddle'
                          ? `Cancel any time before ${formatDate(activePass.expires_at)}`
                          : `Runs until ${formatDate(activePass.expires_at)}`
                        : `Cancel any time before your ${TRIAL_DAYS}-day trial ends`,
                      'Plans are kept when a pass pauses',
                    ]}
                  />
                </div>
                <div className="border-t border-white/[0.07] pt-4 lg:border-l lg:border-t-0 lg:pl-10 lg:pt-0">
                  <p className="mono-label mb-3">Trial timeline</p>
                  <MilestoneTimeline rows={milestones} />
                </div>
              </div>
            </CardBody>
          </Card>

          {pingTotal > 0 || planProgress.total > 0 ? (
            <div className="grid gap-6 lg:grid-cols-2">
              {pingTotal > 0 ? (
              <ChartFrame
                title="Upcoming DMs"
                description="Maze windows and island steps already scheduled"
                summary={`${pingTotal} ${pingTotal === 1 ? 'DM' : 'DMs'} over the next 7 days`}
              >
                <BarChart data={pingsByDay} ariaLabel="Upcoming DMs per day over the next 7 days" height={140} />
              </ChartFrame>
            ) : null}
            {planProgress.total > 0 ? (
              <ChartFrame
                title="Island plan progress"
                description="Pings sent against what is still queued"
                summary={`${planProgress.sent} of ${planProgress.total} pings sent`}
              >
                <BreakdownBar
                  ariaLabel="Island plan progress: pings sent versus still queued"
                  segments={[
                    { label: 'Sent', value: planProgress.sent, tone: 'green' },
                    { label: 'Queued', value: planProgress.queued, tone: 'slate' },
                  ]}
                />
              </ChartFrame>
            ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'schedule' ? (
        <div role="tabpanel" id="hub-schedule" aria-label="Schedule" className="space-y-6">
          <Card>
            <CardHeader
              title="Maze alerts"
              description={
                liveMaze
                  ? `${formatDate(liveMaze.event_start)} → ${formatDate(liveMaze.event_end)}`
                  : 'No live event'
              }
              icon={<Moon className="h-4 w-4" aria-hidden />}
              action={
                liveMaze ? (
                  <Toggle
                    checked={mazeSub?.alerts_enabled ?? true}
                    onChange={(value) => void toggleMaze(liveMaze.id, value)}
                    disabled={locked || busy === `maze-${liveMaze.id}`}
                    label="Alerts"
                  />
                ) : null
              }
            />
            <CardBody className="space-y-4">
              {liveMaze ? (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {nextMaze.length === 0 ? (
                      <p className="text-[12.5px] leading-5 text-slate-500">
                        No upcoming discount windows.
                      </p>
                    ) : (
                      nextMaze.map((moment) => (
                        <div
                          key={moment.at}
                          className="well px-3 py-2.5"
                        >
                          <p className="data-mono text-[13px] text-slate-100">{moment.percent}</p>
                          <p className="data-mono mt-0.5 text-[11px] leading-4 text-slate-500">
                            {formatDateTime(moment.at)}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                  <MazeTimeline
                    moments={mazeMoments}
                    eventStart={liveMaze.event_start}
                    windows={mazeWindows}
                    tone="board"
                  />
                </>
              ) : (
                <EmptyState
                  icon={<Moon className="h-5 w-5" />}
                  title="No maze event is live"
                  description="Alerts start automatically when the operator publishes the next event. The fixed discount schedule is on the maze page."
                  action={
                    <Link href="/player/maze" className={buttonClass('secondary', 'sm')}>
                      See the 7-day schedule
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  }
                />
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Island plans"
              description="Your target node, computed to the lowest gem cost"
              icon={<Map className="h-4 w-4" aria-hidden />}
            />
            <CardBody className="space-y-4">
              {islandEvents.length === 0 ? (
                <EmptyState
                  icon={<Map className="h-5 w-5" />}
                  title="No island event is live"
                  description="Your pass covers every future event automatically. Preview the skip schedule on the islands page."
                  action={
                    <Link href="/player/islands" className={buttonClass('secondary', 'sm')}>
                      Browse island events
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  }
                />
              ) : (
                islandEvents.map((event) => {
                  const plan = islandPlans[event.id] ?? null
                  const nextPing = nextPlanPing(plan, now)
                  return (
                    <div key={event.id} className="well p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-[13px] font-medium text-slate-100">{event.title}</p>
                          <p className="data-mono text-[11px] leading-4 text-slate-500">
                            {formatDate(event.event_start)} → {formatDate(event.event_end)}
                          </p>
                        </div>
                        <Link
                          href={`/player/islands/${event.slug}`}
                          className="text-[12px] font-medium text-accent-300 hover:text-accent-200"
                        >
                          {plan ? 'Adjust plan' : 'Set target node'}
                        </Link>
                      </div>

                      {!plan ? (
                        <p className="mt-3 text-[12px] leading-4 text-slate-500">
                          Set your target node on the island page and the bot starts pinging.
                        </p>
                      ) : (
                        <div className="mt-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] leading-4 text-slate-400">
                            <span>
                              Target{' '}
                              <span className="font-medium text-slate-200">
                                {planTargetLabel(event, plan)}
                              </span>{' '}
                              ·{' '}
                              {plan.total_gems === null
                                ? 'gem price not captured'
                                : `~${plan.total_gems} gems`}
                            </span>
                            <Badge tone={plan.reachable ? 'green' : 'amber'}>
                              {plan.reachable ? 'zero-gem path' : 'gems unavoidable'}
                            </Badge>
                          </div>
                          <div className="flex items-center justify-between">
                            <Toggle
                              checked={plan.pings_enabled ?? true}
                              onChange={(value) => void togglePlanPings(event.id, value)}
                              label="Pings"
                              disabled={locked || busy === `island-${event.id}`}
                            />
                            <span className="data-mono text-[11px] leading-4 text-slate-500">
                              {nextPing ? `Next ${formatDateTime(nextPing)}` : 'No upcoming pings'}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === 'plan' ? (
        <div role="tabpanel" id="hub-plan" aria-label="Plan" className="space-y-6">
          <Card>
            <CardHeader
              title="My pass"
              description="One pass covers maze alerts and every island event"
              icon={<Sparkles className="h-4 w-4" aria-hidden />}
              action={
                activePass ? (
                  <Badge tone={trialActive ? 'purple' : 'green'} dot>
                    {trialActive ? 'Trial' : 'Active'}
                  </Badge>
                ) : null
              }
            />
            <CardBody className="space-y-4">
              {activePass ? (
                <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                  <div>
                    <p className="text-[13px] font-medium text-slate-100">
                      {isTrialPass(activePass) ? 'Free trial' : 'Paid Player Pass'}
                    </p>
                    <p className="mt-1 text-[12.5px] leading-5 text-slate-400">
                      {isTrialPass(activePass)
                        ? `Free until ${formatDate(activePass.expires_at)} · ${trialLeft ?? 0} days left — no card, no automatic charge.`
                        : activePass.source === 'cashfree'
                          ? `Active until ${formatDate(activePass.expires_at)} · one-time payment`
                          : activePass.source === 'paddle'
                            ? `Active until ${formatDate(activePass.expires_at)} · ${
                                activePass.kind === 'player_yearly' ? 'yearly' : 'monthly'
                              } subscription, renews automatically`
                            : `Active until ${formatDate(activePass.expires_at)}`}
                    </p>
                  </div>
                  <p className="max-w-[36ch] text-[11.5px] leading-4 text-slate-500">
                    {isTrialPass(activePass)
                      ? 'Keep it after the trial with a paid Player Pass.'
                      : activePass.source === 'cashfree'
                        ? 'Paid once through Cashfree. It does not auto-renew; buy a new pass here when it ends.'
                        : activePass.source === 'paddle'
                          ? 'Manage or cancel from the Paddle receipt email. Access lasts to the end of the paid period.'
                          : 'Access lasts to the end of the paid period.'}
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-[13px] font-medium text-slate-100">
                    {trialHistory ? 'Your trial ended — unlock with a Player Pass' : 'No active pass yet'}
                  </p>
                  <p className="mt-1 text-[12.5px] leading-5 text-slate-400">
                    {trialHistory
                      ? 'Maze DMs and island pings are paused until you start a pass. Your schedule picks are saved.'
                      : 'One plan, one exact price, cancel any time.'}
                  </p>
                </div>
              )}
              <div className="border-t border-white/[0.07] pt-4">
                <PlanPicker
                  defaultPlan="player_yearly"
                  trialEndsAt={trialActive ? activePass?.expires_at ?? null : null}
                  compact
                />
              </div>
            </CardBody>
          </Card>

          <RedeemCouponCard />

          <Card>
            <CardBody className="flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-slate-400">
              <p className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-accent-300" aria-hidden />
                All times are converted from UTC to your device timezone.
              </p>
              <Link
                href="/player"
                className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-300 hover:text-accent-200"
              >
                Product overview <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </CardBody>
          </Card>
        </div>
      ) : null}
    </div>
  )
}
