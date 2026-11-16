'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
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
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  PageHeader,
  buttonClass,
} from '@/components/ui'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { PLAN_META, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { toDate } from '@/lib/format'

const THEME_ICONS = {
  light: Sun,
  dark: Moon,
  system: Monitor,
} as const

const THEME_LABELS: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'Match device',
}

const THEME_CONFIRMATION: Record<ThemePreference, string> = {
  light: 'Light appearance',
  dark: 'Dark appearance',
  system: 'Following device appearance',
}

export default function SettingsPage() {
  const { guildId, guild, isStaff, readOnly, captainTeamIds } = useGuild()
  const { preference, setTheme } = useTheme()
  const toast = useToast()
  const [accountName, setAccountName] = useState<string>('Discord account')
  const isCaptain = !isStaff && captainTeamIds.length > 0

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
  const trialDaysLeft = useMemo(() => {
    if (guild.premium_status !== 'trial') return null
    const end = toDate(guild.trial_ends_at)
    if (!end) return 0
    return Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86_400_000))
  }, [guild.premium_status, guild.trial_ends_at])

  const chooseTheme = (next: ThemePreference) => {
    if (next === preference) return
    setTheme(next)
    toast.success(THEME_CONFIRMATION[next], 'Saved in this browser')
  }

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Settings"
        description="Appearance for this browser, and account details"
      />

      <div className="space-y-4">
        {/* Appearance ------------------------------------------------------ */}
        <Card>
          <CardHeader title="Appearance" description="Saved in this browser" />
          <CardBody>
            <fieldset>
              <legend className="sr-only">Dashboard appearance</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {(['light', 'dark', 'system'] as const).map((value) => {
                  const Icon = THEME_ICONS[value]
                  const checked = preference === value
                  return (
                    <label
                      key={value}
                      className={`flex cursor-pointer items-center gap-2.5 border px-3 py-2.5 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent-500/70 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-ink-950 ${
                        checked
                          ? 'border-white/[0.24] bg-white/[0.04]'
                          : 'border-white/[0.08] hover:border-white/[0.16]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="dashboard-appearance"
                        value={value}
                        checked={checked}
                        onChange={() => chooseTheme(value)}
                        className="sr-only"
                      />
                      <Icon
                        className={`h-4 w-4 shrink-0 ${checked ? 'text-slate-300' : 'text-slate-500'}`}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 text-[13px] font-medium text-slate-200">
                        {THEME_LABELS[value]}
                      </span>
                      {checked ? <Check className="h-3.5 w-3.5 shrink-0 text-accent-400" aria-hidden /> : null}
                    </label>
                  )
                })}
              </div>
            </fieldset>
          </CardBody>
        </Card>

        {/* Account --------------------------------------------------------- */}
        <Card>
          <CardHeader title="Account" />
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
                <ArrowLeft className="h-3.5 w-3.5" />
                Switch server
              </Link>
              <Button variant="ghost" size="sm" onClick={signOutToHome}>
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </Button>
            </div>
          </CardBody>
        </Card>

        {/* Server (staff only) --------------------------------------------- */}
        {isStaff ? (
          <Card>
            <CardHeader title="This server" description="Plan and trial apply to everyone here" />
            <CardBody className="space-y-4">
              <dl className="border-t border-white/[0.07]">
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px]">
                  <dt className="text-slate-300">Server ID</dt>
                  <dd className="break-all data-mono text-slate-400">{guildId}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px]">
                  <dt className="text-slate-300">Plan</dt>
                  <dd className="text-slate-400">{plan.label}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] py-2.5 text-[12.5px]">
                  <dt className="text-slate-300">Trial</dt>
                  <dd className="text-slate-400">
                    {trialDaysLeft !== null ? `${trialDaysLeft} of ${TRIAL_DAYS} days left` : 'Not on a trial'}
                  </dd>
                </div>
              </dl>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/dashboard/${guildId}/setup`} className={buttonClass('secondary', 'sm')}>
                  Server setup
                </Link>
                <Link href={`/dashboard/${guildId}/billing`} className={buttonClass('secondary', 'sm')}>
                  <CreditCard className="h-3.5 w-3.5" />
                  Billing
                </Link>
              </div>
            </CardBody>
          </Card>
        ) : null}

        {/* Support --------------------------------------------------------- */}
        <Card>
          <CardHeader title="Support" />
          <CardBody className="space-y-4">
            <p className="text-[13px] text-slate-400">
              Email{' '}
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=Dashboard%20help%20for%20server%20${guildId}`}
                className="text-slate-200 underline decoration-white/25 underline-offset-4 transition-colors hover:text-slate-50"
              >
                {SUPPORT_EMAIL}
              </a>{' '}
              with your server ID.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=Dashboard%20help%20for%20server%20${guildId}`}
                className={buttonClass('secondary', 'sm')}
              >
                <Mail className="h-3.5 w-3.5" />
                Email support
              </a>
              <Link href="/legal" className={buttonClass('ghost', 'sm')}>
                Terms
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  )
}
