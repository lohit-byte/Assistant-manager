'use client'

import { useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { Check, Loader2, Mail } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { useToast } from '@/lib/toast'
import {
  Alert,
  Badge,
  Card,
  CardBody,
  CardHeader,
  Divider,
  GoalProgress,
  LossNotice,
  MilestoneTimeline,
  PageHeader,
  PriceAnchor,
  Reassurance,
  buttonClass,
} from '@/components/ui'
import { ConfirmDialog, SegmentedControl } from '@/components/overlays'
import { BreakdownBar } from '@/components/charts'
import { ServerPassCoupons } from '@/components/pass-coupons'
import { formatDate, toDate } from '@/lib/format'
import {
  CURRENCY_META,
  PRICING_PLANS,
  PLAN_FEATURES,
  formatPrice,
  detectCurrency,
  perMonthPrice,
  familyMonthly,
  planYearlySavings,
  type Currency,
  type PricingPlan,
} from '@/lib/pricing'
import { TRIAL_DAYS, TRIAL_REMINDER_DAY } from '@/lib/constants'
import {
  UNLIMITED_TEAMS,
  effectivePlanStatus,
  effectiveTeamLimit,
  isPremiumActive,
  planForGuild,
  planLabel,
  teamLimitLabel,
} from '@/lib/plans'
import { PLAN_CHANGE_CONFIRMATION_CODE, previewGuildPlanChange } from '@/lib/stacking'
import { load as loadCashfree } from '@cashfreepayments/cashfree-js'
import { initializePaddle, Paddle } from '@paddle/paddle-js'

const linkClass =
  'text-slate-300 underline decoration-white/[0.2] underline-offset-4 transition-colors hover:text-slate-100'

const DAY_MS = 86_400_000

/** Whole days between now and an end date, floored at zero. */
function daysUntil(end: Date | null, now = Date.now()): number {
  if (!end) return 0
  return Math.max(0, Math.ceil((end.getTime() - now) / DAY_MS))
}

function formatRemainingTime(endDate: Date | null) {
  if (!endDate) return 'Unknown'
  const diff = endDate.getTime() - Date.now()
  if (diff <= 0) return 'Expired'

  const days = Math.floor(diff / DAY_MS)
  if (days > 30) {
    const months = Math.floor(days / 30)
    return `${months} month${months > 1 ? 's' : ''}`
  }
  return `${days} day${days !== 1 ? 's' : ''}`
}

/** A date N days before `end`, used for the reminder milestones the bot actually sends. */
function beforeDate(end: Date, days: number): Date {
  return new Date(end.getTime() - days * DAY_MS)
}

export default function BillingPage() {
  // Any member may start a payment on the owner's behalf: Billing is never
  // staff-only and is not gated by a feature checkbox.
  return <BillingContent />
}

function BillingContent() {
  const params = useParams()
  const searchParams = useSearchParams()
  const guildId = params.guildId as string
  const { guild, refresh, teams } = useGuild()

  const [currency, setCurrency] = useState<Currency>('USD')
  const [loadingPlan, setLoadingPlan] = useState<string | null>(null)
  const [paddle, setPaddle] = useState<Paddle | null>(null)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [confirmPlan, setConfirmPlan] = useState<PricingPlan | null>(null)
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

  const status = guild ? effectivePlanStatus(guild) : 'expired'
  const premiumEnd = toDate(guild?.premium_ends_at)
  const isPremium = isPremiumActive(guild ?? {})
  const isTrial = status === 'trial'
  const trialEnd = toDate(guild?.trial_ends_at)
  const teamLimit = effectiveTeamLimit(guild ?? {})
  const activePlanLabel = planLabel(guild ?? {})
  const currentPlanId = planForGuild(guild ?? {})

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

  const daysLeft = isTrial ? daysUntil(trialEnd) : 0
  const trialActive = isTrial && daysLeft > 0
  const free = !isPremium && !trialActive

  const trialStart = trialEnd ? beforeDate(trialEnd, TRIAL_DAYS) : null
  const trialReminder = trialEnd ? beforeDate(trialEnd, 2) : null
  const premiumReminder3 = premiumEnd ? beforeDate(premiumEnd, 3) : null
  const premiumReminder1 = premiumEnd ? beforeDate(premiumEnd, 1) : null

  const now = Date.now()
  const timeline: Array<{
    when: string
    title: string
    detail?: string
    state: 'done' | 'now' | 'next'
  }> = isPremium
    ? [
        {
          when: 'Active',
          title: 'Premium tracking is on',
          detail: `${activePlanLabel} · ${teamLimitLabel(teamLimit)} team${teamLimit === 1 ? '' : 's'}`,
          state: 'done' as const,
        },
        ...(premiumReminder3
          ? [
              {
                when: formatDate(premiumReminder3),
                title: '3-day reminder',
                detail: 'The bot posts a reminder in Discord and DMs the admins who can renew.',
                state: (now >= premiumReminder3.getTime() ? 'done' : 'next') as 'done' | 'next',
              },
              {
                when: formatDate(premiumReminder1),
                title: '1-day reminder',
                detail: 'Last notice before paid automations stop.',
                state: (now >= (premiumReminder1?.getTime() ?? 0)
                  ? 'done'
                  : 'next') as 'done' | 'next',
              },
            ]
          : []),
        {
          when: premiumEnd ? formatDate(premiumEnd) : 'Lifetime',
          title: premiumEnd ? 'Renewal due' : 'Lifetime access',
          detail: premiumEnd
            ? 'Pay before this date to keep paid automations uninterrupted. War tracking, reminders, history and roster are kept.'
            : 'This server has premium with no end date; nothing expires.',
          state: (premiumEnd && now >= premiumEnd.getTime() ? 'done' : 'now') as
            | 'done'
            | 'now',
        },
      ]
    : trialActive
      ? [
          {
            when: trialStart ? formatDate(trialStart) : 'Started',
            title: 'Trial started',
            detail: 'No card needed. Every feature is open.',
            state: 'done' as const,
          },
          {
            when: trialReminder ? formatDate(trialReminder) : `Day ${TRIAL_REMINDER_DAY}`,
            title: 'Reminder',
            detail: 'The bot posts a reminder in Discord and DMs the admins who can renew.',
            state: (trialReminder && now >= trialReminder.getTime() ? 'done' : 'next') as
              | 'done'
              | 'next',
          },
          {
            when: trialEnd ? formatDate(trialEnd) : `Day ${TRIAL_DAYS}`,
            title: 'Trial ends',
            detail: 'Paid automations end; war tracking, reminders and aliases stay free in Discord. Pick a plan to keep the dashboard and paid features.',
            state: (daysLeft <= 2 ? 'now' : 'next') as 'now' | 'next',
          },
        ]
      : [
          {
            when: 'Now',
            title: 'Free plan is on',
            detail: 'War tracking, reminders, aliases and one team stay free in Discord. The dashboard and paid automations need a plan.',
            state: 'done' as const,
          },
          {
            when: 'Next',
            title: 'Pick a plan and paid automations resume',
            detail: 'Paid time starts immediately; nothing else has to be set up again.',
            state: 'now' as const,
          },
          {
            when: 'Kept',
            title: 'History and roster are still here',
            detail: 'War history, aliases, teams and settings have not been deleted.',
            state: 'next' as const,
          },
        ]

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

  const handlePayment = async (plan: PricingPlan, confirmPlanChange = false) => {
    setLoadingPlan(plan.id)
    setPaymentError(null)
    try {
      if (currency === 'INR') {
        // --- CASHFREE FLOW (INDIA) ---
        const res = await fetch('/api/cashfree/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guildId, planId: plan.id, currency, confirmPlanChange }),
        })

        const data = await res.json()
        if (data.error) {
          if (data.code === PLAN_CHANGE_CONFIRMATION_CODE) {
            refresh()
            throw new Error('The server plan changed since this page opened. Review it and confirm again.')
          }
          throw new Error(data.error)
        }

        const cashfree = await loadCashfree({
          mode: process.env.NEXT_PUBLIC_CASHFREE_ENV === 'sandbox' ? 'sandbox' : 'production',
        })

        cashfree.checkout({
          paymentSessionId: data.payment_session_id,
          redirectTarget: '_modal',
        })
      } else {
        // --- PADDLE FLOW (GLOBAL) ---
        if (!paddle) throw new Error('Paddle is still loading. Wait a moment and try again.')

        // The webhook only upgrades a guild named by a staff-signed intent, never by
        // a customData value this page can forge.
        const intentRes = await fetch('/api/paddle/guild-intent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guildId, planId: plan.id, confirmPlanChange }),
        })
        const intent = await intentRes.json()
        if (intent.error) {
          if (intent.code === PLAN_CHANGE_CONFIRMATION_CODE) {
            refresh()
            throw new Error('The server plan changed since this page opened. Review it and confirm again.')
          }
          throw new Error(intent.error)
        }

        paddle.Checkout.open({
          items: [{ priceId: plan.paddlePriceId, quantity: 1 }],
          customData: intent,
        })
      }
    } catch (error) {
      console.error('Payment failed:', error)
      const message = error instanceof Error ? error.message : 'Could not start checkout.'
      setPaymentError(message)
      toast.error('Checkout could not start', message)
    } finally {
      setLoadingPlan(null)
    }
  }

  /** Any purchase that changes an active term is previewed before money moves. */
  const requestPlan = (plan: PricingPlan) => {
    const preview = previewGuildPlanChange({
      premiumStatus: guild?.premium_status,
      premiumEndsAt: guild?.premium_ends_at,
      plan: guild?.plan,
      maxTeams: guild?.max_teams,
      newPlan: plan.id,
      currency,
    })
    if (preview.noChange) {
      setPaymentError('This server has lifetime access that already covers this plan. No payment is needed.')
      return
    }
    if (preview.active && (preview.changesPlan || preview.changesCapacity || preview.endsEarlier)) {
      setConfirmPlan(plan)
      return
    }
    void handlePayment(plan, false)
  }

  const confirmPreview =
    confirmPlan && guild
      ? previewGuildPlanChange({
          premiumStatus: guild.premium_status,
          premiumEndsAt: guild.premium_ends_at,
          plan: guild.plan,
          maxTeams: guild.max_teams,
          newPlan: confirmPlan.id,
          currency,
        })
      : null

  const confirmTitle = confirmPreview
    ? confirmPreview.changesCapacity && confirmPlan && confirmPlan.max_teams < teamLimit
      ? 'Lower the team cap?'
      : confirmPreview.endsEarlier
        ? 'This shortens your access'
        : 'Change plan?'
    : ''

  const confirmDescription = (() => {
    if (!confirmPlan || !confirmPreview) return ''
    const parts: string[] = []
    if (premiumEnd) parts.push(`Your current term runs until ${formatDate(premiumEnd)}.`)
    else parts.push('This server has lifetime access.')

    if (confirmPreview.term.lifetime) {
      parts.push(`Buying ${confirmPlan.name} keeps lifetime access.`)
    } else {
      parts.push(
        `${confirmPreview.changesPlan ? 'Switching to' : 'Renewing'} ${confirmPlan.name} starts immediately and ends ${formatDate(confirmPreview.term.premiumEndsAt)}.`,
      )
    }
    if (confirmPreview.changesCapacity && confirmPreview.currentMaxTeams !== null) {
      parts.push(
        `Team cap changes from ${teamLimitLabel(confirmPreview.currentMaxTeams)} to ${teamLimitLabel(confirmPreview.term.maxTeams)} immediately.`,
      )
    }
    if (confirmPreview.endsEarlier && premiumEnd) {
      parts.push(
        `This ends earlier than your current term (${formatDate(premiumEnd)}), because the remaining value converts at the new plan's daily rate.`,
      )
    }
    return parts.join(' ')
  })()

  const usedTeams = teams.length
  const capacityKnown = teamLimit < UNLIMITED_TEAMS
  const slotsLeft = Math.max(0, teamLimit - usedTeams)
  const overCap = capacityKnown ? Math.max(0, usedTeams - teamLimit) : 0

  const capacitySegments = capacityKnown
    ? [
        { label: 'Teams used', value: Math.min(usedTeams, teamLimit), tone: 'purple' as const },
        { label: 'Open slots', value: slotsLeft, tone: 'slate' as const },
      ]
    : []

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Billing"
        description={
          isPremium
            ? 'Your plan is active. Renewing or changing plan early converts the remaining value into extra days.'
            : trialActive
              ? `Trial running. ${daysLeft} day${daysLeft === 1 ? '' : 's'} left — no card needed.`
              : 'Free plan: war tracking, reminders, aliases and one team keep working in Discord. The dashboard and paid automations need a plan.'
        }
        actions={
          <>
            <SegmentedControl
              ariaLabel="Currency"
              value={currency}
              onChange={(next) => setCurrency(next as Currency)}
              size="sm"
              options={[
                { id: 'USD', label: `USD ${CURRENCY_META.USD.symbol}` },
                { id: 'INR', label: `INR ${CURRENCY_META.INR.symbol}` },
              ]}
            />
            <a href={supportHref} className={buttonClass('secondary', 'sm')}>
              <Mail className="h-4 w-4" />
              Contact support
            </a>
          </>
        }
      />

      {paymentErrorAlert}

      {trialActive && daysLeft <= 2 ? (
        <Alert
          tone="red"
          className="mb-4"
          title={`Trial ends in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
        >
          The dashboard and automations (maze, race, absences, warnings) stop on {formatDate(trialEnd)}.
          War tracking, reminders, aliases, one team and all history stay free in Discord.
        </Alert>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-3">
          <p className="mono-label">Plans</p>
          <div id="pricing-plans" className="grid gap-4 sm:grid-cols-2">
            {PRICING_PLANS.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                currency={currency}
                isPremium={isPremium}
                isCurrentPlan={isPremium && currentPlanId === plan.id}
                trialActive={trialActive}
                trialEnd={trialEnd}
                loading={loadingPlan === plan.id}
                onSelect={() => requestPlan(plan)}
              />
            ))}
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
            <CardHeader
              title={isPremium ? 'Plan' : trialActive ? 'Trial' : 'Free'}
              description={
                isPremium
                  ? premiumEnd
                    ? `${formatRemainingTime(premiumEnd)} left`
                    : 'Lifetime access'
                  : trialActive
                    ? `${daysLeft} of ${TRIAL_DAYS} days left`
                    : 'War tracking, reminders and aliases are free in Discord'
              }
            />
            <CardBody className="space-y-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className="text-[13.5px] font-medium leading-5 text-slate-100">
                    {isPremium ? activePlanLabel : trialActive ? 'Free trial' : 'Free plan'}
                  </p>
                  <Badge dot tone={isPremium ? 'green' : trialActive ? 'blue' : 'slate'}>
                    {isPremium ? 'Active' : trialActive ? 'Trial' : 'Free'}
                  </Badge>
                </div>
                <p className="mt-1 text-[12.5px] leading-5 text-slate-500">
                  {isPremium
                    ? `${teamLimitLabel(teamLimit)} team${teamLimit === 1 ? '' : 's'}${
                        premiumEnd ? ` · ends ${formatDate(premiumEnd)}` : ' · lifetime access'
                      }`
                    : trialActive
                      ? `${teamLimitLabel(teamLimit)} team${teamLimit === 1 ? '' : 's'} · ends ${formatDate(trialEnd)}`
                      : 'Free plan · war tracking, reminders, aliases and one team stay on in Discord'}
                </p>
              </div>

              {trialActive ? (
                <GoalProgress
                  value={TRIAL_DAYS - daysLeft}
                  max={TRIAL_DAYS}
                  headStart={0.2}
                  label="Trial progress"
                  tone="purple"
                  hint={`${daysLeft} day${daysLeft === 1 ? '' : 's'} left · started ${formatDate(trialStart)}`}
                />
              ) : null}

              {free ? (
                <LossNotice title="What needs a paid plan">
                  Live board refreshes, warnings, absence and race or maze need a paid plan.
                  War tracking, reminders, aliases, one team and all history stay free in Discord —
                  nothing is deleted.
                </LossNotice>
              ) : null}

              <Divider />

              <MilestoneTimeline rows={timeline} />

              {free ? (
                <button
                  type="button"
                  onClick={() =>
                    document
                      .getElementById('pricing-plans')
                      ?.scrollIntoView({ behavior: 'smooth' })
                  }
                  className={buttonClass('secondary', 'sm', 'w-full')}
                >
                  See plans
                </button>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="This server" description="Capacity on the current plan" />
            <CardBody className="space-y-3">
              {capacityKnown ? (
                <>
                  <p className="text-[12.5px] text-slate-400">
                    <span className="data-mono text-slate-200">{usedTeams}</span> of{' '}
                    <span className="data-mono text-slate-200">{teamLimit}</span> teams used
                  </p>
                  <BreakdownBar
                    ariaLabel={`Teams used: ${usedTeams} of ${teamLimit}`}
                    segments={capacitySegments}
                  />
                  {overCap > 0 ? (
                    <p className="text-[11.5px] leading-4 text-warn-300">
                      {overCap} team{overCap === 1 ? '' : 's'} above the current cap. Existing
                      teams stay; adding new ones needs a larger plan.
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="text-[12.5px] text-slate-400">
                  Unlimited teams on this plan ·{' '}
                  <span className="data-mono text-slate-200">{usedTeams}</span> in use
                </p>
              )}
              <p className="text-[11.5px] leading-4 text-slate-500">
                Your plan covers every staff member in this server.
              </p>
            </CardBody>
          </Card>

          <ServerPassCoupons guildId={guildId} />

          <Card>
            <CardHeader
              title="What a plan covers"
              description="The same tools on every plan; capacity is the only difference"
            />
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

      <ConfirmDialog
        open={confirmPlan !== null}
        onClose={() => setConfirmPlan(null)}
        onConfirm={() => {
          const plan = confirmPlan
          setConfirmPlan(null)
          if (plan) void handlePayment(plan, true)
        }}
        title={confirmTitle}
        description={confirmDescription}
        confirmLabel={confirmPreview?.changesPlan ? 'Switch plan' : 'Confirm payment'}
        tone={
          confirmPreview?.endsEarlier ||
          Boolean(
            confirmPreview?.changesCapacity && confirmPlan && confirmPlan.max_teams < teamLimit,
          )
            ? 'danger'
            : 'primary'
        }
        loading={loadingPlan !== null}
      />
    </div>
  )
}

function PlanCard({
  plan,
  currency,
  isPremium,
  isCurrentPlan,
  trialActive,
  trialEnd,
  loading,
  onSelect,
}: {
  plan: PricingPlan
  currency: Currency
  isPremium: boolean
  isCurrentPlan: boolean
  trialActive: boolean
  trialEnd: Date | null
  loading: boolean
  onSelect: () => void
}) {
  const total = formatPrice(plan.price[currency], currency)
  const isYearly = plan.cadence === 'year'
  // Savings are computed from the real catalogue, never printed as a fixed claim.
  const savings = planYearlySavings(plan, currency)
  const badge = isCurrentPlan
    ? 'Current plan'
    : isYearly
      ? savings > 0
        ? `Save ${savings}%`
        : plan.badge
      : plan.badge
  const baselineMonthly = familyMonthly(plan)

  const ctaLabel = loading
    ? 'Starting checkout…'
    : isPremium
      ? isCurrentPlan
        ? `Renew my plan · ${total}/${plan.cadence}`
        : `Switch to ${plan.name} · ${total}/${plan.cadence}`
      : trialActive
        ? `Start my plan · ${total}/${plan.cadence}`
        : `Keep my war board · ${total}/${plan.cadence}`

  const reassurance = isPremium
    ? isCurrentPlan
      ? ['Renewing early adds the full period', 'Your history is kept', 'Card details stay with the provider']
      : [
          'Remaining value converts into extra days',
          'The new plan starts immediately',
          'Card details stay with the provider',
        ]
    : trialActive && trialEnd
      ? [
          'No card needed during trial',
          `Cancel any time before ${formatDate(trialEnd)}`,
          'Your history is kept',
        ]
      : [
          'Your history and roster are kept',
          'Card details stay with the provider',
          'Nothing else has to be set up again',
        ]

  return (
    <Card className="surface-lift flex flex-col">
      <CardBody className="flex h-full flex-col p-4">
        <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium leading-5 text-slate-100">{plan.name}</p>
            <p className="mt-1 text-[12px] leading-5 text-slate-500">{plan.description}</p>
          </div>
          {badge ? (
            <span className="shrink-0 whitespace-nowrap text-[11px] leading-4 text-slate-400">
              {badge}
            </span>
          ) : null}
        </div>

        <div className="mt-auto pt-5">
          <PriceAnchor
            amount={total}
            cadence={plan.cadence}
            baseline={
              isYearly && baselineMonthly
                ? formatPrice(baselineMonthly.price[currency] * 12, currency)
                : undefined
            }
            baselineNote={isYearly ? 'billed monthly' : undefined}
            perUnit={
              isYearly
                ? `${formatPrice(perMonthPrice(plan, currency), currency)}/month equivalent`
                : undefined
            }
          />
          <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
            {teamLimitLabel(plan.max_teams)} team{plan.max_teams === 1 ? '' : 's'} · all features
          </p>

          <button
            type="button"
            onClick={onSelect}
            disabled={loading}
            className={buttonClass(plan.highlight ? 'primary' : 'secondary', 'md', 'mt-4 w-full')}
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {ctaLabel}
          </button>

          <Reassurance className="mt-3" items={reassurance} />
        </div>
      </CardBody>
    </Card>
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
        A plan runs for its full term from the day it is paid (30 days monthly, 365 days yearly).
        Idle time is not credited. Renewing or changing plan early converts the remaining value
        into extra days on the new term. Charged in {currency} through Paddle or Cashfree; card details stay with
        the provider. Cancel any time, non-refundable after the trial — see the{' '}
        <a href="/legal#refund" className={linkClass}>
          refund policy
        </a>
        .
      </p>
      <p>
        Plan unchanged after payment? Refresh, then email{' '}
        <a href={supportHref} className={linkClass}>
          {supportEmail}
        </a>{' '}
        with server ID <span className="data-mono">{guildId}</span>.
      </p>
    </div>
  )
}
