'use client'

import { useEffect, useRef, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { ArrowRight, ArrowUpRight, Check, Menu, Moon, Sun, X } from 'lucide-react'
import { beginDiscordSignIn, type SignInMode } from '@/lib/auth-actions'
import { useTheme } from '@/lib/theme'
import { BOT_INVITE_URL, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { formatPrice } from '@/lib/pricing'
import { FREE_PLAN } from '@/lib/plan-comparison'
import { hero, heroPreview, howitworks, pricingNote, FAQ } from '@/lib/marketing'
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

// Primary action: .btn-paper is the single CTA role. The winter skin turns it into
// the crimson gradient; the base theme keeps its paper slab. Never add a second
// solid accent colour here.
const PRIMARY_BUTTON =
  'btn-paper btn-press inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border px-4 text-[14px] font-medium leading-5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'

const SECONDARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border border-white/[0.24] px-4 text-[14px] font-medium leading-5 text-slate-100 transition-colors hover:border-white/[0.4] hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'

/** Quiet secondary action (the hero's "Add to Discord" link). Gold only on hover. */
const TEXT_LINK =
  'inline-flex min-h-11 items-center gap-1.5 text-[14px] font-medium leading-5 text-slate-300 underline decoration-white/25 underline-offset-4 transition-colors hover:text-accent-500 hover:decoration-accent-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950'

const ICON_BUTTON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center border border-white/[0.14] text-slate-300 transition-colors hover:border-white/[0.3] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500'



const indianRupee = (amount: number) => formatPrice(amount, 'INR')
const usDollar = (amount: number) => formatPrice(amount, 'USD')

function yearlySavePct(monthly: number, yearly: number): number {
  return Math.round((1 - yearly / (monthly * 12)) * 100)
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
  cta: string
  mode: SignInMode
  primary?: boolean
}

/**
 * Three plans on both billing toggles. Server plans unlock every server feature and
 * differ only in the number of teams (and team war channels) they can track.
 */
const PRICING_CARDS: Record<'month' | 'year', PricingCard[]> = {
  month: [
    {
      id: 'individual-monthly',
      name: 'Individual Pass',
      detail: 'For solo players',
      usd: 1.99,
      inr: 99,
      cadence: 'month',
      capacity: '1 player • Personal DM alerts for maze discounts, island skip timers & reminders',
      cta: 'Start 14-day free trial',
      mode: 'player',
    },
    {
      id: 'team-monthly',
      name: 'Team',
      detail: 'All server features for 1 team',
      usd: 3.99,
      inr: 299,
      cadence: 'month',
      capacity: '1 team • Full War Board, Race Tracker & Maze Schedule',
      cta: 'Start 14-day free trial',
      mode: 'server',
    },
    {
      id: 'alliance-monthly',
      name: 'Alliance',
      detail: 'All server features for unlimited teams',
      usd: 5.99,
      inr: 449,
      cadence: 'month',
      capacity: 'Unlimited teams • Full War Board, Race Tracker & Maze Schedule',
      tag: 'Best Value',
      cta: 'Start 14-day free trial',
      mode: 'server',
      primary: true,
    },
  ],
  year: [
    {
      id: 'individual-yearly',
      name: 'Individual Pass',
      detail: 'For solo players',
      usd: 14.99,
      inr: 699,
      cadence: 'year',
      capacity: '1 player • Personal DM alerts for maze discounts, island skip timers & reminders',
      cta: 'Start 14-day free trial',
      mode: 'player',
    },
    {
      id: 'team-yearly',
      name: 'Team',
      detail: 'All server features for 1 team',
      usd: 34,
      inr: 2499,
      cadence: 'year',
      capacity: '1 team • Full War Board, Race Tracker & Maze Schedule',
      cta: 'Start 14-day free trial',
      mode: 'server',
    },
    {
      id: 'alliance-yearly',
      name: 'Alliance',
      detail: 'All server features for unlimited teams',
      usd: 49,
      inr: 3499,
      cadence: 'year',
      capacity: 'Unlimited teams • Full War Board, Race Tracker & Maze Schedule',
      tag: 'Best Value',
      cta: 'Start 14-day free trial',
      mode: 'server',
      primary: true,
    },
  ],
}

/** Lightweight, CSS-only mocks for the race and maze preview tabs (no WebGL). */
function PreviewPanel({ kind }: { kind: 'race' | 'maze' }) {
  const tab = heroPreview.tabs.find((item) => item.id === kind)
  const rows =
    kind === 'race'
      ? [
          { label: 'Node 3 — DYP', value: '4 / 6 done', accent: true },
          { label: 'Node 4 — OFA', value: 'waiting', accent: false },
          { label: 'Ping schedule', value: 'every 60 min', accent: false },
        ]
      : [
          { label: 'Emperor island', value: '50% · 5h left', accent: true },
          { label: 'Progressive skip', value: 'DM 2 min after', accent: false },
          { label: 'Next maze', value: 'in 7 days', accent: false },
        ]
  return (
    <div className="surface flex flex-col gap-2 p-5">
      <p className="mono-label text-slate-400">{tab?.label ?? 'Preview'} · sample</p>
      <p className="text-[13px] leading-5 text-slate-300">{tab?.description}</p>
      <ul className="mt-1 divide-y divide-white/[0.08] border-t border-white/[0.08]">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center justify-between gap-4 py-2.5 text-[13px]">
            <span className="text-slate-300">{row.label}</span>
            <span className={row.accent ? 'data-mono text-accent-500' : 'data-mono text-slate-400'}>
              {row.value}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function Landing({ signedIn = false }: { signedIn?: boolean }) {
  const [pending, setPending] = useState<SignInMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [cadence, setCadence] = useState<'month' | 'year'>('month')
  const [previewTab, setPreviewTab] = useState<'war' | 'race' | 'maze'>('war')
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
    <div
      ref={rootRef}
      className="relative min-h-screen overflow-x-clip text-slate-200"
    >
      <header className="sticky top-0 z-40 border-b border-white/[0.12] bg-ink-950/85 backdrop-blur-xl">
        <div className="frame flex h-16 items-center justify-between gap-3">
          <Wordmark subtitle="War, race and maze alerts" />
          <nav aria-label="Sections" className="hidden items-center gap-7 lg:flex">
            {TOP_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="py-2 text-[13.5px] text-slate-400 transition-colors hover:text-accent-500"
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
              <Link href="/choose" className={`${SECONDARY_BUTTON} px-4 text-[13px]`}>
                Open app
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => signIn('server')}
                disabled={busy}
                className={`${SECONDARY_BUTTON} px-4 text-[13px]`}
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
            className="absolute inset-x-0 top-full border-b border-white/[0.12] bg-ink-950/95 shadow-panel backdrop-blur-xl lg:hidden"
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
        <section className="frame relative isolate pb-20 pt-16 sm:pt-24 lg:pb-28 lg:pt-28">
          {/* Gold bokeh / top glow. The global snow canvas floats over it. */}
          <div className="winter-hero-glow" aria-hidden />
          <div className="winter-vignette" aria-hidden />
          <div className="relative z-10 grid items-center gap-10 lg:grid-cols-2 lg:gap-12">
            <div>
              <p data-hero className="mono-label flex items-center gap-2 text-slate-400">
                <span aria-hidden className="inline-block h-px w-5 bg-accent-500" />
                Legends Assistant bot
              </p>
              <h1
                data-hero
                className="display display-wide display-tight mt-4 max-w-[20ch] text-[clamp(2.6rem,5.6vw,4.8rem)] text-slate-50"
              >
                {hero.title.slice(0, hero.title.length - hero.titleAccent.length)}
                <span className="text-accent-500">{hero.titleAccent}</span>
              </h1>
              <p
                data-hero
                className="mt-5 max-w-[52ch] text-[15px] leading-6 text-slate-300 sm:text-[16px]"
              >
                {hero.lede}
              </p>
              <div
                data-hero
                className="surface mt-6 border-l-2 border-l-accent-500 px-4 py-3"
              >
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="mono-label text-accent-500">Free plan</span>
                  <span className="data-mono text-[22px] leading-none text-slate-50">
                    {FREE_PLAN.priceLabel}
                  </span>
                  <span className="text-[12.5px] text-slate-300">No card. No expiry.</span>
                </p>
                <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  {FREE_PLAN.bullets.map((item) => (
                    <li
                      key={item}
                      className="flex items-baseline gap-1.5 text-[12.5px] leading-5 text-slate-300"
                    >
                      <Check className="h-3.5 w-3.5 shrink-0 text-accent-500" aria-hidden />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              {error ? (
                <p
                  role="alert"
                  className="frost mt-6 max-w-xl px-4 py-3 text-[13px] leading-5 text-slate-200"
                >
                  {error}
                </p>
              ) : null}
              <div data-hero className="mt-7 flex flex-wrap items-center gap-3">
                {signedIn ? (
                  <Link href="/choose" className={PRIMARY_BUTTON}>
                    Open dashboard
                    <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                ) : (
                  <a
                    href={BOT_INVITE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={PRIMARY_BUTTON}
                  >
                    {hero.primaryCta}
                    <ArrowUpRight className="h-4 w-4" aria-hidden />
                  </a>
                )}
                <Link href="/pricing" className={TEXT_LINK}>
                  {hero.secondaryCta}
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
              <p data-hero className="mt-4 text-[12.5px] leading-5 text-slate-300">
                {hero.trustStrip}
              </p>
              <div
                data-hero
                className="mt-8 flex flex-wrap gap-0 border-t border-white/[0.12] text-left"
              >
                <div className="mr-5 border-r border-white/[0.08] pr-5 pt-3">
                  <p className="mono-label">War board</p>
                  <p className="data-mono mt-1 text-[14px] text-slate-100">48 / 72 hours</p>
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
            <div data-hero className="relative min-w-0">
              <div
                aria-hidden
                className="pointer-events-none absolute -inset-5 bg-[radial-gradient(closest-side,var(--glow-gold),transparent)]"
              />
              <div className="frost relative flex flex-col gap-4 p-4 sm:p-5">
                <div role="tablist" aria-label="Sample preview" className="flex flex-wrap gap-2">
                  {heroPreview.tabs.map((tab) => {
                    const active = previewTab === tab.id
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setPreviewTab(tab.id as 'war' | 'race' | 'maze')}
                        className={`min-h-9 border px-3 text-[12.5px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 ${
                          active
                            ? 'border-accent-500 bg-accent-500 text-accent-ink'
                            : 'border-white/[0.18] text-slate-300 hover:border-white/[0.32] hover:text-slate-50'
                        }`}
                      >
                        {tab.label}
                      </button>
                    )
                  })}
                </div>
                <div className="transition-opacity duration-300">
                  {previewTab === 'war' ? <WarTimerPreview /> : <PreviewPanel kind={previewTab} />}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* How it works: invite, trial or free, then automation. */}
        <section data-reveal className="frame border-t border-white/[0.12] py-16 sm:py-20">
          <p className="mono-label text-slate-400">{howitworks.stamp}</p>
          <h2 className="display mt-3 max-w-[26ch] text-[clamp(1.8rem,3.6vw,2.8rem)] text-slate-50">
            {howitworks.title}
          </h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-3">
            {howitworks.steps.map((step) => (
              <li key={step.number} className="surface border-t-2 border-t-accent-500 p-5">
                <p className="data-mono text-[13px] text-accent-500">Step {step.number}</p>
                <p className="mt-2 text-[15px] font-medium text-slate-50">{step.title}</p>
                <p className="mt-1.5 text-[13px] leading-5 text-slate-300">{step.description}</p>
              </li>
            ))}
          </ol>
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
              <p className="mt-3 max-w-[52ch] text-[15px] leading-6 text-slate-300">
                War tracking is free for every server, forever. Automations and Player Pass start with a {TRIAL_DAYS}-day free trial — no card required.
              </p>
            </div>
            <p className="mono-label text-slate-400">USD and INR</p>
          </div>

          <div className="surface mt-8 grid gap-5 border-l-2 border-l-accent-500 p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
            <div>
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="mono-label text-accent-500">Free plan · Always free</span>
                <span className="data-mono text-[30px] leading-none text-slate-50">
                  {FREE_PLAN.priceLabel}
                </span>
                <span className="text-[12.5px] text-slate-300">No card. No expiry.</span>
              </p>
              <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5">
                {FREE_PLAN.bullets.map((item) => (
                  <li
                    key={item}
                    className="flex items-baseline gap-1.5 text-[12.5px] leading-5 text-slate-300"
                  >
                    <Check className="h-3.5 w-3.5 shrink-0 text-accent-500" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row lg:flex-col">
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={`${PRIMARY_BUTTON} w-full`}
              >
                Add to Discord — free
                <ArrowUpRight className="h-4 w-4" aria-hidden />
              </a>
              <Link href="/pricing" className={`${SECONDARY_BUTTON} w-full`}>
                Compare all plans
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>
          </div>

          <div className="mt-10 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h3 className="text-[15px] font-medium text-slate-50">Need it on autopilot?</h3>
              <p className="mt-1 max-w-[62ch] text-[13px] leading-5 text-slate-300">
                Every paid plan includes the Free plan, then adds automatic pings, reminders and race or maze tracking.
              </p>
            </div>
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
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {PRICING_CARDS[cadence].map((card) => {
              const monthly =
                card.cadence === 'year'
                  ? PRICING_CARDS.month.find((item) => item.name === card.name)
                  : undefined
              const save = monthly
                ? `Save ${yearlySavePct(monthly.usd, card.usd)}% USD · ${yearlySavePct(monthly.inr, card.inr)}% INR`
                : null
              return (
              <div key={card.id} className="surface flex h-full flex-col p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-[13px] font-medium text-slate-100">{card.name}</p>
                  {card.tag ? <span className="mono-label text-accent-500">{card.tag}</span> : null}
                </div>
                <p className="mt-1.5 min-h-[40px] text-[12.5px] leading-5 text-slate-300">
                  {card.detail}
                </p>
                <p className="mt-4 flex items-baseline gap-1">
                  <span className="data-mono text-[26px] leading-none text-slate-50">
                    {usDollar(card.usd)}
                  </span>
                  <span className="mono-label text-slate-400">
                    /{card.cadence === 'month' ? 'mo' : 'yr'}
                  </span>
                </p>
                <p className="data-mono mt-1 text-[12.5px] text-slate-300">
                  {indianRupee(card.inr)}/{card.cadence === 'month' ? 'mo' : 'yr'}
                </p>
                <p className="mt-2 text-[12.5px] leading-5 text-slate-300">{card.capacity}</p>
                {save ? (
                  <p className="mt-1 text-[11.5px] leading-4 text-slate-400">{save}</p>
                ) : null}
                <div className="mt-auto pt-5">
                  {card.mode === 'player' ? (
                    <button
                      type="button"
                      onClick={() => signIn(card.mode)}
                      disabled={busy}
                      className={`${card.primary ? PRIMARY_BUTTON : SECONDARY_BUTTON} w-full`}
                    >
                      {pending === card.mode ? 'Opening Discord…' : card.cta}
                      <ArrowRight className="h-4 w-4" aria-hidden />
                    </button>
                  ) : (
                    <Link
                      href={`/pricing?plan=${card.name.toLowerCase()}_${card.cadence === 'month' ? 'monthly' : 'yearly'}&cadence=${card.cadence}`}
                      className={`${card.primary ? PRIMARY_BUTTON : SECONDARY_BUTTON} w-full`}
                    >
                      {card.cta}
                      <ArrowRight className="h-4 w-4" aria-hidden />
                    </Link>
                  )}
                </div>
              </div>
              )
            })}
          </div>

          <p className="mt-6 max-w-[78ch] border-t border-white/[0.08] pt-4 text-[12.5px] leading-6 text-slate-300">
            {pricingNote}
          </p>
        </section>

        {/* Questions */}
        <section
          id="questions"
          data-reveal
          className="frame scroll-mt-20 border-t border-white/[0.12] py-20 lg:py-28"
        >
          <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">Questions</h2>
          <div className="frost mt-8 px-4 sm:px-5">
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
                <p className="mt-2.5 max-w-[64ch] pr-8 text-[13.5px] leading-6 text-slate-300">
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
          <div className="frost relative overflow-hidden p-6 sm:p-8 lg:p-10">
            <div
              aria-hidden
              className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 bg-[radial-gradient(closest-side,var(--glow-gold),transparent)]"
            />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="display text-[clamp(2rem,4vw,3.2rem)] text-slate-50">
                Start tracking your team
              </h2>
              <p className="mt-3 max-w-[48ch] text-[15px] leading-6 text-slate-300">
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
              <Link className="py-1 hover:text-slate-100" href="/help">
                Help and guides
              </Link>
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
          <p className="mt-6 border-t border-white/[0.08] pt-4 text-[11.5px] leading-5 text-slate-400">
            Community project. Not affiliated with Monster Legends or Socialpoint. ©{' '}
            {new Date().getFullYear()} Legends Assistant.
          </p>
        </div>
      </footer>
    </div>
  )
}
