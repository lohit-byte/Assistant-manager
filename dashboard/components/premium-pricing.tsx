'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, ArrowUpRight, Check, Loader2, Minus, Moon, Server, Sun } from 'lucide-react'
import { initializePaddle, type Paddle } from '@paddle/paddle-js'
import { load as loadCashfree } from '@cashfreepayments/cashfree-js'
import { Wordmark } from '@/components/brand'
import { ConfirmDialog, Modal } from '@/components/overlays'
import BuyButton from '@/components/player/buy-button'
import { beginDiscordSignIn } from '@/lib/auth-actions'
import { BOT_INVITE_URL, DISCORD_GUILD_ICON, TRIAL_DAYS } from '@/lib/constants'
import { parseMyGuilds, type MyGuild } from '@/lib/guild-access'
import {
  PLAYER_PLANS,
  PLAYER_PLAN_KEYS,
  playerYearlySavingsPercent,
} from '@/lib/player-pricing'
import { PRICING_PLANS, detectCurrency, formatPrice, type Currency, type PlanId } from '@/lib/pricing'
import { PLAN_CHANGE_CONFIRMATION_CODE } from '@/lib/stacking'
import {
  PLAYER_PASS_FEATURES,
  PLAN_COMPARISON,
  comparisonCell,
  serverPlan,
  serverPlanId,
  type BillingCadence,
  type ComparisonValue,
  type ServerTier,
} from '@/lib/plan-comparison'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/lib/theme'

const PRIMARY_BUTTON =
  'btn-paper btn-press inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border px-4 text-[14px] font-medium leading-5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'
const SECONDARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap border border-white/[0.24] px-4 text-[14px] font-medium leading-5 text-slate-100 transition-colors hover:border-white/[0.4] hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-60'
const TEXT_LINK =
  'inline-flex min-h-11 items-center gap-1.5 text-[14px] font-medium leading-5 text-slate-300 underline decoration-white/25 underline-offset-4 transition-colors hover:text-accent-500 hover:decoration-accent-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950'
const ICON_BUTTON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center border border-white/[0.14] text-slate-300 transition-colors hover:border-white/[0.3] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500'

const SERVER_CARDS = [
  {
    tier: 'free',
    name: 'Free',
    description: 'War tracking, setup and aliases for one team.',
  },
  {
    tier: 'team',
    name: 'Team',
    description: 'Every automation for one team.',
  },
  {
    tier: 'alliance',
    name: 'Alliance',
    description: 'Every automation for unlimited teams.',
  },
] as const

type SelectedPlan = { tier: ServerTier; cadence: BillingCadence; planId: PlanId }
type PendingChange = { guildId: string; guildName: string; planId: PlanId }

const COMPARISON_COLUMNS = [
  { key: 'free', label: 'Free', highlight: true },
  { key: 'team', label: 'Team', highlight: false },
  { key: 'alliance', label: 'Alliance', highlight: false },
  { key: 'player', label: 'Player Pass', highlight: false },
] as const

function parseServerPlanParam(value: string | null): { tier: ServerTier; cadence: BillingCadence } | null {
  const match = value?.match(/^(team|alliance)_(monthly|yearly)$/)
  if (!match) return null
  return {
    tier: match[1] as ServerTier,
    cadence: match[2] === 'monthly' ? 'month' : 'year',
  }
}

function cadenceSuffix(cadence: BillingCadence): string {
  return cadence === 'month' ? '/mo' : '/yr'
}

function ToggleGroup<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div>
      <p className="mono-label text-slate-400">{label}</p>
      <div
        role="group"
        aria-label={label}
        className="mt-2 inline-flex border border-white/[0.18]"
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
            className={`min-h-10 px-4 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500 ${
              value === option.value
                ? 'bg-accent-500 text-accent-ink'
                : 'text-slate-400 hover:text-slate-50'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function ComparisonMark({ value }: { value: ComparisonValue }) {
  const label = comparisonCell(value)
  if (typeof value === 'string') {
    return <span className="data-mono text-[10.5px] text-slate-100 sm:text-[12.5px]">{value}</span>
  }
  return (
    <span className="inline-flex items-center justify-center">
      {value ? (
        <Check className="h-4 w-4 text-accent-500" aria-hidden />
      ) : (
        <Minus className="h-4 w-4 text-slate-500" aria-hidden />
      )}
      <span className="sr-only">{label}</span>
    </span>
  )
}

export default function PremiumPricing({
  initialPlan = null,
  initialCadence = 'month',
}: {
  initialPlan?: string | null
  initialCadence?: BillingCadence
}) {
  const initialServer = parseServerPlanParam(initialPlan)
  const [cadence, setCadence] = useState<BillingCadence>(
    initialServer?.cadence ?? initialCadence,
  )
  const [currency, setCurrency] = useState<Currency>('USD')
  const [signedIn, setSignedIn] = useState(false)
  const [authPending, setAuthPending] = useState<string | null>(null)
  const [guilds, setGuilds] = useState<MyGuild[] | null>(null)
  const [guildsLoading, setGuildsLoading] = useState(false)
  const [guildsError, setGuildsError] = useState<string | null>(null)
  const [selectedPlan, setSelectedPlan] = useState<SelectedPlan | null>(null)
  const [serverDialogOpen, setServerDialogOpen] = useState(false)
  const [paying, setPaying] = useState<string | null>(null)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmChange, setConfirmChange] = useState<PendingChange | null>(null)
  const [paddle, setPaddle] = useState<Paddle | null>(null)
  const { resolved, setTheme } = useTheme()
  const autoOpened = useRef(false)

  const loadGuilds = useCallback(async () => {
    setGuildsLoading(true)
    setGuildsError(null)
    try {
      const response = await fetch('/api/guild/mine', { cache: 'no-store' })
      if (response.status === 401) {
        setSignedIn(false)
        return
      }
      if (!response.ok) throw new Error('Could not load your Discord servers. Try again.')
      setGuilds(parseMyGuilds(await response.json()))
    } catch (cause) {
      setGuildsError(
        cause instanceof Error ? cause.message : 'Could not load your Discord servers. Try again.',
      )
    } finally {
      setGuildsLoading(false)
    }
  }, [])

  useEffect(() => {
    setCurrency(detectCurrency())
  }, [])

  useEffect(() => {
    initializePaddle({
      environment: (process.env.NEXT_PUBLIC_PADDLE_ENV as 'sandbox' | 'production') || 'sandbox',
      token: process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN || '',
    })
      .then((instance) => {
        if (instance) setPaddle(instance)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let active = true
    const supabase = createClient()
    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return
      const hasSession = Boolean(data.session)
      setSignedIn(hasSession)
      if (hasSession) void loadGuilds()
    })
    return () => {
      active = false
    }
  }, [loadGuilds])

  // A server plan comes back from the landing card, or from the Discord sign-in it
  // triggered. Open the server picker once the visitor is signed in, never on a cold
  // landing where they have not asked to buy anything yet.
  useEffect(() => {
    if (!signedIn || autoOpened.current) return
    const parsed = parseServerPlanParam(initialPlan)
    if (!parsed) return
    autoOpened.current = true
    setCadence(parsed.cadence)
    setSelectedPlan({
      tier: parsed.tier,
      cadence: parsed.cadence,
      planId: serverPlanId(parsed.tier, parsed.cadence),
    })
    setServerDialogOpen(true)
  }, [signedIn, initialPlan])

  // The landing Player Pass card and the Player sign-in return both carry
  // `plan=player_pass`; keep the pass section in view instead of the server table.
  useEffect(() => {
    if (initialPlan !== 'player_pass') return
    document.getElementById('player-pass')?.scrollIntoView({ block: 'start' })
  }, [initialPlan])

  const signInTo = async (next: string, key: string) => {
    setAuthPending(key)
    setPaymentError(null)
    try {
      await beginDiscordSignIn('server', next)
    } catch (cause) {
      setPaymentError(
        cause instanceof Error ? cause.message : 'Could not reach Discord. Please try again.',
      )
    } finally {
      setAuthPending(null)
    }
  }

  const openServerPlan = (tier: ServerTier) => {
    const planId = serverPlanId(tier, cadence)
    if (!signedIn) {
      void signInTo(`/pricing?plan=${planId}&cadence=${cadence}`, tier)
      return
    }
    setPaymentError(null)
    setNotice(null)
    setConfirmChange(null)
    setSelectedPlan({ tier, cadence, planId })
    setServerDialogOpen(true)
    if (guilds === null && !guildsLoading) void loadGuilds()
  }

  const closeServerDialog = () => {
    if (paying) return
    setServerDialogOpen(false)
    setSelectedPlan(null)
    setPaymentError(null)
  }

  const runCheckout = async (
    guildId: string,
    planId: PlanId,
    confirmPlanChange = false,
  ) => {
    const plan = PRICING_PLANS.find((item) => item.id === planId)
    if (!plan) return
    setPaying(`${guildId}:${planId}`)
    setPaymentError(null)
    setConfirmChange(null)
    try {
      if (currency === 'INR') {
        const response = await fetch('/api/cashfree/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guildId, planId, currency, confirmPlanChange }),
        })
        const data = (await response.json().catch(() => ({}))) as {
          error?: string
          code?: string
          payment_session_id?: string
        }
        if (!response.ok || data.error) {
          if (data.code === PLAN_CHANGE_CONFIRMATION_CODE) {
            setConfirmChange({
              guildId,
              guildName: guilds?.find((item) => item.id === guildId)?.name ?? 'This server',
              planId,
            })
            setServerDialogOpen(false)
            return
          }
          throw new Error(data.error ?? 'Could not start checkout.')
        }
        if (!data.payment_session_id) throw new Error('Could not open checkout.')
        const cashfree = await loadCashfree({
          mode: process.env.NEXT_PUBLIC_CASHFREE_ENV === 'sandbox' ? 'sandbox' : 'production',
        })
        await cashfree.checkout({
          paymentSessionId: data.payment_session_id,
          redirectTarget: '_modal',
        })
        setServerDialogOpen(false)
        setSelectedPlan(null)
        setNotice(
          'Checkout opened. Complete the payment in the checkout window; the server plan updates automatically.',
        )
        return
      }

      if (!paddle) throw new Error('Paddle is still loading. Wait a moment and try again.')
      const response = await fetch('/api/paddle/guild-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guildId, planId, confirmPlanChange }),
      })
      const intent = (await response.json().catch(() => ({}))) as {
        error?: string
        code?: string
      } & Record<string, unknown>
      if (!response.ok || intent.error) {
        if (intent.code === PLAN_CHANGE_CONFIRMATION_CODE) {
          setConfirmChange({
            guildId,
            guildName: guilds?.find((item) => item.id === guildId)?.name ?? 'This server',
            planId,
          })
          setServerDialogOpen(false)
          return
        }
        throw new Error(intent.error ?? 'Could not start checkout.')
      }
      await paddle.Checkout.open({
        items: [{ priceId: plan.paddlePriceId, quantity: 1 }],
        customData: intent,
        settings: { successUrl: `${window.location.origin}/dashboard/${guildId}/billing` },
      })
      setServerDialogOpen(false)
      setSelectedPlan(null)
      setNotice(
        'Checkout opened. Complete the payment in the checkout window; the server plan updates automatically.',
      )
    } catch (cause) {
      setPaymentError(
        cause instanceof Error ? cause.message : 'Could not start checkout. Please try again.',
      )
    } finally {
      setPaying(null)
    }
  }

  const selectedCatalogue = selectedPlan
    ? PRICING_PLANS.find((item) => item.id === selectedPlan.planId)
    : null
  const selectedName = selectedCatalogue?.name ?? 'Server plan'
  const selectedPrice = selectedCatalogue
    ? formatPrice(selectedCatalogue.price[currency], currency)
    : ''

  return (
    <div className="relative min-h-screen overflow-x-clip text-slate-200">
      <header className="sticky top-0 z-40 border-b border-white/[0.12] bg-ink-950/85 backdrop-blur-xl">
        <div className="frame flex h-16 items-center justify-between gap-3">
          <Wordmark subtitle="War, race and maze alerts" />
          <nav aria-label="Plans" className="hidden items-center gap-6 md:flex">
            <a href="#servers" className="text-[13.5px] text-slate-400 transition-colors hover:text-accent-500">
              Servers
            </a>
            <a href="#player-pass" className="text-[13.5px] text-slate-400 transition-colors hover:text-accent-500">
              Player Pass
            </a>
          </nav>
          <div className="flex items-center gap-3">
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
                onClick={() => void signInTo('/pricing', 'header')}
                disabled={authPending !== null}
                className={`${SECONDARY_BUTTON} px-4 text-[13px]`}
              >
                {authPending === 'header' ? 'Opening Discord…' : 'Sign in'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="main">
        <section className="frame relative isolate pb-12 pt-14 sm:pt-20">
          <div className="winter-hero-glow" aria-hidden />
          <div className="winter-vignette" aria-hidden />
          <div className="relative z-10 max-w-[780px]">
            <p className="mono-label flex items-center gap-2 text-slate-400">
              <span aria-hidden className="inline-block h-px w-5 bg-accent-500" />
              Plans
            </p>
            <h1 className="display display-wide display-tight mt-4 text-[clamp(2.4rem,5vw,4.2rem)] text-slate-50">
              Free war tracking. <span className="text-accent-500">Paid autopilot.</span>
            </h1>
            <p className="mt-5 max-w-[62ch] text-[15px] leading-6 text-slate-300 sm:text-[16px]">
              Every server gets the war board, war reminders, aliases and one team in Discord for free.
              Add live board refreshes, warnings and race or maze tracking when you want them;
              Alliance adds unlimited teams. Player Pass covers
              solo maze and island alerts.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={PRIMARY_BUTTON}
              >
                {formatPrice(0, currency)} · Add to Discord
                <ArrowUpRight className="h-4 w-4" aria-hidden />
              </a>
              <a href="#servers" className={TEXT_LINK}>
                Compare plans
                <ArrowRight className="h-4 w-4" aria-hidden />
              </a>
            </div>
            <p className="mt-4 max-w-[70ch] text-[12.5px] leading-5 text-slate-300">
              Free forever for every server: war board, war reminders, aliases and one team in Discord.
              Every server gets a {TRIAL_DAYS}-day trial of the paid automations, and Player Pass starts with its
              own {TRIAL_DAYS}-day trial. No card required.
            </p>
          </div>
        </section>

        <section
          id="servers"
          className="frame scroll-mt-20 border-t border-white/[0.12] py-14 sm:py-20"
        >
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="mono-label text-slate-400">For server staff</p>
              <h2 className="display mt-3 text-[clamp(1.8rem,3.6vw,2.8rem)] text-slate-50">
                What every plan includes
              </h2>
            </div>
            <div className="flex flex-wrap items-end gap-6">
              <ToggleGroup
                label="Billing period"
                value={cadence}
                onChange={setCadence}
                options={[
                  { value: 'month', label: 'Monthly' },
                  { value: 'year', label: 'Yearly' },
                ]}
              />
              <ToggleGroup
                label="Currency"
                value={currency}
                onChange={setCurrency}
                options={[
                  { value: 'USD', label: 'USD $' },
                  { value: 'INR', label: 'INR ₹' },
                ]}
              />
            </div>
          </div>

          <p className="mt-4 max-w-[72ch] text-[13px] leading-5 text-slate-300">
            Prices below are for the selected billing period and currency. Paid plans include
            everything in Free.
          </p>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {SERVER_CARDS.map((card) => {
              const isFree = card.tier === 'free'
              const plan = isFree ? null : serverPlan(card.tier, cadence)
              const price = isFree
                ? formatPrice(0, currency)
                : formatPrice(plan!.price[currency], currency)
              const suffix = isFree ? '/mo' : cadenceSuffix(cadence)
              return (
                <div
                  key={card.tier}
                  className={`surface flex h-full flex-col p-5 ${
                    isFree ? 'border-l-2 border-l-accent-500' : ''
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[13px] font-medium text-slate-100">{card.name}</p>
                    {isFree ? (
                      <span className="mono-label text-accent-500">Always free</span>
                    ) : plan?.badge ? (
                      <span className="mono-label text-accent-500">{plan.badge}</span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 min-h-[40px] text-[12.5px] leading-5 text-slate-300">
                    {card.description}
                  </p>
                  <p className="mt-4 flex items-baseline gap-1">
                    <span className="data-mono text-[26px] leading-none text-slate-50">{price}</span>
                    <span className="mono-label text-slate-400">{suffix}</span>
                  </p>
                  <p className="mt-2 text-[12px] leading-5 text-slate-400">
                    {isFree ? 'No card. No expiry.' : `${TRIAL_DAYS}-day trial of every automation.`}
                  </p>
                  <div className="mt-auto pt-5">
                    {isFree ? (
                      <a
                        href={BOT_INVITE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`${PRIMARY_BUTTON} w-full`}
                      >
                        Add to Discord — free
                        <ArrowUpRight className="h-4 w-4" aria-hidden />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openServerPlan(card.tier)}
                        disabled={authPending !== null || paying !== null}
                        className={`${SECONDARY_BUTTON} w-full`}
                      >
                        {authPending === card.tier
                          ? 'Opening Discord…'
                          : `Choose ${card.name}`}
                        <ArrowRight className="h-4 w-4" aria-hidden />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {paymentError && !serverDialogOpen ? (
            <p
              role="alert"
              className="frost mt-4 px-4 py-3 text-[13px] leading-5 text-slate-200"
            >
              {paymentError}
            </p>
          ) : null}
          {notice ? (
            <p className="surface mt-4 px-4 py-3 text-[13px] leading-5 text-slate-300" role="status">
              {notice}
            </p>
          ) : null}

          <div
            role="region"
            aria-label="Plan comparison"
            tabIndex={0}
            className="surface mt-6 hidden overflow-x-auto sm:block"
          >
            <table className="w-full min-w-[600px] table-fixed border-collapse text-left">
              <caption className="sr-only">
                Plan comparison: Free, Team, Alliance and Player Pass.
              </caption>
              <colgroup>
                <col className="w-[30%]" />
                <col className="w-[17%]" />
                <col className="w-[17%]" />
                <col className="w-[17%]" />
                <col className="w-[19%]" />
              </colgroup>
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="px-4 py-3 text-[12px] font-medium text-slate-400"
                  >
                    Feature
                  </th>
                  {COMPARISON_COLUMNS.map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      className={`px-3 py-3 text-center text-[12px] font-medium text-slate-100 ${
                        column.highlight ? 'bg-accent-500/[0.05]' : ''
                      }`}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              {PLAN_COMPARISON.map((group) => (
                <tbody key={group.title}>
                  <tr>
                    <th
                      colSpan={5}
                      scope="colgroup"
                      className="border-t border-white/[0.12] px-4 pb-1 pt-5 text-left mono-label text-slate-400"
                    >
                      {group.title}
                    </th>
                  </tr>
                  {group.rows.map((row) => (
                    <tr key={row.label} className="border-t border-white/[0.06]">
                      <th
                        scope="row"
                        className="px-4 py-3 text-left text-[12.5px] font-normal leading-5 text-slate-200"
                      >
                        {row.label}
                      </th>
                      {COMPARISON_COLUMNS.map((column) => (
                        <td
                          key={column.key}
                          className={`px-3 py-3 text-center ${
                            column.highlight ? 'bg-accent-500/[0.04]' : ''
                          }`}
                        >
                          <ComparisonMark value={row[column.key]} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>

          <div className="surface mt-6 sm:hidden">
            <p className="border-b border-white/[0.12] px-4 py-3 text-[12px] font-medium text-slate-300">
              Compare all plans
            </p>
            {PLAN_COMPARISON.map((group) => (
              <div key={group.title}>
                <p className="mono-label px-4 pb-1 pt-4 text-slate-400">{group.title}</p>
                {group.rows.map((row) => (
                  <div key={row.label} className="border-t border-white/[0.06] px-4 py-3">
                    <p className="text-[12px] leading-5 text-slate-200">{row.label}</p>
                    <dl className="mt-2 grid grid-cols-4 gap-2 text-center">
                      {COMPARISON_COLUMNS.map((column) => (
                        <div key={column.key}>
                          <dt className="mono-label text-[9.5px] leading-4 text-slate-400">
                            {column.label}
                          </dt>
                          <dd className="mt-1 flex justify-center">
                            <ComparisonMark value={row[column.key]} />
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>

        <section
          id="player-pass"
          className="frame scroll-mt-20 border-t border-white/[0.12] py-14 sm:py-20"
        >
          <div className="surface grid gap-8 p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
            <div>
              <p className="mono-label text-slate-400">For solo players</p>
              <h2 className="display mt-3 text-[clamp(1.8rem,3.6vw,2.8rem)] text-slate-50">
                Player Pass
              </h2>
              <p className="mt-3 max-w-[54ch] text-[14px] leading-6 text-slate-300">
                Maze discount DMs and island skip pings, timed to you. It starts with a
                {' '}{TRIAL_DAYS}-day free trial, once per Discord account; after that it is paid
                monthly or yearly.
              </p>
              <ul className="mt-5 grid gap-2 sm:grid-cols-2">
                {PLAYER_PASS_FEATURES.map((item) => (
                  <li
                    key={item}
                    className="flex items-baseline gap-2 text-[13px] leading-5 text-slate-300"
                  >
                    <Check className="h-4 w-4 shrink-0 text-accent-500" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
              <div className="mt-6">
                <Link href="/player" className={PRIMARY_BUTTON}>
                  Start {TRIAL_DAYS}-day free trial
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
                <p className="mt-3 text-[12px] leading-5 text-slate-400">
                  No card needed for the trial. Already have a pass?{' '}
                  <Link
                    href="/player/hub"
                    className="underline decoration-white/20 underline-offset-4 transition-colors hover:text-slate-100"
                  >
                    Open your Player Hub
                  </Link>
                  .
                </p>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              {PLAYER_PLAN_KEYS.map((key) => {
                const plan = PLAYER_PLANS[key]
                const price = formatPrice(plan.prices[currency], currency)
                const suffix = cadenceSuffix(plan.cadence)
                const savings = playerYearlySavingsPercent(currency)
                return (
                  <div key={key} className="surface flex flex-col p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-[13px] font-medium text-slate-100">
                        {plan.cadence === 'month' ? 'Monthly' : 'Yearly'}
                      </p>
                      {plan.cadence === 'year' && savings > 0 ? (
                        <span className="mono-label text-accent-500">Save {savings}%</span>
                      ) : null}
                    </div>
                    <p className="mt-2 flex items-baseline gap-1">
                      <span className="data-mono text-[24px] leading-none text-slate-50">
                        {price}
                      </span>
                      <span className="mono-label text-slate-400">{suffix}</span>
                    </p>
                    <p className="mt-1.5 text-[12px] leading-5 text-slate-300">
                      {plan.description}
                    </p>
                    <div className="mt-auto pt-4">
                      <BuyButton
                        planKey={key}
                        currency={currency}
                        label={`Buy ${plan.cadence === 'month' ? 'monthly' : 'yearly'}`}
                        variant="secondary"
                        className="w-full"
                        signInNext="/pricing?plan=player_pass"
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </section>
      </main>

      <footer className="frame border-t border-white/[0.12] py-8 text-[12px] text-slate-400">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p>
            Legends Assistant · Community project. Not affiliated with Monster Legends or
            Socialpoint.
          </p>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-5">
            <Link href="/" className="transition-colors hover:text-slate-100">
              Home
            </Link>
            <Link href="/help" className="transition-colors hover:text-slate-100">
              Help
            </Link>
            <Link href="/legal" className="transition-colors hover:text-slate-100">
              Terms and privacy
            </Link>
          </nav>
        </div>
      </footer>

      <Modal
        open={serverDialogOpen}
        onClose={closeServerDialog}
        title="Which server?"
        description={
          selectedCatalogue
            ? `${selectedName} · ${selectedPrice}${cadenceSuffix(selectedPlan?.cadence ?? cadence)}`
            : 'Choose the server this plan is for.'
        }
        size="md"
      >
        <div>
          {paymentError ? (
            <p
              role="alert"
              className="mb-3 border border-warn-400/30 bg-warn-400/[0.06] px-3 py-2 text-[12.5px] leading-5 text-slate-200"
            >
              {paymentError}
            </p>
          ) : null}
          {guildsLoading || guilds === null ? (
            <p className="flex items-center gap-2 py-4 text-[13px] text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Loading your servers…
            </p>
          ) : guildsError ? (
            <div className="py-3">
              <p className="text-[13px] leading-5 text-slate-300">{guildsError}</p>
              <button
                type="button"
                onClick={() => void loadGuilds()}
                className={`${SECONDARY_BUTTON} mt-3`}
              >
                Try again
              </button>
            </div>
          ) : guilds.length === 0 ? (
            <div className="py-3">
              <p className="text-[13px] leading-6 text-slate-300">
                You are not in a server with Legends Assistant yet. Add the bot first, then come
                back to pick the server plan.
              </p>
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={`${PRIMARY_BUTTON} mt-3`}
              >
                Add to Discord — free
                <ArrowUpRight className="h-4 w-4" aria-hidden />
              </a>
            </div>
          ) : (
            <ul className="grid gap-2">
              {guilds.map((guild) => (
                <li key={guild.id}>
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedPlan) void runCheckout(guild.id, selectedPlan.planId)
                    }}
                    disabled={Boolean(paying)}
                    className="flex w-full items-center gap-3 border border-white/[0.12] px-3 py-3 text-left transition-colors hover:border-accent-500/60 hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 disabled:opacity-60"
                  >
                    {guild.icon ? (
                      <img
                        src={DISCORD_GUILD_ICON(guild.id, guild.icon)}
                        alt=""
                        className="h-8 w-8 shrink-0"
                      />
                    ) : (
                      <Server className="h-8 w-8 shrink-0 text-slate-400" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-slate-100">
                        {guild.name}
                      </span>
                      <span className="block text-[11.5px] text-slate-400">
                        {guild.is_staff ? 'Staff' : 'Member'}
                      </span>
                    </span>
                    {paying === `${guild.id}:${selectedPlan?.planId ?? ''}` ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    ) : (
                      <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4 text-[12px] leading-5 text-slate-400">
            Payment is handled by Paddle (USD) or Cashfree (INR). Your server plan updates
            automatically after payment.
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmChange !== null}
        onClose={() => setConfirmChange(null)}
        onConfirm={() => {
          if (!confirmChange) return
          void runCheckout(confirmChange.guildId, confirmChange.planId, true)
        }}
        title="Change this server's plan?"
        description={
          confirmChange
            ? `${confirmChange.guildName} already has an active plan. The new plan starts immediately; remaining paid time is converted into extra days on the new term, which can change when it ends.`
            : ''
        }
        confirmLabel="Continue to payment"
        loading={Boolean(paying)}
      />
    </div>
  )
}
