'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  Lock,
  LogOut,
  Map,
  Moon,
  Settings,
  Sparkles,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { getDiscordUserId } from '@/lib/discord'
import {
  isPlayerAdmin,
  listMyIslandSubscriptions,
  listMyMazeSubscriptions,
  listMyPasses,
  listPublishedIslandEvents,
  listPublishedIslandSchedules,
  getMazeWindows,
  listPublishedMazeEvents,
  upsertIslandSubscription,
  upsertMazeSubscription,
  type IslandEventRow,
  type IslandScheduleRow,
  type IslandSubscriptionRow,
  type MazeEventRow,
  type MazeSubscriptionRow,
  type PlayerPassRow,
} from '@/lib/player-data'
import { upcomingPings, type IslandStep } from '@/lib/island'
import { buildMazeMoments, upcomingMazeMoments, type MazeMoment } from '@/lib/maze'
import { MAZE_WINDOWS, type MazeWindow } from '@/lib/constants'
import { formatDate, formatDateTime } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { isPassActive, isTrialPass, trialDaysLeft } from '@/lib/player-trial'
import PlanPicker from '@/components/player/plan-picker'
import MazeTimeline from '@/components/player/maze-timeline'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  PageHeader,
  ProgressBar,
  Spinner,
  Toggle,
  buttonClass,
} from '@/components/ui'

/**
 * First visit for a signed-in player: the server starts the one-time 7-day trial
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

export default function PlayerHubPage() {
  const router = useRouter()
  const now = useNow(30_000)

  const [loading, setLoading] = useState(true)
  const [signedOut, setSignedOut] = useState(false)
  const [checkoutAttempts, setCheckoutAttempts] = useState(0)
  const [discordId, setDiscordId] = useState<string | null>(null)
  const [admin, setAdmin] = useState(false)
  const [passes, setPasses] = useState<PlayerPassRow[]>([])
  const [mazeEvents, setMazeEvents] = useState<MazeEventRow[]>([])
  const [mazeWindows, setMazeWindows] = useState<MazeWindow[]>(MAZE_WINDOWS)
  const [islandEvents, setIslandEvents] = useState<IslandEventRow[]>([])
  const [schedules, setSchedules] = useState<Record<number, IslandScheduleRow[]>>({})
  const [mazeSubs, setMazeSubs] = useState<MazeSubscriptionRow[]>([])
  const [islandSubs, setIslandSubs] = useState<IslandSubscriptionRow[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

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

      const [adminFlag, mazeRows, islandRows, mazeSubRows, islandSubRows, windows] =
        await Promise.all([
          isPlayerAdmin(supabase),
          listPublishedMazeEvents(supabase),
          listPublishedIslandEvents(supabase),
          listMyMazeSubscriptions(supabase, id),
          listMyIslandSubscriptions(supabase, id),
          getMazeWindows(supabase),
        ])
      setMazeWindows(windows)

      const upcomingIsland = islandRows.filter(
        (event) => new Date(event.event_end).getTime() >= Date.now(),
      )
      const scheduleLists = await Promise.all(
        upcomingIsland.map((event) => listPublishedIslandSchedules(supabase, event.id)),
      )

      // The pre-login schedule pick lives in localStorage. Once a pass is
      // active, persist it (or the recommended first variant) so the bot has
      // a subscription to ping — otherwise the paying path never delivers.
      const finalIslandSubs = [...islandSubRows]
      if (passRows.some((pass) => isPassActive(pass, new Date()))) {
        for (let index = 0; index < upcomingIsland.length; index += 1) {
          const event = upcomingIsland[index]
          const options = scheduleLists[index]
          if (options.length === 0) continue
          if (finalIslandSubs.some((row) => row.event_id === event.id)) continue

          const stored = Number(window.localStorage.getItem(`player:island-schedule:${event.id}`))
          const chosen = options.find((option) => option.id === stored) ?? options[0]
          try {
            await upsertIslandSubscription(supabase, {
              discordId: id,
              eventId: event.id,
              scheduleId: chosen.id,
              pingsEnabled: true,
            })
            window.localStorage.removeItem(`player:island-schedule:${event.id}`)
            finalIslandSubs.push({
              id: -1,
              discord_id: id,
              event_id: event.id,
              schedule_id: chosen.id,
              pings_enabled: true,
              sent_pings: [],
              last_error: null,
              created_at: new Date().toISOString(),
            })
          } catch {
            // RLS/DB hiccup: leave the picker for a manual choice.
          }
        }
      }

      setPasses(passRows)
      setAdmin(adminFlag)
      setMazeEvents(mazeRows)
      setIslandEvents(upcomingIsland)
      setSchedules(
        Object.fromEntries(upcomingIsland.map((event, index) => [event.id, scheduleLists[index]])),
      )
      setMazeSubs(mazeSubRows)
      setIslandSubs(finalIslandSubs)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load your Player Hub.')
    } finally {
      setLoading(false)
    }
  }, [router])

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
    setBusy(`maze-${eventId}`)
    try {
      await upsertMazeSubscription(createClient(), { discordId, eventId, alertsEnabled: enabled })
      setMazeSubs((current) => {
        const existing = current.find((row) => row.event_id === eventId)
        if (existing) return current.map((row) => (row.event_id === eventId ? { ...row, alerts_enabled: enabled } : row))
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
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save maze alerts.')
    } finally {
      setBusy(null)
    }
  }

  const chooseSchedule = async (event: IslandEventRow, scheduleId: number, enabled: boolean) => {
    if (!discordId || locked) return
    setBusy(`island-${event.id}`)
    try {
      await upsertIslandSubscription(createClient(), {
        discordId,
        eventId: event.id,
        scheduleId,
        pingsEnabled: enabled,
      })
      window.localStorage.removeItem(`player:island-schedule:${event.id}`)
      setIslandSubs((current) => {
        const existing = current.find((row) => row.event_id === event.id)
        if (existing) {
          return current.map((row) =>
            row.event_id === event.id
              ? { ...row, schedule_id: scheduleId, pings_enabled: enabled }
              : row,
          )
        }
        return [
          ...current,
          {
            id: -1,
            discord_id: discordId,
            event_id: event.id,
            schedule_id: scheduleId,
            pings_enabled: enabled,
            sent_pings: [],
            last_error: null,
            created_at: new Date().toISOString(),
          },
        ]
      })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save your schedule.')
    } finally {
      setBusy(null)
    }
  }

  const signOut = async () => {
    await createClient().auth.signOut()
    router.replace('/player')
  }

  const mazeSub = liveMaze ? mazeSubs.find((row) => row.event_id === liveMaze.id) : undefined
  const hasSchedule = islandSubs.length > 0
  const completedSteps = [
    hasSchedule || Object.keys(schedules).length > 0,
    Boolean(activePass),
    false,
  ].filter(Boolean).length
  const progress = Math.round(20 + (completedSteps / 3) * 80)

  if (signedOut) {
    return (
      <Card>
        <CardBody className="space-y-4 py-14 text-center">
          <Sparkles className="mx-auto h-9 w-9 text-indigo-300" />
          <p className="text-xl font-bold text-white">Sign in to open your Player Hub</p>
          <p className="mx-auto max-w-md text-sm text-slate-400">
            One Discord sign-in. Your pass, schedule picks and alert toggles live here.
          </p>
          <Button
            className="mx-auto"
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
          <p className="text-xs text-slate-500">No pass yet? Start one at /player.</p>
        </CardBody>
      </Card>
    )
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Spinner label="Loading your Player Hub…" />
      </div>
    )
  }

  return (
    <div className="space-y-8">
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
          <div className="flex items-center gap-2">
            {admin ? (
              <Link href="/player/admin" className={buttonClass('secondary')}>
                <Settings className="h-4 w-4" />
                Admin
              </Link>
            ) : null}
            <Link href="/dashboard" className={buttonClass('ghost')}>
              Team dashboard
            </Link>
            <Button variant="ghost" onClick={signOut}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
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
      {trialActive ? (
        <Alert
          tone="green"
          title={
            trialLeft !== null ? `Free trial · ${trialLeft} days left` : 'Free trial active'
          }
        >
          Everything is unlocked — maze alerts, island pings and schedule picks. No card needed and no
          automatic charge; your trial ends {formatDate(activePass?.expires_at)}.
        </Alert>
      ) : null}
      {locked ? (
        <Alert tone="amber" title="Alerts are paused">
          <span className="flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" />
            Your picks are saved. They resume as soon as a Player Pass is active.
          </span>
        </Alert>
      ) : null}

      <Card>
        <CardHeader
          title="Getting set up"
          description="You are already partway there"
          icon={<CheckCircle2 className="h-4 w-4" />}
          action={<Badge tone="purple">{progress}% ready</Badge>}
        />
        <CardBody className="space-y-4">
          <ProgressBar value={progress} max={100} tone="purple" />
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              { key: 'schedule', label: 'Choose schedule', done: hasSchedule || Object.keys(schedules).length > 0 },
              { key: 'pass', label: 'Pass active', done: Boolean(activePass) },
              { key: 'discord', label: 'Join Discord', done: false },
            ].map((step) => (
              <div
                key={step.key}
                className="flex items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5 text-sm"
              >
                {step.done ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                ) : (
                  <Circle className="h-4 w-4 text-slate-600" />
                )}
                <span className={step.done ? 'text-slate-200' : 'text-slate-400'}>{step.label}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            The bot must share a Discord server with you to send DMs.{' '}
            {process.env.NEXT_PUBLIC_ISLANDS_DISCORD_INVITE ? (
              <a
                href={process.env.NEXT_PUBLIC_ISLANDS_DISCORD_INVITE}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-indigo-300 hover:text-indigo-200"
              >
                Join the Discord server →
              </a>
            ) : (
              'Ask the operator for the Discord invite link.'
            )}
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="My pass"
          description="One pass covers maze alerts and every island event"
          icon={<Sparkles className="h-4 w-4" />}
        />
        <CardBody>
          {activePass ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="flex flex-wrap items-center gap-2 text-lg font-semibold text-white">
                    {isTrialPass(activePass)
                      ? 'Free trial'
                      : activePass.kind === 'player_yearly'
                        ? 'Yearly'
                        : 'Monthly'}{' '}
                    Player Pass
                    {isTrialPass(activePass) ? <Badge tone="purple">Trial</Badge> : null}
                  </p>
                  <p className="mt-1 text-sm text-slate-400">
                    {isTrialPass(activePass)
                      ? `Free until ${formatDate(activePass.expires_at)} · ${trialLeft ?? 0} days left — no card, no automatic charge.`
                      : `Active until ${formatDate(activePass.expires_at)} · ${
                          activePass.kind === 'player_yearly' ? 'yearly' : 'monthly'
                        } renewal`}
                  </p>
                </div>
                <div className="text-right text-xs text-slate-500">
                  {isTrialPass(activePass) ? (
                    <p>Keep it after the trial with a paid Player Pass.</p>
                  ) : (
                    <p>
                      Manage or cancel from the Paddle receipt email. Access lasts to the end of the
                      paid period.
                    </p>
                  )}
                </div>
              </div>
              <div className="border-t border-white/[0.06] pt-4">
                <PlanPicker defaultPlan="player_yearly" />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm font-semibold text-white">
                {trialHistory
                  ? 'Your trial ended — unlock with a Player Pass'
                  : 'No active pass yet'}
              </p>
              <p className="text-sm text-slate-400">
                {trialHistory
                  ? 'Maze DMs and island pings are paused until you start a pass. Your schedule picks are saved.'
                  : 'One plan, exact price, cancel anytime.'}
              </p>
              <PlanPicker defaultPlan="player_yearly" />
            </div>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Maze alerts"
            description={
              liveMaze ? `${formatDate(liveMaze.event_start)} → ${formatDate(liveMaze.event_end)}` : 'No live event'
            }
            icon={<Moon className="h-4 w-4" />}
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
                <div className="grid gap-2 sm:grid-cols-3">
                  {nextMaze.length === 0 ? (
                    <p className="text-sm text-slate-500">No upcoming discount windows.</p>
                  ) : (
                    nextMaze.map((moment) => (
                      <div
                        key={moment.at}
                        className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5"
                      >
                        <p className="text-sm font-semibold text-white">{moment.percent}</p>
                        <p className="mt-0.5 text-xs text-slate-500">{formatDateTime(moment.at)}</p>
                      </div>
                    ))
                  )}
                </div>
                <MazeTimeline moments={mazeMoments} />
              </>
            ) : (
              <p className="text-sm text-slate-500">
                The operator has not published a maze event yet. Alerts start automatically when one
                goes live.
              </p>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Island pings"
            description="Choose a schedule per event"
            icon={<Map className="h-4 w-4" />}
          />
          <CardBody className="space-y-4">
            {islandEvents.length === 0 ? (
              <p className="text-sm text-slate-500">
                No island event is live. Your pass covers every future event automatically.
              </p>
            ) : (
              islandEvents.map((event) => {
                const options = schedules[event.id] ?? []
                const sub = islandSubs.find((row) => row.event_id === event.id)
                const stored = Number(
                  typeof window !== 'undefined'
                    ? window.localStorage.getItem(`player:island-schedule:${event.id}`)
                    : 0,
                )
                const selectedId =
                  sub?.schedule_id ??
                  (stored && options.some((option) => option.id === stored) ? stored : options[0]?.id)
                const selected = options.find((option) => option.id === selectedId)
                const pings = selected
                  ? upcomingPings(new Date(event.event_start), selected.steps as IslandStep[], new Date(now), 3)
                  : []

                return (
                  <div
                    key={event.id}
                    className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-white">{event.title}</p>
                        <p className="text-xs text-slate-500">
                          {formatDate(event.event_start)} → {formatDate(event.event_end)}
                        </p>
                      </div>
                      <Link
                        href={`/player/islands/${event.slug}`}
                        className="text-xs font-semibold text-indigo-300 hover:text-indigo-200"
                      >
                        Preview
                      </Link>
                    </div>

                    {options.length === 0 ? (
                      <p className="mt-3 text-xs text-slate-500">No schedules published yet.</p>
                    ) : (
                      <div className="mt-3 space-y-2">
                        <select
                          value={selectedId ?? ''}
                          disabled={locked}
                          onChange={(change) =>
                            void chooseSchedule(
                              event,
                              Number(change.target.value),
                              sub?.pings_enabled ?? true,
                            )
                          }
                          className="w-full rounded-lg border border-white/[0.1] bg-ink-900 px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-400/60 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {options.map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.name} · target {option.target_index} · {option.buffer_hours}h
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center justify-between">
                          <Toggle
                            checked={sub?.pings_enabled ?? true}
                            onChange={(value) =>
                              void chooseSchedule(event, selectedId ?? options[0].id, value)
                            }
                            label="Pings"
                            disabled={locked || busy === `island-${event.id}`}
                          />
                          <span className="text-xs text-slate-500">
                            {pings.length > 0
                              ? `Next: ${formatDateTime(pings[0].at)}`
                              : 'No upcoming pings'}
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

      <Card>
        <CardBody className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-400">
          <p className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-indigo-300" />
            All times are converted from UTC to your device timezone.
          </p>
          <Link
            href="/player"
            className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-300 hover:text-indigo-200"
          >
            Product overview <ArrowRight className="h-4 w-4" />
          </Link>
        </CardBody>
      </Card>
    </div>
  )
}
