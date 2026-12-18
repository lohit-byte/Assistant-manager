'use client'

import { useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import Link from 'next/link'
import { ArrowUpRight, ChevronRight, Clock, Map as MapIcon, RefreshCw, Zap } from 'lucide-react'
import type { AttendanceRow, AttendanceStatus, AttendanceSummary } from '@/lib/attendance'
import type { MazeMoment } from '@/lib/format'
import { formatDuration } from '@/lib/format'
import type { AttackProgress } from '@/lib/overview'
import type { RaceEvent, Warning } from '@/lib/types'
import { RACE_FEED_LIMIT } from '@/lib/race'
import { useNow } from '@/lib/hooks'
import { RollingClock } from '@/components/rolling-clock'

const HOUR = 3_600_000

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function wallClock(ms: number): string {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** HH:MM in the viewer's local timezone from a Supabase timestamp. */
function feedTime(value: string | null): string {
  if (!value) return '\u2014'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '\u2014'
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * The live "next discount" countdown. Uses the site-wide split-flap clock, but
 * falls back to a plain duration when the wait runs past the six tiles (99 h).
 * It ticks itself every second: the page's own clock only re-renders every 30 s,
 * which would make the digits jump.
 */
function NextDiscountClock({ moment }: { moment: MazeMoment }) {
  const tick = useNow(1_000)
  const left = Math.max(0, (moment.active ? moment.end : moment.start).getTime() - tick.getTime())
  if (Math.floor(left / HOUR) > 99) {
    return (
      <span className="d2-mono" style={{ fontSize: 30, letterSpacing: '-0.04em' }}>
        {formatDuration(left)}
      </span>
    )
  }
  return <RollingClock secondsLeft={Math.floor(left / 1000)} size="md" label="the next maze discount" />
}

/* ---------------------------------------------------------------- primitives */

export function Card({
  children,
  className = '',
  hero = false,
  delay = 0,
}: {
  children: ReactNode
  className?: string
  hero?: boolean
  delay?: number
}) {
  return (
    <section
      className={`d2-card d2-rise ${hero ? 'd2-card--hero' : ''} ${className}`}
      style={{ animationDelay: `${delay}ms` } as CSSProperties}
    >
      {children}
    </section>
  )
}

export function ScreenHeader({
  title,
  meta,
  actions,
}: {
  title: string
  meta: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="d2-display">{title}</h1>
        <p className="d2-meta mt-2">{meta}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function SectionHead({
  title,
  meta,
  right,
}: {
  title: string
  meta?: ReactNode
  right?: ReactNode
}) {
  return (
    <div className="d2-sectionhead flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[13.5px] font-semibold tracking-[-0.01em]">{title}</h2>
        {meta ? <p className="d2-label mt-1">{meta}</p> : null}
      </div>
      {right}
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
  label: string
}) {
  return (
    <div className="d2-seg" role="tablist" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          data-active={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Pips({
  done,
  required = 6,
  warn = false,
}: {
  done: number
  required?: number
  warn?: boolean
}) {
  return (
    <span className="d2-dots" aria-label={`${done} of ${required} attacks`}>
      {Array.from({ length: Math.max(0, required) }, (_, index) => (
        <span
          key={index}
          className={`d2-dot ${index < done ? (warn ? 'd2-dot--warn' : '') : 'd2-dot--off'}`}
        />
      ))}
    </span>
  )
}

/* ------------------------------------------------------------- phase rail */

export function PhaseRail({
  startMs,
  endMs,
  nowMs,
  aligned = false,
}: {
  startMs: number
  endMs?: number | null
  nowMs: number
  aligned?: boolean
}) {
  // Attack is always the last 24h; the war can be 48h or 72h (Legendary).
  const totalMs = Math.max(HOUR, (endMs ?? startMs + 48 * HOUR) - startMs)
  const defenceMs = Math.max(0, totalMs - 24 * HOUR)
  const defencePct = Math.min(100, Math.max(0, (defenceMs / totalMs) * 100))
  const elapsed = nowMs - startMs
  const nowPct = Math.min(100, Math.max(0, (elapsed / totalMs) * 100))
  const totalHours = Math.round(totalMs / HOUR)
  const defenceHours = Math.round(defenceMs / HOUR)
  return (
    <div className={aligned ? 'd2-rail-aligned' : undefined}>
      <div
        className="d2-rail"
        role="img"
        aria-label={`${totalHours} hour war: defence ${defenceHours} h, attack 24 h`}
      >
        <span
          className="d2-rail-phase d2-rail-phase--defence"
          style={{ left: 0, width: `${defencePct}%` }}
        />
        <span
          className="d2-rail-phase d2-rail-phase--attack"
          style={{ left: `${defencePct}%`, right: 0 }}
        />
        {Array.from({ length: 7 }, (_, index) => (
          <span
            key={index}
            className={`d2-rail-tick ${index % 2 === 0 ? 'd2-rail-tick--strong' : ''}`}
            style={{ left: `${(index / 6) * 100}%` }}
          />
        ))}
        <span className="d2-rail-now" style={{ left: `${nowPct}%` }} />
      </div>
      <div className="d2-rail-labels">
        <span>0 h</span>
        <span className="d2-rail-label-skip">{Math.round(totalHours / 4)} h</span>
        <span>
          {defenceHours} h<span className="d2-rail-label-hint"> · attack</span>
        </span>
        <span className="d2-rail-label-skip">{defenceHours + 12} h</span>
        <span>{totalHours} h</span>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------- KPIs */

const STATUS_LABEL: Record<AttendanceStatus, string> = {
  none: 'Not reported',
  partial: 'Partial',
  done: 'Complete',
  excused: 'Excused',
}

export function KpiBand({
  progress,
  required,
  warnings,
  totalWarnings,
  nextMoment,
  nowMs,
  warLeftMs,
}: {
  progress: AttackProgress
  required: number
  warnings: Warning[]
  totalWarnings: number
  nextMoment: MazeMoment | null
  nowMs: number
  warLeftMs: number | null
}) {
  const pending = warnings.filter((warning) => warning.status === 'pending')
  const pendingNames = pending
    .map((warning) => warning.alias_name ?? 'Unknown')
    .filter(Boolean)
    .slice(0, 3)

  return (
    <div className="mt-6 grid grid-cols-2 gap-3.5 xl:grid-cols-4">
      <Card hero className="relative overflow-hidden d2-pad" delay={0}>
        <div className="flex items-start justify-between gap-3">
          <span className="d2-label d2-label--hero">Attacks reported</span>
          <span className="d2-mono text-[10.5px]" style={{ color: 'var(--d2-hero-muted)' }}>
            cap {required}
          </span>
        </div>
        <div className="d2-figure mt-4">{progress.percent}%</div>
        <p className="d2-label d2-label--hero mt-1.5">
          {progress.reported} of {progress.expected} · {progress.playersOwing}{' '}
          {progress.playersOwing === 1 ? 'player owes' : 'players owe'} {progress.owed}
        </p>
      </Card>

      <Card className="d2-pad" delay={40}>
        <div className="flex items-start justify-between">
          <span className="d2-label">Still owe</span>
          <span className="d2-mono text-[10.5px]" style={{ color: 'var(--d2-ink-3)' }}>
            {progress.reported} / {progress.expected}
          </span>
        </div>
        <div className="d2-figure mt-4" style={{ color: 'var(--d2-warn)' }}>
          {progress.owed}
        </div>
        <p className="d2-label mt-1.5">
          {progress.playersOwing} {progress.playersOwing === 1 ? 'player' : 'players'}
          {warLeftMs !== null ? (
            <>
              {' · '}
              <span className="d2-mono" style={{ color: 'var(--d2-ink-2)' }}>
                {warLeftMs > 0 ? formatDuration(warLeftMs) : 'ended'}
              </span>{' '}
              left
            </>
          ) : (
            ' · no live war'
          )}
        </p>
      </Card>

      <Card className="d2-pad" delay={80}>
        <div className="flex items-start justify-between">
          <span className="d2-label">Warnings</span>
          {pending.length > 0 ? (
            <span className="d2-chip d2-chip--warn" style={{ height: 22, fontSize: 10.5 }}>
              {pending.length} pending
            </span>
          ) : null}
        </div>
        <div className="d2-figure mt-4">{totalWarnings}</div>
        <p className="d2-label mt-1.5">
          {pending.length > 0 ? 'forwarded from ended wars' : 'nothing waiting on staff'}
        </p>
        {pendingNames.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {pendingNames.map((name) => (
              <span key={name} className="d2-mono text-[10px]" style={{ color: 'var(--d2-ink-3)' }}>
                {name}
              </span>
            ))}
          </div>
        ) : null}
      </Card>

      <Card className="d2-pad" delay={120}>
        <div className="flex items-start justify-between">
          <span className="d2-label">Next discount</span>
          <Zap size={14} strokeWidth={1.7} style={{ color: 'var(--d2-accent)' }} aria-hidden />
        </div>
        <div className="odo-fit mt-4">
          {nextMoment ? (
            <NextDiscountClock moment={nextMoment} />
          ) : (
            <span className="d2-mono" style={{ fontSize: 30, letterSpacing: '-0.04em' }}>
              —
            </span>
          )}
        </div>
        <p className="d2-label mt-1.5">
          {nextMoment
            ? nextMoment.active
              ? `${nextMoment.percent} · live until ${wallClock(nextMoment.end.getTime())}`
              : `${nextMoment.percent} · ${wallClock(nextMoment.start.getTime())}–${wallClock(
                  nextMoment.end.getTime(),
                )}`
            : 'No maze on the calendar'}
        </p>
      </Card>
    </div>
  )
}

/* ---------------------------------------------------- reported by player */

export function PlayerReportList({
  rows,
  required,
  limit = 12,
}: {
  rows: AttendanceRow[]
  required: number
  limit?: number
}) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => a.attacks - b.attacks || a.alias.localeCompare(b.alias)),
    [rows],
  )
  return (
    <div className="mt-2 grid grid-cols-1 gap-x-10 xl:grid-cols-2">
      {sorted.slice(0, limit).map((row) => {
        const owing = row.status !== 'excused' && row.attacks < required
        return (
          <div
            key={`${row.alias}-${row.discordId ?? ''}`}
            className="flex items-center gap-3 border-t border-white/[0.06] py-[9px] first:border-t-0"
          >
            <span className="w-[110px] shrink-0 truncate text-[12.5px] font-medium sm:w-[150px]">
              {row.alias}
            </span>
            <span className="d2-label hidden w-[88px] shrink-0 truncate sm:block">
              {STATUS_LABEL[row.status]}
            </span>
            <Pips done={row.attacks} required={required} warn={owing} />
            <span className="min-w-0 flex-1" />
            <span
              className="d2-mono w-10 shrink-0 text-right text-[11.5px]"
              style={{ color: owing ? 'var(--d2-warn)' : 'var(--d2-ink-2)' }}
            >
              {row.attacks}/{required}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/* ---------------------------------------------------------------- misc bits */

export function FreshnessPopover({
  updatedLabel,
  lastLoadedAt,
  onRefresh,
}: {
  updatedLabel: string
  lastLoadedAt: Date | null
  onRefresh: () => void
}) {
  return (
    <details className="relative">
      <summary className="d2-btn d2-btn--ghost d2-btn--sm list-none" aria-label="Data freshness">
        <Clock size={14} strokeWidth={1.7} aria-hidden />
        <span className="d2-mono text-[11px]">{updatedLabel}</span>
      </summary>
      <div className="elevated absolute right-0 z-30 mt-2 w-72 rounded-[10px] px-3.5 py-3 text-[12px]">
        <p className="mono-label">Freshness</p>
        <p className="mt-1.5 leading-5 text-slate-300">
          {lastLoadedAt
            ? `Read ${updatedLabel} ago at ${lastLoadedAt.toLocaleTimeString()}.`
            : 'Not loaded yet.'}
        </p>
        <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
          Read from the wars, aliases, warnings and maze_events tables the bot writes.
        </p>
        <button type="button" onClick={onRefresh} className="d2-btn d2-btn--ghost d2-btn--sm mt-2.5 w-full">
          <RefreshCw size={13} strokeWidth={1.7} aria-hidden />
          Refresh now
        </button>
      </div>
    </details>
  )
}

export function EmptyWar({ guildId }: { guildId: string }) {
  return (
    <div className="flex flex-col items-start gap-2 py-6">
      <p className="text-[13px] font-medium">No war in the book yet</p>
      <p className="d2-label max-w-md">
        Start a war with the bot and this board fills itself: who reported, what they still owe
        and when each report landed.
      </p>
      <Link href={`/dashboard/${guildId}/war`} className="d2-btn d2-btn--ghost d2-btn--sm mt-1">
        Open the war board
        <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
      </Link>
    </div>
  )
}

export function ScheduleList({ moments, nowMs }: { moments: MazeMoment[]; nowMs: number }) {
  return (
    <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
      {moments.map((moment) => (
        <div
          key={moment.start.toISOString()}
          className="flex items-baseline justify-between gap-3 border-b border-white/[0.07] py-2.5"
        >
          <span
            className={`d2-mono text-[13px] ${
              moment.active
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
            ) : moment.active ? (
              <span className="text-accent-300">
                ends in {formatDuration(moment.end.getTime() - nowMs)}
              </span>
            ) : (
              <span className="d2-mono text-slate-300">
                in {formatDuration(moment.start.getTime() - nowMs)}
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}

export function MazeIcon() {
  return <MapIcon size={16} strokeWidth={1.7} aria-hidden />
}

/* ------------------------------------------------------------- live board */

/**
 * The Live tab of the Overview: KPI band, then one war card with the phase rail and the
 * per-player attack list. The page owns data loading and renders the plan/roster row below.
 */
export function LiveBoard({
  guildId,
  nowMs,
  required,
  progress,
  attendance,
  phase,
  warStartMs,
  warEndMs,
  warActive,
  warnings,
  totalWarnings,
  nextMoment,
}: {
  guildId: string
  nowMs: number
  required: number
  progress: AttackProgress
  attendance: { rows: AttendanceRow[]; summary: AttendanceSummary }
  phase: 'defence' | 'attack' | 'ended' | 'unknown'
  warStartMs: number | null
  warEndMs: number | null
  warActive: boolean
  warnings: Warning[]
  totalWarnings: number
  nextMoment: MazeMoment | null
}) {
  const leftMs = warEndMs !== null ? Math.max(0, warEndMs - nowMs) : null
  const warDefenceHours =
    warStartMs !== null && warEndMs !== null
      ? Math.max(1, Math.round((warEndMs - 24 * HOUR - warStartMs) / HOUR))
      : 24
  const warTitle =
    phase === 'attack'
      ? 'War · attack phase'
      : phase === 'defence'
        ? 'War · defence phase'
        : phase === 'ended'
          ? 'War · ended'
          : 'War board'

  return (
    <div>
      <KpiBand
        progress={progress}
        required={required}
        warnings={warnings}
        totalWarnings={totalWarnings}
        nextMoment={nextMoment}
        nowMs={nowMs}
        warLeftMs={warActive ? leftMs : null}
      />

      <Card className="d2-pad mt-3.5" delay={160}>
        <SectionHead
          title={warTitle}
          meta={
            warStartMs !== null
              ? `${attendance.rows.length} players · ${
                  warActive && leftMs !== null
                    ? `${formatDuration(leftMs)} left`
                    : 'war finished'
                } · defence closed at ${warDefenceHours} h`
              : 'No war window on record'
          }
          right={
            <Link href={`/dashboard/${guildId}/war`} className="d2-btn d2-btn--sm d2-btn--quiet">
              War board
              <ChevronRight size={14} strokeWidth={1.7} aria-hidden />
            </Link>
          }
        />
        {warStartMs !== null ? (
          <>
            <div className="mt-4">
              <PhaseRail startMs={warStartMs} endMs={warEndMs} nowMs={nowMs} aligned />
            </div>
            <div className="mt-6">
              <SectionHead
                title="Reported by player"
                meta={`Attacks against the ${required}-attack cap`}
                right={
                  <span className="d2-chip" style={{ height: 22, fontSize: 10.5 }}>
                    {attendance.rows.length} players
                  </span>
                }
              />
              <PlayerReportList rows={attendance.rows} required={required} />
              {attendance.rows.length > 12 ? (
                <p className="d2-label mt-2">
                  +{attendance.rows.length - 12} more on the war board
                </p>
              ) : null}
            </div>
          </>
        ) : (
          <EmptyWar guildId={guildId} />
        )}
      </Card>
    </div>
  )
}

/* --------------------------------------------------------------- roster */

export function RosterCard({
  guildId,
  aliasCount,
  warningCount,
  blacklisted,
}: {
  guildId: string
  aliasCount: number | null
  warningCount: number | null
  blacklisted: boolean
}) {
  return (
    <Card className="d2-pad" delay={320}>
      <SectionHead title="Roster" meta="Aliases and records" />
      <div className="mt-2">
        <Link
          href={`/dashboard/${guildId}/aliases`}
          className="group flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px] transition-colors"
        >
          <span className="text-slate-300 transition-colors group-hover:text-slate-100">
            Aliases
          </span>
          <span className="flex items-center gap-1.5">
            <span className="d2-mono text-slate-300">{aliasCount ?? '—'}</span>
            <ArrowUpRight
              size={14}
              strokeWidth={1.7}
              className="text-slate-600 transition-colors group-hover:text-slate-300"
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
            <span className="d2-mono text-slate-300">{warningCount ?? '—'}</span>
            <ArrowUpRight
              size={14}
              strokeWidth={1.7}
              className="text-slate-600 transition-colors group-hover:text-slate-300"
              aria-hidden
            />
          </span>
        </Link>
        <div className="flex items-center justify-between gap-4 py-2.5 text-[12.5px]">
          <span className="text-slate-300">Blacklist</span>
          <span className={blacklisted ? 'text-danger-300' : 'text-slate-400'}>
            {blacklisted ? 'Yes' : 'No'}
          </span>
        </div>
      </div>
    </Card>
  )
}

/* -------------------------------------------------------------- race feed */

/**
 * The Overview "Race channel" table: the latest human-facing commands this
 * guild's bot answered, newest first. Rendered by the page under the war and
 * roster cards. Nothing is drawn until a real row exists, so a server with no
 * race activity (or before the SQL is pasted into Supabase) sees no empty card.
 */
export function RaceFeed({ guildId, events }: { guildId: string; events: RaceEvent[] }) {
  if (events.length === 0) return null
  const rows = events.slice(0, RACE_FEED_LIMIT)
  return (
    <Card className="d2-pad mt-3.5" delay={360}>
      <SectionHead
        title="Race channel"
        meta="Latest race activity"
        right={
          <Link href={`/dashboard/${guildId}/race`} className="d2-btn d2-btn--sm d2-btn--quiet">
            Open race
            <ChevronRight size={14} strokeWidth={1.7} aria-hidden />
          </Link>
        }
      />
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[520px] table-fixed border-collapse text-left">
          <thead>
            <tr className="mono-label">
              <th scope="col" className="w-[28%] pb-2 font-medium">
                Player
              </th>
              <th scope="col" className="w-[62px] pb-2 font-medium">
                Time
              </th>
              <th scope="col" className="w-[34%] pb-2 font-medium">
                Command
              </th>
              <th scope="col" className="pb-2 font-medium">
                Reply
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((event) => (
              <tr key={event.id} className="border-t border-white/[0.07]">
                <td className="py-2 pr-3">
                  <span className="block truncate text-[12.5px] text-slate-200">
                    {event.player_name}
                  </span>
                </td>
                <td className="py-2 pr-3">
                  <span className="data-mono block text-[11px] text-slate-500">
                    {feedTime(event.created_at)}
                  </span>
                </td>
                <td className="py-2 pr-3">
                  <code
                    className="well block truncate rounded-sm px-1.5 py-0.5 font-mono text-[10.5px] text-slate-300"
                    title={event.command}
                  >
                    {event.command}
                  </code>
                </td>
                <td className="py-2">
                  <span
                    className="block truncate text-[11.5px] text-slate-500"
                    title={event.reply ?? undefined}
                  >
                    {event.reply ?? '\u2014'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
