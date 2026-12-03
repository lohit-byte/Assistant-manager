'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  ArrowLeft,
  ArrowUpRight,
  CreditCard,
  LogOut,
  Mail,
  Monitor,
  Moon,
  Sun,
} from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { useToast } from '@/lib/toast'
import { useTheme, type ThemePreference } from '@/lib/theme'
import {
  readSnowPreference,
  subscribeSnowPreference,
  writeSnowPreference,
  type SnowPreference,
} from '@/lib/snow'
import { IS_WINTER } from '@/lib/season'
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  PageHeader,
  Reassurance,
  buttonClass,
} from '@/components/ui'
import { ConfirmDialog, SegmentedControl, Tabs } from '@/components/overlays'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { PLAN_META, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { formatDate, toDate } from '@/lib/format'
import { effectiveTeamLimit, isPremiumActive, planLabel, teamLimitLabel } from '@/lib/plans'

const TABS = [
  { id: 'appearance', label: 'Appearance', icon: <Sun className="h-3.5 w-3.5" aria-hidden /> },
  { id: 'account', label: 'Account', icon: <Monitor className="h-3.5 w-3.5" aria-hidden /> },
  { id: 'plan', label: 'Plan', icon: <CreditCard className="h-3.5 w-3.5" aria-hidden /> },
] as const

type TabId = (typeof TABS)[number]['id']

const THEME_LABELS: Record<ThemePreference, string> = {
  light: 'Frost',
  dark: 'Dark',
  system: 'Match device',
}

const THEME_CONFIRMATION: Record<ThemePreference, string> = {
  light: 'Frost appearance',
  dark: 'Dark appearance',
  system: 'Following device appearance',
}

const THEME_ICONS = {
  light: Sun,
  dark: Moon,
  system: Monitor,
} as const

export default function SettingsPage() {
  const { guildId, guild, isStaff, readOnly, captainTeamIds } = useGuild()
  const { preference, resolved, setTheme } = useTheme()
  const toast = useToast()
  const [tab, setTab] = useState<TabId>('appearance')
  const [signOutOpen, setSignOutOpen] = useState(false)
  const [snow, setSnow] = useState<SnowPreference>('on')
  const [accountName, setAccountName] = useState<string>('Discord account')
  const isCaptain = !isStaff && captainTeamIds.length > 0

  useEffect(() => {
    setSnow(readSnowPreference())
    return subscribeSnowPreference(setSnow)
  }, [])

  useEffect(() => {
    let active = true
    const supabase = createClient()
    void supabase.auth.getUser().then(({ data }) => {
      if (!active) return
      const user = data.user
      if (!user) return
      setAccountName(
        (user.user_metadata?.full_name as string | undefined) ||
          (user.user_metadata?.preferred_username as string | undefined) ||
          user.email ||
          'Discord account',
      )
    })
    return () => {
      active = false
    }
  }, [])

  const plan = PLAN_META[guild.premium_status ?? ''] ?? PLAN_META.expired
  const premiumEnd = toDate(guild.premium_ends_at)
  const trialEnd = toDate(guild.trial_ends_at)
  const isPremium = isPremiumActive(guild)
  const teamLimit = effectiveTeamLimit(guild)
  const trialDaysLeft = useMemo(() => {
    if (guild.premium_status !== 'trial') return null
    if (!trialEnd) return 0
    return Math.max(0, Math.ceil((trialEnd.getTime() - Date.now()) / 86_400_000))
  }, [guild.premium_status, trialEnd])

  const trialEnded = trialDaysLeft !== null && trialDaysLeft <= 0
  const planName = isPremium ? planLabel(guild) : trialEnded ? 'Expired' : plan.label
  const statusText = isPremium ? 'Active' : trialDaysLeft !== null && !trialEnded ? 'Trial' : trialEnded ? 'Trial ended' : 'Expired'
  const statusTone = isPremium ? 'green' : trialDaysLeft !== null && !trialEnded ? 'blue' : 'red'
  const planEndText = isPremium
    ? premiumEnd
      ? `Ends ${formatDate(premiumEnd)}`
      : 'Lifetime access, no end date'
    : trialEnded
      ? trialEnd
        ? `Trial ended ${formatDate(trialEnd)}`
        : 'Trial end date not set'
      : trialDaysLeft !== null
        ? trialEnd
          ? `Trial ends ${formatDate(trialEnd)} · ${trialDaysLeft} of ${TRIAL_DAYS} days left`
          : 'Trial end date not set'
        : premiumEnd
          ? `Expired on ${formatDate(premiumEnd)}`
          : 'No paid term'

  const planReassurance = isPremium
    ? ['Your history is kept', 'Renewal reminders go to Discord', 'This plan covers every staff member']
    : trialDaysLeft !== null && !trialEnded
      ? [
          'No card needed during trial',
          'Teams, aliases and history are kept',
          ...(trialEnd ? [`Trial ends ${formatDate(trialEnd)}`] : []),
        ]
      : ['Your history and roster are kept', 'Tracking resumes as soon as a plan is active', 'Nothing else has to be set up again']

  const chooseTheme = (next: ThemePreference) => {
    if (next === preference) return
    setTheme(next)
    toast.success(THEME_CONFIRMATION[next], 'Saved in this browser')
  }

  const chooseSnow = (next: SnowPreference) => {
    if (next === snow) return
    writeSnowPreference(next)
    toast.success(
      next === 'on' ? 'Snow effects on' : 'Snow effects off',
      'Saved in this browser',
    )
  }

  const ThemeIcon = THEME_ICONS[preference]

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Settings"
        description="Appearance for this browser, your account, and this server’s plan"
      />

      <Tabs
        tabs={TABS.map((item) => ({ ...item }))}
        active={tab}
        onChange={(next) => setTab(next as TabId)}
        ariaLabel="Settings sections"
        className="mb-4"
      />

      {tab === 'appearance' ? (
        <div role="tabpanel" aria-label="Appearance">
          <Card>
            <CardHeader title="Appearance" description="Saved in this browser, not on your account" />
            <CardBody className="space-y-5">
              <div>
                <p className="mono-label mb-2">Theme</p>
                <SegmentedControl
                  ariaLabel="Dashboard appearance"
                  value={preference}
                  onChange={(next) => chooseTheme(next as ThemePreference)}
                  options={[
                    { id: 'light', label: 'Frost' },
                    { id: 'dark', label: 'Dark' },
                    { id: 'system', label: 'Match device' },
                  ]}
                />
              </div>

              {IS_WINTER ? (
                <div>
                  <p className="mono-label mb-2">Snow effects</p>
                  <SegmentedControl
                    ariaLabel="Snow effects"
                    value={snow}
                    onChange={(next) => chooseSnow(next as SnowPreference)}
                    options={[
                      { id: 'on', label: 'On' },
                      { id: 'off', label: 'Off' },
                    ]}
                  />
                  <p className="mt-1.5 text-[11.5px] leading-4 text-slate-500">
                    Gentle background snow, automatically lighter on data-heavy pages. Kept in this
                    browser only.
                  </p>
                </div>
              ) : null}

              <div>
                <p className="mono-label mb-2">Live preview</p>
                <div className="well flex flex-wrap items-center gap-4 px-3.5 py-3">
                  <div
                    className="flex h-14 w-24 shrink-0 flex-col justify-between border border-white/[0.1] bg-ink-950/60 p-2"
                    aria-hidden
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-8 rounded-[2px] bg-white/[0.2]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                    </div>
                    <div className="space-y-1">
                      <span className="block h-1.5 w-12 rounded-[2px] bg-white/[0.14]" />
                      <span className="block h-1.5 w-16 rounded-[2px] bg-white/[0.1]" />
                    </div>
                  </div>
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[12.5px] text-slate-200">
                      <ThemeIcon className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                      {THEME_LABELS[preference]} selected
                    </p>
                    <p className="mt-0.5 text-[11.5px] leading-4 text-slate-500">
                      {preference === 'system'
                        ? `Following the device — currently ${resolved === 'light' ? 'light' : 'dark'}.`
                        : `Applied to the whole dashboard in this browser.`}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-[11.5px] leading-4 text-slate-500">
                This is a per-browser setting: your phone can stay light while the war room stays
                dark.
              </p>
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === 'account' ? (
        <div role="tabpanel" aria-label="Account">
          <Card>
            <CardHeader title="Account" description="Your Discord account and access to this server" />
            <CardBody className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-slate-100">{accountName}</p>
                  <p className="mt-0.5 break-all data-mono text-[11px] text-slate-500">{guildId}</p>
                </div>
                <Badge tone={isStaff ? 'green' : readOnly ? 'blue' : 'amber'} dot>
                  {isStaff ? 'Staff access' : readOnly ? 'Read-only member' : isCaptain ? 'Team captain' : 'Member'}
                </Badge>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-4">
                <Link href="/dashboard" className={buttonClass('secondary', 'sm')}>
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                  Switch server
                </Link>
                {isStaff ? (
                  <Link href={`/dashboard/${guildId}/setup`} className={buttonClass('secondary', 'sm')}>
                    Server setup
                  </Link>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => setSignOutOpen(true)}>
                  <LogOut className="h-3.5 w-3.5" aria-hidden />
                  Sign out
                </Button>
              </div>
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === 'plan' ? (
        <div role="tabpanel" aria-label="Plan">
          <Card>
            <CardHeader title="Plan" description="One plan covers every staff member in this server" />
            <CardBody className="space-y-4">
              <dl className="border-t border-white/[0.07]">
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px]">
                  <dt className="text-slate-400">Current plan</dt>
                  <dd className="flex items-center gap-2 text-slate-200">
                    <span className="font-medium text-slate-100">{planName}</span>
                    <Badge tone={statusTone} dot>
                      {statusText}
                    </Badge>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px]">
                  <dt className="text-slate-400">{isPremium ? 'Term' : 'Status'}</dt>
                  <dd className="text-right text-slate-300">{planEndText}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px]">
                  <dt className="text-slate-400">Teams allowed</dt>
                  <dd className="text-slate-300">{teamLimitLabel(teamLimit)}</dd>
                </div>
              </dl>

              <Reassurance items={planReassurance} />

              {isStaff ? (
                <Link
                  href={`/dashboard/${guildId}/billing`}
                  className={buttonClass('primary', 'md', 'w-full sm:w-auto')}
                >
                  <CreditCard className="h-4 w-4" aria-hidden />
                  {isPremium ? 'Manage my plan' : trialDaysLeft !== null && !trialEnded ? 'Keep my war board' : 'Restart tracking'}
                </Link>
              ) : (
                <p className="text-[12px] leading-5 text-slate-500">
                  Only server staff can change the plan for this server.
                </p>
              )}
            </CardBody>
          </Card>
        </div>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
        <p className="text-[11.5px] leading-5 text-slate-500">
          Need help? Email{' '}
          <a
            href={`mailto:${SUPPORT_EMAIL}?subject=Dashboard%20help%20for%20server%20${guildId}`}
            className="text-slate-300 underline decoration-white/[0.2] underline-offset-4 transition-colors hover:text-slate-100"
          >
            {SUPPORT_EMAIL}
          </a>{' '}
          with server ID <span className="data-mono">{guildId}</span>.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`mailto:${SUPPORT_EMAIL}?subject=Dashboard%20help%20for%20server%20${guildId}`}
            className={buttonClass('secondary', 'sm')}
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Email support
          </a>
          <Link href="/legal" className={buttonClass('ghost', 'sm')}>
            Terms
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </div>

      <ConfirmDialog
        open={signOutOpen}
        onClose={() => setSignOutOpen(false)}
        onConfirm={() => {
          setSignOutOpen(false)
          void signOutToHome()
        }}
        title="Sign out of the dashboard?"
        description="You will need to sign in with Discord again. Nothing changes for this server."
        confirmLabel="Sign out"
        tone="primary"
      />
    </div>
  )
}
