'use client'

import { useEffect, useState } from 'react'
import styles from './landing-race.module.css'

/**
 * The sample war timer that sits in the landing hero.
 *
 * This is a marketing preview, not a live board: staff can flip the phase, pause the clock and
 * log a sample attack so the hero shows how the board behaves. Every interaction stays local to
 * the component, and the tick uses a plain interval because nothing here is persisted.
 */

type Phase = 'defence' | 'attack'

const PHASES: Record<Phase, { seconds: number; label: string }> = {
  defence: { seconds: 15 * 3600 + 42 * 60 + 8, label: 'Defence ends' },
  attack: { seconds: 8 * 3600 + 11 * 60 + 35, label: 'Attack ends' },
}

const MAX_ATTACKS = 6

type SampleRow = { name: string; attacks: number }

const INITIAL_ROWS: SampleRow[] = [
  { name: 'Rhea', attacks: 6 },
  { name: 'Kai', attacks: 4 },
  { name: 'Tomas', attacks: 2 },
]

const pad = (value: number) => String(Math.max(0, Math.floor(value))).padStart(2, '0')

export function WarTimerPreview() {
  const [phase, setPhase] = useState<Phase>('defence')
  const [remaining, setRemaining] = useState(PHASES.defence.seconds)
  const [running, setRunning] = useState(true)
  const [rows, setRows] = useState<SampleRow[]>(INITIAL_ROWS)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => {
      setRemaining((value) => {
        if (value <= 1) {
          setRunning(false)
          return 0
        }
        return value - 1
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [running])

  const half = 24 * 3600
  const elapsed = phase === 'defence' ? half - remaining : half + (half - remaining)
  const fill = Math.max(0, Math.min(100, (elapsed / (half * 2)) * 100))

  const ends = new Date(Date.now() + remaining * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  const switchPhase = (next: Phase) => {
    setPhase(next)
    setRemaining(PHASES[next].seconds)
    setRunning(true)
  }

  const logAttack = (index: number) => {
    setRows((current) =>
      current.map((row, i) =>
        i === index && row.attacks < MAX_ATTACKS ? { ...row, attacks: row.attacks + 1 } : row,
      ),
    )
  }

  const resetRows = () => setRows(INITIAL_ROWS)

  return (
    <aside className={styles.warTimer} aria-label="Sample team war timer">
      <div className={styles.wtHead}>
        <p className="mono-label">Team war · sample</p>
        <span className={styles.status}>
          <span className="live-dot" aria-hidden />
          Sample
        </span>
      </div>

      <div className={styles.wtPhases} role="group" aria-label="War phase">
        {(['defence', 'attack'] as const).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => switchPhase(option)}
            aria-pressed={phase === option}
            className={`${styles.wtPhase} ${phase === option ? styles.isActive : ''}`}
          >
            {option === 'defence' ? 'Defence' : 'Attack'}
          </button>
        ))}
      </div>

      <div className={styles.wtClock} aria-hidden>
        <div className={styles.wtCell}>
          <span className={styles.wtDigit}>{pad(remaining / 3600)}</span>
          <span className={`mono-label ${styles.wtUnit}`}>hours</span>
        </div>
        <div className={styles.wtCell}>
          <span className={styles.wtDigit}>{pad((remaining % 3600) / 60)}</span>
          <span className={`mono-label ${styles.wtUnit}`}>minutes</span>
        </div>
        <div className={styles.wtCell}>
          <span className={styles.wtDigit}>{pad(remaining % 60)}</span>
          <span className={`mono-label ${styles.wtUnit}`}>seconds</span>
        </div>
      </div>

      <div className={styles.wtRail} aria-hidden>
        <span className={styles.wtFill} style={{ width: `${fill}%` }} />
        <span className={styles.wtMid} />
      </div>
      <div className={styles.wtRailLabels} aria-hidden>
        <span>Defence · 24 h</span>
        <span>Attack · 24 h</span>
      </div>

      <div className={styles.wtMeta}>
        <div>
          <p className="mono-label">{PHASES[phase].label}</p>
          <p className={styles.wtEnd}>{mounted ? `${ends} local` : '—'}</p>
        </div>
        <button type="button" className={styles.wtPause} onClick={() => setRunning((value) => !value)}>
          {running ? 'Pause' : 'Resume'}
        </button>
      </div>

      <div className={styles.wtRows} aria-label="Sample attack log">
        {rows.map((row, index) => (
          <button
            key={row.name}
            type="button"
            className={`${styles.wtRow} ${row.attacks >= MAX_ATTACKS ? styles.isFull : ''}`}
            aria-label={`Log an attack for ${row.name}, ${row.attacks} of ${MAX_ATTACKS}`}
            onClick={() => logAttack(index)}
          >
            <span className={styles.wtName}>{row.name}</span>
            <span className={styles.wtPips} aria-hidden>
              {Array.from({ length: MAX_ATTACKS }, (_, pip) => (
                <span
                  key={pip}
                  className={`${styles.wtPip} ${pip < row.attacks ? styles.isOn : ''}`}
                />
              ))}
            </span>
            <span className={styles.wtCount}>
              {row.attacks}/{MAX_ATTACKS}
            </span>
          </button>
        ))}
      </div>

      <div className={styles.wtNote}>
        <p className="mono-label">Click a row to log an attack · 6 max</p>
        <button type="button" className={styles.wtReset} onClick={resetRows}>
          Reset sample
        </button>
      </div>
    </aside>
  )
}
