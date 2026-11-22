'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, ArrowUpRight, Menu, Moon, Sun, X } from 'lucide-react'
import { beginDiscordSignIn, type SignInMode } from '@/lib/auth-actions'
import { useTheme } from '@/lib/theme'
import { BOT_INVITE_URL, MAZE_WINDOWS, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { PLAYER_PLANS, playerYearlySavingsPercent } from '@/lib/player-pricing'
import { PRICING_PLANS, UNLIMITED_TEAMS, formatPrice } from '@/lib/pricing'
import { WarBoard } from '@/components/war-board'
import { Wordmark } from '@/components/brand'

/**
 * The public page. One hero, two product tabs, every price on the page, and a
 * monochrome palette (see `.landing-mono` in app/globals.css). All prices come
 * from the billing catalogues, never from this file.
 */

type Tab = 'players' | 'server'

type NavItem = {
  label: string
  href: string
  tab?: Tab
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Individual pass', href: '#individual-pass', tab: 'players' },
  { label: 'Team pass', href: '#team-pass', tab: 'server' },
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'Questions', href: '#questions' },
]

const PRIMARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border border-accent-500 bg-accent-500 px-4 text-[14px] font-medium leading-5 text-accent-ink transition-colors hover:border-accent-600 hover:bg-accent-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'

const SECONDARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border border-white/[0.24] px-4 text-[14px] font-medium leading-5 text-slate-100 transition-colors hover:border-white/[0.4] hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'

const ICON_BUTTON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center border border-white/[0.14] text-slate-300 transition-colors hover:border-white/[0.3] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500'

const FAQ = [
  {
    q: 'What does the 7-day trial include?',
    a: `Every alert and the whole war board, for ${TRIAL_DAYS} days from your first Discord sign-in. No card is asked for, and nothing charges on its own.`,
  },
  {
    q: 'Which Discord permissions does it need?',
    a: 'Identify and guilds, so sign-in can list the servers you manage. The dashboard does not read messages or member data, and the bot reads only the channel it is set to track.',
  },
  {
    q: 'Which parts of the game does it track?',
    a: 'Alliance wars, maze island discounts, Progressive Islands skips and player aliases.',
  },
  {
    q: 'Does the bot play the game for me?',
    a: 'No. It tracks what you and your staff report in Discord: attack counts, absences and maze timings. It does not automate gameplay.',
  },
] as const

const PLAYER_STEPS = [
  ['Sign in with Discord', 'One tap. Every maze discount window is covered from the start.'],
  ['Get the DMs', 'Maze discounts and the island skips you picked arrive in your own timezone.'],
] as const

const STAFF_STEPS = [
  ['Add the bot to your server', 'You need Manage Server or Administrator in that Discord server.'],
  ['Start the war in Discord', 'Name the phase and the time left; the board back-dates the start to match.'],
  ['Sign in and open the board', 'Pick the server, and the dashboard checks your permissions first.'],
] as const

const indianRupee = (amount: number) => formatPrice(amount, 'INR')
const usDollar = (amount: number) => formatPrice(amount, 'USD')

const PLAYER_MONTHLY = PLAYER_PLANS.player_monthly
const PLAYER_YEARLY = PLAYER_PLANS.player_yearly
const PLAYER_USD_SAVING = playerYearlySavingsPercent('USD')
const PLAYER_INR_SAVING = playerYearlySavingsPercent('INR')

const PRO_MONTHLY = PRICING_PLANS.find((plan) => plan.id === 'pro_monthly') ?? PRICING_PLANS[1]
const ELITE_YEARLY = PRICING_PLANS.find((plan) => plan.id === 'elite_yearly') ?? PRICING_PLANS[2]
const ELITE_USD_SAVING = Math.round((1 - ELITE_YEARLY.price.USD / (PRO_MONTHLY.price.USD * 12)) * 100)
const ELITE_INR_SAVING = Math.round((1 - ELITE_YEARLY.price.INR / (PRO_MONTHLY.price.INR * 12)) * 100)

const tabs: { id: Tab; label: string; panel: string; tabId: string }[] = [
  { id: 'players', label: 'For players', panel: 'individual-pass', tabId: 'tab-players' },
  { id: 'server', label: 'For server staff', panel: 'team-pass', tabId: 'tab-server' },
]

const planCapacity = (plan: (typeof PRICING_PLANS)[number]) => {
  if (plan.max_teams >= UNLIMITED_TEAMS) return 'Unlimited teams'
  if (plan.max_teams === 1) return 'One team'
  return `Up to ${plan.max_teams} teams`
}

export default function Landing() {
  const [pending, setPending] = useState<SignInMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('players')
  const { resolved, setTheme } = useTheme()
  const menuRef = useRef<HTMLDivElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('error')) {
      setError('Discord sign-in did not complete. Please try again.')
    }
  }, [])

  // The nav links land on a tab panel; the hash decides which tab is open.
  useEffect(() => {
    const sync = () => {
      const hash = window.location.hash
      if (hash === '#team-pass') setTab('server')
      if (hash === '#individual-pass') setTab('players')
    }
    sync()
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  // Menu: focus the first item, close on Escape, return focus to the button.
  useEffect(() => {
    if (!menuOpen) return
    menuRef.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMenuOpen(false)
      menuButtonRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menuOpen])

  const signIn = async (mode: SignInMode) => {
    setPending(mode)
    setError(null)
    setMenuOpen(false)
    try {
      await beginDiscordSignIn(mode)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not reach Discord. Please try again.',
      )
      setPending(null)
    }
  }

  const busy = pending === 'player' || pending === 'server'

  const selectTab = (next: Tab) => {
    setTab(next)
    const target = next === 'players' ? '#individual-pass' : '#team-pass'
    window.history.replaceState(null, '', target)
  }

  const scrollToId = (id: string) => {
    window.requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  const onNavClick = (event: React.MouseEvent<HTMLAnchorElement>, item: NavItem) => {
    event.preventDefault()
    setMenuOpen(false)
    if (item.tab) setTab(item.tab)
    window.history.replaceState(null, '', item.href)
    scrollToId(item.href.slice(1))
  }

  const onTabKey = (event: React.KeyboardEvent<HTMLButtonElement>, current: Tab) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next: Tab = current === 'players' ? 'server' : 'players'
    selectTab(next)
    document.getElementById(next === 'players' ? 'tab-players' : 'tab-server')?.focus()
  }

  return (
    <div className="landing-mono relative min-h-screen overflow-x-clip bg-ink-950 text-slate-200">
      <header className="sticky top-0 z-40 border-b border-white/[0.12] bg-ink-950">
        <div className="frame flex h-16 items-center justify-between gap-3">
          <Wordmark subtitle="War and maze alerts" />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
              className={ICON_BUTTON}
              aria-label={`Switch to ${resolved === 'dark' ? 'light' : 'dark'} mode`}
              title={`Switch to ${resolved === 'dark' ? 'light' : 'dark'} mode`}
            >
              {resolved === 'dark' ? (
                <Sun className="h-4 w-4" aria-hidden />
              ) : (
                <Moon className="h-4 w-4" aria-hidden />
              )}
            </button>
            <button
              type="button"
              onClick={() => signIn('server')}
              disabled={busy}
              className={`${PRIMARY_BUTTON} px-4 text-[13px]`}
            >
              Sign in
            </button>
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className={ICON_BUTTON}
              aria-expanded={menuOpen}
              aria-controls="site-menu"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            >
              {menuOpen ? <X className="h-4 w-4" aria-hidden /> : <Menu className="h-4 w-4" aria-hidden />}
            </button>
          </div>
        </div>

        {menuOpen ? (
          <div
            id="site-menu"
            ref={menuRef}
            className="absolute inset-x-0 top-full border-b border-white/[0.12] bg-ink-950 shadow-panel"
          >
            <nav aria-label="Main" className="frame py-2">
              <ul className="grid sm:flex sm:flex-wrap sm:items-center sm:gap-x-8">
                {NAV_ITEMS.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      onClick={(event) => onNavClick(event, item)}
                      className="flex min-h-11 items-center justify-between gap-2 border-b border-white/[0.08] text-[15px] text-slate-200 transition-colors hover:text-slate-50 sm:border-b-0 sm:text-[13.5px]"
                    >
                      {item.label}
                      <ArrowRight className="h-4 w-4 text-slate-500 sm:hidden" aria-hidden />
                    </a>
                  </li>
                ))}
                <li className="sm:ml-auto">
                  <button
                    type="button"
                    onClick={() => signIn('server')}
                    disabled={busy}
                    className="flex min-h-11 w-full items-center text-[15px] font-medium text-slate-50 sm:w-auto sm:text-[13.5px]"
                  >
                    Sign in
                  </button>
                </li>
              </ul>
            </nav>
          </div>
        ) : null}
      </header>

      {menuOpen ? (
        <button
          type="button"
          aria-label="Close menu"
          tabIndex={-1}
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-30 cursor-default bg-transparent"
        />
      ) : null}

      <main id="main">
        {/* Hero */}
        <section className="frame pb-12 pt-12 sm:pt-16 lg:pb-16">
          <p className="mono-label text-slate-400">Legends Assistant bot</p>
          <h1 className="display mt-4 max-w-[22ch] text-[clamp(2.3rem,5vw,4rem)] text-slate-50">
            Track alliance wars and maze alerts in Discord
          </h1>
          <p className="mt-5 max-w-[56ch] text-[15px] leading-6 text-slate-400 sm:text-[16px]">
            The bot runs the 48-hour war board, tracks missing attacks, and DMs maze discount
            and island skip alerts.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => scrollToId('pricing')}
              className={PRIMARY_BUTTON}
            >
              Start free trial
              <ArrowRight className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" onClick={() => signIn('server')} disabled={busy} className={SECONDARY_BUTTON}>
              Sign in
            </button>
          </div>
          <p className="mt-3 text-[12.5px] leading-5 text-slate-500">
            {TRIAL_DAYS}-day free trial, no card required.
          </p>
          {error ? (
            <p
              role="alert"
              className="mt-6 max-w-xl border border-white/[0.24] px-4 py-3 text-[13px] leading-5 text-slate-200"
            >
              {error}
            </p>
          ) : null}
        </section>

        {/* Two products, one panel at a time */}
        <section
          id="how-it-works"
          className="frame scroll-mt-20 border-t border-white/[0.12] pb-16 pt-10 lg:pb-20"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="tablist" aria-label="Who it is for" className="flex gap-2">
              {tabs.map((entry) => (
                <button
                  key={entry.id}
                  id={entry.tabId}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.id}
                  aria-controls={entry.panel}
                  tabIndex={tab === entry.id ? 0 : -1}
                  onClick={() => selectTab(entry.id)}
                  onKeyDown={(event) => onTabKey(event, entry.id)}
                  className={`min-h-11 border px-4 text-[13.5px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 ${
                    tab === entry.id
                      ? 'border-accent-500 bg-accent-500 text-accent-ink'
                      : 'border-white/[0.18] text-slate-300 hover:border-white/[0.34] hover:text-slate-50'
                  }`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <p className="mono-label hidden text-slate-600 sm:block">
              One bot, two products
            </p>
          </div>

          <div
            id="individual-pass"
            role="tabpanel"
            aria-labelledby="tab-players"
            hidden={tab !== 'players'}
            className="scroll-mt-20 pt-8"
          >
            <div className="grid gap-8 lg:grid-cols-[1fr_0.95fr] lg:gap-12">
              <div>
                <h2 className="display text-[clamp(1.8rem,3.6vw,2.7rem)] text-slate-50">
                  Maze and island alerts
                </h2>
                <p className="mt-4 max-w-[52ch] text-[15px] leading-6 text-slate-400">
                  One pass for one player. The bot DMs you when a maze discount window opens,
                  and 2 minutes before each island skip you picked.
                </p>
                <ol className="mt-6 border-t border-white/[0.12]">
                  {PLAYER_STEPS.map(([title, body], index) => (
                    <li key={title} className="flex gap-4 border-b border-white/[0.08] py-3.5">
                      <span className="data-mono mt-0.5 shrink-0 text-[12px] text-slate-600">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div>
                        <p className="text-[14.5px] font-medium text-slate-100">{title}</p>
                        <p className="mt-1 max-w-[48ch] text-[13px] leading-5 text-slate-500">{body}</p>
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => signIn('player')}
                    disabled={busy}
                    className={PRIMARY_BUTTON}
                  >
                    {pending === 'player' ? 'Opening Discord…' : 'Start free trial'}
                    {pending === 'player' ? null : <ArrowRight className="h-4 w-4" aria-hidden />}
                  </button>
                  <button
                    type="button"
                    onClick={() => signIn('player')}
                    disabled={busy}
                    className={SECONDARY_BUTTON}
                  >
                    Sign in
                  </button>
                </div>
              </div>

              <div className="surface p-5">
                <p className="mono-label text-slate-500">Maze discount windows</p>
                <ul className="mt-3">
                  {MAZE_WINDOWS.map((window) => (
                    <li
                      key={window.start}
                      className="flex items-baseline justify-between gap-3 border-t border-white/[0.08] py-2.5"
                    >
                      <span className="data-mono text-[12px] text-slate-500">
                        Hour {window.start}–{window.end}
                      </span>
                      <span className="data-mono text-[14px] text-slate-100">{window.percent}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[12px] leading-5 text-slate-500">
                  A maze event runs 7 days. These six windows are the same every event; the
                  operator publishes the start date.
                </p>
              </div>
            </div>
          </div>

          <div
            id="team-pass"
            role="tabpanel"
            aria-labelledby="tab-server"
            hidden={tab !== 'server'}
            className="scroll-mt-20 pt-8"
          >
            <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:gap-12">
              <div>
                <h2 className="display text-[clamp(1.8rem,3.6vw,2.7rem)] text-slate-50">
                  Alliance war board
                </h2>
                <p className="mt-4 max-w-[52ch] text-[15px] leading-6 text-slate-400">
                  Defence runs the first 24 hours, attack the last 24. The board keeps missing
                  attacks, excuses and aliases on the same clock, and the bot pings your
                  channel at every switch.
                </p>
                <ol className="mt-6 border-t border-white/[0.12]">
                  {STAFF_STEPS.map(([title, body], index) => (
                    <li key={title} className="flex gap-4 border-b border-white/[0.08] py-3.5">
                      <span className="data-mono mt-0.5 shrink-0 text-[12px] text-slate-600">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0">
                        <p className="text-[14.5px] font-medium text-slate-100">{title}</p>
                        <p className="mt-1 max-w-[48ch] text-[13px] leading-5 text-slate-500">{body}</p>
                        {index === 1 ? (
                          <pre className="mt-2 inline-block overflow-x-auto border border-white/[0.14] px-2.5 py-1 font-mono text-[12px] text-slate-200">
                            <code>!war defence ends 24h</code>
                          </pre>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => signIn('server')}
                    disabled={busy}
                    className={PRIMARY_BUTTON}
                  >
                    {pending === 'server' ? 'Opening Discord…' : 'Start free trial'}
                    {pending === 'server' ? null : <ArrowRight className="h-4 w-4" aria-hidden />}
                  </button>
                  <a
                    href={BOT_INVITE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={SECONDARY_BUTTON}
                  >
                    Add the bot
                    <ArrowUpRight className="h-4 w-4" aria-hidden />
                  </a>
                </div>
              </div>

              <WarBoard />
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section
          id="pricing"
          className="frame scroll-mt-20 border-t border-white/[0.12] py-14 lg:py-16"
        >
          <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">Pricing</h2>
          <p className="mt-3 max-w-[56ch] text-[15px] leading-6 text-slate-400">
            Every plan starts with a {TRIAL_DAYS}-day free trial. No card required.
          </p>

          <div className="mt-9 grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
            <div className="surface flex flex-col p-5">
              <p className="text-[13px] font-medium text-slate-100">Individual pass</p>
              <p className="mt-1.5 max-w-[40ch] text-[13px] leading-5 text-slate-500">
                One player. Maze discount and island skip DMs.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {[PLAYER_MONTHLY, PLAYER_YEARLY].map((plan) => (
                  <div key={plan.key} className="border border-white/[0.12] p-3.5">
                    <p className="mono-label text-slate-500">{plan.label}</p>
                    <p className="mt-2 flex items-baseline gap-1">
                      <span className="data-mono text-[24px] leading-none text-slate-50">
                        {usDollar(plan.prices.USD)}
                      </span>
                      <span className="mono-label text-slate-500">/{plan.cadence}</span>
                    </p>
                    <p className="data-mono mt-1.5 text-[12.5px] text-slate-400">
                      {indianRupee(plan.prices.INR)}/{plan.cadence}
                    </p>
                    {plan.cadence === 'year' ? (
                      <p className="mt-2 text-[11.5px] leading-4 text-slate-500">
                        Saves {PLAYER_USD_SAVING}% vs monthly ({PLAYER_INR_SAVING}% in INR).
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => signIn('player')}
                disabled={busy}
                className={`${PRIMARY_BUTTON} mt-4 w-full`}
              >
                {pending === 'player' ? 'Opening Discord…' : 'Start free trial'}
              </button>
            </div>

            <div>
              <p className="text-[13px] font-medium text-slate-100">Team pass</p>
              <p className="mt-1.5 text-[13px] leading-5 text-slate-500">
                The war board for the staff who run an alliance.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {PRICING_PLANS.map((plan) => (
                  <div key={plan.id} className="surface flex flex-col p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-[13px] font-medium text-slate-100">{plan.name}</p>
                      {plan.highlight ? (
                        <span className="mono-label text-slate-500">Best value</span>
                      ) : null}
                    </div>
                    <p className="mt-2 flex items-baseline gap-1">
                      <span className="data-mono text-[24px] leading-none text-slate-50">
                        {usDollar(plan.price.USD)}
                      </span>
                      <span className="mono-label text-slate-500">/{plan.cadence}</span>
                    </p>
                    <p className="data-mono mt-1.5 text-[12.5px] text-slate-400">
                      {indianRupee(plan.price.INR)}/{plan.cadence}
                    </p>
                    <p className="mt-2 text-[12.5px] leading-5 text-slate-400">{planCapacity(plan)}</p>
                    <button
                      type="button"
                      onClick={() => signIn('server')}
                      disabled={busy}
                      className={`${PRIMARY_BUTTON} mt-3 w-full px-3 text-[13px]`}
                    >
                      {pending === 'server' ? 'Opening…' : 'Start free trial'}
                    </button>
                    {plan.id === 'elite_yearly' ? (
                      <p className="mt-2 text-[11px] leading-4 text-slate-500">
                        Saves {ELITE_USD_SAVING}% vs paying monthly ({ELITE_INR_SAVING}% in INR).
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <p className="mt-6 max-w-[70ch] text-[12px] leading-5 text-slate-500">
            Billed in US dollars or Indian rupees. Billing shows the exact amount before you
            pay, and the trial never asks for a card.
          </p>
        </section>

        {/* Questions */}
        <section
          id="questions"
          className="frame scroll-mt-20 border-t border-white/[0.12] py-14 lg:py-16"
        >
          <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">Questions</h2>
          <div className="mt-8 border-t border-white/[0.14]">
            {FAQ.map((item) => (
              <details key={item.q} className="group border-b border-white/[0.08] py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-medium text-slate-100">
                  {item.q}
                  <span
                    aria-hidden
                    className="font-mono text-lg font-normal leading-none text-slate-500 transition-transform duration-200 group-open:rotate-45"
                  >
                    +
                  </span>
                </summary>
                <p className="mt-2.5 max-w-[64ch] pr-8 text-[13px] leading-5 text-slate-500">
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </section>

        {/* Final call to action */}
        <section className="frame border-t border-white/[0.12] py-14">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">
                Start tracking your alliance
              </h2>
              <p className="mt-3 max-w-[48ch] text-[15px] leading-6 text-slate-400">
                Individual pass for players, team pass for staff. One Discord sign-in either way.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => scrollToId('pricing')}
                className={PRIMARY_BUTTON}
              >
                See pricing
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => signIn('server')}
                disabled={busy}
                className={SECONDARY_BUTTON}
              >
                Sign in
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.12]">
        <div className="frame py-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
            <p className="text-[13px] font-medium text-slate-100">Legends Assistant</p>
            <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2 text-[12.5px] text-slate-400">
              <a className="py-1 hover:text-slate-100" href="#individual-pass">
                Individual pass
              </a>
              <a className="py-1 hover:text-slate-100" href="#team-pass">
                Team pass
              </a>
              <a className="py-1 hover:text-slate-100" href="#pricing">
                Pricing
              </a>
              <Link className="py-1 hover:text-slate-100" href="/legal">
                Terms and privacy
              </Link>
              <Link className="py-1 hover:text-slate-100" href="/legal#refund">
                Refund policy
              </Link>
              <a className="py-1 break-words hover:text-slate-100" href={`mailto:${SUPPORT_EMAIL}`}>
                {SUPPORT_EMAIL}
              </a>
            </nav>
          </div>
          <p className="mt-6 border-t border-white/[0.08] pt-4 text-[11.5px] leading-5 text-slate-600">
            Community project. Not affiliated with Monster Legends or Socialpoint. ©{' '}
            {new Date().getFullYear()} Legends Assistant.
          </p>
        </div>
      </footer>
    </div>
  )
}
