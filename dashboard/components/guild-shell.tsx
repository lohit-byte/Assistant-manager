'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  ArrowLeft,
  ChevronRight,
  ChevronsUpDown,
  CreditCard,
  Crown,
  ExternalLink,
  Eye,
  Lock,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Map,
  Menu,
  RefreshCw,
  Server,
  ServerCog,
  Settings,
  ShieldAlert,
  Sparkles,
  Swords,
  Users,
  X,
} from 'lucide-react'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { syncGuildMembership } from '@/lib/guild-sync'
import { canManageGuild, DiscordApiError, discordIdFromSession, fetchDiscordGuilds, type DiscordGuild } from '@/lib/discord'
import { BOT_INVITE_URL, DISCORD_GUILD_ICON, PLAN_META, SUPPORT_EMAIL, TRIAL_DAYS } from '@/lib/constants'
import { getGuild, isAliasMember, listTeamCaptains, listTeams } from '@/lib/data'
import { cn, isGuildActive, toDate } from '@/lib/format'
import type { Guild, Team } from '@/lib/types'
import { Badge, Button, Card, CardBody, Spinner, buttonClass } from '@/components/ui'
import { BrandMark } from '@/components/brand'
import { ToastProvider } from '@/lib/toast'

interface GuildContextValue {
  guildId: string
  guild: Guild
  /** True when the viewer has Discord Manage Server/Administrator here. */
  isStaff: boolean
  /**
   * True when the viewer can edit nothing (no staff, no captain teams): a premium server's
   * alias member, or a captain of nothing. Captains get write on their own team channels only,
   * so they are not read-only; `canManageChannel` decides each control.
   */
  readOnly: boolean
  /**
   * True when the server has no active plan (trial ended / premium expired): everything is
   * visible but saving is refused by the database. Staff can still reach Billing.
   */
  locked: boolean
  /** The guild's teams, loaded once so every page can scope edits and links. */
  teams: Team[]
  /** Ids of the teams this viewer captains (empty for staff). */
  captainTeamIds: number[]
  /** Staff everywhere, captains on their team's war channel. */
  canManageChannel(channelId: string | null | undefined): boolean
  refresh: () => Promise<void>
}

const GuildContext = createContext<GuildContextValue | null>(null)

export function useGuild(): GuildContextValue {
  const value = useContext(GuildContext)
  if (!value) throw new Error('useGuild must be used inside GuildShell')
  return value
}

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      {
        name: 'Overview',
        segment: '',
        icon: LayoutDashboard,
        hint: 'War clock, attendance and setup status',
      },
      { name: 'War', segment: '/war', icon: Swords, hint: 'War clock, attacks, warnings and rating' },
      { name: 'Maze', segment: '/maze', icon: Map, hint: 'Maze schedule and discount alerts' },
    ],
  },
  {
    label: 'Manage',
    items: [
      {
        name: 'Server setup',
        segment: '/setup',
        icon: ServerCog,
        hint: 'Teams, channels and staff roles',
      },
      { name: 'Aliases', segment: '/aliases', icon: Users, hint: 'In-game names to Discord users' },
    ],
  },
  {
    label: 'Account',
    items: [
      {
        name: 'Settings',
        segment: '/settings',
        icon: Settings,
        hint: 'Appearance, account and plan',
      },
      { name: 'Billing', segment: '/billing', icon: CreditCard, hint: 'Trial, plan and payments' },
    ],
  },
]

// Pages that change server state. Read-only members never see these in the nav and
// render a "Staff only" panel if they open the URL directly.
const STAFF_ONLY_SEGMENTS = new Set(['/aliases', '/billing', '/setup'])

// Captains can only act on their own team's channels. Settings stays available because the
// appearance preference is personal, not server configuration.
const CAPTAIN_SEGMENTS = new Set(['', '/war', '/settings'])

type AccessError =
  | { kind: 'discord'; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'not-added'; message: string }
  | { kind: 'unknown'; message: string }

function planMeta(status: string | null | undefined) {
  return PLAN_META[status ?? ''] ?? PLAN_META.expired
}

function trialDaysLeft(guild: Guild): number {
  const end = toDate(guild.trial_ends_at)
  if (!end) return 0
  return Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86_400_000))
}

function Logo() {
  return <BrandMark className="h-9 w-9" />
}

export default function GuildShell({
  guildId,
  children,
}: {
  guildId: string
  children: ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const [loading, setLoading] = useState(true)
  const [guild, setGuild] = useState<Guild | null>(null)
  const [isStaff, setIsStaff] = useState(false)
  const [readOnly, setReadOnly] = useState(false)
  const [teams, setTeams] = useState<Team[]>([])
  const [captainTeamIds, setCaptainTeamIds] = useState<number[]>([])
  const [discordGuild, setDiscordGuild] = useState<DiscordGuild | null>(null)
  const [error, setError] = useState<AccessError | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [isDesktop, setIsDesktop] = useState(false)
  const [userLabel, setUserLabel] = useState('Account')
  const asideRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  /** Discord id of the viewer, kept so `refresh` can re-check captain rows. */
  const discordIdRef = useRef<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setIsStaff(false)
    setReadOnly(false)
    setTeams([])
    setCaptainTeamIds([])
    const supabase = createClient()

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()

      if (!session) {
        router.replace('/')
        return
      }

      setUserLabel(
        (session.user.user_metadata?.full_name as string | undefined) ||
          (session.user.user_metadata?.preferred_username as string | undefined) ||
          session.user.email ||
          'Account',
      )

      // Postgres (RLS) has to know which servers this user belongs to before any
      // guild-scoped row can be read. Best effort: the bot syncs the same table in
      // the background, so a failure here only falls back to that.
      if (session.provider_token) {
        await syncGuildMembership(session.provider_token)
      }

      // Load the guild row first: without it there is no dashboard at all, so the
      // "bot not added" state must win before we reason about Discord permissions.
      const row = await getGuild(supabase, guildId)
      if (!row) {
        setError({
          kind: 'not-added',
          message:
            'The bot is not in this server yet. Invite it first, then reload this page once it has started.',
        })
        return
      }

      const discordId = discordIdFromSession(session.user)
      discordIdRef.current = discordId

      // Teams and captains are additive: if the migration has not been run (or the lookup
      // fails) the dashboard must still open with no teams, exactly as before.
      let guildTeams: Team[] = []
      try {
        guildTeams = await listTeams(supabase, guildId)
      } catch {
        guildTeams = []
      }

      const guildTeamIds = new Set(guildTeams.map((team) => Number(team.id)))
      let myCaptainTeamIds: number[] = []
      if (discordId && guildTeams.length > 0) {
        try {
          const captainRows = await listTeamCaptains(supabase, guildTeams.map((team) => team.id))
          myCaptainTeamIds = Array.from(
            new Set(
              captainRows
                .filter(
                  (captain) =>
                    String(captain.discord_id) === discordId &&
                    guildTeamIds.has(Number(captain.team_id)),
                )
                .map((captain) => Number(captain.team_id)),
            ),
          )
        } catch {
          myCaptainTeamIds = []
        }
      }
      // A `team_captains` row is an access grant on any plan, with no alias row required.
      const isCaptain = myCaptainTeamIds.length > 0

      const enter = (staff: boolean, readOnlyAccess: boolean) => {
        setGuild(row)
        setTeams(guildTeams)
        setCaptainTeamIds(myCaptainTeamIds)
        setIsStaff(staff)
        setReadOnly(readOnlyAccess)
      }

      // A premium server's alias members may view its dashboard read-only. This is
      // also the fallback when the Discord guild list cannot be loaded (expired token).
      const allowReadOnly = async (): Promise<boolean> => {
        if (row.premium_status !== 'premium' || !discordId) return false
        return isAliasMember(supabase, guildId, discordId)
      }

      if (!session.provider_token) {
        if (isCaptain) {
          enter(false, false)
          return
        }
        if (await allowReadOnly()) {
          enter(false, true)
          return
        }
        setError({
          kind: 'discord',
          message:
            'Discord access has expired. Sign out and sign in again to refresh your server permissions.',
        })
        return
      }

      let guilds: DiscordGuild[]
      try {
        guilds = await fetchDiscordGuilds(session.provider_token)
      } catch (caught) {
        // Discord being unreachable must not lock out captains or premium alias members.
        if (isCaptain) {
          enter(false, false)
          return
        }
        if (await allowReadOnly()) {
          enter(false, true)
          return
        }
        throw caught
      }

      const match = guilds.find((item) => item.id === guildId) ?? null
      setDiscordGuild(match)

      if (match && canManageGuild(match)) {
        enter(true, false)
        return
      }

      if (isCaptain) {
        enter(false, false)
        return
      }

      if (await allowReadOnly()) {
        enter(false, true)
        return
      }

      setError({
        kind: 'forbidden',
        message:
          'You need the Manage Server or Administrator permission in this server to open its dashboard.',
      })
    } catch (caught) {
      if (caught instanceof DiscordApiError) {
        setError({ kind: 'discord', message: caught.message })
      } else {
        setError({
          kind: 'unknown',
          message: caught instanceof Error ? caught.message : 'Could not verify access.',
        })
      }
    } finally {
      setLoading(false)
    }
  }, [guildId, router])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const update = () => setIsDesktop(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (asideRef.current) asideRef.current.inert = !isDesktop && !menuOpen
  }, [isDesktop, menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const previous = document.activeElement as HTMLElement | null
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        return
      }
      if (event.key !== 'Tab' || !asideRef.current) return
      const nodes = asideRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      )
      if (nodes.length === 0) return
      const list = Array.from(nodes)
      const first = list[0]
      const last = list[list.length - 1]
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

  const refresh = useCallback(async () => {
    const supabase = createClient()
    try {
      const row = await getGuild(supabase, guildId)
      if (row) setGuild(row)
    } catch {
      // Keep the previous snapshot; the page-level error handling reports it.
    }

    // Teams and captain rows are edited from the Overview setup card; reload them so a
    // session that just created a team can manage its channels without a full page reload.
    let nextTeams: Team[] = []
    try {
      nextTeams = await listTeams(supabase, guildId)
    } catch {
      nextTeams = []
    }
    setTeams(nextTeams)

    const viewerId = discordIdRef.current
    if (viewerId && nextTeams.length > 0) {
      try {
        const captainRows = await listTeamCaptains(
          supabase,
          nextTeams.map((team) => team.id),
        )
        const teamIds = new Set(nextTeams.map((team) => Number(team.id)))
        setCaptainTeamIds(
          Array.from(
            new Set(
              captainRows
                .filter(
                  (captain) =>
                    String(captain.discord_id) === viewerId && teamIds.has(Number(captain.team_id)),
                )
                .map((captain) => Number(captain.team_id)),
            ),
          ),
        )
      } catch {
        setCaptainTeamIds([])
      }
    } else {
      setCaptainTeamIds([])
    }
  }, [guildId])

  const locked = guild ? !isGuildActive(guild) : false

  const canManageChannel = useCallback(
    (channelId: string | null | undefined): boolean => {
      if (!channelId) return false
      if (locked) return false
      if (isStaff) return true
      const id = String(channelId)
      return teams.some(
        (team) =>
          captainTeamIds.includes(Number(team.id)) &&
          String(team.war_channel_id) === id,
      )
    },
    [captainTeamIds, isStaff, locked, teams],
  )

  const context = useMemo<GuildContextValue | null>(
    () =>
      guild
        ? {
            guildId,
            guild,
            isStaff,
            readOnly,
            locked,
            teams,
            captainTeamIds,
            canManageChannel,
            refresh,
          }
        : null,
    [canManageChannel, captainTeamIds, guild, guildId, isStaff, locked, readOnly, refresh, teams],
  )

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-950">
        <Spinner label="Loading" />
      </div>
    )
  }

  if (error || !context) {
    return <AccessErrorScreen error={error} onRetry={load} />
  }

  const activeGuild = context.guild
  const meta = planMeta(activeGuild.premium_status)
  const iconUrl =
    discordGuild?.icon && discordGuild.id
      ? DISCORD_GUILD_ICON(discordGuild.id, discordGuild.icon)
      : null

  const allItems = NAV_GROUPS.flatMap((group) => group.items)
  const activeItem =
    allItems.find((item) => pathname === `/dashboard/${guildId}${item.segment}`) ?? allItems[0]
  const isCaptain = !context.isStaff && context.captainTeamIds.length > 0
  // Staff see everything; captains only Overview/War; read-only alias members lose the
  // staff-only pages but keep their read-only Maze view.
  const navGroups = context.isStaff
    ? NAV_GROUPS
    : NAV_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          isCaptain
            ? CAPTAIN_SEGMENTS.has(item.segment)
            : !STAFF_ONLY_SEGMENTS.has(item.segment),
        ),
      })).filter((group) => group.items.length > 0)
  const initials = userLabel.slice(0, 2).toUpperCase()

  return (
    <ToastProvider>
      <GuildContext.Provider value={context}>
        <div className="min-h-screen bg-ink-950 text-slate-100">
          <div
            className={cn(
              'fixed inset-0 z-30 bg-black/75 transition-opacity lg:hidden',
              menuOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
            )}
            onClick={() => setMenuOpen(false)}
            aria-hidden
          />

          <aside
            ref={asideRef}
            className={cn(
              'fixed inset-y-0 left-0 z-40 flex w-[256px] flex-col border-r border-white/[0.08] bg-ink-950 transition-transform duration-200 lg:translate-x-0',
              menuOpen ? 'translate-x-0' : '-translate-x-full',
            )}
          >
            <div className="flex items-center justify-between px-4 pb-3 pt-4">
              <Link href="/" className="flex items-center gap-2.5">
                <Logo />
                <span className="flex flex-col leading-none">
                  <span className="text-[13px] font-medium tracking-tight text-slate-100">
                    Legends Assistant
                  </span>
                  <span className="mt-1 text-[10.5px] text-slate-500">Alliance operations</span>
                </span>
              </Link>
              <button
                type="button"
                ref={closeButtonRef}
                className="p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-50 lg:hidden"
                onClick={() => setMenuOpen(false)}
                aria-label="Close navigation"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-2.5">
              <Link
                href="/dashboard"
                className="group flex items-center gap-2.5 rounded-sm border border-white/[0.08] px-2 py-2 transition-colors hover:border-white/[0.16]"
              >
                {iconUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={iconUrl}
                    alt=""
                    className="h-8 w-8 rounded-sm border border-white/[0.08] object-cover"
                  />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-sm border border-white/[0.08]">
                    <Server className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium leading-4 text-slate-100">
                    {discordGuild?.name ?? 'Discord server'}
                  </span>
                  <span className="data-mono mt-0.5 block truncate text-[10.5px] leading-3 text-slate-500">
                    {guildId}
                  </span>
                </span>
                <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-slate-600 transition-colors group-hover:text-slate-400" />
              </Link>
            </div>

            <nav className="mt-4 flex-1 space-y-4 overflow-y-auto px-2.5 pb-3">
              {navGroups.map((group) => (
                <div key={group.label}>
                  <p className="mono-label mb-1 px-2.5 text-[11px] text-slate-600">{group.label}</p>
                  <div className="space-y-px">
                    {group.items.map((item) => {
                      const href = `/dashboard/${guildId}${item.segment}`
                      const active = pathname === href
                      const Icon = item.icon
                      return (
                        <Link
                          key={item.name}
                          href={href}
                          title={item.hint}
                          className={cn(
                            'group relative flex items-center gap-2.5 rounded-sm border border-transparent px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                            active
                              ? 'border-white/[0.07] bg-white/[0.05] text-slate-50'
                              : 'text-slate-400 hover:bg-white/[0.03] hover:text-slate-200',
                          )}
                        >
                          {active ? (
                            <span className="absolute left-0 top-1/2 h-3.5 w-[2px] -translate-y-1/2 bg-accent-500" />
                          ) : null}
                          <Icon
                            className={cn(
                              'h-4 w-4 transition-colors',
                              active ? 'text-accent-400' : 'text-slate-500 group-hover:text-slate-300',
                            )}
                          />
                          {item.name}
                        </Link>
                      )
                    })}
                  </div>
                </div>
              ))}
            </nav>

            <div className="border-t border-white/[0.07] p-2.5">
              {context.isStaff && activeGuild.premium_status !== 'premium' ? (
                <Link
                  href={`/dashboard/${guildId}/billing`}
                  className="mb-2 flex items-center justify-between gap-2 border border-white/[0.08] px-2.5 py-2 transition-colors hover:border-white/[0.16]"
                >
                  <span className="text-[11.5px] text-slate-400">
                    {activeGuild.premium_status === 'trial'
                      ? `Free trial — ${trialDaysLeft(activeGuild)} of ${TRIAL_DAYS} days`
                      : 'Plan expired'}
                  </span>
                  <span className="text-[11.5px] font-medium text-slate-200">Billing</span>
                </Link>
              ) : null}

              <div className="flex items-center gap-2.5 px-2 py-1.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-white/[0.1] text-[10.5px] font-medium text-slate-300">
                  {initials}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium text-slate-200">
                    {userLabel}
                  </span>
                  <span className="block truncate text-[10.5px] text-slate-600">Discord</span>
                </span>
                <button
                  type="button"
                  onClick={signOutToHome}
                  className="rounded-sm p-1.5 text-slate-500 transition-colors hover:text-slate-100"
                  aria-label="Sign out"
                  title="Sign out"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-1.5 flex items-center gap-2">
                <Link href="/dashboard" className={buttonClass('secondary', 'sm', 'flex-1')}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Switch server
                </Link>
                <Link
                  href="/player/hub"
                  className={buttonClass('ghost', 'sm')}
                  title="Player Hub"
                  aria-label="Player Hub"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                </Link>
                <a
                  href={BOT_INVITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClass('ghost', 'sm')}
                  title="Invite the bot"
                  aria-label="Invite the bot"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>
          </aside>

          <div className="lg:pl-[256px]">
            <header className="sticky top-0 z-20 hidden border-b border-white/[0.08] bg-ink-950 lg:block">
              <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-4 px-6 lg:px-8">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="data-mono truncate text-[11px] text-slate-500">
                    {discordGuild?.name ?? 'Server'}
                  </span>
                  <span className="text-slate-700">/</span>
                  <span className="truncate text-[12.5px] font-medium text-slate-100">
                    {activeItem?.name}
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  {context.readOnly ? <Badge tone="blue">Read-only</Badge> : null}
                  {isCaptain ? <Badge tone="blue">Captain</Badge> : null}
                  <Badge tone={meta.tone} dot>
                    {meta.label}
                  </Badge>
                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="inline-flex items-center gap-1.5 text-[12px] text-slate-500 transition-colors hover:text-slate-200"
                  >
                    <LifeBuoy className="h-3.5 w-3.5" />
                    Support
                  </a>
                </div>
              </div>
            </header>

            <header className="sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-white/[0.08] bg-ink-950 px-4 lg:hidden">
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="rounded-lg p-2 text-slate-300 hover:bg-white/[0.06]"
                aria-label="Open navigation"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-medium leading-4 text-slate-100">
                  {discordGuild?.name ?? 'Dashboard'}
                </p>
                <p className="truncate text-[10.5px] leading-3 text-slate-500">{activeItem?.name}</p>
              </div>
              <Badge tone={meta.tone} dot>
                {meta.label}
              </Badge>
            </header>

            <main id="main" className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
              {context.locked ? (
                <div className="mb-4 flex items-start gap-2.5 border border-white/[0.08] border-l-2 border-l-danger-500/70 bg-white/[0.015] px-3.5 py-2.5">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-300" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] font-medium text-danger-300">View only</p>
                    <p className="mt-0.5 text-[12.5px] leading-5 text-slate-400">
                      The trial has ended. Data is visible, saving is locked and the bot is paused.
                    </p>
                    {context.isStaff ? (
                      <Link
                        href={`/dashboard/${guildId}/billing`}
                        className="mt-1 inline-block text-[12px] font-medium text-accent-300 hover:text-accent-200"
                      >
                        Activate a plan
                      </Link>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {context.readOnly ? (
                <div className="mb-4 flex items-start gap-2.5 border border-white/[0.08] border-l-2 border-l-steel-500/70 bg-white/[0.015] px-3.5 py-2.5">
                  <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0 text-steel-300" aria-hidden />
                  <div>
                    <p className="text-[12.5px] font-medium text-steel-300">Read-only</p>
                    <p className="mt-0.5 text-[12.5px] leading-5 text-slate-400">
                      Your alias is on this server. Staff manage it.
                    </p>
                  </div>
                </div>
              ) : isCaptain ? (
                <div className="mb-4 flex items-start gap-2.5 border border-white/[0.08] border-l-2 border-l-steel-500/70 bg-white/[0.015] px-3.5 py-2.5">
                  <Crown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-steel-300" aria-hidden />
                  <div>
                    <p className="text-[12.5px] font-medium text-steel-300">Captain</p>
                    <p className="mt-0.5 text-[12.5px] leading-5 text-slate-400">
                      You manage your team&apos;s war channel. Server settings stay staff-only.
                    </p>
                  </div>
                </div>
              ) : null}
              {children}
            </main>
          </div>
        </div>
      </GuildContext.Provider>
    </ToastProvider>
  )
}

function AccessErrorScreen({
  error,
  onRetry,
}: {
  error: AccessError | null
  onRetry: () => void
}) {
  if (!error) return null

  const title =
    error.kind === 'forbidden'
      ? 'Access denied'
      : error.kind === 'not-added'
        ? 'Bot not added'
        : error.kind === 'discord'
          ? 'Reconnect Discord'
          : 'Something went wrong'

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-950 p-6">
      <Card className="w-full max-w-md">
        <CardBody className="space-y-4 text-center">
          <div className="mx-auto flex h-9 w-9 items-center justify-center border border-white/[0.1] text-danger-300">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-[17px] font-medium tracking-tight text-slate-50">{title}</h1>
            <p className="mt-1.5 text-[12.5px] leading-5 text-slate-400">{error.message}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {error.kind === 'not-added' ? (
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass('primary')}
              >
                <ExternalLink className="h-4 w-4" />
                Invite the bot
              </a>
            ) : null}
            {error.kind === 'discord' ? (
              <Button onClick={signOutToHome}>
                <LogOut className="h-4 w-4" />
                Sign in again
              </Button>
            ) : null}
            {error.kind === 'unknown' ? (
              <Button onClick={onRetry}>
                <RefreshCw className="h-4 w-4" />
                Try again
              </Button>
            ) : null}
            <Link href="/dashboard" className={buttonClass('secondary')}>
              Back to servers
            </Link>
            <a href={`mailto:${SUPPORT_EMAIL}`} className={buttonClass('ghost')}>
              Contact support
            </a>
          </div>
        </CardBody>
      </Card>
    </div>
  )
}
