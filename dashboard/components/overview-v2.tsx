'use client'

import { useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import Link from 'next/link'
import {
  ArrowUpRight,
  ChevronRight,
  Clock,
  Map as MapIcon,
  RefreshCw,
  Timer,
  Zap,
} from 'lucide-react'
import { RollingClock } from '@/components/rolling-clock'
import type { AttendanceRow, AttendanceStatus, AttendanceSummary } from '@/lib/attendance'
import type { MazeMoment } from '@/lib/format'
import { formatDuration } from '@/lib/format'
import type { AttackProgress, RibbonRow } from '@/lib/overview'
import { WAR_MINUTES } from '@/lib/overview'
import type { Warning } from '@/lib/types'

const HOUR = 3_600_000
const WAR_TOTAL_MIN = WAR_MINUTES

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function wallClock(ms: number): string {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function shortDayTime(ms: number): string {
  const date = new Date(ms)
  const day = date.toLocaleDateString('en-GB', { weekday: 'short' })
  return `${day} ${wallClock(ms)}`
}

function dateLabel(now: Date): string {
  return now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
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

export function MiniBar({
  value,
  max,
  tone,
}: {
  value: number
  max: number
  tone?: 'warn' | 'accent' | 'sage'
}) {
  const pct = max === 0 ? 0 : Math.min(100, (value / max) * 100)
  return (
    <span className="d2-bar">
      <span style={{ width: `${pct}%` }} data-tone={tone} />
    </span>
  )
}

/* ------------------------------------------------------------- phase rail */

export function PhaseRail({
  startMs,
  nowMs,
  aligned = false,
}: {
  startMs: number
  nowMs: number
  aligned?: boolean
}) {
  const elapsed = nowMs - startMs
  const nowPct = Math.min(100, Math.max(0, (elapsed / (48 * HOUR)) * 100))
  return (
    <div className={aligned ? 'd2-rail-aligned' : undefined}>
      <div className="d2-rail" role="img" aria-label="48 hour war: defence 24 h, attack 24 h">
        <span
          className="d2-rail-phase d2-rail-phase--defence"
          style={{ left: 0, width: '50%' }}
        />
        <span className="d2-rail-phase d2-rail-phase--attack" style={{ left: '50%', right: 0 }} />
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
        <span className="d2-rail-label-skip">12 h</span>
        <span>
          24 h<span className="d2-rail-label-hint"> · attack</span>
        </span>
        <span className="d2-rail-label-skip">36 h</span>
        <span>48 h</span>
      </div>
    </div>
  )
}

/* ----------------------------------------------------------- attack ribbon */

export function AttackRibbon({
  rows,
  startMs,
  nowMs,
  required,
  hovered,
  onHover,
  maxRows = 12,
}: {
  rows: RibbonRow[]
  startMs: number
  nowMs: number
  required: number
  hovered: string | null
  onHover: (alias: string | null) => void
  maxRows?: number
}) {
  const nowPct = Math.min(100, Math.max(0, ((nowMs - startMs) / (48 * HOUR)) * 100))
  const visible = rows.slice(0, maxRows)

  return (
    <div>
      <div
        className="grid items-center gap-2.5 pb-2"
        style={{ gridTemplateColumns: '132px minmax(0, 1fr) 44px' }}
      >
        <span className="d2-label">Player</span>
        <span />
        <span className="d2-label d2-num">Done</span>
      </div>

      {visible.map((row) => {
        const owing = !row.excused && row.attacks < required
        return (
          <div
            key={`${row.alias}-${row.discordId ?? ''}`}
            className="d2-ribbon-row"
            data-hover={hovered === row.alias}
            onMouseEnter={() => onHover(row.alias)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(row.alias)}
            onBlur={() => onHover(null)}
            tabIndex={0}
          >
            <span className="d2-ribbon-alias">
              <b>{row.alias}</b>
              <span>{row.excused ? 'Excused' : owing ? 'Owing' : 'Complete'}</span>
            </span>
            <span className="d2-ribbon-track">
              <span className="d2-ribbon-track-bg" aria-hidden />
              {Array.from({ length: 25 }, (_, index) => (
                <span
                  key={index}
                  className="d2-ribbon-gridline"
                  style={{ left: `${(index / 24) * 100}%` }}
                />
              ))}
              {row.absences.map((band, index) => (
                <span
                  key={`absence-${index}`}
                  className="d2-ribbon-absence"
                  title="Excused window"
                  style={{
                    left: `${(band.fromMin / WAR_TOTAL_MIN) * 100}%`,
                    width: `${((band.toMin - band.fromMin) / WAR_TOTAL_MIN) * 100}%`,
                  }}
                />
              ))}
              {row.pips.flatMap((pip, pipIndex) =>
                Array.from({ length: pip.count }, (_, offset) => (
                  <span
                    key={`${pipIndex}-${offset}`}
                    className={`d2-pip ${row.excused ? 'd2-pip--excused' : ''}`}
                    style={{
                      left: `calc(${(pip.atMin / WAR_TOTAL_MIN) * 100}% + ${
                        (offset - (pip.count - 1) / 2) * 9
                      }px)`,
                    }}
                    title={`${pip.count} reported · ${wallClock(startMs + pip.atMin * 60_000)}`}
                  />
                )),
              )}
              <span className="d2-ribbon-now" style={{ left: `${nowPct}%` }} aria-hidden />
            </span>
            <span
              className="d2-mono text-right text-[11.5px]"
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

/* --------------------------------------------------------------- report log */

export function ReportLog({
  logs,
  limit = 6,
}: {
  logs: Array<{ id: number; player_name: string | null; attacks: number; source: string; created_at: string | null }>
  limit?: number
}) {
  const sourceLabel: Record<string, string> = {
    message: 'message',
    button: 'button',
    staff: 'staff',
    undo: 'undo',
    reset: 'reset',
  }
  const rows = logs.slice(0, limit)
  if (rows.length === 0) {
    return <p className="d2-label py-3">No reports logged for this war yet.</p>
  }
  return (
    <table className="d2-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Alias</th>
          <th className="d2-num">Δ</th>
          <th>Via</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((log) => {
          const created = log.created_at ? new Date(log.created_at) : null
          const negative = Number(log.attacks) < 0
          return (
            <tr key={log.id}>
              <td className="d2-mono text-[11.5px]" style={{ color: 'var(--d2-ink-3)' }}>
                {created ? wallClock(created.getTime()) : '—'}
              </td>
              <td className="font-medium">{log.player_name ?? 'Unknown'}</td>
              <td
                className="d2-num d2-mono"
                style={{ color: negative ? 'var(--d2-warn)' : undefined }}
              >
                {negative ? log.attacks : `+${log.attacks}`}
              </td>
              <td>
                <span className="d2-chip d2-chip--solid" style={{ height: 22, fontSize: 10.5 }}>
                  {sourceLabel[log.source] ?? log.source}
                </span>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/* ----------------------------------------------------------------- next up */

export function NextUp({
  guildId,
  nowMs,
  warStartMs,
  warEndMs,
  warActive,
  nextMoment,
  laterMoments,
  hovered,
  owingCount,
}: {
  guildId: string
  nowMs: number
  warStartMs: number | null
  warEndMs: number | null
  warActive: boolean
  nextMoment: MazeMoment | null
  laterMoments: MazeMoment[]
  hovered: RibbonRow | null
  owingCount: number
}) {
  const leftMs = warEndMs ? Math.max(0, warEndMs - nowMs) : 0
  const mazeLink = `/dashboard/${guildId}/maze`

  const afterRows: Array<{ kind: 'maze'; at: number; moment: MazeMoment } | { kind: 'war'; at: number }> = [
    ...laterMoments.map((moment) => ({ kind: 'maze' as const, at: moment.start.getTime(), moment })),
    ...(warEndMs ? [{ kind: 'war' as const, at: warEndMs }] : []),
  ].sort((a, b) => a.at - b.at)

  return (
    <div className="d2-nextup d2-rise" style={{ animationDelay: '80ms' }}>
      <div className="flex items-center justify-between">
        <span className="d2-label" style={{ color: 'var(--d2-focus-ink)' }}>
          {hovered ? 'Evidence' : 'Next up'}
        </span>
        <span className="d2-live-dot" aria-hidden />
      </div>

      {hovered ? (
        <Evidence row={hovered} warStartMs={warStartMs} />
      ) : (
        <>
          <p className="d2-mono mt-1 text-[11px]" style={{ color: 'var(--d2-focus-muted)' }}>
            Today, {dateLabel(new Date(nowMs))}
          </p>
          <div className="d2-nextup-tile mt-3">
            <div className="flex items-center gap-2">
              <Timer size={14} strokeWidth={1.7} style={{ color: 'var(--d2-accent)' }} aria-hidden />
              <span className="d2-mono text-[11px]" style={{ color: 'var(--d2-focus-muted)' }}>
                {nextMoment
                  ? nextMoment.active
                    ? 'live now'
                    : `in ${formatDuration(nextMoment.start.getTime() - nowMs)}`
                  : 'no window scheduled'}
              </span>
            </div>
            {nextMoment ? (
              <>
                <div className="d2-figure d2-figure--sm mt-2.5">
                  {nextMoment.percent} discount
                </div>
                <p className="d2-label mt-1.5">
                  {formatDuration(nextMoment.end.getTime() - nextMoment.start.getTime())} window ·{' '}
                  {nextMoment.active
                    ? `live until ${wallClock(nextMoment.end.getTime())}`
                    : `${wallClock(nextMoment.start.getTime())}–${wallClock(nextMoment.end.getTime())}`}
                </p>
              </>
            ) : (
              <p className="d2-label mt-2.5">
                Discount windows appear once a maze week is on the shared calendar.
              </p>
            )}
            <div className="mt-4 flex items-center gap-2">
              <Link href={mazeLink} className="d2-btn d2-btn--sm d2-btn--primary">
                Open maze
              </Link>
              <Link
                href={`/dashboard/${guildId}/war`}
                className="d2-btn d2-btn--sm d2-btn--ghost"
                style={{ color: 'var(--d2-focus-ink)', borderColor: 'var(--d2-focus-line)' }}
              >
                Open war
              </Link>
            </div>
          </div>

          <div className="mt-4">
            <span className="d2-label">After that</span>
            <div className="mt-1">
              {afterRows.map((row) =>
                row.kind === 'maze' ? (
                  <Link
                    key={`maze-${row.moment.start.toISOString()}`}
                    href={mazeLink}
                    className="d2-after-row"
                  >
                    <span className="d2-mono w-[58px] text-[11px]" style={{ color: 'var(--d2-focus-muted)' }}>
                      {shortDayTime(row.moment.start.getTime())}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px]" style={{ color: 'var(--d2-accent)' }}>
                        Maze {row.moment.percent} window
                      </span>
                      <span className="d2-label">
                        {formatDuration(row.moment.end.getTime() - row.moment.start.getTime())} window
                      </span>
                    </span>
                    <ChevronRight size={14} strokeWidth={1.6} style={{ color: 'var(--d2-focus-muted)' }} aria-hidden />
                  </Link>
                ) : (
                  <Link key="war-end" href={`/dashboard/${guildId}/war`} className="d2-after-row">
                    <span className="d2-mono w-[58px] text-[11px]" style={{ color: 'var(--d2-focus-muted)' }}>
                      {shortDayTime(row.at)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px]">War ends · warnings forwarded</span>
                      <span className="d2-label">
                        {owingCount} {owingCount === 1 ? 'player' : 'players'} still owing
                      </span>
                    </span>
                    <ChevronRight size={14} strokeWidth={1.6} style={{ color: 'var(--d2-focus-muted)' }} aria-hidden />
                  </Link>
                ),
              )}
            </div>
          </div>
        </>
      )}

      <p className="d2-mono mt-2 text-[10px]" style={{ color: 'var(--d2-focus-muted)' }}>
        {warStartMs === null
          ? 'No war in the book'
          : warActive
            ? `${formatDuration(leftMs)} left in attack`
            : 'War ended'}
      </p>
    </div>
  )
}

function Evidence({ row, warStartMs }: { row: RibbonRow; warStartMs: number | null }) {
  return (
    <>
      <p className="d2-mono mt-1 text-[11px]" style={{ color: 'var(--d2-focus-muted)' }}>
        {row.excused ? 'Excused · ' : ''}
        {row.attacks}/{row.required} logged
      </p>
      <div className="d2-nextup-tile mt-3">
        <div className="flex items-baseline justify-between">
          <span className="d2-figure d2-figure--sm">
            {row.attacks}/{row.required}
          </span>
          <Pips done={row.attacks} required={row.required} warn={!row.excused && row.attacks < row.required} />
        </div>
        <div className="mt-3 space-y-1.5">
          {row.pips.length === 0 ? (
            <p className="d2-label">No logged reports in this war.</p>
          ) : (
            row.pips.map((pip, index) => (
              <div key={index} className="flex items-center justify-between">
                <span className="d2-label">Report {index + 1}</span>
                <span className="d2-mono text-[11px]">
                  {warStartMs !== null ? wallClock(warStartMs + pip.atMin * 60_000) : '—'} · +{pip.count}
                </span>
              </div>
            ))
          )}
          {row.absences.map((band, index) => (
            <div key={`absence-${index}`} className="flex items-center justify-between">
              <span className="d2-label">Excused window</span>
              <span className="d2-mono text-[11px]">
                {formatDuration((band.toMin - band.fromMin) * 60_000)}
              </span>
            </div>
          ))}
          {!row.excused && row.attacks < row.required ? (
            <div className="flex items-center justify-between">
              <span className="d2-label">Still owes</span>
              <span className="d2-mono text-[11px]" style={{ color: 'var(--d2-warn)' }}>
                {row.required - row.attacks}
              </span>
            </div>
          ) : null}
        </div>
      </div>
      <p className="d2-label mt-3">Hover a row to read its evidence here</p>
    </>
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
        <div className="d2-mono mt-4" style={{ fontSize: 30, letterSpacing: '-0.04em' }}>
          {nextMoment
            ? formatDuration(
                (nextMoment.active ? nextMoment.end : nextMoment.start).getTime() - nowMs,
              )
            : '—'}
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
  onHover,
  limit = 8,
}: {
  rows: AttendanceRow[]
  required: number
  onHover: (alias: string | null) => void
  limit?: number
}) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => a.attacks - b.attacks || a.alias.localeCompare(b.alias)),
    [rows],
  )
  return (
    <div className="mt-3">
      {sorted.slice(0, limit).map((row) => {
        const owing = row.status !== 'excused' && row.attacks < required
        return (
          <div
            key={`${row.alias}-${row.discordId ?? ''}`}
            className="flex items-center gap-3 border-t border-white/[0.06] py-[9px] first:border-t-0"
            onMouseEnter={() => onHover(row.alias)}
            onMouseLeave={() => onHover(null)}
          >
            <span className="w-[96px] shrink-0 truncate text-[12.5px] font-medium">{row.alias}</span>
            <span className="d2-label w-[72px] shrink-0 truncate">
              {STATUS_LABEL[row.status]}
            </span>
            <Pips done={row.attacks} required={required} warn={owing} />
            <span className="hidden min-w-0 flex-1 sm:block">
              <MiniBar value={row.attacks} max={required} tone={owing ? 'warn' : undefined} />
            </span>
            <span
              className="d2-mono w-8 shrink-0 text-right text-[11.5px]"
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
      <div className="absolute right-0 z-30 mt-2 w-72 rounded-[10px] border border-white/[0.12] bg-ink-900 px-3.5 py-3 text-[12px] shadow-xl">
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
 * The Live tab of the Overview: KPI band, war ribbon + next-up rail, per-player list and the
 * recent report log. The page owns data loading; this is the whole visual composition so the
 * same markup can be previewed with fixtures.
 */
export function LiveBoard({
  guildId,
  nowMs,
  required,
  progress,
  attendance,
  ribbons,
  phase,
  warStartMs,
  warEndMs,
  warActive,
  warnings,
  totalWarnings,
  nextMoment,
  laterMoments,
  warLogs,
  delayFrom = 0,
}: {
  guildId: string
  nowMs: number
  required: number
  progress: AttackProgress
  attendance: { rows: AttendanceRow[]; summary: AttendanceSummary }
  ribbons: RibbonRow[]
  phase: 'defence' | 'attack' | 'ended' | 'unknown'
  warStartMs: number | null
  warEndMs: number | null
  warActive: boolean
  warnings: Warning[]
  totalWarnings: number
  nextMoment: MazeMoment | null
  laterMoments: MazeMoment[]
  warLogs: Array<{
    id: number
    player_name: string | null
    attacks: number
    source: string
    created_at: string | null
  }>
  delayFrom?: number
}) {
  const [hovered, setHovered] = useState<string | null>(null)
  const hoveredRow = hovered ? (ribbons.find((row) => row.alias === hovered) ?? null) : null
  const leftMs = warEndMs !== null ? Math.max(0, warEndMs - nowMs) : null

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

      <div className="mt-3.5 grid grid-cols-1 gap-3.5 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
        <Card className="d2-pad" delay={delayFrom + 160}>
          <SectionHead
            title={
              phase === 'attack'
                ? 'War · attack phase'
                : phase === 'defence'
                  ? 'War · defence phase'
                  : phase === 'ended'
                    ? 'War · ended'
                    : 'War board'
            }
            meta={
              warStartMs !== null
                ? `${attendance.rows.length} players · ${
                    warActive && leftMs !== null
                      ? `${formatDuration(leftMs)} left`
                      : 'war finished'
                  } · defence closed at 24 h`
                : 'No 48 h window on record'
            }
            right={
              <span className="d2-chip" style={{ height: 22, fontSize: 10.5 }}>
                {attendance.rows.length} players
              </span>
            }
          />
          {warStartMs !== null ? (
            <>
              <div className="mt-4">
                <PhaseRail startMs={warStartMs} nowMs={nowMs} aligned />
              </div>
              <div className="mt-4">
                <AttackRibbon
                  rows={ribbons}
                  startMs={warStartMs}
                  nowMs={nowMs}
                  required={required}
                  hovered={hovered}
                  onHover={setHovered}
                />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3.5">
                <div className="flex flex-wrap items-center gap-4">
                  <Legend label="Reported attack">
                    <span
                      className="inline-block h-[9px] w-[9px] rounded-full"
                      style={{ background: 'var(--d2-ink)' }}
                    />
                  </Legend>
                  <Legend label="Excused">
                    <span
                      className="inline-block h-3 w-6 rounded-[3px]"
                      style={{
                        background:
                          'repeating-linear-gradient(-45deg, rgb(var(--c-steel-400) / .35) 0 3px, transparent 3px 6px)',
                      }}
                    />
                  </Legend>
                  <Legend label="Now">
                    <span
                      className="inline-block h-3 w-px"
                      style={{ background: 'var(--d2-accent)' }}
                    />
                  </Legend>
                </div>
                <Link href={`/dashboard/${guildId}/war`} className="d2-btn d2-btn--sm d2-btn--quiet">
                  Open war board
                  <ChevronRight size={14} strokeWidth={1.7} aria-hidden />
                </Link>
              </div>
              {ribbons.length > 12 ? (
                <p className="d2-label mt-2">+{ribbons.length - 12} more on the war board</p>
              ) : null}
            </>
          ) : (
            <EmptyWar guildId={guildId} />
          )}
        </Card>

        <NextUp
          guildId={guildId}
          nowMs={nowMs}
          warStartMs={warStartMs}
          warEndMs={warEndMs}
          warActive={warActive}
          nextMoment={nextMoment}
          laterMoments={laterMoments}
          hovered={hoveredRow}
          owingCount={progress.playersOwing}
        />
      </div>

      <div className="mt-3.5 grid grid-cols-1 gap-3.5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card className="d2-pad" delay={delayFrom + 200}>
          <SectionHead
            title="Reported by player"
            meta={`Attacks against the ${required}-attack cap`}
            right={
              <Link href={`/dashboard/${guildId}/war`} className="d2-btn d2-btn--sm d2-btn--quiet">
                War board
                <ChevronRight size={14} strokeWidth={1.7} aria-hidden />
              </Link>
            }
          />
          <PlayerReportList rows={attendance.rows} required={required} onHover={setHovered} />
        </Card>

        <Card className="d2-pad" delay={delayFrom + 240}>
          <SectionHead
            title="Recent reports"
            meta="What the bot recorded in this war"
            right={
              <Link href={`/dashboard/${guildId}/war`} className="d2-btn d2-btn--sm d2-btn--quiet">
                War log
                <ChevronRight size={14} strokeWidth={1.7} aria-hidden />
              </Link>
            }
          />
          <ReportLog logs={warLogs} />
        </Card>
      </div>
    </div>
  )
}

function Legend({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      {children}
      <span className="d2-label">{label}</span>
    </span>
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
