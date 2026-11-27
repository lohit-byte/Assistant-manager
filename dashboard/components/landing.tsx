'use client'

import { useEffect, useRef, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { ArrowRight, ArrowUpRight, Menu, Moon, Sun, X } from 'lucide-react'
import { beginDiscordSignIn, type SignInMode } from '@/lib/auth-actions'
import { useTheme } from '@/lib/theme'
import { BOT_INVITE_URL, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { PLAYER_PLANS, playerYearlySavingsPercent } from '@/lib/player-pricing'
import { PRICING_PLANS, UNLIMITED_TEAMS, formatPrice } from '@/lib/pricing'
import { Wordmark } from '@/components/brand'
import { WarTimerPreview } from '@/components/landing-war-timer'
import { AudienceAndWalkthrough } from '@/components/landing-audience'

/**
 * The public page.
 *
 * One war timer hero, the two doors (individuals / server), the server walkthrough with the race
 * tracker inside it, then every price and the questions. All prices come from the billing
 * catalogues, never from this file.
 */

type NavItem = {
  label: string
  href: string
}

const NAV_ITEMS: NavItem[] = [
  { label: 'For individuals', href: '#features' },
  { label: 'For server', href: '#features' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'Questions', href: '#questions' },
]

/** The links visible in the bar from lg up; the menu holds the rest. */
const TOP_LINKS = [
  { label: 'Features', href: '#features' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'Questions', href: '#questions' },
] as const

const PRIMARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border border-accent-500 bg-accent-500 px-4 text-[14px] font-medium leading-5 text-accent-ink transition-colors hover:border-accent-600 hover:bg-accent-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'

const SECONDARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border border-white/[0.24] px-4 text-[14px] font-medium leading-5 text-slate-100 transition-colors hover:border-white/[0.4] hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'

const ICON_BUTTON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center border border-white/[0.14] text-slate-300 transition-colors hover:border-white/[0.3] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500'

const FAQ = [
  {
    q: 'What does the 7-day trial include?',
    a: `Every alert and the whole dashboard — war board, race tracker and maze schedule — for ${TRIAL_DAYS} days from your first Discord sign-in. No card is asked for, and nothing charges on its own.`,
  },
  {
    q: 'How does the race tracker work?',
    a: 'Staff start each node from the race sheet. Players type !dyp done to count themselves, and the bot pings awake players every minute until the DYP target is met. Quiet hours and !ignore 2h apply to every ping. The bot never reads the game and never plays it.',
  },
  {
    q: 'Which parts of the game does it track?',
    a: 'Team Wars, the race (nodes, DYP, OFA and JE), maze island discounts, Progressive Islands skips and player aliases.',
  },
  {
    q: 'Which Discord permissions does it need?',
    a: 'Identify and guilds, so sign-in can list the servers you manage. The dashboard does not read messages or member data, and the bot reads only the channel it is set to track.',
  },
  {
    q: 'Does the bot play the game for me?',
    a: 'No. It tracks what you and your staff report in Discord: attacks, absences, race check-ins and maze timings. It does not automate gameplay.',
  },
] as const

const indianRupee = (amount: number) => formatPrice(amount, 'INR')
const usDollar = (amount: number) => formatPrice(amount, 'USD')

const PLAYER_MONTHLY = PLAYER_PLANS.player_monthly
const PLAYER_YEARLY = PLAYER_PLANS.player_yearly
const PLAYER_USD_SAVING = playerYearlySavingsPercent('USD')
const PLAYER_INR_SAVING = playerYearlySavingsPercent('INR')

const STARTER_MONTHLY = PRICING_PLANS.find((plan) => plan.id === 'starter_monthly') ?? PRICING_PLANS[0]
const PRO_MONTHLY = PRICING_PLANS.find((plan) => plan.id === 'pro_monthly') ?? PRICING_PLANS[1]
const ELITE_YEARLY = PRICING_PLANS.find((plan) => plan.id === 'elite_yearly') ?? PRICING_PLANS[2]
const ELITE_USD_SAVING = Math.round((1 - ELITE_YEARLY.price.USD / (PRO_MONTHLY.price.USD * 12)) * 100)
const ELITE_INR_SAVING = Math.round((1 - ELITE_YEARLY.price.INR / (PRO_MONTHLY.price.INR * 12)) * 100)

const planCapacity = (plan: (typeof PRICING_PLANS)[number]) => {
  if (plan.max_teams >= UNLIMITED_TEAMS) return 'Unlimited teams'
  if (plan.max_teams === 1) return 'One team'
  return `Up to ${plan.max_teams} teams`
}

type PricingCard = {
  id: string
  name: string
  detail: string
  usd: number
  inr: number
  cadence: 'month' | 'year'
  capacity: string
  tag?: string
  save?: string
  mode: SignInMode
}

/** One row of equal cards per billing period; every figure comes from the catalogues. */
const PRICING_CARDS: Record<'month' | 'year', PricingCard[]> = {
  month: [
    {
      id: 'individual-monthly',
      name: 'Individual pass',
      detail: 'One player. Maze discount and island skip DMs.',
      usd: PLAYER_MONTHLY.prices.USD,
      inr: PLAYER_MONTHLY.prices.INR,
      cadence: 'month',
      capacity: 'One player',
      mode: 'player',
    },
    {
      id: 'starter-monthly',
      name: 'Starter team',
      detail: 'War board, race tracker and maze schedule for one team.',
      usd: STARTER_MONTHLY.price.USD,
      inr: STARTER_MONTHLY.price.INR,
      cadence: 'month',
      capacity: planCapacity(STARTER_MONTHLY),
      mode: 'server',
    },
    {
      id: 'pro-monthly',
      name: 'Pro team',
      detail: 'The same board for up to 3 teams.',
      usd: PRO_MONTHLY.price.USD,
      inr: PRO_MONTHLY.price.INR,
      cadence: 'month',
      capacity: planCapacity(PRO_MONTHLY),
      tag: 'Best value',
      mode: 'server',
    },
  ],
  year: [
    {
      id: 'individual-yearly',
      name: 'Individual pass',
      detail: 'One player. A full year of maze and island DMs.',
      usd: PLAYER_YEARLY.prices.USD,
      inr: PLAYER_YEARLY.prices.INR,
      cadence: 'year',
      capacity: 'One player',
      save: `Saves ${PLAYER_USD_SAVING}% vs monthly (${PLAYER_INR_SAVING}% in INR).`,
      mode: 'player',
    },
    {
      id: 'elite-yearly',
      name: 'Elite team',
      detail: 'War board, race tracker and maze schedule for unlimited teams.',
      usd: ELITE_YEARLY.price.USD,
      inr: ELITE_YEARLY.price.INR,
      cadence: 'year',
      capacity: 'Unlimited teams',
      tag: 'Best value',
      save: `Saves ${ELITE_USD_SAVING}% vs paying monthly (${ELITE_INR_SAVING}% in INR).`,
      mode: 'server',
    },
  ],
}

export default function Landing({ signedIn = false }: { signedIn?: boolean }) {
  const [pending, setPending] = useState<SignInMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [cadence, setCadence] = useState<'month' | 'year'>('month')
  const { resolved, setTheme } = useTheme()
  const menuRef = useRef<HTMLDivElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  // Landing-only motion: one hero entrance, one reveal per below-the-fold block.
  // In-app routes never import GSAP. matchMedia keeps reduced-motion users static.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    gsap.registerPlugin(ScrollTrigger)
    const mm = gsap.matchMedia()
    const ctx = gsap.context(() => {
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.from('[data-hero]', {
          y: 14,
          opacity: 0,
          duration: 0.65,
          stagger: 0.08,
          ease: 'power3.out',
        })
        gsap.utils.toArray<HTMLElement>('[data-reveal]').forEach((el) => {
          gsap.from(el, {
            y: 20,
            opacity: 0,
            duration: 0.7,
            ease: 'power3.out',
            scrollTrigger: { trigger: el, start: 'top 85%', once: true },
          })
        })
      })
    }, root)
    return () => {
      mm.revert()
      ctx.revert()
    }
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('error')) {
      setError('Discord sign-in did not complete. Please try again.')
    }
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

  const scrollToId = (id: string) => {
    window.requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  const onNavClick = (event: MouseEvent<HTMLAnchorElement>, item: NavItem) => {
    event.preventDefault()
    setMenuOpen(false)
    window.history.replaceState(null, '', item.href)
    scrollToId(item.href.slice(1))
  }

  return (
    <div ref={rootRef} className="relative min-h-screen overflow-x-clip bg-ink-950 text-slate-200">
      <header className="sticky top-0 z-40 border-b border-white/[0.12] bg-ink-950">
        <div className="frame flex h-16 items-center justify-between gap-3">
          <Wordmark subtitle="War, race and maze alerts" />
          <nav aria-label="Sections" className="hidden items-center gap-7 lg:flex">
            {TOP_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="py-2 text-[13.5px] text-slate-400 transition-colors hover:text-accent-400"
              >
                {item.label}
              </a>
            ))}
          </nav>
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
            {signedIn ? (
              <Link href="/choose" className={`${PRIMARY_BUTTON} px-4 text-[13px]`}>
                Open app
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => signIn('server')}
                disabled={busy}
                className={`${PRIMARY_BUTTON} px-4 text-[13px]`}
              >
                Sign in
              </button>
            )}
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className={`${ICON_BUTTON} lg:hidden`}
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
            className="absolute inset-x-0 top-full border-b border-white/[0.12] bg-ink-950 shadow-panel lg:hidden"
          >
            <nav aria-label="Main" className="frame py-2">
              <ul className="grid sm:flex sm:flex-wrap sm:items-center sm:gap-x-8">
                {NAV_ITEMS.map((item) => (
                  <li key={item.label}>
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
                  {signedIn ? (
                    <Link
                      href="/choose"
                      className="flex min-h-11 w-full items-center text-[15px] font-medium text-slate-50 sm:w-auto sm:text-[13.5px]"
                    >
                      Open app
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={() => signIn('server')}
                      disabled={busy}
                      className="flex min-h-11 w-full items-center text-[15px] font-medium text-slate-50 sm:w-auto sm:text-[13.5px]"
                    >
                      Sign in
                    </button>
                  )}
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
        {/* Hero: the war timer is the focus and it responds (phase, pause, log an attack). */}
        <section className="frame pb-20 pt-16 sm:pt-24 lg:pb-28 lg:pt-28">
          <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-12">
            <div>
              <p data-hero className="mono-label flex items-center gap-2 text-slate-400">
                <span aria-hidden className="inline-block h-px w-5 bg-accent-500" />
                Legends Assistant bot
              </p>
              <h1
                data-hero
                className="display display-tight mt-4 max-w-[23ch] text-[clamp(2.3rem,5vw,4rem)] text-slate-50"
              >
                Track team wars, race and get maze alerts in Discord
              </h1>
              <p
                data-hero
                className="mt-5 max-w-[52ch] text-[15px] leading-6 text-slate-400 sm:text-[16px]"
              >
                The 48-hour war board is the home screen. The race tracker counts every node with
                DYP pings, and maze discount and island skip alerts arrive as DMs.
              </p>
              {error ? (
                <p
                  role="alert"
                  className="mt-6 max-w-xl border border-white/[0.24] px-4 py-3 text-[13px] leading-5 text-slate-200"
                >
                  {error}
                </p>
              ) : null}
              <div
                data-hero
                className="mt-8 flex flex-wrap gap-0 border-t border-white/[0.12] text-left"
              >
                <div className="mr-5 border-r border-white/[0.08] pr-5 pt-3">
                  <p className="mono-label">War board</p>
                  <p className="data-mono mt-1 text-[14px] text-slate-100">48 hours</p>
                </div>
                <div className="mr-5 border-r border-white/[0.08] pr-5 pt-3">
                  <p className="mono-label">Race tracker</p>
                  <p className="data-mono mt-1 text-[14px] text-slate-100">DYP nodes</p>
                </div>
                <div className="pt-3">
                  <p className="mono-label">Maze schedule</p>
                  <p className="data-mono mt-1 text-[14px] text-slate-100">7 days</p>
                </div>
              </div>
            </div>
            <div data-hero>
              <WarTimerPreview />
            </div>
          </div>
        </section>

        <AudienceAndWalkthrough />

        {/* Pricing: one billing toggle, one row of equal cards */}
        <section
          id="pricing"
          data-reveal
          className="frame scroll-mt-20 border-t border-white/[0.12] py-20 lg:py-28"
        >
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">Pricing</h2>
              <p className="mt-3 max-w-[52ch] text-[15px] leading-6 text-slate-400">
                Every plan starts with a {TRIAL_DAYS}-day free trial. No card required.
              </p>
            </div>
            <p className="mono-label text-slate-500">USD and INR</p>
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
            <div
              role="group"
              aria-label="Billing period"
              className="inline-flex border border-white/[0.18]"
            >
              {(['month', 'year'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={cadence === option}
                  onClick={() => setCadence(option)}
                  className={`min-h-10 px-4 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500 ${
                    cadence === option
                      ? 'bg-accent-500 text-accent-ink'
                      : 'text-slate-400 hover:text-slate-50'
                  }`}
                >
                  {option === 'month' ? 'Monthly' : 'Yearly'}
                </button>
              ))}
            </div>
            <p className="mono-label text-slate-500">
              Yearly saves up to {Math.max(PLAYER_USD_SAVING, ELITE_USD_SAVING)}%
            </p>
          </div>

          <div
            className={`mt-5 grid gap-4 sm:grid-cols-2 ${
              cadence === 'month' ? 'lg:grid-cols-3' : 'lg:grid-cols-2'
            }`}
          >
            {PRICING_CARDS[cadence].map((card) => (
              <div key={card.id} className="surface flex h-full flex-col p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-[13px] font-medium text-slate-100">{card.name}</p>
                  {card.tag ? <span className="mono-label text-accent-400">{card.tag}</span> : null}
                </div>
                <p className="mt-1.5 min-h-[40px] text-[12.5px] leading-5 text-slate-500">
                  {card.detail}
                </p>
                <p className="mt-4 flex items-baseline gap-1">
                  <span className="data-mono text-[28px] leading-none text-slate-50">
                    {usDollar(card.usd)}
                  </span>
                  <span className="mono-label text-slate-500">/{card.cadence}</span>
                </p>
                <p className="data-mono mt-1 text-[12.5px] text-slate-400">
                  {indianRupee(card.inr)}/{card.cadence}
                </p>
                <p className="mt-2 text-[12.5px] leading-5 text-slate-400">{card.capacity}</p>
                {card.save ? (
                  <p className="mt-1 text-[11.5px] leading-4 text-slate-500">{card.save}</p>
                ) : null}
                <div className="mt-auto pt-5">
                  <button
                    type="button"
                    onClick={() => signIn(card.mode)}
                    disabled={busy}
                    className={`${PRIMARY_BUTTON} w-full`}
                  >
                    {pending === card.mode ? 'Opening Discord…' : 'Start free trial'}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <p className="mt-6 max-w-[70ch] text-[12px] leading-5 text-slate-500">
            Billing shows the exact amount before you pay, and the trial never asks for a card.
          </p>
        </section>

        {/* Questions */}
        <section
          id="questions"
          data-reveal
          className="frame scroll-mt-20 border-t border-white/[0.12] py-20 lg:py-28"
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
        <section
          data-reveal
          className="frame border-t border-white/[0.12] py-20 lg:py-28"
        >
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">
                Start tracking your team
              </h2>
              <p className="mt-3 max-w-[48ch] text-[15px] leading-6 text-slate-400">
                War board, race nodes and maze alerts — one Discord sign-in either way.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {signedIn ? (
                <Link href="/choose" className={PRIMARY_BUTTON}>
                  Open app
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => signIn('server')}
                  disabled={busy}
                  className={PRIMARY_BUTTON}
                >
                  Sign in
                </button>
              )}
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
        </section>
      </main>

      <footer className="border-t border-white/[0.12]">
        <div className="frame py-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
            <p className="text-[13px] font-medium text-slate-100">Legends Assistant</p>
            <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2 text-[12.5px] text-slate-400">
              <a className="py-1 hover:text-slate-100" href="#features">
                Individual pass
              </a>
              <a className="py-1 hover:text-slate-100" href="#features">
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
