'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Clock, Gem, RefreshCw, Target } from 'lucide-react'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { formatDateTime } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { RollingClock } from '@/components/rolling-clock'
import {
  ISLAND_ITEMS,
  type IslandItem,
  type IslandLadder,
  type IslandLadderNode,
} from '@/lib/island'
import {
  furthestZeroGemTarget,
  IslandPlanError,
  planIsland,
  type IslandPlan,
  type PlanStep,
} from '@/lib/island-plan'
import type { IslandPlanRow } from '@/lib/player-data'
import { useToast } from '@/lib/toast'
import { ConfirmDialog } from '@/components/overlays'
import { Reassurance } from '@/components/ui'
import {
  Sheet,
  SheetHead,
  SheetLabel,
  sheetButtonClass,
} from '@/components/player/player-sheet'

const ITEM_LABEL: Record<IslandItem, string> = {
  gold: 'Gold',
  food: 'Food',
  fight: 'Fight',
  breed: 'Breed',
  hatch: 'Hatch',
  pvp: 'PvP',
}

const PING_CUSHION_MINUTES = 2

function activeNodes(ladder: IslandLadder): IslandLadderNode[] {
  return (ladder.nodes ?? []).filter((node) => !node.ignored)
}

/**
 * The event countdown, on the site-wide split-flap clock. Days sit outside the
 * clock as plain mono text because the clock is fixed to HH:MM:SS.
 */
function EventCountdown({ ms }: { ms: number }) {
  if (!Number.isFinite(ms) || ms <= 0) return <span className="data-mono">Event ended</span>
  const total = Math.floor(ms / 1000)
  const days = Math.floor(total / 86_400)
  return (
    <span className="inline-flex items-baseline gap-1.5">
      {days > 0 ? <span className="data-mono text-[11px] text-sheet-muted">{days}d</span> : null}
      <RollingClock secondsLeft={total % 86_400} size="sm" label="the event end" />
    </span>
  )
}

function gemLabel(value: number | null): string {
  if (value === null) return 'price in game'
  return value === 0 ? 'no gems' : `~${value} gems`
}

function requirements(node: IslandLadderNode): Array<[IslandItem, number]> {
  return ISLAND_ITEMS.filter((item) => (node.counts?.[item] ?? 0) > 0).map((item) => [
    item,
    node.counts[item] ?? 0,
  ])
}

function hoursMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}

/**
 * The island planner. Pick a target node, read the computed plan, save it. The arithmetic
 * (gem total, step count, time left, window budget) is printed in a sticky summary so it is
 * never left to the reader; a save that replaces an existing plan asks first, because it
 * restarts the pings.
 */
export default function IslandPlanner({
  eventId,
  eventSlug,
  eventEnd,
  ladder,
  initialPlan,
  signedIn,
  passActive,
}: {
  eventId: number
  eventSlug: string
  eventEnd: string
  ladder: IslandLadder
  initialPlan: IslandPlanRow | null
  signedIn: boolean
  passActive: boolean
}) {
  const toast = useToast()

  // The countdown, the plan window and every formatted time depend on `now` and
  // on the viewer's timezone, so they are rendered only after mount: the server
  // render stays deterministic and hydration never mismatches.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const tick = useNow(1_000)
  const planNow = useNow(300_000)

  const nodes = useMemo(() => activeNodes(ladder), [ladder])
  const snapshot = (initialPlan?.snapshot ?? {}) as {
    collected?: Record<string, number>
  }

  const [targetIndex, setTargetIndex] = useState(initialPlan?.target_index ?? 1)
  const [currentIndex, setCurrentIndex] = useState(initialPlan?.current_index ?? 1)
  const [bufferHours, setBufferHours] = useState(
    initialPlan ? Math.round((initialPlan.buffer_minutes ?? 0) / 60) : 0,
  )
  const [collected, setCollected] = useState<Record<string, string>>(() => {
    const start: Record<string, string> = {}
    for (const item of ISLAND_ITEMS) {
      const value = snapshot.collected?.[item]
      if (typeof value === 'number' && value > 0) start[item] = String(value)
    }
    return start
  })
  const [timeOverride, setTimeOverride] = useState('')
  const [showRepair, setShowRepair] = useState(Boolean(initialPlan))
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<IslandPlanRow | null>(initialPlan)
  const [pingsEnabled, setPingsEnabled] = useState(initialPlan?.pings_enabled ?? true)
  const [pingBusy, setPingBusy] = useState(false)
  const [confirmSave, setConfirmSave] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  const eventEndMs = new Date(eventEnd).getTime()
  const serverWindowMinutes = Math.max(0, Math.floor((eventEndMs - planNow.getTime()) / 60_000))
  const windowMinutes = useMemo(() => {
    const parsed = Number(timeOverride)
    if (timeOverride.trim() !== '' && Number.isFinite(parsed)) {
      return Math.max(0, Math.min(Math.floor(parsed), serverWindowMinutes))
    }
    return serverWindowMinutes
  }, [timeOverride, serverWindowMinutes])

  const current = nodes[currentIndex - 1] ?? nodes[0]

  const currentCollected = useMemo(() => {
    const out: Partial<Record<IslandItem, number>> = {}
    for (const item of ISLAND_ITEMS) {
      const raw = collected[item]
      const value = Number(raw)
      if (raw !== undefined && raw !== '' && Number.isFinite(value) && value > 0) {
        out[item] = Math.floor(value)
      }
    }
    return out
  }, [collected])

  const preview = useMemo((): { plan: IslandPlan | null; error: string | null } => {
    try {
      return {
        plan: planIsland({
          ladder,
          targetIndex,
          windowMinutes,
          bufferMinutes: bufferHours * 60,
          currentIndex,
          collected: currentCollected,
        }),
        error: null,
      }
    } catch (error) {
      return {
        plan: null,
        error:
          error instanceof IslandPlanError
            ? error.message
            : error instanceof Error
              ? error.message
              : 'Could not compute the plan',
      }
    }
  }, [ladder, targetIndex, windowMinutes, bufferHours, currentIndex, currentCollected])

  const plan = preview.plan

  // "I have no gems" is the most common question on a tight ladder: find the best
  // node that is still reachable for free so the page can offer it in one tap.
  const freeTarget = useMemo(
    () =>
      plan && (plan.total_gems ?? 0) > 0
        ? furthestZeroGemTarget({
            ladder,
            windowMinutes,
            bufferMinutes: bufferHours * 60,
            currentIndex,
            collected: currentCollected,
          })
        : null,
    [bufferHours, currentCollected, currentIndex, ladder, plan, windowMinutes],
  )
  const savedFirstPing = saved?.steps?.[0]
    ? new Date(
        new Date(saved.plan_started_at).getTime() +
          (saved.steps[0].at_minutes + PING_CUSHION_MINUTES) * 60_000,
      )
    : null

  const save = async () => {
    setConfirmSave(false)
    if (!signedIn) {
      await beginDiscordSignIn('player', `/player/islands/${eventSlug}`)
      return
    }
    setSaving(true)
    try {
      const response = await fetch('/api/player/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId,
          targetIndex,
          currentIndex,
          collected: currentCollected,
          bufferHours,
          windowMinutes,
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        message?: string
        saved?: IslandPlanRow
      }
      if (response.status === 401) {
        await beginDiscordSignIn('player', `/player/islands/${eventSlug}`)
        return
      }
      if (response.status === 403) {
        toast.warn(
          'A pass is needed to save a plan',
          'Your trial or paid pass has to be active. Nothing was changed.',
        )
        return
      }
      if (!response.ok || !payload.saved) {
        toast.error('Could not save your plan', payload.message ?? 'Please try again.')
        return
      }
      setSaved(payload.saved)
      setShowRepair(true)
      const first = payload.saved.steps?.[0]
      const firstPing = first
        ? new Date(
            new Date(payload.saved.plan_started_at).getTime() +
              (first.at_minutes + PING_CUSHION_MINUTES) * 60_000,
          )
        : null
      toast.success(
        'Plan saved — pings scheduled',
        firstPing
          ? `First DM ${formatDateTime(firstPing)}. Revision ${payload.saved.revision}.`
          : `Revision ${payload.saved.revision} saved.`,
      )
    } catch (error) {
      toast.error(
        'Could not save your plan',
        error instanceof Error ? error.message : 'Please try again.',
      )
    } finally {
      setSaving(false)
    }
  }

  const togglePings = async (enabled: boolean) => {
    if (!signedIn || !saved) return
    setPingBusy(true)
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
      setPingsEnabled(enabled)
      toast.success(
        enabled ? 'Island pings are on' : 'Island pings are off',
        enabled ? 'Every step in this plan will DM you.' : 'The plan is kept; pings stay off.',
      )
    } catch (error) {
      toast.error(
        'Could not save your ping setting',
        error instanceof Error ? error.message : 'Please try again.',
      )
    } finally {
      setPingBusy(false)
    }
  }

  const resetRepair = () => {
    setCurrentIndex(saved?.current_index ?? 1)
    setCollected({})
    setTimeOverride('')
    setShowRepair(false)
    setConfirmReset(false)
    toast.info('Progress fields reset', 'Nothing was sent to the server.')
  }

  const startSave = () => {
    if (!plan || !mounted) return
    if (saved) {
      setConfirmSave(true)
      return
    }
    void save()
  }

  const targetNode = nodes[targetIndex - 1]
  const nodesToClear = Math.max(0, targetIndex - currentIndex + 1)

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
        <div className="space-y-6">
          {/* Step 1 — target node */}
          <Sheet>
            <SheetHead
              left={
                <div>
                  <h2 className="flex items-center gap-1.5 text-[13px] font-medium leading-5 text-sheet-ink">
                    <Target className="h-3.5 w-3.5 text-sheet-mark-ink" aria-hidden />
                    Step 1 · Set your target node
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                    {nodes.length > 1
                      ? 'Tap a node to change the target; the whole plan below recomputes.'
                      : 'This event currently lists a single reward node, so it is the target.'}
                  </p>
                </div>
              }
              right={`${nodes.length} ${nodes.length === 1 ? 'node' : 'nodes'}`}
            />
            <div className="grid gap-2 px-4 py-4 sm:grid-cols-2 sm:px-5">
              {nodes.map((node, index) => {
                const selected = index + 1 === targetIndex
                return (
                  <button
                    key={`${node.label}-${index}`}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`Target node ${index + 1}: ${node.label}`}
                    onClick={() => {
                      setTargetIndex(index + 1)
                      setCurrentIndex((value) => Math.min(value, index + 1))
                    }}
                    className={`flex w-full items-start justify-between gap-3 border px-3 py-2.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70 ${
                      selected
                        ? 'border-sheet-mark-ink/60 bg-sheet-mark-ink/[0.06]'
                        : 'border-sheet-line/20 hover:border-sheet-line/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] leading-5 text-sheet-ink">
                        {index + 1}. {node.label}
                      </p>
                      <p className="data-mono mt-1 text-[11px] leading-4 text-sheet-muted">
                        {requirements(node)
                          .map(([item, count]) => `${ITEM_LABEL[item]} ${count}`)
                          .join(' · ') || 'no items'}
                      </p>
                    </div>
                    <span className="shrink-0 pt-0.5 text-right">
                      <span className="data-mono block text-[11px] leading-4 text-sheet-muted">
                        {node.price === null ? 'price n/a' : `${node.price} gems`}
                      </span>
                      {selected ? (
                        <span className="mt-0.5 block text-[11px] font-medium leading-4 text-sheet-mark-ink">
                          Target
                        </span>
                      ) : null}
                    </span>
                  </button>
                )
              })}
            </div>
          </Sheet>

          {/* Step 2 — time left and the least-gem plan */}
          <Sheet>
            <SheetHead
              left={
                <div>
                  <h2 className="flex items-center gap-1.5 text-[13px] font-medium leading-5 text-sheet-ink">
                    <Clock className="h-3.5 w-3.5 text-sheet-mark-ink" aria-hidden />
                    Step 2 · The cheapest path
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                    The window runs to the last second of the event; the pool keeps filling until
                    then.
                  </p>
                </div>
              }
              right={
                plan ? (
                  <span className="data-mono">
                    {plan.steps.length} {plan.steps.length === 1 ? 'step' : 'steps'}
                  </span>
                ) : (
                  '—'
                )
              }
            />

            <div className="grid gap-4 px-4 py-4 sm:px-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="block text-[11.5px] font-medium leading-4 text-sheet-muted">
                    Safety buffer before the event ends
                  </span>
                  <span className="mt-1 flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      value={bufferHours}
                      onChange={(event) =>
                        setBufferHours(Math.max(0, Number(event.target.value) || 0))
                      }
                      className="w-20 border border-sheet-line/25 bg-sheet px-2 py-1.5 text-[13px] text-sheet-ink focus:border-sheet-line/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                    />
                    <span className="text-[12px] text-sheet-muted">hours reserved</span>
                  </span>
                </label>
                <label className="block">
                  <span className="block text-[11.5px] font-medium leading-4 text-sheet-muted">
                    Time left you see in game (minutes, optional)
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    placeholder={String(serverWindowMinutes)}
                    value={timeOverride}
                    onChange={(event) => setTimeOverride(event.target.value)}
                    className="mt-1 w-32 border border-sheet-line/25 bg-sheet px-2 py-1.5 text-[13px] text-sheet-ink placeholder:text-sheet-muted/60 focus:border-sheet-line/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                  />
                </label>
              </div>

              {!mounted ? (
                <p className="text-[12.5px] leading-5 text-sheet-muted">
                  Calculating the cheapest path…
                </p>
              ) : preview.error ? (
                <p className="text-[12.5px] leading-5 text-sheet-muted">{preview.error}</p>
              ) : plan ? (
                <>
                  {plan.steps.length === 0 ? (
                    <p className="text-[12.5px] leading-5 text-sheet-muted">
                      Nothing to plan: set a target at or after your current node.
                    </p>
                  ) : (
                    <ol className="divide-y divide-sheet-line/12" aria-label="Planned steps">
                      {plan.steps.map((step) => (
                        <PlanLine key={step.seq} step={step} baseline={planNow} />
                      ))}
                    </ol>
                  )}
                </>
              ) : null}
            </div>
          </Sheet>

          {/* Step 3 — missed a collection */}
          <Sheet>
            <SheetHead
              left={
                <div>
                  <h2 className="flex items-center gap-1.5 text-[13px] font-medium leading-5 text-sheet-ink">
                    <RefreshCw className="h-3.5 w-3.5 text-sheet-mark-ink" aria-hidden />
                    Step 3 · Missed a collection?
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                    Enter what you have collected right now. The plan is rebuilt from this moment to
                    the same target — the gem cost rises only as much as it must.
                  </p>
                </div>
              }
              right={
                <button
                  type="button"
                  onClick={() => setShowRepair((value) => !value)}
                  className="text-[11.5px] font-medium leading-4 text-sheet-mark-ink hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                >
                  {showRepair ? 'Hide' : 'Update progress'}
                </button>
              }
            />
            {showRepair && current ? (
              <div className="px-4 py-4 sm:px-5">
                <label className="block">
                  <span className="block text-[11.5px] font-medium leading-4 text-sheet-muted">
                    Node you are collecting toward
                  </span>
                  <select
                    value={currentIndex}
                    onChange={(event) => {
                      setCurrentIndex(Number(event.target.value))
                      setCollected({})
                    }}
                    className="mt-1 w-full border border-sheet-line/25 bg-sheet px-2.5 py-2 text-[13px] text-sheet-ink focus:border-sheet-line/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                  >
                    {nodes.slice(0, targetIndex).map((node, index) => (
                      <option key={`${node.label}-${index}`} value={index + 1}>
                        {index + 1}. {node.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
                  {ISLAND_ITEMS.map((item) => {
                    const needed = current.counts?.[item] ?? 0
                    return (
                      <label key={item} className="flex items-center justify-between gap-4">
                        <span className="min-w-0">
                          <span className="block text-[12.5px] leading-5 text-sheet-ink">
                            {ITEM_LABEL[item]}
                          </span>
                          <span className="data-mono block text-[11px] leading-4 text-sheet-muted">
                            needs {needed}
                          </span>
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={needed || undefined}
                          inputMode="numeric"
                          placeholder="0"
                          value={collected[item] ?? ''}
                          onChange={(event) =>
                            setCollected((value) => ({ ...value, [item]: event.target.value }))
                          }
                          className="data-mono w-20 shrink-0 border border-sheet-line/25 bg-sheet px-2 py-1.5 text-right text-[13px] text-sheet-ink placeholder:text-sheet-muted/60 focus:border-sheet-line/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                        />
                      </label>
                    )
                  })}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={startSave}
                    disabled={saving || !plan || !mounted}
                    className={sheetButtonClass('ink', 'md')}
                  >
                    {saving ? 'Re-planning…' : 'Rebuild the plan and restart pings'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="text-[11.5px] font-medium leading-4 text-sheet-muted hover:text-sheet-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                  >
                    Reset fields
                  </button>
                </div>

                <p className="mt-3 text-[11.5px] leading-4 text-sheet-muted">
                  Gems already spent are gone; this is the cheapest way to still reach node{' '}
                  {targetIndex} from what you have now.
                </p>
              </div>
            ) : null}
          </Sheet>
        </div>

        {/* Sticky computed summary: every number the plan implies, printed. */}
        <aside className="space-y-4 lg:sticky lg:top-20">
          <Sheet>
            <SheetHead
              left={<SheetLabel>Your plan</SheetLabel>}
              right={mounted ? <EventCountdown ms={eventEndMs - tick.getTime()} /> : '—'}
            />
            <div className="px-4 py-4">
              <dl className="space-y-2">
                <SummaryRow label="Target" value={targetNode?.label ?? '—'} />
                <SummaryRow label="Nodes to clear" value={String(nodesToClear)} mono />
                <SummaryRow
                  label="Gem cost"
                  value={
                    plan
                      ? plan.total_gems === null
                        ? 'price not captured'
                        : `${plan.total_gems} gems`
                      : '—'
                  }
                  mono
                  icon={<Gem className="h-3 w-3" aria-hidden />}
                />
                <SummaryRow
                  label="Pings"
                  value={plan ? String(plan.steps.length) : '—'}
                  mono
                />
                <SummaryRow
                  label="Window budget"
                  value={plan ? hoursMinutes(plan.budget_minutes) : '—'}
                  mono
                />
              </dl>

              {plan ? (
                <p className="mt-3 border-t border-sheet-line/15 pt-3 text-[11.5px] leading-4 text-sheet-muted">
                  {plan.reachable
                    ? 'Zero-gem path fits inside the window. The bot pings each step.'
                    : 'Tight window: gems are unavoidable. This is the cheapest split.'}
                </p>
              ) : preview.error ? (
                <p className="mt-3 border-t border-sheet-line/15 pt-3 text-[11.5px] leading-4 text-sheet-muted">
                  {preview.error}
                </p>
              ) : null}

              {plan && (plan.total_gems ?? 0) > 0 ? (
                <div className="mt-3 border-t border-sheet-line/15 pt-3">
                  <p className="text-[11.5px] leading-4 text-sheet-muted">
                    No gems to spend? Collect steps are free — only a paid claim costs gems, and
                    entering what you have collected below rebuilds the plan around it.
                    {freeTarget !== null
                      ? ` Node ${freeTarget} (${nodes[freeTarget - 1]?.label ?? '—'}) is still reachable for free.`
                      : ' No target still fits the remaining window without gems.'}
                  </p>
                  {freeTarget !== null && freeTarget !== targetIndex ? (
                    <button
                      type="button"
                      onClick={() => setTargetIndex(freeTarget)}
                      className="mt-1.5 inline-flex items-center gap-1.5 text-[11.5px] font-medium leading-4 text-sheet-mark-ink hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                    >
                      Target node {freeTarget} instead · free
                    </button>
                  ) : null}
                </div>
              ) : null}

              <button
                type="button"
                onClick={startSave}
                disabled={saving || !plan || !mounted}
                className={sheetButtonClass('ink', 'lg', 'mt-4 w-full')}
              >
                {saving
                  ? 'Saving…'
                  : saved
                    ? 'Update plan & restart pings'
                    : 'Start pings'}
              </button>

              <Reassurance
                tone="sheet"
                className="mt-2.5"
                items={[
                  signedIn ? 'Pings start the moment you save' : 'One Discord sign-in, then save',
                  'Switch pings off any time',
                ]}
              />

              {signedIn ? (
                passActive ? (
                  <div className="mt-4 space-y-2 border-t border-sheet-line/15 pt-3">
                    <p className="text-[11.5px] leading-4 text-sheet-muted">
                      {saved && savedFirstPing
                        ? `Saved plan pings from ${formatDateTime(savedFirstPing)} (revision ${saved.revision}).`
                        : 'No plan saved yet — press Start pings.'}
                    </p>
                    {saved ? (
                      <label className="flex items-center gap-2 text-[12px] text-sheet-ink">
                        <input
                          type="checkbox"
                          checked={pingsEnabled}
                          disabled={pingBusy}
                          onChange={(event) => void togglePings(event.target.checked)}
                          className="h-3.5 w-3.5"
                        />
                        Island pings
                      </label>
                    ) : null}
                  </div>
                ) : (
                  <p className="mt-3 border-t border-sheet-line/15 pt-3 text-[11.5px] leading-4 text-sheet-muted">
                    <Link href="/player" className="underline">
                      Open the player page
                    </Link>{' '}
                    to start the trial or subscribe.
                  </p>
                )
              ) : (
                <p className="mt-3 border-t border-sheet-line/15 pt-3 text-[11.5px] leading-4 text-sheet-muted">
                  Sign in with Discord — the {passActive ? 'pass' : '14-day trial'} starts there.
                </p>
              )}
            </div>
          </Sheet>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmSave}
        onClose={() => setConfirmSave(false)}
        onConfirm={() => void save()}
        title="Replace your saved plan?"
        description={
          saved
            ? `This replaces revision ${saved.revision} with the plan above and restarts the pings from now. The bot will DM the new steps only.`
            : 'This restarts the pings from now.'
        }
        confirmLabel="Update plan & restart"
        tone="primary"
        loading={saving}
      />

      <ConfirmDialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={resetRepair}
        title="Reset the progress fields?"
        description="The collected counts and the time override you typed are cleared. The saved plan itself is not changed."
        confirmLabel="Reset fields"
        tone="danger"
      />
    </>
  )
}

function SummaryRow({
  label,
  value,
  mono = false,
  icon,
}: {
  label: string
  value: string
  mono?: boolean
  icon?: ReactNode
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-[11.5px] leading-4 text-sheet-muted">{label}</dt>
      <dd
        className={`flex items-center gap-1 text-right text-[13px] leading-5 text-sheet-ink ${
          mono ? 'data-mono' : ''
        }`}
      >
        {icon}
        {value}
      </dd>
    </div>
  )
}

function PlanLine({ step, baseline }: { step: PlanStep; baseline: Date }) {
  const at = new Date(baseline.getTime() + step.at_minutes * 60_000)
  const ping = new Date(at.getTime() + PING_CUSHION_MINUTES * 60_000)
  const stillNeeded = ISLAND_ITEMS.filter((item) => (step.remaining?.[item] ?? 0) > 0)
  const costLabel = stillNeeded.length === 0 ? 'no gems' : gemLabel(step.gems)
  return (
    <li className="flex items-start justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <p className="text-[12.5px] leading-5 text-sheet-ink">
          {step.seq}. {step.node_label}{' '}
          <span className="text-[11px] text-sheet-muted">
            {step.kind === 'claim' ? 'claim with gems' : 'collect naturally'}
          </span>
        </p>
        <p className="data-mono text-[11px] leading-4 text-sheet-muted">
          claim {formatDateTime(at)} · ping {formatDateTime(ping)}
          {stillNeeded.length
            ? ` · left: ${stillNeeded
                .map((item) => `${ITEM_LABEL[item]} ${step.remaining?.[item] ?? 0}`)
                .join(', ')}`
            : ' · fully collected'}
        </p>
      </div>
      <span className="shrink-0 pt-0.5 text-right text-[11.5px] leading-4 text-sheet-ink">
        {costLabel}
      </span>
    </li>
  )
}
