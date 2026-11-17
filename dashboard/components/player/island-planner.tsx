'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Clock, Gem, RefreshCw, Target } from 'lucide-react'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { formatDateTime } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import {
  ISLAND_ITEMS,
  type IslandItem,
  type IslandLadder,
  type IslandLadderNode,
} from '@/lib/island'
import {
  IslandPlanError,
  planIsland,
  type IslandPlan,
  type PlanStep,
} from '@/lib/island-plan'
import type { IslandPlanRow } from '@/lib/player-data'
import { FactRow, Sheet, SheetHead, SheetLabel, sheetButtonClass } from '@/components/player/player-sheet'

const ITEM_LABEL: Record<IslandItem, string> = {
  gold: 'Gold',
  food: 'Food',
  fight: 'Fight',
  breed: 'Breed',
  hatch: 'Hatch',
  pvp: 'PvP',
}

const PING_CUSHION_MINUTES = 2

type Tone = 'green' | 'red' | 'amber'

function activeNodes(ladder: IslandLadder): IslandLadderNode[] {
  return (ladder.nodes ?? []).filter((node) => !node.ignored)
}

function countdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Event ended'
  const total = Math.floor(ms / 1000)
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  const clock = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return days > 0 ? `${days}d ${clock}` : clock
}

function gemLabel(value: number | null): string {
  if (value === null) return 'price in game'
  return value === 0 ? 'no gems' : `~${value} gems`
}

function nodePrice(node: IslandLadderNode): string {
  if (node.price === null || node.price === undefined) return 'claim price not captured'
  return `${node.price} gems at 0 collected`
}

function requirements(node: IslandLadderNode): Array<[IslandItem, number]> {
  return ISLAND_ITEMS.filter((item) => (node.counts?.[item] ?? 0) > 0).map((item) => [
    item,
    node.counts[item] ?? 0,
  ])
}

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
  const [message, setMessage] = useState<{ tone: Tone; text: string } | null>(null)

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
  const savedFirstPing = saved?.steps?.[0]
    ? new Date(
        new Date(saved.plan_started_at).getTime() +
          (saved.steps[0].at_minutes + PING_CUSHION_MINUTES) * 60_000,
      )
    : null

  const save = async () => {
    if (!signedIn) {
      await beginDiscordSignIn('player', `/player/islands/${eventSlug}`)
      return
    }
    setSaving(true)
    setMessage(null)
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
        setMessage({ tone: 'amber', text: 'Please subscribe to enable premium features.' })
        return
      }
      if (!response.ok || !payload.saved) {
        setMessage({ tone: 'red', text: payload.message ?? 'Could not save your plan.' })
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
      setMessage({
        tone: 'green',
        text: firstPing
          ? `Pings scheduled from now. First DM ${formatDateTime(firstPing)}.`
          : 'Plan saved.',
      })
    } catch (error) {
      setMessage({
        tone: 'red',
        text: error instanceof Error ? error.message : 'Could not save your plan.',
      })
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
      setMessage({
        tone: 'green',
        text: enabled ? 'Island pings are on.' : 'Island pings are off — the plan is kept.',
      })
    } catch (error) {
      setMessage({
        tone: 'red',
        text: error instanceof Error ? error.message : 'Could not save your ping setting.',
      })
    } finally {
      setPingBusy(false)
    }
  }

  const resetRepair = () => {
    setCurrentIndex(saved?.current_index ?? 1)
    setCollected({})
    setTimeOverride('')
    setShowRepair(false)
  }

  return (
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
                Everything below is computed to reach this reward at the lowest gem cost.
              </p>
            </div>
          }
          right={`${nodes.length} nodes`}
        />
        <div className="grid gap-2 px-4 py-4 sm:grid-cols-2 sm:px-5">
          {nodes.map((node, index) => {
            const selected = index + 1 === targetIndex
            return (
              <button
                key={`${node.label}-${index}`}
                type="button"
                onClick={() => {
                  setTargetIndex(index + 1)
                  setCurrentIndex((value) => Math.min(value, index + 1))
                }}
                className={`flex w-full items-start justify-between gap-3 border px-3 py-2.5 text-left transition-colors ${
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
                  <span className="block text-[11px] leading-4 text-sheet-muted">
                    {node.price === null ? 'price n/a' : `${node.price}💎`}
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
        {current ? (
          <div className="border-t border-sheet-line/15 px-4 py-3 sm:px-5">
            <FactRow term="Target reward">{nodes[targetIndex - 1]?.label ?? '—'}</FactRow>
            <FactRow term="Claim price">{nodePrice(nodes[targetIndex - 1] ?? current)}</FactRow>
            <FactRow term="Nodes to clear">{Math.max(0, targetIndex - currentIndex + 1)}</FactRow>
          </div>
        ) : null}
      </Sheet>

      {/* Step 2 — time left and the least-gem plan */}
      <Sheet>
        <SheetHead
          left={
            <div>
              <h2 className="flex items-center gap-1.5 text-[13px] font-medium leading-5 text-sheet-ink">
                <Clock className="h-3.5 w-3.5 text-sheet-mark-ink" aria-hidden />
                Step 2 · Time left and the cheapest path
              </h2>
              <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                The window runs to the last second of the event. The pool keeps filling until then.
              </p>
            </div>
          }
          right={mounted ? countdown(eventEndMs - tick.getTime()) : '—'}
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
                  onChange={(event) => setBufferHours(Math.max(0, Number(event.target.value) || 0))}
                  className="w-20 border border-sheet-line/25 bg-sheet px-2 py-1.5 text-[13px] text-sheet-ink focus:border-sheet-line/50 focus:outline-none"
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
                className="mt-1 w-32 border border-sheet-line/25 bg-sheet px-2 py-1.5 text-[13px] text-sheet-ink placeholder:text-sheet-muted/60 focus:border-sheet-line/50 focus:outline-none"
              />
            </label>
          </div>

          {!mounted ? (
            <p className="text-[12.5px] leading-5 text-sheet-muted">Calculating the cheapest path…</p>
          ) : preview.error ? (
            <p className="text-[12.5px] leading-5 text-sheet-muted">{preview.error}</p>
          ) : plan ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5 border border-sheet-line/25 px-2.5 py-1 text-[12px] text-sheet-ink">
                  <Gem className="h-3.5 w-3.5 text-sheet-mark-ink" aria-hidden />
                  {plan.total_gems === null
                    ? 'gem total unknown (price not captured)'
                    : `${plan.total_gems} gems total`}
                </span>
                <span className="text-[11.5px] leading-4 text-sheet-muted">
                  {plan.reachable
                    ? 'Zero-gem path fits inside the window.'
                    : 'Tight window: gems are unavoidable — this is the cheapest split.'}
                </span>
              </div>

              {plan.budget_minutes !== serverWindowMinutes ? (
                <p className="text-[11px] leading-4 text-sheet-muted">
                  Budget used: {Math.floor(plan.budget_minutes / 60)}h{' '}
                  {plan.budget_minutes % 60}m · zero-gem time{' '}
                  {Math.floor(plan.zero_gem_minutes / 60)}h {plan.zero_gem_minutes % 60}m
                </p>
              ) : null}

              {plan.steps.length === 0 ? (
                <p className="text-[12.5px] leading-5 text-sheet-muted">
                  Nothing to plan: set a target at or after your current node.
                </p>
              ) : (
                <ol className="divide-y divide-sheet-line/12">
                  {plan.steps.map((step) => (
                    <PlanLine key={step.seq} step={step} baseline={planNow} />
                  ))}
                </ol>
              )}
            </>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 border-t border-sheet-line/15 pt-4">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !plan || !mounted}
              className={sheetButtonClass('ink', 'lg')}
            >
              {saving ? 'Saving…' : saved ? 'Update plan & restart pings' : 'Start pings'}
            </button>
            {signedIn ? (
              <span className="text-[11.5px] leading-4 text-sheet-muted">
                {passActive
                  ? `Saved plan: target ${saved?.target_index ?? '—'} · revision ${saved?.revision ?? '—'}`
                  : 'Your Player Pass is not active yet.'}
              </span>
            ) : (
              <span className="text-[11.5px] leading-4 text-sheet-muted">
                Sign in with Discord — the 7-day trial starts there.
              </span>
            )}
          </div>

          {message ? (
            <p
              className={`text-[12.5px] leading-5 ${
                message.tone === 'green'
                  ? 'text-sheet-mark-ink'
                  : message.tone === 'amber'
                    ? 'text-amber-700'
                    : 'text-red-700'
              }`}
            >
              {message.text}
            </p>
          ) : null}

          {passActive ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sheet-line/15 pt-3">
              <p className="text-[11.5px] leading-4 text-sheet-muted">
                {saved && savedFirstPing
                  ? `Your saved plan pings from ${formatDateTime(savedFirstPing)} (revision ${saved.revision}).`
                  : 'No plan saved yet — press Start pings.'}
              </p>
              {saved ? (
                <label className="flex items-center gap-2 text-[12px] text-sheet-ink">
                  <input
                    type="checkbox"
                    checked={pingsEnabled}
                    disabled={pingBusy}
                    onChange={(event) => void togglePings(event.target.checked)}
                  />
                  Island pings
                </label>
              ) : null}
            </div>
          ) : (
            <p className="text-[11.5px] leading-4 text-sheet-muted">
              <Link href="/player" className="underline">
                Open the player page
              </Link>{' '}
              to start the trial or subscribe.
            </p>
          )}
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
              className="text-[11.5px] font-medium leading-4 text-sheet-mark-ink hover:underline"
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
                className="mt-1 w-full border border-sheet-line/25 bg-sheet px-2.5 py-2 text-[13px] text-sheet-ink focus:border-sheet-line/50 focus:outline-none"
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
                      className="w-20 shrink-0 border border-sheet-line/25 bg-sheet px-2 py-1.5 text-right text-[13px] text-sheet-ink placeholder:text-sheet-muted/60 focus:border-sheet-line/50 focus:outline-none"
                    />
                  </label>
                )
              })}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving || !plan || !mounted}
                className={sheetButtonClass('ink', 'md')}
              >
                {saving ? 'Re-planning…' : 'Rebuild the plan and restart pings'}
              </button>
              <button
                type="button"
                onClick={resetRepair}
                className="text-[11.5px] font-medium leading-4 text-sheet-muted hover:text-sheet-ink"
              >
                Reset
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
