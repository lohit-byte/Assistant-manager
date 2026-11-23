'use client'

import { Fragment, useEffect, useRef } from 'react'

/**
 * Split-flap countdown clock.
 *
 * Six fixed 1ch slots (HH · MM · SS). Each slot holds a 0-9 reel rendered twice,
 * and only the reels whose digit changed animate; the second copy lets a 9 -> 0
 * change keep rolling forward instead of spinning backwards, then the reel
 * silently rewinds to the same visible digit.
 *
 * Colours come from the app tokens, so the tiles invert with the theme. Three
 * size steps keep the same clock usable in a hero card, a board header and a
 * compact status row without a second clock component. prefers-reduced-motion
 * turns the roll off and the digits swap instantly.
 */

const PAIRS = [
  { unit: 'h', label: 'hours' },
  { unit: 'm', label: 'minutes' },
  { unit: 's', label: 'seconds' },
] as const

const ROW_EM = 1.15
const ROLL_MS = 440

/** 04:11:33 -> ['0','4','1','1','3','3'] */
function clockDigits(totalSeconds: number): string[] {
  const total = Math.max(0, Math.floor(totalSeconds))
  const h = String(Math.floor(total / 3600)).padStart(2, '0')
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const s = String(total % 60).padStart(2, '0')
  return (h + m + s).split('')
}

function move(reel: HTMLElement, row: number) {
  reel.style.transform = `translateY(-${row * ROW_EM}em)`
}

/** Same visible digit, transition off for two frames. */
function rewind(reel: HTMLElement, row: number) {
  reel.classList.add('odo-reel--snap')
  move(reel, row)
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => reel.classList.remove('odo-reel--snap'))
  })
}

function spokenDuration(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const parts: string[] = []
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`)
  parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`)
  parts.push(`${seconds} ${seconds === 1 ? 'second' : 'seconds'}`)
  return parts.join(' ')
}

export type RollingClockSize = 'sm' | 'md' | 'lg'

export function RollingClock({
  secondsLeft,
  id,
  label,
  size = 'lg',
  compact = false,
}: {
  secondsLeft: number
  /** Only pass this when the page has one clock; duplicated ids are invalid. */
  id?: string
  /** What the countdown leads to, for the aria-label ("until the next alert"). */
  label?: string
  /** `lg` hero/board clock (default), `md` panel card, `sm` inline row. */
  size?: RollingClockSize
  /** Small status-chip variant (nav bar); wins over `size`. */
  compact?: boolean
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const rows = useRef<number[]>([0, 0, 0, 0, 0, 0])
  const timers = useRef<number[]>([])
  const mounted = useRef(false)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const reels = Array.from(root.querySelectorAll<HTMLElement>('.odo-reel'))
    const digits = clockDigits(secondsLeft)

    digits.forEach((digit, index) => {
      const target = Number(digit)
      const current = rows.current[index]
      const delta = (target - (current % 10) + 10) % 10
      const next = current + delta

      if (!mounted.current) {
        rewind(reels[index], next % 10)
        rows.current[index] = next % 10
        return
      }
      if (delta === 0) return

      move(reels[index], next)
      rows.current[index] = next

      if (next >= 10) {
        const timer = window.setTimeout(() => {
          timers.current = timers.current.filter((pending) => pending !== timer)
          rewind(reels[index], next - 10)
          rows.current[index] = next - 10
        }, ROLL_MS)
        timers.current.push(timer)
      }
    })

    mounted.current = true
  }, [secondsLeft])

  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach((timer) => window.clearTimeout(timer))
  }, [])

  return (
    <div
      ref={rootRef}
      className={`odo-clock odo-clock--${size}${compact ? ' odo-clock--compact' : ''}`}
      id={id}
      role="timer"
      aria-live="off"
      aria-label={
        label ? `${spokenDuration(secondsLeft)} until ${label}` : spokenDuration(secondsLeft)
      }
    >
      {PAIRS.map((pair, pairIndex) => (
        <Fragment key={pair.unit}>
          {pairIndex > 0 ? (
            <span className="odo-sep" aria-hidden>
              :
            </span>
          ) : null}
          <div className="odo-pair" data-unit={pair.unit}>
            {[0, 1].map((slotIndex) => (
              <span className="odo-slot" aria-hidden key={slotIndex}>
                <span className="odo-reel">
                  {[0, 1].map((copy) =>
                    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
                      <span key={`${copy}-${digit}`}>{digit}</span>
                    )),
                  )}
                </span>
              </span>
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  )
}
