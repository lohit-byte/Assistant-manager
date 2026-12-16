'use client'

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { MAZE_WINDOWS } from '@/lib/constants'
import styles from './landing-race.module.css'

/**
 * The "who it is for" section and the server walkthrough it opens.
 *
 * Individuals get a static card. The server card is a door: clicking it reveals the feature rail
 * below and starts the walkthrough (war -> race -> maze). The rail is a native horizontal
 * scroller with snap points, so touch drag and trackpad still work; the arrows, dots and play
 * button drive the same index. Nothing here is data-driven — it is the public marketing tour.
 */

const SLIDE_COUNT = 3
const STEP_MS = 4200
const LAST_SLIDE = SLIDE_COUNT - 1

function prefersReducedMotion() {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function AudienceAndWalkthrough() {
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [finished, setFinished] = useState(false)
  const sectionRef = useRef<HTMLElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)

  const goTo = (next: number, behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth') => {
    const track = trackRef.current
    const target = Math.max(0, Math.min(LAST_SLIDE, next))
    if (track) {
      const slide = track.children[target] as HTMLElement | undefined
      if (slide) track.scrollTo({ left: slide.offsetLeft - track.offsetLeft, behavior })
    }
    setIndex(target)
  }

  const startWalkthrough = () => {
    setOpen(true)
    setPlaying(true)
    setFinished(false)
    goTo(0, 'auto')
  }

  const openDoor = () => {
    startWalkthrough()
  }

  // Reveal once, then walk the rail automatically until the last slide.
  useEffect(() => {
    if (!open) return
    const section = sectionRef.current
    if (section) {
      const id = window.requestAnimationFrame(() => {
        section.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'start',
        })
      })
      return () => window.cancelAnimationFrame(id)
    }
  }, [open])

  useEffect(() => {
    if (!open || !playing) return
    const id = window.setInterval(() => {
      if (index >= LAST_SLIDE) {
        setPlaying(false)
        setFinished(true)
        return
      }
      goTo(index + 1)
    }, STEP_MS)
    return () => window.clearInterval(id)
  }, [open, playing, index])

  // Keep the rail in step when the index changes from a button or the timer.
  useEffect(() => {
    if (!open) return
    const track = trackRef.current
    if (!track) return
    const slide = track.children[index] as HTMLElement | undefined
    if (!slide) return
    track.scrollTo({
      left: slide.offsetLeft - track.offsetLeft,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }, [index, open])

  const playLabel = playing ? 'Pause' : finished ? 'Replay' : 'Play'

  const togglePlay = () => {
    if (playing) {
      setPlaying(false)
      return
    }
    if (finished || index === LAST_SLIDE) {
      setFinished(false)
      goTo(0, prefersReducedMotion() ? 'auto' : 'smooth')
    }
    setPlaying(true)
  }

  const step = (direction: -1 | 1) => {
    setPlaying(false)
    goTo(index + direction)
  }

  const onDoorKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openDoor()
    }
  }

  return (
    <>
      <section
        id="features"
        className="frame scroll-mt-20 border-t border-white/[0.12] py-20 lg:py-28"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mono-label text-slate-400">Two passes</p>
            <h2 className="display mt-3 text-[clamp(2rem,4vw,3.2rem)] text-slate-50">
              Who it is for
            </h2>
          </div>
          <p className="mono-label text-slate-500">One bot · one Discord sign-in</p>
        </div>

        <div className={styles.audienceGrid}>
          <article className={`${styles.audience} surface`} aria-labelledby="landing-individuals">
            <p className="mono-label">Individual pass</p>
            <h3 className={`display text-slate-50 ${styles.audienceTitle}`} id="landing-individuals">
              For individuals
            </h3>
            <p className={styles.audienceLede}>
              One player, one pass. Maze discount windows and the island skips you pick arrive in
              your own timezone, in a DM.
            </p>
            <ul className={styles.checks}>
              <li>Maze discount DM at every window</li>
              <li>Island step ping 2 minutes after the window opens</li>
              <li>Pick your islands once, change them any time</li>
            </ul>
            <div className={styles.dmMini}>
              <p className="mono-label">Sample DM</p>
              <p className={styles.dmTitle}>Maze 50% discount — live now</p>
              <p className={styles.dmText}>The discount is live now. Spend your Maze Coins before it ends.</p>
            </div>
          </article>

          <div
            className={`${styles.audience} ${styles.serverDoor} surface surface-lift ${open ? styles.isDoorActive : ''}`}
            role="button"
            tabIndex={0}
            aria-controls="server-walkthrough"
            aria-expanded={open}
            onClick={openDoor}
            onKeyDown={onDoorKey}
          >
            <p className="mono-label">Team pass</p>
            <h3 className={`display text-slate-50 ${styles.audienceTitle}`}>For server</h3>
            <p className={styles.audienceLede}>
              War, race and the whole maze schedule for your server&apos;s staff and captains — in
              one dashboard, with alerts in your channels.
            </p>
            <ul className={styles.checks}>
              <li>48-hour war board with attack log</li>
              <li>Race nodes with DYP targets and pings</li>
              <li>Seven-day maze schedule and alerts</li>
            </ul>
            <div className={styles.doorFoot}>
              <span className={styles.doorCta}>Show server features</span>
              <p className={styles.doorHint}>
                {open ? 'Walkthrough running · war, race, maze' : 'Click to start the walkthrough'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {open ? (
        <section
          id="server-walkthrough"
          ref={sectionRef}
          className="frame scroll-mt-20 border-t border-white/[0.12] py-20 lg:py-28"
        >
          <div className={styles.walkHead}>
            <div>
              <p className="mono-label text-slate-400">For server staff</p>
              <h2 className="display mt-3 text-[clamp(2rem,4vw,3.2rem)] text-slate-50">
                War, race and maze on one board
              </h2>
            </div>
            <div className={styles.controls}>
              <button
                type="button"
                className={styles.carBtn}
                aria-label="Previous feature"
                onClick={() => step(-1)}
                disabled={index === 0}
              >
                ←
              </button>
              <p className={styles.carCount} aria-live="polite">
                {String(index + 1).padStart(2, '0')} / {String(SLIDE_COUNT).padStart(2, '0')}
              </p>
              <button
                type="button"
                className={styles.carBtn}
                aria-label="Next feature"
                onClick={() => step(1)}
                disabled={index === LAST_SLIDE}
              >
                →
              </button>
              <button
                type="button"
                className={styles.playBtn}
                aria-label={playing ? 'Pause the walkthrough' : finished ? 'Replay the walkthrough' : 'Play the walkthrough'}
                onClick={togglePlay}
              >
                {playLabel}
              </button>
            </div>
          </div>

          <div
            ref={trackRef}
            className={styles.carousel}
            tabIndex={0}
            aria-label="Server features: war, race and maze"
            onPointerDown={() => setPlaying(false)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault()
                step(1)
              }
              if (event.key === 'ArrowLeft') {
                event.preventDefault()
                step(-1)
              }
            }}
          >
            {/* 01 · WAR */}
            <article className={`${styles.slide} surface`} aria-label="War board feature">
              <div className={styles.slideHead}>
                <p className="mono-label">01 · War</p>
                <p className={styles.slideMeta}>Defence and attack · 48 hours</p>
              </div>
              <div className={styles.slideGrid}>
                <div>
                  <h3 className={`display text-slate-50 ${styles.slideTitle}`}>
                    The 48-hour war board
                  </h3>
                  <p className={styles.slideLede}>
                    Defence runs the first day, attack the second. The board keeps missing attacks,
                    excuses and aliases on the same clock, and the bot pings the channel at every
                    switch.
                  </p>
                  <ol className={styles.steps}>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>01</span>
                      <div>
                        <p className={styles.stepTitle}>Start the war in Discord</p>
                        <p className={styles.stepBody}>
                          <code className={styles.inlineCmd}>!war defence ends 24h</code> — the
                          board back-dates the start to match.
                        </p>
                      </div>
                    </li>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>02</span>
                      <div>
                        <p className={styles.stepTitle}>Log attacks as they land</p>
                        <p className={styles.stepBody}>
                          Players report attacks in two taps; staff can correct or undo a count.
                          Everyone sees who is missing without opening a spreadsheet.
                        </p>
                      </div>
                    </li>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>03</span>
                      <div>
                        <p className={styles.stepTitle}>Every switch is announced</p>
                        <p className={styles.stepBody}>
                          The bot pings the war channel when defence ends and the attack phase opens.
                        </p>
                      </div>
                    </li>
                  </ol>
                </div>
                <div className={styles.slideVisual}>
                  <div className={styles.warCard}>
                    <div className={styles.warHead}>
                      <p className="mono-label">Team war · attack</p>
                      <p className={styles.data}>08:11 left</p>
                    </div>
                    <div className={styles.warRail} aria-hidden>
                      <span className={styles.warPast} />
                      <span className={styles.warNow} />
                    </div>
                    <div className={styles.warRailLabels} aria-hidden>
                      <span>Defence · 24 h</span>
                      <span>Attack · 24 h</span>
                    </div>
                    {[
                      { name: 'Rhea', attacks: 6 },
                      { name: 'Kai', attacks: 4 },
                      { name: 'Tomas', attacks: 2 },
                    ].map((row) => (
                      <div key={row.name} className={styles.warRow}>
                        <span className={styles.warName}>{row.name}</span>
                        <span className={styles.warCount}>
                          {row.attacks}/6
                        </span>
                        <span className={styles.attackPips} aria-hidden>
                          {Array.from({ length: 6 }, (_, pip) => (
                            <span
                              key={pip}
                              className={`${styles.attackPip} ${pip < row.attacks ? styles.isDone : ''}`}
                            />
                          ))}
                        </span>
                      </div>
                    ))}
                    <p className={`mono-label mt-4 text-slate-500`}>
                      Every attack report is one tap for the player, and the row updates on the
                      board.
                    </p>
                  </div>
                </div>
              </div>
            </article>

            {/* 02 · RACE */}
            <article className={`${styles.slide} surface`} aria-label="Race tracker feature">
              <div className={styles.slideHead}>
                <p className="mono-label">02 · Race</p>
                <p className={styles.slideMeta}>Included in every team plan</p>
              </div>
              <div className={styles.slideGrid}>
                <div>
                  <h3 className={`display text-slate-50 ${styles.slideTitle}`}>
                    Node target and DYP pings
                  </h3>
                  <p className={styles.slideLede}>
                    Every race node needs a DYP count, an OFA holder and a JE job. Staff start the
                    node once; the bot reads its tasks from the race sheet, counts who checked in,
                    and pings the players who have not answered yet.
                  </p>
                  <ol className={styles.steps}>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>01</span>
                      <div>
                        <p className={styles.stepTitle}>Start the node</p>
                        <p className={styles.stepBody}>
                          <code className={styles.inlineCmd}>!race newnode</code> pulls the next
                          lap/node and its worksheet tasks, so nobody retypes the same three jobs.
                        </p>
                      </div>
                    </li>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>02</span>
                      <div>
                        <p className={styles.stepTitle}>Players check in</p>
                        <p className={styles.stepBody}>
                          <code className={styles.inlineCmd}>!dyp done</code> counts one player
                          once. The channel sees 12/15 and who is still missing.
                        </p>
                      </div>
                    </li>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>03</span>
                      <div>
                        <p className={styles.stepTitle}>Ping until the target</p>
                        <p className={styles.stepBody}>
                          The bot pings awake, not-ignored players on a schedule you set (60
                          minutes by default). Quiet hours and{' '}
                          <code className={styles.inlineCmd}>!ignore 2h</code> keep it human.
                        </p>
                      </div>
                    </li>
                  </ol>
                  <div className={styles.cmdRow}>
                    <span className={styles.cmd}>!race newnode</span>
                    <span className={styles.cmd}>!dyp done</span>
                    <span className={styles.cmd}>!race ping</span>
                    <span className={styles.cmd}>!ignore 2h</span>
                  </div>
                </div>
                <div className={styles.slideVisual}>
                  <div className={styles.nodeCard}>
                    <div className={styles.nodeHead}>
                      <p className="mono-label">Race node</p>
                      <span className={styles.nodeStatus}>
                        <span className="live-dot" aria-hidden />
                        Pinging
                      </span>
                    </div>
                    <p className={styles.nodeCoord}>
                      LAP 2<span className={styles.nodeSep}>/</span>NODE 3
                    </p>
                    <p className={styles.nodeTask}>Clear the wave</p>
                    <div className={styles.progressBlock}>
                      <div className={styles.progressTop}>
                        <p className="mono-label">DYP · team check-in</p>
                        <p className={styles.progressCount}>
                          12<span>/15</span>
                        </p>
                      </div>
                      <div className={styles.pips} aria-hidden>
                        {Array.from({ length: 15 }, (_, pip) => (
                          <span
                            key={pip}
                            className={`${styles.pip} ${
                              pip < 12 ? styles.isDone : pip === 12 ? styles.isNext : ''
                            }`}
                          />
                        ))}
                      </div>
                      <p className={styles.progressNote}>One count per player · 3 still pending</p>
                    </div>
                    <dl className={styles.jobs}>
                      <div className={styles.job}>
                        <dt>OFA</dt>
                        <dd>
                          Break the seal
                          <span className={`${styles.jobState} ${styles.done}`}>done</span>
                        </dd>
                      </div>
                      <div className={styles.job}>
                        <dt>JE</dt>
                        <dd>
                          6 relays
                          <span className={`${styles.jobState} ${styles.wip}`}>4 / 6</span>
                        </dd>
                      </div>
                    </dl>
                    <div className={styles.nodeFoot}>
                      <div>
                        <p className="mono-label">Next ping</p>
                        <p className={styles.data}>00:42</p>
                      </div>
                      <div>
                        <p className="mono-label">Awake now · quiet 08:00–23:00</p>
                        <p className={styles.data}>24 of 27 pingable</p>
                      </div>
                    </div>
                  </div>
                  <div className={styles.slideTable}>
                    <p className="mono-label">Node table · lap 2</p>
                    <div className={styles.nodeTable}>
                      <div className={`${styles.nodeTr} ${styles.isDone}`}>
                        <span className={styles.data}>Node 01</span>
                        <span>cleared</span>
                      </div>
                      <div className={`${styles.nodeTr} ${styles.isDone}`}>
                        <span className={styles.data}>Node 02</span>
                        <span>cleared</span>
                      </div>
                      <div className={`${styles.nodeTr} ${styles.isActive}`}>
                        <span className={styles.data}>Node 03</span>
                        <span>DYP 12/15 · pinging</span>
                      </div>
                      <div className={styles.nodeTr}>
                        <span className={styles.data}>Node 04</span>
                        <span>up next</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </article>

            {/* 03 · MAZE */}
            <article className={`${styles.slide} surface`} aria-label="Maze feature">
              <div className={styles.slideHead}>
                <p className="mono-label">03 · Maze</p>
                <p className={styles.slideMeta}>One schedule · every event</p>
              </div>
              <div className={styles.slideGrid}>
                <div>
                  <h3 className={`display text-slate-50 ${styles.slideTitle}`}>
                    The maze schedule, published once
                  </h3>
                  <p className={styles.slideLede}>
                    A 7-day maze has six default discount windows, and the same offsets apply every
                    event. The platform operator publishes the start date once; the server's maze
                    channel and Player Pass holders get the alerts they asked for.
                  </p>
                  <ol className={styles.steps}>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>01</span>
                      <div>
                        <p className={styles.stepTitle}>Set the maze start</p>
                        <p className={styles.stepBody}>
                          The platform operator publishes the shared start; server staff follow the
                          same event clock.
                        </p>
                      </div>
                    </li>
                    <li className={styles.step}>
                      <span className={styles.stepIdx}>02</span>
                      <div>
                        <p className={styles.stepTitle}>Every window is covered</p>
                        <p className={styles.stepBody}>
                          The server's maze channel gets a ping at each window. Player Pass holders
                          also get a DM in their own timezone.
                        </p>
                      </div>
                    </li>
                  </ol>
                </div>
                <div className={styles.slideVisual}>
                  <div className={styles.warCard}>
                    <div className={styles.warHead}>
                      <p className="mono-label">Maze discount windows</p>
                      <p className={styles.data}>7-day event</p>
                    </div>
                    <div className={styles.mazeTable}>
                      {MAZE_WINDOWS.map((window) => (
                        <div key={window.start} className={styles.mazeTr}>
                          <span className={styles.data}>
                            Hours {window.start}–{window.end}
                          </span>
                          <span className={styles.data}>{window.percent}</span>
                        </div>
                      ))}
                    </div>
                    <p className="mono-label mt-3 text-slate-500">
                      A 7-day maze uses these six default windows. Short 3-day mazes use the windows
                      inside the event. The platform operator can override the ladder.
                    </p>
                  </div>
                </div>
              </div>
            </article>
          </div>

          <div className={styles.dots} role="tablist" aria-label="Server features">
            {Array.from({ length: SLIDE_COUNT }, (_, dot) => (
              <button
                key={dot}
                type="button"
                role="tab"
                aria-label={['War', 'Race', 'Maze'][dot]}
                aria-selected={dot === index}
                className={`${styles.dot} ${dot === index ? styles.isActive : ''}`}
                onClick={() => {
                  setPlaying(false)
                  goTo(dot)
                }}
              />
            ))}
          </div>
        </section>
      ) : null}
    </>
  )
}
