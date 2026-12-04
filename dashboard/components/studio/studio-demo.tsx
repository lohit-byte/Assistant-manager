'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  Copy,
  Flag,
  LayoutDashboard,
  Map,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Swords,
  Users,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react'
import { RollingClock } from '@/components/rolling-clock'
import { useTheme } from '@/lib/theme'
import {
  ACTIVITY,
  ATTENDANCE,
  COMMANDS,
  GUILD,
  PLAYERS,
  TICKER,
  WEEK,
  statusLabel,
  type Player,
} from './sample'
import s from './studio-demo.module.css'

function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

/* --------------------------------------------------------------- hooks */

function useReducedMotion() {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(query.matches)
    sync()
    query.addEventListener?.('change', sync)
    return () => query.removeEventListener?.('change', sync)
  }, [])
  return reduced
}

function useCountUp(target: number, reduced: boolean, duration = 900) {
  const [value, setValue] = useState(reduced ? target : 0)
  useEffect(() => {
    if (reduced) {
      setValue(target)
      return
    }
    let frame = 0
    const started = performance.now()
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      setValue(Math.round(target * eased))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target, reduced, duration])
  return value
}

function useClock(initialSeconds: number) {
  const [secondsLeft, setSecondsLeft] = useState(initialSeconds)
  const [running, setRunning] = useState(true)
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      setSecondsLeft((value) => (value <= 0 ? 0 : value - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [running])
  return { secondsLeft, running, setRunning }
}

const BOARD_TABS = ['All', 'Missing', 'Excused'] as const
type BoardTab = (typeof BOARD_TABS)[number]

function matchesTab(player: Player, tab: BoardTab) {
  if (tab === 'Missing') return player.status === 'missing'
  if (tab === 'Excused') return player.status === 'excused'
  return true
}

/* ---------------------------------------------------------------- page */

export function StudioDemo() {
  const reduced = useReducedMotion()
  const { resolved, setTheme } = useTheme()
  const { secondsLeft, running, setRunning } = useClock(15 * 3600 + 42 * 60 + 7)

  const [boardTab, setBoardTab] = useState<BoardTab>('All')
  const [query, setQuery] = useState('')
  const [density, setDensity] = useState<'roomy' | 'compact'>('roomy')
  const [expanded, setExpanded] = useState<string | null>('Kai')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [soundOn, setSoundOn] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [sync, setSync] = useState({ running: false, done: 48, total: 48, lastAt: '2 min ago' })

  const audio = useRef<AudioContext | null>(null)

  const blip = useCallback(
    (frequency = 540, force = false) => {
      if (!soundOn && !force) return
      try {
        const context = audio.current ?? new AudioContext()
        audio.current = context
        const oscillator = context.createOscillator()
        const gain = context.createGain()
        oscillator.type = 'sine'
        oscillator.frequency.value = frequency
        gain.gain.setValueAtTime(0.0001, context.currentTime)
        gain.gain.exponentialRampToValueAtTime(0.05, context.currentTime + 0.012)
        gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.1)
        oscillator.connect(gain).connect(context.destination)
        oscillator.start()
        oscillator.stop(context.currentTime + 0.12)
      } catch {
        // Audio is a garnish; a blocked context must never break the console.
      }
    },
    [soundOn],
  )

  const tell = useCallback(
    (message: string) => {
      setToast(message)
      blip(620)
    },
    [blip],
  )

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!sync.running) return
    blip(440)
    const timer = window.setInterval(() => {
      setSync((current) => {
        if (current.done >= current.total) {
          return { running: false, done: current.total, total: current.total, lastAt: 'just now' }
        }
        return { ...current, done: current.done + 3 }
      })
    }, 220)
    return () => window.clearInterval(timer)
  }, [sync.running, sync.total, blip])

  const startSync = useCallback(() => {
    setSync({ running: true, done: 0, total: 48, lastAt: '—' })
  }, [])

  const openPalette = useCallback(() => {
    setPaletteOpen(true)
    blip(500)
  }, [blip])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
      }
      if (event.key === 'Escape') setPaletteOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const runCommand = useCallback(
    (id: string) => {
      setPaletteOpen(false)
      switch (id) {
        case 'sync':
          startSync()
          tell('Roster sync started · 48 members queued')
          break
        case 'sound':
          setSoundOn((on) => !on)
          tell(soundOn ? 'Interface sound off' : 'Interface sound on')
          break
        case 'theme':
          setTheme(resolved === 'dark' ? 'light' : 'dark')
          tell(resolved === 'dark' ? 'Light theme' : 'Night theme')
          break
        case 'report':
          if (navigator.clipboard) {
            navigator.clipboard.writeText('Ashfall Alliance · defence · 63/144 attacks · 5 missing').then(
              () => tell('War report copied'),
              () => tell('Clipboard blocked in the preview'),
            )
          } else tell('Clipboard is unavailable here')
          break
        case 'roster':
          tell('Roster view is not part of this preview')
          break
        default:
          tell('War board is the preview surface')
      }
    },
    [resolved, setTheme, soundOn, startSync, tell],
  )

  const players = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return PLAYERS.filter(
      (player) =>
        matchesTab(player, boardTab) &&
        (!needle || player.name.toLowerCase().includes(needle) || player.tag.includes(needle)),
    )
  }, [boardTab, query])

  const attacks = useCountUp(GUILD.attacksUsed, reduced)
  const missing = useCountUp(GUILD.missing, reduced)
  const checkedIn = useCountUp(GUILD.checkedIn, reduced)

  return (
    <div className={cx('dash2', s.root)}>
      <div className={s.gridBg} aria-hidden />

      <aside className={s.sidebar}>
        <div className={s.brand}>
          <span className={s.brandMark} aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span className={s.brandText}>
            <strong>Legends Assistant</strong>
            <small>War room · preview</small>
          </span>
        </div>

        <nav className={s.nav} aria-label="Studio preview navigation">
          <p className={s.navLabel}>Workspace</p>
          {[
            { label: 'War room', icon: LayoutDashboard, active: true, count: null },
            { label: 'Roster', icon: Users, active: false, count: '24' },
            { label: 'War history', icon: Swords, active: false, count: null },
            { label: 'Maze schedule', icon: Map, active: false, count: '2' },
            { label: 'Islands', icon: Flag, active: false, count: null },
          ].map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.label}
                type="button"
                className={s.navItem}
                aria-current={item.active ? 'page' : undefined}
                onClick={() => {
                  blip(480)
                  if (!item.active) tell('Only the war room is wired in this preview')
                }}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden />
                <span>{item.label}</span>
                {item.count ? <em className={s.navCount}>{item.count}</em> : null}
              </button>
            )
          })}
          <p className={s.navLabel}>Account</p>
          {[
            { label: 'Settings', icon: Settings },
            { label: 'Help and guides', icon: Search },
          ].map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.label}
                type="button"
                className={s.navItem}
                onClick={() => tell('Not part of the preview')}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden />
                <span>{item.label}</span>
              </button>
            )
          })}
        </nav>

        <div className={s.sideFoot}>
          <div className={s.syncState} aria-live="polite">
            <span className={s.syncTop}>
              {sync.running ? (
                <>
                  <RefreshCw size={13} className={s.spin} aria-hidden /> Syncing roster {sync.done}/{sync.total}
                </>
              ) : (
                <>
                  <ShieldCheck size={13} aria-hidden /> Roster synced
                </>
              )}
            </span>
            <span className={s.syncMeta}>last update {sync.lastAt}</span>
          </div>

          <div className={s.botCard}>
            <div className={s.botHead}>
              <span className={s.botDot} aria-hidden />
              <span>Bot online</span>
              <span className={cx('d2-mono', s.botLatency)}>{GUILD.latencyMs} ms</span>
            </div>
            <svg className={s.botSpark} viewBox="0 0 120 26" aria-hidden>
              <polyline
                points="0,20 10,17 20,19 30,12 40,15 50,9 60,13 70,7 80,10 90,5 100,8 110,4 120,6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
              />
            </svg>
          </div>
        </div>
      </aside>

      <div className={s.main}>
        <header className={s.topbar}>
          <div className={s.crumbs}>
            <span className={s.crumbMuted}>Ashfall Alliance</span>
            <ChevronRight size={12} aria-hidden />
            <strong>War room</strong>
            <span className={s.previewChip}>Preview · sample data</span>
          </div>

          <div className={s.topActions}>
            <span className={s.livePill}>
              <i aria-hidden /> Live sample
            </span>
            <button type="button" className={s.searchButton} onClick={openPalette}>
              <Search size={14} aria-hidden />
              <span>Jump to…</span>
              <kbd className={s.key}>⌘K</kbd>
            </button>
            <button
              type="button"
              className={s.iconButton}
              aria-label={soundOn ? 'Turn interface sound off' : 'Turn interface sound on'}
              aria-pressed={soundOn}
              onClick={() => {
                setSoundOn((on) => !on)
                blip(620, true)
              }}
            >
              {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
            <button
              type="button"
              className={s.iconButton}
              aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to night theme'}
              onClick={() => {
                setTheme(resolved === 'dark' ? 'light' : 'dark')
                blip(560)
              }}
            >
              {resolved === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <span className={s.avatar} aria-label="Signed in as Rhea">
              R
            </span>
          </div>
        </header>

        <div className={s.ticker} aria-hidden>
          <div className={s.tickerTrack}>
            {[0, 1].map((copy) => (
              <div className={s.tickerGroup} key={copy}>
                {TICKER.map((item) => (
                  <span key={copy + '-' + item} className={s.tickerItem}>
                    <i aria-hidden />
                    {item}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>

        <main className={s.content}>
          <div className={cx(s.headRow, s.rise)}>
            <div className={s.headCopy}>
              <p className={s.kicker}>
                <span className={s.kickerRule} aria-hidden /> War room · 48 hour cycle
              </p>
              <h1 className="d2-display">{GUILD.name}</h1>
              <p className={s.sub}>
                Defence phase · {GUILD.members} members · war ends {GUILD.endsAt} local
              </p>
            </div>
            <div className={s.headActions}>
              <div className={s.segmented} role="group" aria-label="Row density">
                <span
                  className={s.segmentIndicator}
                  style={{ '--segment-index': density === 'roomy' ? 0 : 1 } as CSSProperties}
                  aria-hidden
                />
                {(['roomy', 'compact'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={density === option}
                    className={s.segmentButton}
                    onClick={() => {
                      setDensity(option)
                      blip(420)
                    }}
                  >
                    {option === 'roomy' ? 'Roomy' : 'Compact'}
                  </button>
                ))}
              </div>
              <button type="button" className={s.ghostButton} onClick={() => runCommand('report')}>
                <Copy size={14} aria-hidden /> Copy report
              </button>
              <button
                type="button"
                className={s.primaryButton}
                onClick={() => tell('War board is already open in the preview')}
              >
                Open war board <ArrowUpRight size={14} aria-hidden />
              </button>
            </div>
          </div>

          <section className={cx(s.heroGrid, s.rise)} style={{ animationDelay: '60ms' }}>
            <article className={cx('d2-card', s.clockCard)}>
              <header className={s.clockHead}>
                <div>
                  <p className={s.cardLabel}>War clock</p>
                  <p className={s.clockPhase}>{running ? 'Defence in progress' : 'Clock paused'}</p>
                </div>
                <div className={s.clockActions}>
                  <span className={s.heroPill}>
                    <i aria-hidden /> {running ? 'Counting' : 'Paused'}
                  </span>
                  <button
                    type="button"
                    className={s.clockToggle}
                    onClick={() => {
                      setRunning(!running)
                      blip(running ? 360 : 660)
                    }}
                    aria-label={running ? 'Pause the sample clock' : 'Resume the sample clock'}
                  >
                    {running ? <Pause size={14} /> : <Play size={14} />}
                  </button>
                </div>
              </header>

              <div className={s.clockWrap}>
                <RollingClock secondsLeft={secondsLeft} label="the war phase ends" />
              </div>

              <div className={s.railBlock}>
                <div className={s.railLabels}>
                  <span>Defence · 24 h</span>
                  <span>Attack · 24 h</span>
                </div>
                <div className={s.rail}>
                  <span className={s.railFill} style={{ width: '34%' }}>
                    <i className={s.railMarker} aria-hidden />
                  </span>
                </div>
                <div className={s.railMeta}>
                  <span>Started 21:42</span>
                  <span>Ends {GUILD.endsAt}</span>
                </div>
              </div>

              <footer className={s.clockFoot}>
                <span>Attack phase opens in 4 h 18 m</span>
                <button type="button" onClick={() => tell('Attack logging is not wired in the preview')}>
                  Log an attack <ChevronRight size={13} aria-hidden />
                </button>
              </footer>
            </article>

            <article className={cx('d2-card', s.nextCard)}>
              <header className={s.cardHead}>
                <p className={s.cardLabel}>Next up</p>
                <span className={s.cardTag}>Maze</span>
              </header>
              <p className={cx(s.nextTime, 'd2-mono')}>00:15:32</p>
              <p className={s.nextCopy}>
                Discount window opens at 23:00 local. 40% off resources for two hours.
              </p>
              <div className={s.nextBar} aria-hidden>
                <span />
              </div>
              <div className={s.nextMeta}>
                <span>Alert armed · DM queue</span>
                <button type="button" onClick={() => tell('Maze planner is not part of the preview')}>
                  Open planner <ArrowUpRight size={12} aria-hidden />
                </button>
              </div>
              <div className={s.assist}>
                <Bot size={15} aria-hidden />
                <span>
                  <strong>Bot will DM 18 players</strong> two minutes before the window.
                </span>
              </div>
            </article>
          </section>

          <section className={cx(s.kpiGrid, s.rise)} style={{ animationDelay: '120ms' }} aria-label="War statistics">
            <article className={cx('d2-card', s.statCard)}>
              <header className={s.statHead}>
                <span>Attacks used</span>
                <Swords size={14} aria-hidden />
              </header>
              <p className={s.statValue}>
                {attacks}
                <span>/{GUILD.attackCap}</span>
              </p>
              <div
                className={s.statBar}
                role="progressbar"
                aria-valuenow={GUILD.attacksUsed}
                aria-valuemin={0}
                aria-valuemax={GUILD.attackCap}
                aria-label="Attacks used"
              >
                <span style={{ width: (GUILD.attacksUsed / GUILD.attackCap) * 100 + '%' }} />
              </div>
              <footer className={s.statFoot}>
                <span className={s.trendUp}>+11</span> in the last hour
              </footer>
            </article>

            <article className={cx('d2-card', s.statCard)}>
              <header className={s.statHead}>
                <span>Missing attacks</span>
                <AlertTriangle size={14} aria-hidden />
              </header>
              <p className={cx(s.statValue, s.statDanger)}>
                {missing}
                <span>open</span>
              </p>
              <div className={s.statBar} data-tone="danger">
                <span style={{ width: '62%' }} />
              </div>
              <footer className={s.statFoot}>
                <span>Tomas, Bram</span> need a ping
              </footer>
            </article>

            <article className={cx('d2-card', s.statCard)}>
              <header className={s.statHead}>
                <span>Checked in</span>
                <Check size={14} aria-hidden />
              </header>
              <p className={s.statValue}>
                {checkedIn}
                <span>/{GUILD.members}</span>
              </p>
              <div className={s.statBar} data-tone="sage">
                <span style={{ width: (GUILD.checkedIn / GUILD.members) * 100 + '%' }} />
              </div>
              <footer className={s.statFoot}>
                <span>{Math.round((GUILD.checkedIn / GUILD.members) * 100)}%</span> roster attendance
              </footer>
            </article>
          </section>

          <section className={cx(s.boardGrid, s.rise)} style={{ animationDelay: '180ms' }}>
            <article className={cx('d2-card', s.boardCard)}>
              <header className={s.boardHead}>
                <div className={s.boardTitle}>
                  <h2>Attack board</h2>
                  <p>5 players still have attacks open · sample roster</p>
                </div>
                <div className={s.boardTools}>
                  <div className={s.tabs} role="tablist" aria-label="Filter the attack board">
                    <span
                      className={s.tabIndicator}
                      style={{ '--tab-index': BOARD_TABS.indexOf(boardTab) } as CSSProperties}
                      aria-hidden
                    />
                    {BOARD_TABS.map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        role="tab"
                        aria-selected={boardTab === tab}
                        className={s.tab}
                        onClick={() => {
                          setBoardTab(tab)
                          blip(460)
                        }}
                      >
                        {tab}
                      </button>
                    ))}
                  </div>
                  <label className={s.filter}>
                    <Search size={13} aria-hidden />
                    <input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Filter player"
                      aria-label="Filter players by name"
                    />
                  </label>
                </div>
              </header>

              <table className={s.table} data-density={density}>
                <thead>
                  <tr>
                    <th scope="col">Player</th>
                    <th scope="col">Attacks</th>
                    <th scope="col">Status</th>
                    <th scope="col">Last action</th>
                    <th scope="col">
                      <span className={s.srOnly}>Details</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {players.map((player, index) => {
                    const open = expanded === player.name
                    return (
                      <FragmentRow
                        key={player.name}
                        player={player}
                        index={index}
                        open={open}
                        onToggle={() => {
                          setExpanded(open ? null : player.name)
                          blip(open ? 380 : 500)
                        }}
                        onAction={(message) => tell(message)}
                      />
                    )
                  })}
                  {players.length === 0 ? (
                    <tr>
                      <td colSpan={5} className={s.emptyRow}>
                        <span className={s.emptyMark} aria-hidden>
                          <Check size={16} />
                        </span>
                        <strong>Nothing waits for you</strong>
                        <span>No player matches this filter. The board keeps its accounting either way.</span>
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>

              <footer className={s.boardFoot}>
                <span className={s.keys}>
                  <kbd>J</kbd>
                  <kbd>K</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close
                </span>
                <span>
                  {players.length} of {PLAYERS.length} players · 19 attacks left
                </span>
              </footer>
            </article>

            <aside className={s.railCol} aria-label="Automation and signals">
              <article className={cx('d2-card', s.automationCard)}>
                <header className={s.cardHead}>
                  <p className={s.cardLabel}>Bot autonomy</p>
                  <span className={s.cardTag}>Balanced</span>
                </header>
                <div className={s.dialRow}>
                  <div
                    className={s.dial}
                    style={{ '--dial': 78 } as CSSProperties}
                    role="img"
                    aria-label="Autonomy at 78 percent"
                  >
                    <svg viewBox="0 0 120 120" aria-hidden>
                      <circle cx="60" cy="60" r="46" className={s.dialTrack} />
                      <circle cx="60" cy="60" r="46" className={s.dialValue} pathLength={100} />
                    </svg>
                    <span className={s.dialValueText}>
                      78<small>%</small>
                    </span>
                  </div>
                  <ul className={s.toggleList}>
                    {[
                      { label: 'Ping missing attacks', on: true },
                      { label: 'Post evening digest', on: true },
                      { label: 'Interface sound', on: soundOn },
                    ].map((toggle) => {
                      const isSound = toggle.label === 'Interface sound'
                      const on = isSound ? soundOn : toggle.on
                      return (
                        <li key={toggle.label}>
                          <span>{toggle.label}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={on}
                            aria-label={toggle.label}
                            className={s.switch}
                            data-on={on}
                            onClick={() => {
                              if (isSound) {
                                setSoundOn((value) => !value)
                                blip(620, true)
                              } else {
                                blip(430)
                                tell('Automation rules are illustrative in the preview')
                              }
                            }}
                          >
                            <span aria-hidden />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
                <footer className={s.automationFoot}>
                  <Zap size={13} aria-hidden />
                  <span>3 of 6 automations keep staff out of the loop.</span>
                </footer>
              </article>

              <article className={cx('d2-card', s.feedCard)}>
                <header className={s.cardHead}>
                  <p className={s.cardLabel}>Live feed</p>
                  <span className={s.feedPulse} aria-hidden>
                    <i /> 21:32
                  </span>
                </header>
                <ol className={s.feed}>
                  {ACTIVITY.slice(0, 4).map((item) => (
                    <li key={item.at + item.text} data-tone={item.tone}>
                      <span className={cx('d2-mono', s.feedTime)}>{item.at}</span>
                      <span className={s.feedText}>{item.text}</span>
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  className={s.feedMore}
                  onClick={() => tell('Activity archive is not part of the preview')}
                >
                  Open activity <ChevronRight size={13} aria-hidden />
                </button>
              </article>
            </aside>
          </section>

          <section className={cx(s.bottomGrid, s.rise)} style={{ animationDelay: '240ms' }}>
            <article className={cx('d2-card', s.scheduleCard)}>
              <header className={s.cardHead}>
                <p className={s.cardLabel}>Week at a glance</p>
                <span className={s.cardTag}>This week</span>
              </header>
              <div className={s.week}>
                {WEEK.map((day) => (
                  <div key={day.day} className={s.day} data-war={day.war} data-maze={day.maze}>
                    <span className={s.dayName}>{day.day}</span>
                    <span className={s.dayMark} aria-hidden>
                      {day.war ? <Swords size={12} /> : day.maze ? <Map size={12} /> : <span className={s.dayRest} />}
                    </span>
                    <span className={s.dayNote}>{day.note}</span>
                  </div>
                ))}
              </div>
              <footer className={s.scheduleFoot}>
                <span>
                  <i data-kind="war" aria-hidden /> war <i data-kind="maze" aria-hidden /> maze
                </span>
                <span>Times in Asia/Calcutta</span>
              </footer>
            </article>

            <article className={cx('d2-card', s.attendanceCard)}>
              <header className={s.cardHead}>
                <p className={s.cardLabel}>Roster check-in</p>
                <span className={s.cardTag}>Last 7 days</span>
              </header>
              <div className={s.legend}>
                <span><i data-mark="present" aria-hidden /> present</span>
                <span><i data-mark="late" aria-hidden /> late</span>
                <span><i data-mark="missed" aria-hidden /> missed</span>
                <span><i data-mark="excused" aria-hidden /> excused</span>
              </div>
              <div className={s.attendanceGrid}>
                {ATTENDANCE.slice(0, 8).map((row) => (
                  <div key={row.name} className={s.attendanceRow}>
                    <span className={s.attendanceName}>{row.name}</span>
                    <span className={s.marks}>
                      {row.marks.map((mark, index) => (
                        <i
                          key={row.name + '-' + index}
                          data-mark={mark}
                          title={mark}
                          aria-label={mark}
                        />
                      ))}
                    </span>
                  </div>
                ))}
              </div>
              <footer className={s.attendanceFoot}>8 of 24 players shown · full roster in the live console</footer>
            </article>
          </section>

          <footer className={s.pageFoot}>
            <span>Preview build · sample data only · no guild, no Supabase, no writes.</span>
            <button type="button" onClick={openPalette}>
              <kbd>⌘K</kbd> command palette
            </button>
          </footer>
        </main>
      </div>

      {paletteOpen ? <CommandPalette onClose={() => setPaletteOpen(false)} onRun={runCommand} /> : null}

      {toast ? (
        <div className={s.toast} role="status">
          <Check size={14} aria-hidden /> {toast}
        </div>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------- pieces */

function FragmentRow({
  player,
  index,
  open,
  onToggle,
  onAction,
}: {
  player: Player
  index: number
  open: boolean
  onToggle: () => void
  onAction: (message: string) => void
}) {
  const status = statusLabel(player.status)
  return (
    <>
      <tr
        className={s.row}
        data-open={open}
        style={{ '--row-index': Math.min(index, 8) } as CSSProperties}
        onClick={onToggle}
        onKeyDown={(event: ReactKeyboardEvent<HTMLTableRowElement>) => {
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
            <span className={s.playerAvatar} data-state={player.status} aria-hidden>
              {player.name.slice(0, 1)}
            </span>
            <span className={s.playerText}>
              <strong>{player.name}</strong>
              <small>{player.tag}</small>
            </span>
          </span>
        </td>
        <td>
          <span className={s.attackCell}>
            <span className={s.slots} aria-hidden>
              {[0, 1, 2, 3, 4, 5].map((slot) => (
                <i key={slot} data-on={slot < player.attacks} />
              ))}
            </span>
            <span className={cx('d2-mono', s.attackCount)}>
              {player.attacks}/6
            </span>
          </span>
        </td>
        <td>
          <span className={s.status} data-state={player.status}>
            <i aria-hidden /> {status}
          </span>
        </td>
        <td>
          <span className={cx('d2-mono', s.lastAction)}>{player.last}</span>
        </td>
        <td>
          <ChevronRight size={14} className={s.chevron} data-open={open} aria-hidden />
        </td>
      </tr>
      {open ? (
        <tr className={s.detailRow}>
          <td colSpan={5}>
            <div className={s.checkpointWrap}>
              <p className={s.detailNote}>{player.note}</p>
              <ol className={s.checkpoints}>
                {player.checkpoints.map((checkpoint) => (
                  <li
                    key={checkpoint.label}
                    data-state={checkpoint.state}
                    aria-current={checkpoint.state === 'current' ? 'step' : undefined}
                  >
                    <span className={s.checkpointDot} aria-hidden />
                    <span className={s.checkpointLabel}>{checkpoint.label}</span>
                    <span className={cx('d2-mono', s.checkpointTime)}>{checkpoint.at}</span>
                  </li>
                ))}
              </ol>
              <div className={s.detailActions}>
                <button type="button" onClick={() => onAction('Would excuse ' + player.name + ' after confirmation')}>
                  Excuse
                </button>
                <button type="button" onClick={() => onAction('Would ping ' + player.name + ' in Discord')}>
                  Ping in Discord
                </button>
                <button
                  type="button"
                  className={s.detailPrimary}
                  onClick={() => onAction('Would verify ' + player.name + '’s attacks')}
                >
                  Verify attacks
                </button>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  )
}

function CommandPalette({ onClose, onRun }: { onClose: () => void; onRun: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return COMMANDS
    return COMMANDS.filter((command) => command.label.toLowerCase().includes(needle))
  }, [query])

  return (
    <div className={s.paletteBackdrop} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={s.palette} role="dialog" aria-modal="true" aria-label="Command palette">
        <div className={s.paletteInput}>
          <Search size={15} aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActive((index) => Math.min(index + 1, results.length - 1))
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActive((index) => Math.max(index - 1, 0))
              }
              if (event.key === 'Enter' && results[active]) {
                event.preventDefault()
                onRun(results[active].id)
              }
              if (event.key === 'Escape') onClose()
            }}
            placeholder="Type a command…"
            aria-label="Search commands"
          />
          <kbd className={s.key}>Esc</kbd>
        </div>
        <ul className={s.paletteList} role="listbox" aria-label="Commands">
          {results.map((command, index) => (
            <li key={command.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === active}
                data-active={index === active}
                onMouseEnter={() => setActive(index)}
                onClick={() => onRun(command.id)}
              >
                <span>{command.label}</span>
                <span className={s.commandHint}>{command.hint}</span>
              </button>
            </li>
          ))}
          {results.length === 0 ? <li className={s.paletteEmpty}>No command matches that.</li> : null}
        </ul>
        <footer className={s.paletteFoot}>
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>Enter</kbd> run</span>
          <span className={s.paletteBrand}>Legends Assistant · preview</span>
        </footer>
      </div>
    </div>
  )
}
