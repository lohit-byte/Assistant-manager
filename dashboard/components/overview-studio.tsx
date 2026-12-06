'use client'

import { useMemo, useState, type CSSProperties } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  ChevronRight,
  Clock,
  ShieldCheck,
  Swords,
} from 'lucide-react'
import { RollingClock } from '@/components/rolling-clock'
import { useNow } from '@/lib/hooks'
import type { AttendanceRow, AttendanceStatus, AttendanceSummary } from '@/lib/attendance'
import type { AttackProgress } from '@/lib/overview'
import type { MazeMoment, WarWindow } from '@/lib/format'
import type { Warning } from '@/lib/types'
import s from '@/components/studio/studio-demo.module.css'

function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

function hms(totalSeconds: number) {
  const total = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':')
}

function timeOf(value: string | number | Date | null | undefined) {
  if (!value) return '--:--'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '--:--'
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const STATUS: Record<AttendanceStatus, { label: string; state: string }> = {
  done: { label: 'Done', state: 'verified' },
  partial: { label: 'Partial', state: 'submitted' },
  none: { label: 'Missing', state: 'missing' },
  excused: { label: 'Excused', state: 'excused' },
}

const SORT: Record<AttendanceStatus, number> = { none: 0, partial: 1, excused: 2, done: 3 }

type Props = {
  guildId: string
  isStaff: boolean
  required: number
  exemptAbsent: boolean
  attendance: { rows: AttendanceRow[]; summary: AttendanceSummary }
  progress: AttackProgress
  warnings: Warning[]
  totalWarnings: number
  nextMoment: MazeMoment | null
  warActive: boolean
  warPhase: WarWindow['phase']
  warStartMs: number | null
  warEndMs: number | null
}

/**
 * The live tab, rebuilt on the Studio war-room layout.
 *
 * Every number comes from the same attendance/progress data the old LiveBoard used; the only
 * new thing is the composition: clock hero, four measured stats, the reported-by-player board
 * and the warnings rail. Plan, roster and race cards stay below as before.
 */
export function OverviewStudio({
  guildId,
  isStaff,
  required,
  exemptAbsent,
  attendance,
  progress,
  warnings,
  totalWarnings,
  nextMoment,
  warActive,
  warPhase,
  warStartMs,
  warEndMs,
}: Props) {
  const [filter, setFilter] = useState<'owing' | 'all' | 'excused'>('owing')
  const [open, setOpen] = useState<string | null>(null)
  // The page clock only re-renders every 30 s, which made both countdowns jump
  // and the split-flap reels skip their roll. Tick this card every second.
  const nowMs = useNow(1_000).getTime()

  const warLeftSec =
    warEndMs !== null ? Math.max(0, Math.floor((warEndMs - nowMs) / 1000)) : 0
  const elapsedPercent =
    warStartMs !== null && warEndMs !== null && warEndMs > warStartMs
      ? Math.min(100, Math.max(0, ((nowMs - warStartMs) / (warEndMs - warStartMs)) * 100))
      : 0
  const phaseLabel =
    warPhase === 'attack' ? 'Attack phase' : warPhase === 'defence' ? 'Defence phase' : 'War clock'

  const nextTarget = nextMoment ? (nextMoment.active ? nextMoment.end : nextMoment.start) : null
  const nextLeftSec = nextTarget ? Math.max(0, Math.floor((nextTarget.getTime() - nowMs) / 1000)) : null
  const nextWhen = nextMoment
    ? nextMoment.active
      ? 'live until ' + timeOf(nextMoment.end)
      : 'opens ' + timeOf(nextMoment.start)
    : 'no maze window scheduled'

  const pendingWarnings = warnings.filter((warning) => warning.status === 'pending').length

  const rows = useMemo(() => {
    return [...attendance.rows]
      .sort((a, b) => SORT[a.status] - SORT[b.status] || a.attacks - b.attacks || a.alias.localeCompare(b.alias))
  }, [attendance.rows])

  const visibleRows = useMemo(() => {
    if (filter === 'excused') return rows.filter((row) => row.status === 'excused')
    if (filter === 'owing') return rows.filter((row) => row.status === 'none' || row.status === 'partial')
    return rows
  }, [rows, filter])

  const warningFor = (alias: string) =>
    warnings.find((warning) => warning.status === 'pending' && warning.alias_name === alias) ?? null

  return (
    <div className="mt-3.5 space-y-3.5">
      <section className="grid grid-cols-1 gap-3.5 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,0.9fr)]">
        <article className={cx('d2-card', s.clockCard)}>
          <header className={s.clockHead}>
            <div>
              <p className={s.cardLabel}>War clock</p>
              <p className={s.clockPhase}>
                {warActive ? phaseLabel + ' in progress' : warStartMs ? 'War ended' : 'No war on the board'}
              </p>
            </div>
            <div className={s.clockActions}>
              <span className={s.heroPill}>
                <i aria-hidden /> {warActive ? 'Live' : 'Idle'}
              </span>
            </div>
          </header>

          {warStartMs !== null && warEndMs !== null ? (
            <>
              <div className={s.clockWrap}>
                <RollingClock secondsLeft={warLeftSec} label="the war ends" />
              </div>

              <div className={s.railBlock}>
                <div className={s.railLabels}>
                  <span>Defence · 24 h</span>
                  <span>Attack · 24 h</span>
                </div>
                <div className={s.rail}>
                  <span className={s.railFill} style={{ width: elapsedPercent + '%' }}>
                    <i className={s.railMarker} aria-hidden />
                  </span>
                </div>
                <div className={s.railMeta}>
                  <span>Started {timeOf(warStartMs)}</span>
                  <span>Ends {timeOf(warEndMs)}</span>
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-start justify-center gap-2 py-8">
              <Swords size={20} aria-hidden className="text-slate-500" />
              <p className="text-[13px] font-medium text-slate-200">No war on the board</p>
              <p className="max-w-[38ch] text-[11.5px] leading-5 text-slate-500">
                Start or log a war and the 48-hour clock, phase rail and missing attacks appear here.
              </p>
              <Link href={'/dashboard/' + guildId + '/war'} className="text-[11.5px] font-medium text-accent-400">
                Open the war board
              </Link>
            </div>
          )}

          <footer className={s.clockFoot}>
            <span>
              {warStartMs !== null ? 'Times in your local timezone' : 'Waiting for a war'}
            </span>
            <Link href={'/dashboard/' + guildId + '/war'} className="inline-flex items-center gap-1 text-[11.5px] font-medium text-accent-400">
              Open war board <ChevronRight size={13} aria-hidden />
            </Link>
          </footer>
        </article>

        <article className={cx('d2-card', s.nextCard)}>
          <header className={s.cardHead}>
            <p className={s.cardLabel}>Next discount</p>
            <span className={s.cardTag}>Maze</span>
          </header>
          <p className={cx(s.nextTime, 'd2-mono')}>{nextLeftSec !== null ? hms(nextLeftSec) : '--:--'}</p>
          <p className={s.nextCopy}>
            {nextMoment
              ? 'Maze resources at ' + nextMoment.percent + ' off. ' + nextWhen + '.'
              : 'No maze event is scheduled. The discount windows appear once the maze starts.'}
          </p>
          <div className={s.nextBar} aria-hidden>
            <span style={{ width: nextMoment?.active ? '100%' : '34%' }} />
          </div>
          <div className={s.nextMeta}>
            <span>{nextMoment ? 'Times in your timezone' : 'Maze schedule'}</span>
            <Link href={'/dashboard/' + guildId + '/maze'} className="inline-flex items-center gap-1 text-[10.5px] font-medium text-accent-400">
              Open maze <ArrowUpRight size={12} aria-hidden />
            </Link>
          </div>
          <div className={s.assist}>
            <Bell size={15} aria-hidden />
            <span>
              <strong>{nextMoment ? 'Discount alert' : 'No alert armed'}</strong>{' '}
              {nextMoment ? 'the bot pings staff before each window.' : 'start a maze to arm the alerts.'}
            </span>
          </div>
        </article>
      </section>

      <section className="grid grid-cols-2 gap-3.5 lg:grid-cols-4" aria-label="War statistics">
        <article className={cx('d2-card', s.statCard)}>
          <header className={s.statHead}>
            <span>Attacks reported</span>
            <Swords size={14} aria-hidden />
          </header>
          <p className={s.statValue}>
            {progress.percent}<span>%</span>
          </p>
          <div
            className={s.statBar}
            role="progressbar"
            aria-valuenow={progress.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Attacks reported"
          >
            <span style={{ width: progress.percent + '%' }} />
          </div>
          <footer className={s.statFoot}>
            <span>{progress.reported}</span> of {progress.expected} reported
          </footer>
        </article>

        <article className={cx('d2-card', s.statCard)}>
          <header className={s.statHead}>
            <span>Still owe</span>
            <AlertTriangle size={14} aria-hidden />
          </header>
          <p className={cx(s.statValue, progress.owed > 0 && s.statDanger)}>
            {progress.owed}
            <span>attacks</span>
          </p>
          <div className={s.statBar} data-tone={progress.owed > 0 ? 'danger' : 'sage'}>
            <span style={{ width: Math.min(100, progress.owed ? (progress.owed / Math.max(1, progress.expected)) * 100 : 0) + '%' }} />
          </div>
          <footer className={s.statFoot}>
            <span>{progress.playersOwing}</span> players owe
          </footer>
        </article>

        <article className={cx('d2-card', s.statCard)}>
          <header className={s.statHead}>
            <span>Warnings</span>
            <Bell size={14} aria-hidden />
          </header>
          <p className={s.statValue}>
            {totalWarnings}
            {pendingWarnings > 0 ? <span>{pendingWarnings} pending</span> : <span>clear</span>}
          </p>
          <div className={s.statBar} data-tone={pendingWarnings > 0 ? 'danger' : 'sage'}>
            <span style={{ width: totalWarnings ? Math.max(3, (pendingWarnings / totalWarnings) * 100) + '%' : '0%' }} />
          </div>
          <footer className={s.statFoot}>
            <Link href={'/dashboard/' + guildId + '/war'} className="text-accent-400">
              Open warnings
            </Link>
          </footer>
        </article>

        <article className={cx('d2-card', s.statCard)}>
          <header className={s.statHead}>
            <span>Checked in</span>
            <Check size={14} aria-hidden />
          </header>
          <p className={s.statValue}>
            {attendance.summary.done}
            <span>of {attendance.summary.total}</span>
          </p>
          <div className={s.statBar} data-tone="sage">
            <span
              style={{
                width:
                  (attendance.summary.total ? (attendance.summary.done / attendance.summary.total) * 100 : 0) + '%',
              }}
            />
          </div>
          <footer className={s.statFoot}>
            <span>{attendance.summary.excused}</span> excused · <span>{attendance.summary.partial}</span> partial
          </footer>
        </article>
      </section>

      <section className="grid grid-cols-1 gap-3.5 xl:grid-cols-[minmax(0,1fr)_316px]">
        <article className={cx('d2-card', s.boardCard)}>
          <header className={s.boardHead}>
            <div className={s.boardTitle}>
              <h2>Reported by player</h2>
              <p>
                {attendance.summary.total} players · cap {required} attacks · defence closed at 24 h
              </p>
            </div>
            <div className={s.boardTools}>
              <div className={s.tabs} role="tablist" aria-label="Filter the attack board">
                <span
                  className={s.tabIndicator}
                  style={{ '--tab-index': filter === 'owing' ? 0 : filter === 'all' ? 1 : 2 } as CSSProperties}
                  aria-hidden
                />
                {([
                  { id: 'owing', label: 'Owing' },
                  { id: 'all', label: 'All' },
                  { id: 'excused', label: 'Excused' },
                ] as const).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === tab.id}
                    className={s.tab}
                    onClick={() => setFilter(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </header>

          {visibleRows.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <span className={s.emptyMark} aria-hidden>
                <ShieldCheck size={16} />
              </span>
              <p className="mt-2 text-[12px] font-medium text-slate-200">
                {warStartMs === null ? 'No war on the board' : 'Nothing waits for you'}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {warStartMs === null
                  ? 'Start a war and the player attack counts appear here.'
                  : filter === 'excused'
                    ? 'No player is excused for this war.'
                    : 'Every listed player has reported. New misses appear here as the bot counts them.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className={cx(s.table, s.compactTable)}>
                <thead>
                  <tr>
                    <th scope="col">Player</th>
                    <th scope="col">Attacks</th>
                    <th scope="col">Status</th>
                    <th scope="col">
                      <span className={s.srOnly}>Details</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row, index) => {
                    const status = STATUS[row.status]
                    const warning = warningFor(row.alias)
                    const isOpen = open === row.alias
                    return (
                      <RowWithDetail
                        key={row.alias}
                        row={row}
                        index={index}
                        status={status}
                        warning={warning}
                        open={isOpen}
                        onToggle={() => setOpen(isOpen ? null : row.alias)}
                        guildId={guildId}
                      />
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          <footer className={s.boardFoot}>
            <span>{visibleRows.length} players shown</span>
            <span>
              cap {required} · {attendance.summary.excused} excused
            </span>
          </footer>
        </article>

        <aside className={s.railCol} aria-label="Warnings and war settings">
          <article className={cx('d2-card', s.feedCard)}>
            <header className={s.cardHead}>
              <p className={s.cardLabel}>Warnings</p>
              <span className={s.feedPulse}>
                <i aria-hidden /> {pendingWarnings} pending
              </span>
            </header>
            {warnings.length === 0 ? (
              <p className="px-1 py-5 text-[11px] leading-5 text-slate-500">
                Nothing forwarded yet. Missed attacks become warnings when a war ends.
              </p>
            ) : (
              <ol className={s.feed}>
                {warnings.slice(0, 5).map((warning) => (
                  <li key={warning.id}>
                    <span className={cx('d2-mono', s.feedTime)}>{timeOf(warning.created_at)}</span>
                    <span className={s.feedText}>
                      {warning.alias_name ?? 'Unknown player'} · {warning.status ?? 'pending'}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <Link href={'/dashboard/' + guildId + '/war'} className={s.feedMore}>
              Open warnings <ChevronRight size={13} aria-hidden />
            </Link>
          </article>

          <article className={cx('d2-card', s.automationCard)}>
            <header className={s.cardHead}>
              <p className={s.cardLabel}>War settings</p>
              <span className={s.cardTag}>Live</span>
            </header>
            <ul className={s.toggleList} style={{ marginTop: 10 }}>
              <li>
                <span>Attack cap</span>
                <strong>{required} per player</strong>
              </li>
              <li>
                <span>Absent players</span>
                <strong>{exemptAbsent ? 'excused' : 'still owe'}</strong>
              </li>
              <li>
                <span>Warnings forwarded</span>
                <strong>{totalWarnings}</strong>
              </li>
            </ul>
            {isStaff ? (
              <Link href={'/dashboard/' + guildId + '/setup'} className={s.feedMore}>
                Open server setup <ChevronRight size={13} aria-hidden />
              </Link>
            ) : null}
            <footer className={s.automationFoot}>
              <Clock size={13} aria-hidden />
              <span>Times are shown in your local timezone.</span>
            </footer>
          </article>
        </aside>
      </section>
    </div>
  )
}

function RowWithDetail({
  row,
  index,
  status,
  warning,
  open,
  onToggle,
  guildId,
}: {
  row: AttendanceRow
  index: number
  status: { label: string; state: string }
  warning: Warning | null
  open: boolean
  onToggle: () => void
  guildId: string
}) {
  return (
    <>
      <tr
        className={s.row}
        data-open={open}
        style={{ '--row-index': Math.min(index, 8) } as CSSProperties}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onToggle()
          }
        }}
        tabIndex={0}
        aria-expanded={open}
      >
        <td>
          <span className={s.playerCell}>
            <span className={s.playerAvatar} data-state={status.state} aria-hidden>
              {row.alias.slice(0, 1).toUpperCase()}
            </span>
            <span className={s.playerText}>
              <strong>{row.alias}</strong>
              <small>{row.onMissingList ? 'on missing list' : row.discordId ? 'tracked' : 'alias only'}</small>
            </span>
          </span>
        </td>
        <td>
          <span className={s.attackCell}>
            <span className={s.slots} aria-hidden>
              {Array.from({ length: row.required }, (_, slot) => (
                <i key={slot} data-on={slot < row.attacks} />
              ))}
            </span>
            <span className={cx('d2-mono', s.attackCount)}>
              {row.attacks}/{row.required}
            </span>
          </span>
        </td>
        <td>
          <span className={s.status} data-state={status.state}>
            <i aria-hidden /> {status.label}
          </span>
        </td>
        <td>
          <ChevronRight size={14} className={s.chevron} data-open={open} aria-hidden />
        </td>
      </tr>
      {open ? (
        <tr className={s.detailRow}>
          <td colSpan={4}>
            <div className={s.checkpointWrap}>
              <p className={s.detailNote}>
                Reported {row.attacks} of {row.required} attacks.
                {row.onMissingList ? ' Still on the war missing list.' : ' Not on the missing list.'}
                {warning ? ' A pending warning is waiting for staff.' : ''}
              </p>
              <div className={s.detailActions}>
                <Link href={'/dashboard/' + guildId + '/war'} className={s.detailPrimary}>
                  Open war board
                </Link>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  )
}
