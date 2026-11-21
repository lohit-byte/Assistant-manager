'use client'

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  ArrowUpRight,
  LogIn,
  Menu,
  Moon,
  Sun,
  X,
} from 'lucide-react'
import { beginDiscordSignIn, type SignInMode } from '@/lib/auth-actions'
import { useTheme } from '@/lib/theme'
import { BOT_INVITE_URL, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { PLAYER_PLANS, playerPlanPerMonth } from '@/lib/player-pricing'
import { formatPrice } from '@/lib/pricing'
import { sampleBoard } from '@/lib/marketing'
import {
  Alert,
  Button,
  EffortBadge,
  MilestoneTimeline,
  PriceAnchor,
  Reassurance,
  buttonClass,
} from '@/components/ui'
import { Wordmark } from '@/components/brand'
import { WarBoard } from '@/components/war-board'
import MazeTimeline from '@/components/player/maze-timeline'
import {
  Sheet,
  SheetHead,
  sheetButtonClass,
} from '@/components/player/player-sheet'

const NAV = [
  { label: 'Players', href: '#players' },
  { label: 'Server staff', href: '#server' },
  { label: 'How it works', href: '#how' },
  { label: 'Questions', href: '#questions' },
]

/* One exact figure per market, computed from the billing catalogue in
   lib/player-pricing.ts. No ranges, no "from": the yearly price with the
   monthly-equivalent baseline struck out beside it. */
const YEARLY_USD = PLAYER_PLANS.player_yearly.prices.USD
const YEARLY_INR = PLAYER_PLANS.player_yearly.prices.INR
const MONTHLY_USD = PLAYER_PLANS.player_monthly.prices.USD
const MONTHLY_INR = PLAYER_PLANS.player_monthly.prices.INR
const YEARLY_USD_ANCHOR = formatPrice(MONTHLY_USD * 12, 'USD')
const YEARLY_INR_ANCHOR = formatPrice(MONTHLY_INR * 12, 'INR')
const USD_PER_MONTH = `${formatPrice(playerPlanPerMonth('player_yearly', 'USD'), 'USD')}/month equivalent`
const INR_PER_MONTH = `${formatPrice(playerPlanPerMonth('player_yearly', 'INR'), 'INR')}/month equivalent`
const PRICE_LINE = `${formatPrice(YEARLY_USD, 'USD')}/yr or ${formatPrice(YEARLY_INR, 'INR')}/yr`

/** The two front doors. One title, one plain sentence each, and the action that opens it. */
const DOORS = {
  player: {
    label: 'For players',
    product: 'Player pass',
    title: 'Maze discounts and island skips, as DMs',
    body: 'One pass for one player. The bot DMs you when a maze discount opens and at every island skip you pick.',
    effort: '2 steps: sign in, alerts on',
    trial: `${TRIAL_DAYS} days free, full access`,
    card: 'No card for the trial',
    cta: 'Start my free trial',
    login: 'Returning? Sign in',
  },
  server: {
    label: 'For server staff',
    product: 'War board',
    title: 'The alliance war board, live',
    body: 'A 48-hour defence and attack clock, missing-attack lists and aliases, with the bot pinging the channel at every switch.',
    effort: '3 steps: sign in, pick server, board',
    trial: `${TRIAL_DAYS} days free for the server`,
    card: 'No card for the trial',
    cta: 'Start my server trial',
    login: 'Returning? Sign in',
    note: 'Needs Manage Server or Administrator in a Discord server.',
  },
} as const

function DiscordIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 127.14 96.36" aria-hidden>
      <path d="M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z" />
    </svg>
  )
}

/**
 * The trial as a schedule, not a feature list. These are the real mechanics from
 * lib/player-trial.ts: the trial is 7 days from first sign-in, nothing is charged
 * automatically, and the pass pauses rather than rolling into a purchase.
 */
const TRIAL_ROWS: {
  when: string
  title: string
  detail?: string
  state: 'done' | 'now' | 'next'
}[] = [
  {
    when: 'Day 0',
    title: 'Trial starts',
    detail: 'One Discord sign-in. Every alert and the full board are unlocked, no card.',
    state: 'now',
  },
  {
    when: 'Days 1–6',
    title: 'Everything runs',
    detail: 'Maze discount DMs, island skip pings, war board and history.',
    state: 'next',
  },
  {
    when: 'Day 7',
    title: 'Trial ends',
    detail: 'Alerts pause. Nothing is charged automatically.',
    state: 'next',
  },
  {
    when: 'After day 7',
    title: 'Pay to keep it',
    detail: 'The exact price is shown in billing first. History and settings stay either way.',
    state: 'next',
  },
]


export default function Landing() {
  const [pending, setPending] = useState<SignInMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const { resolved, setTheme } = useTheme()
  const menuRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('error')) {
      setError('Discord sign-in did not complete. Please try again.')
    }
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const previous = document.activeElement as HTMLElement | null
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const nodes = menuRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      )
      if (!nodes || nodes.length === 0) return
      const focusable = Array.from(nodes)
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      previous?.focus?.()
    }
  }, [menuOpen])

  const signIn = async (mode: SignInMode) => {
    setPending(mode)
    setError(null)
    try {
      await beginDiscordSignIn(mode)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not reach Discord. Please try again.',
      )
      setPending(null)
    }
  }

  const busy = (mode: SignInMode) => pending === mode

  return (
    <div className="relative min-h-screen overflow-x-clip bg-ink-950">
      <header className="frame relative z-30 flex items-center justify-between gap-4 py-5">
        <Wordmark subtitle="War board and player pass" />
        <nav className="hidden items-center gap-7 lg:flex" aria-label="Main">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="relative py-2.5 text-[13px] font-medium text-slate-400 transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:origin-left after:scale-x-0 after:bg-accent-500 after:transition-transform after:duration-200 hover:text-slate-50 hover:after:scale-x-100"
            >
              {item.label}
            </a>
          ))}
        </nav>
        <button
          type="button"
          onClick={() => signIn('server')}
          disabled={pending !== null}
          className="hidden text-[13px] font-medium text-slate-400 transition-colors hover:text-slate-50 disabled:opacity-60 lg:block"
        >
          {pending !== null ? 'Opening…' : 'Sign in'}
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
            className="border border-white/[0.14] p-2 text-slate-300 transition-colors hover:border-white/[0.24] hover:text-slate-50"
            aria-label={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {resolved === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden />
            ) : (
              <Moon className="h-4 w-4" aria-hidden />
            )}
          </button>
          <button
            type="button"
            className="border border-white/[0.14] p-2 text-slate-300 lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="mobile-nav"
            aria-label="Open menu"
            onClick={() => setMenuOpen(true)}
          >
            <Menu className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </header>

      {menuOpen ? (
        <div
          id="mobile-nav"
          ref={menuRef}
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
          className="fixed inset-0 z-50 flex flex-col bg-ink-950 px-6 pb-8 pt-5"
        >
          <div className="flex items-center justify-between">
            <Wordmark subtitle="War board and player pass" />
            <button
              type="button"
              ref={closeRef}
              className="border border-white/[0.14] p-2 text-slate-300"
              aria-label="Close menu"
              onClick={() => setMenuOpen(false)}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <nav className="mt-12 flex flex-col" aria-label="Mobile">
            {NAV.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                className="display border-b border-white/[0.1] py-5 text-4xl text-slate-100"
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="mt-auto space-y-3 pt-10">
            <button
              type="button"
              onClick={() => signIn('server')}
              disabled={pending !== null}
              className="inline-flex min-h-11 items-center text-[18px] font-medium text-slate-200 transition-colors hover:text-slate-50 disabled:opacity-60"
            >
              {pending !== null ? 'Opening…' : 'Sign in'}
            </button>
            <p className="text-[12px] leading-5 text-slate-500">
              One Discord sign-in. Staff choose the dashboard or the Player Hub; players go
              straight to their hub.
            </p>
            <p className="mono-label text-slate-500">
              {TRIAL_DAYS}-day trial / no card required
            </p>
          </div>
        </div>
      ) : null}

      <main id="main">
        {/* 01 / hero: two doors */}
        <section className="frame pb-16 pt-6 sm:pt-10 lg:pb-24">
          <div className="grid items-end gap-6 lg:grid-cols-[1fr_auto] lg:gap-12">
            <div className="min-w-0">
              <p className="mono-label flex items-center gap-2 text-slate-400">
                <span className="live-dot" aria-hidden />
                Two doors, one assistant
              </p>
              <h1 className="display mt-4 max-w-[26ch] text-[clamp(2.2rem,4.6vw,3.9rem)] text-slate-50">
                Run the war. Catch the alerts
              </h1>
              <p className="mt-5 max-w-[58ch] text-[15px] leading-6 text-slate-400 sm:text-[16px]">
                Server staff get the 48-hour war board. Players get maze discount and island skip
                DMs. Same Discord login, two doors: pick yours.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <EffortBadge text="Server door: 3 steps — sign in, pick server, board" />
                <EffortBadge text="Player door: 2 steps — sign in, alerts on" />
              </div>
            </div>
            <p className="mono-label hidden max-w-[26ch] text-slate-500 lg:block lg:pb-1">
              {TRIAL_DAYS}-day trial on both doors. No card to start either.
            </p>
          </div>

          <div className="mt-9 grid gap-6 lg:grid-cols-2 lg:gap-8">
            {/* The player door: a schedule pinned to the board. */}
            <div className="relative pt-4">
              <Sheet pinned className="flex h-full flex-col p-4 sm:p-5">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[12px] font-medium leading-4 text-sheet-muted">
                    {DOORS.player.label}
                  </p>
                  <p className="text-[12px] leading-4 text-sheet-muted">{DOORS.player.product}</p>
                </div>
                <h2 className="display mt-3 text-[clamp(1.5rem,2.3vw,1.9rem)] text-sheet-ink">
                  {DOORS.player.title}
                </h2>
                <p className="mt-2.5 max-w-[44ch] text-[15px] leading-5 text-sheet-ink">
                  {DOORS.player.body}
                </p>

                <div className="mt-4 border-y border-sheet-line/15 py-1.5">
                  <p className="px-1 pb-1 text-[11px] leading-4 text-sheet-muted">
                    Maze discounts, from the event start
                  </p>
                  <ul>
                    {[
                      ['Hour 0', '50% window opens'],
                      ['Hour 5', '20% window opens'],
                      ['Day 1', '10% window opens'],
                    ].map(([at, what]) => (
                      <li
                        key={at}
                        className="flex items-baseline justify-between gap-3 px-1 py-1 text-[13px] leading-5"
                      >
                        <span className="data-mono text-[11px] text-sheet-muted">{at}</span>
                        <span className="text-sheet-ink">{what}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <ul className="mt-3.5 space-y-1 text-[13px] leading-5">
                  <li className="flex items-start gap-2 text-sheet-ink">
                    <span aria-hidden className="mt-[8px] h-1 w-1 shrink-0 bg-sheet-mark" />
                    {DOORS.player.trial}
                  </li>
                  <li className="flex items-start gap-2 text-sheet-muted">
                    <span aria-hidden className="mt-[8px] h-1 w-1 shrink-0 bg-sheet-line/40" />
                    {DOORS.player.card}
                  </li>
                </ul>

                <div className="mt-auto pt-5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <button
                      type="button"
                      onClick={() => signIn('player')}
                      disabled={pending !== null}
                      className={sheetButtonClass('ink', 'lg', 'w-full sm:w-auto')}
                    >
                      {busy('player') ? 'Opening Discord…' : DOORS.player.cta}
                      {!busy('player') ? <ArrowRight className="h-4 w-4" aria-hidden /> : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => signIn('player')}
                      disabled={pending !== null}
                      className="inline-flex min-h-9 items-center text-[12px] font-medium text-sheet-mark-ink hover:underline disabled:opacity-60"
                    >
                      {DOORS.player.login}
                    </button>
                  </div>
                  <Reassurance
                    tone="sheet"
                    className="mt-2.5"
                    items={['No card for the trial', 'Alerts on from day one']}
                  />
                  <PriceAnchor
                    tone="sheet"
                    className="mt-3"
                    amount={formatPrice(YEARLY_USD, 'USD')}
                    cadence="year"
                    baseline={YEARLY_USD_ANCHOR}
                    baselineNote="billed monthly"
                    perUnit={USD_PER_MONTH}
                    note={`India: ${formatPrice(YEARLY_INR, 'INR')}/yr, or ${formatPrice(
                      MONTHLY_INR * 12,
                      'INR',
                    )} if paid monthly. Day 8 asks before payment.`}
                  />
                </div>
              </Sheet>
            </div>

            {/* The server door: the board itself. */}
            <div className="relative pt-4">
              <div className="war-board flex h-full flex-col">
                <div className="board-head">
                  <p className="flex items-center gap-2 text-[12px] leading-4 text-slate-400">
                    <span className="live-dot" aria-hidden />
                    {DOORS.server.label}
                  </p>
                  <p className="text-[12px] leading-4 text-slate-500">{DOORS.server.product}</p>
                </div>
                <div className="flex flex-1 flex-col p-4 sm:p-5">
                  <h2 className="display text-[clamp(1.5rem,2.3vw,1.9rem)] text-slate-50">
                    {DOORS.server.title}
                  </h2>
                  <p className="mt-2.5 max-w-[44ch] text-[15px] leading-5 text-slate-400">
                    {DOORS.server.body}
                  </p>

                  <div className="mt-4 border-y border-white/[0.1] py-3">
                    <div className="flex items-center justify-between">
                      <span className="mono-label text-steel-400">Defence / 24h</span>
                      <span className="mono-label text-accent-400">Attack / 24h</span>
                    </div>
                    <div className="rail mt-2" aria-hidden>
                      <span className="rail__seg rail__seg--defence" />
                      <span className="rail__seg rail__seg--attack" />
                      <span className="rail__marker" style={{ '--p': 69 } as CSSProperties} />
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {[
                        ['Missing', sampleBoard.counts.missing],
                        ['Excused', sampleBoard.counts.excused],
                        ['Logged', sampleBoard.counts.logged],
                      ].map(([label, value]) => (
                        <div key={label} className="board-count">
                          <p className="mono-label text-slate-500">{label}</p>
                          <p className="board-count__value mt-1">{value}</p>
                        </div>
                      ))}
                    </div>
                    <p className="mono-label mt-2 text-slate-600">
                      Sample board. The clock runs live on the page below.
                    </p>
                  </div>

                  <ul className="mt-3.5 space-y-1 text-[13px] leading-5">
                    <li className="flex items-start gap-2 text-slate-200">
                      <span aria-hidden className="mt-[8px] h-1 w-1 shrink-0 bg-accent-500" />
                      {DOORS.server.trial}
                    </li>
                    <li className="flex items-start gap-2 text-slate-400">
                      <span
                        aria-hidden
                        className="mt-[8px] h-1 w-1 shrink-0 bg-white/[0.22]"
                      />
                      {DOORS.server.card}
                    </li>
                  </ul>

                  <div className="mt-auto pt-5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <Button
                        size="lg"
                        onClick={() => signIn('server')}
                        loading={busy('server')}
                        className="w-full sm:w-auto"
                      >
                        {!busy('server') ? <DiscordIcon className="h-4 w-4" /> : null}
                        {DOORS.server.cta}
                      </Button>
                      <button
                        type="button"
                        onClick={() => signIn('server')}
                        disabled={pending !== null}
                        className="inline-flex min-h-9 items-center text-[13px] font-medium text-slate-400 hover:text-slate-50 disabled:opacity-60"
                      >
                        {DOORS.server.login}
                      </button>
                    </div>
                    <Reassurance
                      className="mt-2.5"
                      items={['No card for the trial', 'Board and history stay if you stop']}
                    />
                    <p className="mt-1.5 text-[12px] leading-4 text-slate-500">
                      {DOORS.server.note}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {error ? (
            <Alert tone="red" className="mt-6 max-w-2xl" title="Sign-in failed">
              {error}
            </Alert>
          ) : null}

          {/* The trial as a dated schedule, for both doors, before anyone commits. */}
          <div className="surface mt-8 grid gap-6 p-5 sm:p-6 lg:grid-cols-[0.92fr_1.08fr] lg:gap-10">
            <div>
              <p className="mono-label text-accent-400">
                {TRIAL_DAYS}-day trial / both doors
              </p>
              <h2 className="display mt-2 max-w-[22ch] text-[clamp(1.4rem,2.6vw,1.9rem)] text-slate-50">
                What the trial actually covers, day by day
              </h2>
              <p className="mt-2.5 max-w-[46ch] text-[13px] leading-5 text-slate-400">
                The trial starts on your first Discord sign-in, not when you click a price. Every
                alert and the whole board are on the schedule below; nothing charges on its own.
              </p>
              <Reassurance
                className="mt-4"
                items={['No card to start either door', 'Cancel any time', 'Nothing auto-charges']}
              />
            </div>
            <MilestoneTimeline rows={TRIAL_ROWS} />
          </div>
        </section>

        {/* 02 / player product */}
        <section id="players" className="border-t border-white/[0.1]">
          <div className="frame py-16 lg:py-24">
            <div className="section-head">
              <span className="mono-label text-accent-400">01 / Player pass</span>
              <span className="mono-label hidden sm:block">
                {TRIAL_DAYS} days free / then {PRICE_LINE}
              </span>
            </div>
            <div className="grid gap-12 lg:grid-cols-[1.02fr_0.98fr] lg:items-start lg:gap-16">
              <div>
                <h2 className="display text-[clamp(2rem,4vw,3.4rem)] text-slate-50">
                  The maze week, on the alert clock
                </h2>
                <p className="mt-5 max-w-[54ch] text-[15px] leading-6 text-slate-400">
                  A maze event runs for seven days and its discounts open in six short windows.
                  The bot knows exactly when each one starts. The same pass covers Progressive
                  Islands: pick a schedule and get a DM two minutes after every skip you chose.
                </p>
                <dl className="mt-8 border-t border-white/[0.14]">
                  {[
                    ['Maze', 'Six discount windows, from hour 0 to hour 164'],
                    ['Islands', 'Every skip time plus a 2 minute cushion'],
                    ['Timezone', 'Stored in UTC, shown in your local time'],
                    ['Trial', `${TRIAL_DAYS} days free with full access, no card`],
                  ].map(([term, detail]) => (
                    <div
                      key={term}
                      className="flex items-baseline justify-between gap-4 border-b border-white/[0.08] py-3"
                    >
                      <dt className="mono-label text-slate-500">{term}</dt>
                      <dd className="text-right text-[13px] leading-5 text-slate-300">{detail}</dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-7 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => signIn('player')}
                    disabled={pending !== null}
                    className={buttonClass('primary', 'lg', 'sm:w-auto')}
                  >
                    <LogIn className="h-4 w-4" aria-hidden />
                    {busy('player') ? 'Opening Discord…' : 'Start my free trial'}
                  </button>
                  <button
                    type="button"
                    onClick={() => signIn('player')}
                    disabled={pending !== null}
                    className={buttonClass('secondary', 'lg', 'sm:w-auto')}
                  >
                    Back to my hub
                  </button>
                </div>
                <Reassurance
                  className="mt-3"
                  items={['No card for the trial', 'Cancel any time', `Day ${TRIAL_DAYS + 1} asks before it charges`]}
                />
                <div className="mt-5 border-t border-white/[0.09] pt-4">
                  <p className="mono-label text-accent-400">The exact price</p>
                  <div className="mt-3 grid gap-5 sm:grid-cols-2">
                    <div>
                      <p className="mono-label text-slate-600">US dollars</p>
                      <PriceAnchor
                        className="mt-1.5"
                        amount={formatPrice(YEARLY_USD, 'USD')}
                        cadence="year"
                        baseline={YEARLY_USD_ANCHOR}
                        baselineNote="billed monthly"
                        perUnit={USD_PER_MONTH}
                      />
                    </div>
                    <div>
                      <p className="mono-label text-slate-600">India</p>
                      <PriceAnchor
                        className="mt-1.5"
                        amount={formatPrice(YEARLY_INR, 'INR')}
                        cadence="year"
                        baseline={YEARLY_INR_ANCHOR}
                        baselineNote="billed monthly"
                        perUnit={INR_PER_MONTH}
                      />
                    </div>
                  </div>
                  <p className="mt-3 max-w-[52ch] text-[12px] leading-4 text-slate-500">
                    One pass covers maze discount DMs and Progressive Islands skip pings. On day{' '}
                    {TRIAL_DAYS + 1} the pass pauses until you pay; nothing is charged
                    automatically.
                  </p>
                </div>
              </div>

              <Sheet>
                <SheetHead
                  left={
                    <div>
                      <p className="text-[12px] font-medium leading-4 text-sheet-muted">
                        Maze schedule
                      </p>
                      <p className="mt-0.5 text-[12px] leading-4 text-sheet-muted">
                        Fixed windows, from the event start
                      </p>
                    </div>
                  }
                  right="7-day event"
                />
                <div className="px-4 py-2 sm:px-5">
                  <MazeTimeline moments={[]} />
                </div>
                <div className="border-t border-sheet-line/12 px-4 py-3 sm:px-5">
                  <p className="text-[12px] leading-4 text-sheet-muted">
                    The operator publishes the start date; the percentages and offsets are the
                    same every maze. The bot DMs you as each window opens.
                  </p>
                </div>
              </Sheet>
            </div>
          </div>
        </section>

        {/* 03 / server product */}
        <section id="server" className="border-t border-white/[0.1]">
          <div className="frame py-16 lg:py-24">
            <div className="section-head">
              <span className="mono-label text-accent-400">02 / War board</span>
              <span className="mono-label hidden sm:block">48h / 24h / 24h / 0h</span>
            </div>
            <div className="grid gap-12 lg:grid-cols-[1.05fr_0.95fr] lg:items-start lg:gap-16">
              <div className="lg:order-2">
                <h2 className="display text-[clamp(2rem,4vw,3.4rem)] text-slate-50">
                  The board keeps the war, not your memory
                </h2>
                <p className="mt-5 max-w-[54ch] text-[15px] leading-6 text-slate-400">
                  Defence holds the first 24 hours, attack takes the last 24. Missing attacks,
                  excuses and aliases hang off the same clock, and the bot pings the channel at
                  every switch and at the last hour.
                </p>
                <ul className="mt-8 border-t border-white/[0.14]">
                  {[
                    ['War phase timers', 'Defence and attack countdowns that follow the 48h clock'],
                    ['Missing attacks', 'The missing and excused lists, player by player'],
                    ['Attack log', 'Players log in Discord; staff approve, undo or correct'],
                    ['Aliases', 'In-game names mapped to Discord members once'],
                  ].map(([name, detail]) => (
                    <li
                      key={name}
                      className="flex flex-col gap-1 border-b border-white/[0.08] py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
                    >
                      <span className="text-[15px] font-medium text-slate-100">{name}</span>
                      <span className="text-[13px] leading-5 text-slate-500 sm:text-right">
                        {detail}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 max-w-[52ch] text-[13px] leading-5 text-slate-500">
                  Maze and island alerts belong to the Player Pass, not the server plan.
                </p>
                <div className="mt-7 flex flex-col gap-2 sm:flex-row">
                  <Button
                    size="lg"
                    onClick={() => signIn('server')}
                    loading={busy('server')}
                    className="sm:w-auto"
                  >
                    {!busy('server') ? <DiscordIcon className="h-4 w-4" /> : null}
                    Start my server trial
                  </Button>
                  <Button
                    size="lg"
                    variant="secondary"
                    onClick={() => signIn('server')}
                    loading={busy('server')}
                    className="sm:w-auto"
                  >
                    Keep my war board
                  </Button>
                </div>
                <Reassurance
                  className="mt-3"
                  items={[
                    `${TRIAL_DAYS} days free for the server, no card`,
                    'Board and history stay if you stop',
                  ]}
                />
                <p className="mt-2 max-w-[52ch] text-[12px] leading-4 text-slate-500">
                  The server plan price is shown inside billing before you confirm: one exact
                  figure per server, never a range. Nothing charges during the trial.
                </p>
              </div>
              <div className="lg:order-1">
                <WarBoard />
              </div>
            </div>
          </div>
        </section>

        {/* 04 / how it works */}
        <section id="how" className="border-t border-white/[0.1]">
          <div className="frame py-16 lg:py-24">
            <div className="section-head">
              <span className="mono-label text-accent-400">03 / How it works</span>
              <span className="mono-label hidden sm:block">Two doors, three steps each</span>
            </div>
            <div className="grid gap-12 lg:grid-cols-2 lg:gap-16">
              <div>
                <h2 className="display text-[clamp(1.7rem,3vw,2.4rem)] text-slate-50">
                  If you play
                </h2>
                <ol className="mt-7 border-t border-white/[0.14]">
                  {[
                    [
                      'Sign in with Discord',
                      'One tap. The trial starts on its own, with every alert already on.',
                    ],
                    [
                      'Pick your island schedule',
                      'Maze alerts need no setup: they cover every discount window.',
                    ],
                    [
                      'Get the DMs',
                      'Discounts and skips arrive in your own timezone. Day 8 asks before it charges.',
                    ],
                  ].map(([title, body], index) => (
                    <li
                      key={title}
                      className="grid grid-cols-[36px_1fr] gap-4 border-b border-white/[0.08] py-4"
                    >
                      <span className="font-display text-[13px] font-semibold text-slate-600">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div>
                        <p className="text-[15px] font-medium text-slate-100">{title}</p>
                        <p className="mt-1 max-w-[52ch] text-[13px] leading-5 text-slate-500">
                          {body}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  onClick={() => signIn('player')}
                  disabled={pending !== null}
                  className={buttonClass('primary', 'md', 'mt-6')}
                >
                  <LogIn className="h-4 w-4" aria-hidden />
                  Start my free trial
                </button>
              </div>

              <div>
                <h2 className="display text-[clamp(1.7rem,3vw,2.4rem)] text-slate-50">
                  If you run a server
                </h2>
                <ol className="mt-7 border-t border-white/[0.14]">
                  {[
                    [
                      'Put the bot in the server',
                      'You need Manage Server or Administrator. On the Discord invite page, pick the server from the list — the bot appears in its member list once you authorize.',
                    ],
                    [
                      'Start the war in Discord',
                      'Name the phase and the time left; the bot back-dates the start so the board matches.',
                    ],
                    [
                      'Open the board',
                      'Sign in and your server appears. The dashboard checks your permissions first.',
                    ],
                  ].map(([title, body], index) => (
                    <li
                      key={title}
                      className="grid grid-cols-[36px_1fr] gap-4 border-b border-white/[0.08] py-4"
                    >
                      <span className="font-display text-[13px] font-semibold text-slate-600">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0">
                        <p className="text-[15px] font-medium text-slate-100">{title}</p>
                        <p className="mt-1 max-w-[52ch] text-[13px] leading-5 text-slate-500">
                          {body}
                        </p>
                        {index === 1 ? (
                          <pre className="mt-2 overflow-x-auto border border-white/[0.12] bg-ink-950 px-2.5 py-1.5 font-mono text-[12px] text-accent-300">
                            <code>!war defence ends 24h</code>
                          </pre>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="mt-6 flex flex-wrap items-center gap-2">
                  <Button
                    size="md"
                    onClick={() => signIn('server')}
                    loading={busy('server')}
                  >
                    <DiscordIcon className="h-4 w-4" />
                    Start my server trial
                  </Button>
                  <a
                    href={BOT_INVITE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClass('secondary', 'md')}
                  >
                    Add the bot
                    <ArrowUpRight className="h-4 w-4" aria-hidden />
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 05 / questions */}
        <section id="questions" className="border-t border-white/[0.1]">
          <div className="frame py-16 lg:py-24">
            <div className="grid gap-10 lg:grid-cols-[0.68fr_1.32fr] lg:gap-16">
              <div>
                <div className="section-head">
                  <span className="mono-label text-accent-400">04 / Questions</span>
                </div>
                <h2 className="display text-[clamp(2rem,3.6vw,3.1rem)] text-slate-50">
                  The things people ask before they open a door
                </h2>
                <p className="mt-4 max-w-[36ch] text-[13px] leading-5 text-slate-500">
                  Both doors start with a {TRIAL_DAYS}-day trial and neither asks for a card.
                </p>
              </div>
              <div className="border-t border-white/[0.14]">
                {[
                  {
                    q: 'Is it free?',
                    a: `Both doors start with a ${TRIAL_DAYS}-day trial with every feature unlocked, and neither asks for a card. After that the server plan and the player pass are paid products.`,
                  },
                  {
                    q: 'What happens on day 8?',
                    a: 'The player pass locks: alerts stop and the hub asks for payment. Nothing is charged automatically, and a trial record stays as history.',
                  },
                  {
                    q: 'What does the player pass cost?',
                    a: '$6/mo or $49/yr, or ₹299 and ₹2499 in India. One pass covers maze discount DMs and Progressive Islands skip pings.',
                  },
                  {
                    q: 'Does the player pass need a server?',
                    a: 'No. Sign in with Discord and the bot DMs you directly. The server dashboard is a separate product for staff who run alliances.',
                  },
                  {
                    q: 'Which permissions does it ask for?',
                    a: 'Discord identify and guilds, so sign-in can list the servers you manage. The dashboard does not read messages or member data; the bot reads only the channel it is configured to track.',
                  },
                  {
                    q: 'Which parts of the game does it track?',
                    a: 'Alliance wars, maze island discounts, Progressive Islands skips and player aliases.',
                  },
                  {
                    q: 'Does the bot play the game for us?',
                    a: 'No. It tracks what you and your staff report in Discord: attack calls, absences and maze timings. It does not automate gameplay.',
                  },
                ].map((item) => (
                  <details key={item.q} className="group border-b border-white/[0.08] py-5">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-semibold text-slate-200">
                      {item.q}
                      <span
                        aria-hidden
                        className="font-mono text-lg font-normal leading-none text-accent-400 transition-transform duration-200 group-open:rotate-45"
                      >
                        +
                      </span>
                    </summary>
                    <p className="mt-3 max-w-[62ch] pr-8 text-[13px] leading-5 text-slate-500">
                      {item.a}
                    </p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* finale */}
        <section className="border-t border-white/[0.1]">
          <div className="frame py-20 lg:py-28">
            <div className="grid items-end gap-10 lg:grid-cols-[1.2fr_0.8fr]">
              <div>
                <h2 className="display display-wide text-[clamp(2.6rem,7vw,5.6rem)] text-slate-50">
                  Pick your door
                </h2>
                <p className="mt-5 max-w-[46ch] text-[15px] leading-6 text-slate-400">
                  One assistant, two ways in. Open the one that matches what you are here to
                  track, and the {TRIAL_DAYS}-day trial starts with it.
                </p>
              </div>
              <div className="flex flex-col items-start gap-3 lg:items-end">
                <button
                  type="button"
                  onClick={() => signIn('player')}
                  disabled={pending !== null}
                  className={buttonClass('primary', 'lg')}
                >
                  <LogIn className="h-4 w-4" aria-hidden />
                  {busy('player') ? 'Opening Discord…' : 'Start my free trial'}
                </button>
                <button
                  type="button"
                  onClick={() => signIn('server')}
                  disabled={pending !== null}
                  className={buttonClass('secondary', 'lg')}
                >
                  <DiscordIcon className="h-4 w-4" />
                  {busy('server') ? 'Opening Discord…' : 'Keep my war board'}
                </button>
                <Reassurance
                  className="lg:justify-end"
                  items={['No card required', `${TRIAL_DAYS}-day trial on both doors`, 'One Discord sign-in']}
                />
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.14]">
        <div className="frame py-12">
          <div className="grid gap-10 lg:grid-cols-[1.2fr_0.8fr]">
            <div>
              <p className="display text-[clamp(2.2rem,5.2vw,4.2rem)] text-slate-200">
                Legends
                <br />
                Assistant
              </p>
              <p className="mt-4 max-w-[44ch] text-[13px] leading-5 text-slate-500">
                Two doors, one assistant. The war board for alliance staff, the alert timeline for
                individual players.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-x-8 gap-y-8 text-[13px] sm:grid-cols-3">
              <div>
                <p className="mono-label mb-3 text-slate-600">Players</p>
                <ul className="space-y-1">
                  <li>
                    <Link
                      href="/player"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      Player pass
                    </Link>
                  </li>
                  <li>
                    <Link
                      href="/player/maze"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      Maze alerts
                    </Link>
                  </li>
                  <li>
                    <Link
                      href="/player/islands"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      Island schedules
                    </Link>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => signIn('player')}
                      className="inline-block py-1.5 text-left text-slate-300 hover:text-accent-400"
                    >
                      Player login
                    </button>
                  </li>
                </ul>
              </div>
              <div>
                <p className="mono-label mb-3 text-slate-600">Server staff</p>
                <ul className="space-y-1">
                  <li>
                    <a
                      href="#server"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      The war board
                    </a>
                  </li>
                  <li>
                    <a
                      href={BOT_INVITE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      Add the bot
                    </a>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => signIn('server')}
                      className="inline-block py-1.5 text-left text-slate-300 hover:text-accent-400"
                    >
                      Server login
                    </button>
                  </li>
                </ul>
              </div>
              <div>
                <p className="mono-label mb-3 text-slate-600">Support</p>
                <ul className="space-y-1">
                  <li>
                    <a
                      href={`mailto:${SUPPORT_EMAIL}`}
                      className="inline-block py-1.5 break-words text-slate-300 hover:text-accent-400"
                    >
                      {SUPPORT_EMAIL}
                    </a>
                  </li>
                  <li>
                    <Link
                      href="/legal"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      Terms and privacy
                    </Link>
                  </li>
                  <li>
                    <Link
                      href="/legal#refund"
                      className="inline-block py-1.5 text-slate-300 hover:text-accent-400"
                    >
                      Refund policy
                    </Link>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-12 flex flex-col justify-between gap-3 border-t border-white/[0.08] pt-4 sm:flex-row">
            <p className="mono-label text-slate-600">
              Community project. Not affiliated with Monster Legends or Socialpoint. ©{' '}
              {new Date().getFullYear()}
            </p>
            <p className="mono-label text-slate-600">
              Type: Archivo and JetBrains Mono. Built with Next.js, Supabase and Discord.
            </p>
          </div>
        </div>
      </footer>
    </div>
  )
}
