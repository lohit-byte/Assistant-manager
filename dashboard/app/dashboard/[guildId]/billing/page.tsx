'use client'

import { useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { Check, Loader2, Mail } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { useToast } from '@/lib/toast'
import {
  Alert,
  Card,
  CardBody,
  CardHeader,
  PageHeader,
  ProgressBar,
  buttonClass,
} from '@/components/ui'
import { StaffOnlyPanel } from '@/components/staff-only'
import { formatDate, toDate } from '@/lib/format'
import {
  PRICING_PLANS,
  PLAN_FEATURES,
  formatPrice,
  detectCurrency,
  perMonthPrice,
  yearlySavings,
  Currency,
} from '@/lib/pricing'
import { TRIAL_DAYS } from '@/lib/constants'
import { effectiveTeamLimit, isPremiumActive, planLabel, teamLimitLabel } from '@/lib/plans'
import { load as loadCashfree } from '@cashfreepayments/cashfree-js'
import { initializePaddle, Paddle } from '@paddle/paddle-js'

const linkClass =
  'text-slate-300 underline decoration-white/[0.2] underline-offset-4 transition-colors hover:text-slate-100'

function formatRemainingTime(endDate: Date | null) {
  if (!endDate) return 'Unknown'
  const diff = endDate.getTime() - Date.now()
  if (diff <= 0) return 'Expired'

  const days = Math.floor(diff / (1000 * 60 * 60 * 24))
  if (days > 30) {
    const months = Math.floor(days / 30)
    return `${months} month${months > 1 ? 's' : ''}`
  }
  return `${days} day${days !== 1 ? 's' : ''}`
}

export default function BillingPage() {
  const { isStaff } = useGuild()
  if (!isStaff) return <StaffOnlyPanel area="Billing" />
  return <BillingContent />
}

function BillingContent() {
  const params = useParams()
  const searchParams = useSearchParams()
  const guildId = params.guildId as string
  const { guild, refresh } = useGuild()

  const [currency, setCurrency] = useState<Currency>('USD')
  const [loadingPlan, setLoadingPlan] = useState<string | null>(null)
  const [paddle, setPaddle] = useState<Paddle | null>(null)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const toast = useToast()
  // Keeps the checkout-return toast to one, even while the polling refresh re-renders.
  const paymentToastShown = useRef(false)

  // Initialize Paddle for USD payments
  useEffect(() => {
    initializePaddle({
      environment: (process.env.NEXT_PUBLIC_PADDLE_ENV as 'sandbox' | 'production') || 'sandbox',
      token: process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN || '',
    })
      .then((paddleInstance) => {
        if (paddleInstance) setPaddle(paddleInstance)
      })
      .catch((err) => {
        console.error('Paddle failed to initialize:', err)
      })
  }, [])

  useEffect(() => {
    setCurrency(detectCurrency())
    if (searchParams.get('order_id')) {
      refresh()
    }
  }, [searchParams, refresh])

  const status = guild?.premium_status ?? 'expired'
  const premiumEnd = toDate(guild?.premium_ends_at)
  const isPremium = isPremiumActive(guild ?? {})
  const isTrial = status === 'trial'
  const trialEnd = toDate(guild?.trial_ends_at)
  const teamLimit = effectiveTeamLimit(guild ?? {})
  const activePlanLabel = planLabel(guild ?? {})

  // Auto-polling for Cashfree webhook delay (only if returning from checkout)
  useEffect(() => {
    if (!searchParams.get('order_id') || isPremium) return
    const id = setInterval(() => {
      void refresh()
    }, 3000)
    const stop = setTimeout(() => {
      clearInterval(id)
    }, 30000)
    return () => {
      clearInterval(id)
      clearTimeout(stop)
    }
  }, [searchParams, isPremium, refresh])

  // Confirm the paid upgrade exactly once when the checkout redirect brings the user back.
  useEffect(() => {
    if (paymentToastShown.current) return
    if (!searchParams.get('order_id') || !isPremium) return
    paymentToastShown.current = true
    toast.success(
      'Payment received — premium is active.',
      'The bot keeps running — nothing else is needed.',
    )
  }, [isPremium, searchParams, toast])

  let daysLeft = 0
  let trialExpired = false
  if (isTrial && trialEnd) {
    daysLeft = Math.max(0, Math.ceil((trialEnd.getTime() - Date.now()) / 86_400_000))
    if (daysLeft <= 0) trialExpired = true
  }

  // Price-anchor baseline: what the same year would cost on the monthly plan.
  const proMonthlyPrice =
    PRICING_PLANS.find((plan) => plan.id === 'pro_monthly')?.price[currency] ?? 0

  const supportEmail = 'warbot.support@gmail.com'
  const supportHref = `mailto:${supportEmail}?subject=Billing%20Enquiry%20for%20Server%20${guildId}`

  // Checkout failures stay on the page: staff needs the next step, not a browser alert.
  const paymentErrorAlert = paymentError ? (
    <Alert
      tone="red"
      title="Checkout could not start"
      className="mb-4"
      onDismiss={() => setPaymentError(null)}
    >
      {paymentError} Try again in a moment. If it still fails, email{' '}
      <a href={supportHref} className={linkClass}>
        {supportEmail}
      </a>{' '}
      with your server ID ({guildId}).
    </Alert>
  ) : null

  const handlePayment = async (plan: (typeof PRICING_PLANS)[0]) => {
    setLoadingPlan(plan.id)
    setPaymentError(null)
    try {
      if (currency === 'INR') {
        // --- CASHFREE FLOW (INDIA) ---
        const res = await fetch('/api/cashfree/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guildId, planId: plan.id, currency }),
        })

        const data = await res.json()
        if (data.error) throw new Error(data.error)

        const cashfree = await loadCashfree({ mode: 'production' })

        cashfree.checkout({
          paymentSessionId: data.payment_session_id,
          redirectTarget: '_modal',
        })
      } else {
        // --- PADDLE FLOW (GLOBAL) ---
        if (!paddle) throw new Error('Paddle is still loading. Wait a moment and try again.')

        paddle.Checkout.open({
          items: [{ priceId: plan.paddlePriceId, quantity: 1 }],
          customData: { guildId: guildId, planId: plan.id }, // Passes the server ID to the webhook
        })
      }
    } catch (error) {
      console.error('Payment failed:', error)
      setPaymentError(error instanceof Error ? error.message : 'Could not start checkout.')
    } finally {
      setLoadingPlan(null)
    }
  }

  const trialActive = isTrial && !trialExpired
  const paused = !isPremium && !trialActive

  const stateRows: Array<{ label: string; value: string }> = isPremium
    ? [
        { label: 'Plan', value: activePlanLabel },
        { label: 'Teams', value: teamLimitLabel(teamLimit) },
        { label: 'Expires', value: premiumEnd ? formatDate(premiumEnd) : 'Lifetime access' },
        { label: 'Reminders', value: '3 days and 1 day before' },
        { label: 'After expiry', value: 'Tracking pauses, data kept' },
      ]
    : trialActive
      ? [
          { label: 'Today', value: `${daysLeft} of ${TRIAL_DAYS} days left` },
          { label: 'Reminders', value: '3 days and 1 day before the end' },
          { label: formatDate(trialEnd), value: 'Trial ends, tracking pauses' },
          { label: 'After the trial', value: 'Teams, aliases, settings and history kept' },
          { label: 'Any time', value: 'Pick a plan, tracking continues' },
        ]
      : [
          { label: 'Bot', value: 'Paused' },
          { label: 'War timers', value: 'Off' },
          { label: 'Maze pings', value: 'Off' },
          { label: 'Teams, aliases, history', value: 'Kept' },
          { label: 'Paused since', value: premiumEnd ? formatDate(premiumEnd) : 'No paid term' },
        ]

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Billing"
        actions={
          <a href={supportHref} className={buttonClass('secondary', 'sm')}>
            <Mail className="h-4 w-4" />
            Contact support
          </a>
        }
      />

      {paymentErrorAlert}

      <Card className="mb-4">
        <CardBody className="flex flex-col gap-5 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="mono-label">{trialActive ? 'Trial' : 'Plan'}</p>
            <p className="mt-1 text-[17px] leading-6 text-slate-100">
              {isPremium ? activePlanLabel : trialActive ? 'Free trial' : 'Paused'}
            </p>
            <p className="mt-1 text-[12.5px] leading-5 text-slate-400">
              {isPremium
                ? `${teamLimitLabel(teamLimit)} team${teamLimit === 1 ? '' : 's'}${
                    premiumEnd
                      ? ` · active until ${formatDate(premiumEnd)} · ${formatRemainingTime(premiumEnd)} left`
                      : ' · lifetime access'
                  }`
                : trialActive
                  ? `${daysLeft} of ${TRIAL_DAYS} days left · ends ${formatDate(trialEnd)}`
                  : premiumEnd
                    ? `Tracking paused since ${formatDate(premiumEnd)}`
                    : 'Tracking is paused for this server'}
            </p>
            {paused ? (
              <button
                type="button"
                onClick={() =>
                  document.getElementById('pricing-plans')?.scrollIntoView({ behavior: 'smooth' })
                }
                className={buttonClass('secondary', 'sm', 'mt-3')}
              >
                Choose a plan
              </button>
            ) : null}
          </div>
          {trialActive ? (
            <div className="w-full shrink-0 sm:w-56">
              <ProgressBar
                value={daysLeft}
                max={TRIAL_DAYS}
                tone="slate"
                label="Trial days left"
              />
            </div>
          ) : null}
        </CardBody>
      </Card>

      {trialActive && daysLeft <= 2 ? (
        <Alert
          tone="red"
          className="mb-4"
          title={`Trial ends in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
        >
          Tracking and maze pings stop on {formatDate(trialEnd)}. War and maze history is kept.
        </Alert>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-3">
          <p className="mono-label">Plans</p>
          <div id="pricing-plans" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <PlanGrid
              currency={currency}
              loadingPlan={loadingPlan}
              isPremium={isPremium}
              teamLimit={teamLimit}
              proMonthlyPrice={proMonthlyPrice}
              onSelect={handlePayment}
            />
          </div>
          <PaymentNote
            currency={currency}
            guildId={guildId}
            supportEmail={supportEmail}
            supportHref={supportHref}
          />
        </div>

        <aside className="min-w-0 space-y-4 lg:sticky lg:top-16">
          <Card>
            <CardHeader title={isPremium ? 'Plan' : trialActive ? 'Trial' : 'Paused'} />
            <div className="px-5 py-1">
              <StateTable rows={stateRows} />
            </div>
          </Card>

          <Card>
            <CardHeader title="Included" />
            <CardBody>
              <ul className="space-y-2.5">
                {PLAN_FEATURES.map((feature, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2 text-[12.5px] leading-5 text-slate-300"
                  >
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sage-400" aria-hidden />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>

          <p className="px-1 text-[11.5px] leading-5 text-slate-500">
            By selecting a plan you agree to the{' '}
            <a href="/legal" target="_blank" rel="noopener noreferrer" className={linkClass}>
              Terms of Service
            </a>
            . Payments are non-refundable.
          </p>
        </aside>
      </div>
    </div>
  )
}

function PlanGrid({
  currency,
  loadingPlan,
  isPremium,
  teamLimit,
  proMonthlyPrice,
  onSelect,
}: {
  currency: Currency
  loadingPlan: string | null
  isPremium: boolean
  teamLimit: number
  proMonthlyPrice: number
  onSelect: (plan: (typeof PRICING_PLANS)[0]) => void
}) {
  return (
    <>
      {PRICING_PLANS.map((plan) => {
        return (
        <Card key={plan.id} className="flex flex-col">
          <CardBody className="flex h-full flex-col p-4">
            <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium leading-5 text-slate-100">{plan.name}</p>
                <p className="mt-1 text-[12px] leading-5 text-slate-500">{plan.description}</p>
              </div>
              {plan.badge ? (
                <span className="shrink-0 whitespace-nowrap text-[11px] leading-4 text-slate-400">
                  {plan.id === 'pro_monthly'
                    ? 'Best value'
                    : plan.cadence === 'year'
                      ? `Save ${yearlySavings(currency)}%`
                      : plan.badge}
                </span>
              ) : null}
            </div>

            <div className="mt-auto pt-5">
              <p className="data-mono text-[22px] leading-none text-slate-50">
                {formatPrice(plan.price[currency], currency)}
                <span className="text-[12px] text-slate-500"> / {plan.cadence}</span>
              </p>
              {plan.cadence === 'year' ? (
                <p className="mt-1.5 text-[11.5px] leading-4 text-slate-500">
                  <s className="text-slate-600">{formatPrice(proMonthlyPrice * 12, currency)}</s>{' '}
                  billed monthly · {formatPrice(perMonthPrice(plan, currency), currency)}/month
                </p>
              ) : (
                <p className="mt-1.5 text-[11.5px] leading-4 text-slate-500">
                  Billed monthly · cancel any time
                </p>
              )}

              <button
                type="button"
                onClick={() => onSelect(plan)}
                disabled={loadingPlan === plan.id}
                className={buttonClass(
                  plan.highlight ? 'primary' : 'secondary',
                  'md',
                  'mt-4 w-full',
                )}
              >
                {loadingPlan === plan.id ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Processing…
                  </>
                ) : (
                  <>
                    {isPremium ? 'Extend' : 'Select'} · {formatPrice(plan.price[currency], currency)}
                  </>
                )}
              </button>

              {isPremium && plan.max_teams < teamLimit ? (
                <p className="mt-2 text-[11.5px] leading-4 text-warn-300">
                  Switching to {plan.name} lowers this server to {teamLimitLabel(plan.max_teams)}{' '}
                  team{plan.max_teams === 1 ? '' : 's'} immediately; paid time still stacks.
                </p>
              ) : null}
            </div>
          </CardBody>
        </Card>
        )
      })}
    </>
  )
}

function StateTable({ rows }: { rows: Array<{ label: string; value: string }> }) {
  return (
    <dl>
      {rows.map((row, idx) => (
        <div
          key={`${row.label}-${idx}`}
          className="flex items-start justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px] last:border-b-0"
        >
          <dt className="text-slate-400">{row.label}</dt>
          <dd className="text-right text-slate-300">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function PaymentNote({
  currency,
  guildId,
  supportEmail,
  supportHref,
}: {
  currency: Currency
  guildId: string
  supportEmail: string
  supportHref: string
}) {
  return (
    <div className="space-y-1.5 pt-1 text-[11.5px] leading-5 text-slate-500">
      <p>
        Charged in {currency}. USD checkouts run through Paddle, INR through Cashfree; card
        details stay with the provider.
      </p>
      <p>
        Cancel any time; access runs to the end of the paid period. Payments are non-refundable —
        see the{' '}
        <a href="/legal#refund" className={linkClass}>
          refund policy
        </a>
        .
      </p>
      <p>
        Paid but the plan still looks unchanged? Wait a few seconds and refresh, then email{' '}
        <a href={supportHref} className={linkClass}>
          {supportEmail}
        </a>{' '}
        with server ID <span className="data-mono">{guildId}</span>.
      </p>
    </div>
  )
}
