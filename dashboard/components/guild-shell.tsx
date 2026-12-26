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
  BookOpen,
  CalendarDays,
  Check,
  ChevronsUpDown,
  CreditCard,
  Crown,
  ExternalLink,
  Eye,
  Flag,
  HelpCircle,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogOut,
  Map,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Server,
  ServerCog,
  Settings,
  ShieldAlert,
  Sparkles,
  Sun,
  Swords,
  Users,
  X,
} from 'lucide-react'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { reconnectDiscord } from '@/lib/auth-actions'
import { getMyGuildsCached, syncGuildMembershipCached } from '@/lib/discord-session'
import { discordIdFromSession } from '@/lib/discord'
import { SessionExpiredError, type MyGuild } from '@/lib/guild-access'
import {
  DISCORD_GUILD_ICON,
  PLAN_META,
  SUPPORT_EMAIL,
  TRIAL_DAYS,
  botInviteUrl,
} from '@/lib/constants'
import { getGuild, getGuildAccess, isAliasMember, listTeamCaptains, listTeams } from '@/lib/data'
import { buildGuildAccess, canUseFeature as featureAllowed, type Feature, type GuildAccess } from '@/lib/permissions'
import { filterNavGroups, navViewer } from '@/lib/nav-access'
import { rememberServer } from '@/lib/last-server'
import { cn, toDate } from '@/lib/format'
import { effectivePlanStatus } from '@/lib/plans'
import type { Guild, Team } from '@/lib/types'
import { Badge, Button, Card, CardBody, Spinner, buttonClass } from '@/components/ui'
import { BrandMark } from '@/components/brand'
import { ToastProvider } from '@/lib/toast'
import { useTheme } from '@/lib/theme'
import CommandPalette from '@/components/command-palette'

interface GuildContextValue {
  guildId: string
  guild: Guild
  /**
   * Effective access to this server (owner / creator / appointed staff / Discord
   * Administrator). Null only while it is loading or when the lookup failed.
   */
  access: GuildAccess | null
  /** True when the viewer has any staff capability: owner, creator, appointed or Discord Manage. */
  isStaff: boolean
  /** Feature check for pages and controls (owner/creator, unappointed Discord Manage, or ticked features). */
  canUseFeature(feature: Feature): boolean
  /**
   * True when the viewer can edit nothing (no staff, no captain teams): an active server's
   * alias member, or a captain of nothing. Captains get write on their own team channels only,
   * so they are not read-only; `canManageChannel` decides each control.
   */
  readOnly: boolean
  /**
   * True when the server is blocked (blacklisted). A server with no paid plan is not
   * locked: war tracking, reminders, aliases and one team stay free in Discord; Billing stays open.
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
      {
        name: 'Absences',
        segment: '/absences',
        icon: CalendarDays,
        hint: 'Leave dates, day counts and who is excused',
      },
      { name: 'Race', segment: '/race', icon: Flag, hint: 'Race nodes, DYP targets and reminder pings' },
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
        hint: 'Teams, channels and staff appointments',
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


const SIDEBAR_STORAGE_KEY = 'legends-sidebar-collapsed'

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

/** Small helper so the collapsed rail still exposes the icon's meaning to pointer users. */
function NavIcon({
  icon: Icon,
  active,
  collapsed,
}: {
  icon: typeof LayoutDashboard
  active: boolean
  collapsed: boolean
}) {
  return (
    <Icon
      className={cn(
        'h-4 w-4 shrink-0 transition-colors',
        active ? 'text-accent-400' : 'text-slate-500 group-hover:text-slate-300',
        collapsed && 'mx-auto',
      )}
    />
  )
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
  const { resolved, setTheme } = useTheme()
  const [loading, setLoading] = useState(true)
  const [guild, setGuild] = useState<Guild | null>(null)
  const [access, setAccess] = useState<GuildAccess | null>(null)
  const [isStaff, setIsStaff] = useState(false)
  const [readOnly, setReadOnly] = useState(false)
  const [teams, setTeams] = useState<Team[]>([])
  const [captainTeamIds, setCaptainTeamIds] = useState<number[]>([])
  const [discordGuild, setDiscordGuild] = useState<MyGuild | null>(null)
  const [error, setError] = useState<AccessError | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [isDesktop, setIsDesktop] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [userLabel, setUserLabel] = useState('Account')
  const asideRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const profileRef = useRef<HTMLDivElement>(null)
  /** Discord id of the viewer, kept so `refresh` can re-check captain rows. */
  const discordIdRef = useRef<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setAccess(null)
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

      // Server access comes from `guild_members` (via /api/guild/mine), the same rows
      // RLS authorizes against, so it survives the OAuth provider-token expiry. While a
      // token is still available, sync first: the bot's pass can lag a brand-new member
      // by up to five minutes.
      const userId = session.user.id
      const providerToken = session.provider_token ?? null
      if (providerToken) {
        await syncGuildMembershipCached(providerToken, userId)
      }
      const myGuilds = await getMyGuildsCached(userId)

      // The guild row and the team list are independent reads, so fetch them together.
      // Without the row there is no dashboard at all, so the "bot not added" state still
      // wins before we reason about Discord permissions.
      // The permission API is independent of the guild row, so fetch it with the
      // other reads. A failure degrades to the Discord-only signals below.
      const [row, teamsResult, accessResult] = await Promise.all([
        getGuild(supabase, guildId),
        listTeams(supabase, guildId).then(
          (value) => ({ ok: true as const, value }),
          () => ({ ok: false as const, value: [] as Team[] }),
        ),
        getGuildAccess(guildId).then(
          (value) => ({ ok: true as const, value }),
          () => ({ ok: false as const, value: null as GuildAccess | null }),
        ),
      ])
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
      const guildTeams: Team[] = teamsResult.value

      const guildTeamIds = new Set(guildTeams.map((team) => Number(team.id)))
      let myCaptainTeamIds: number[] = []
      if (discordId && guildTeams.length > 0) {
        try {
          const captainRows = await listTeamCaptains(
            supabase,
            guildTeams.map((team) => team.id),
          )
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
        rememberServer(String(guildId), row.name)
        setTeams(guildTeams)
        setCaptainTeamIds(myCaptainTeamIds)
        setIsStaff(staff)
        setReadOnly(readOnlyAccess)
      }

      // Alias members of a server that is not blocked may view its dashboard
      // read-only; the free tier keeps that visible.
      const allowReadOnly = async (): Promise<boolean> => {
        if (row.is_blacklisted || !discordId) return false
        return isAliasMember(supabase, guildId, discordId)
      }

      const match = myGuilds.find((item) => item.id === guildId) ?? null
      setDiscordGuild(match)

      // Effective access: owner mirror + appointments + the Discord Manage safety
      // net. When the permission API is unavailable, fall back to the Discord
      // signal so existing staff are never locked out by a transient failure.
      const viewerAccess =
        accessResult.value ??
        (discordId
          ? buildGuildAccess({
              guildId,
              discordId,
              ownerDiscordId: null,
              creatorIds: [],
              hasDiscordManage: match?.is_staff === true,
            })
          : null)
      setAccess(viewerAccess)

      const hasStaffCapability = Boolean(
        viewerAccess &&
          (viewerAccess.isOwner ||
            viewerAccess.isCreator ||
            viewerAccess.tier !== null ||
            viewerAccess.hasDiscordManage),
      )

      if (hasStaffCapability) {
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
      if (caught instanceof SessionExpiredError) {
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
    setProfileOpen(false)
  }, [pathname])

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const update = () => setIsDesktop(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  // The collapse preference is per browser, like the theme: a staff member who works
  // phone-first and one who works on a wide monitor want different default widths.
  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1')
    } catch {
      // Private mode can block localStorage; the expanded rail is a fine default.
    }
  }, [])

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // Preference is a nicety, not a requirement.
      }
      return next
    })
  }, [])

  useEffect(() => {
    if (asideRef.current) asideRef.current.inert = !isDesktop && !menuOpen
  }, [isDesktop, menuOpen])

  // ⌘K / Ctrl+K opens the command palette from anywhere in the console.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Click-away for the account menu (a popover: no scroll lock, no focus trap).
  useEffect(() => {
    if (!profileOpen) return
    const onPointer = (event: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setProfileOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfileOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [profileOpen])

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
      const nodes = asideRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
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

  const locked = Boolean(guild?.is_blacklisted)

  const canManageChannel = useCallback(
    (channelId: string | null | undefined): boolean => {
      if (!channelId) return false
      if (locked) return false
      if (isStaff) return true
      const id = String(channelId)
      return teams.some(
        (team) =>
          captainTeamIds.includes(Number(team.id)) && String(team.war_channel_id) === id,
      )
    },
    [captainTeamIds, isStaff, locked, teams],
  )

  const canUseFeature = useCallback(
    (feature: Feature): boolean => featureAllowed(access, feature),
    [access],
  )

  const context = useMemo<GuildContextValue | null>(
    () =>
      guild
        ? {
            guildId,
            guild,
            access,
            isStaff,
            canUseFeature,
            readOnly,
            locked,
            teams,
            captainTeamIds,
            canManageChannel,
            refresh,
          }
        : null,
    [
      access,
      canManageChannel,
      canUseFeature,
      captainTeamIds,
      guild,
      guildId,
      isStaff,
      locked,
      readOnly,
      refresh,
      teams,
    ],
  )

  // Hooks must run on every render, so the palette entries are built before the
  // early loading/error returns. A useMemo below them crashed every dashboard load
  // with "Rendered more hooks than during the previous render".
  const paletteActions = useMemo(
    () => [
      {
        name: 'Switch server',
        hint: 'Pick another server you manage',
        group: 'Account',
        href: '/dashboard',
        icon: Server,
      },
      {
        name: 'Player Hub',
        hint: 'Your individual plan and pings',
        group: 'Account',
        href: '/player/hub',
        icon: Sparkles,
      },
      {
        name: 'Help and guides',
        hint: 'Setup, permissions and troubleshooting',
        group: 'Account',
        href: '/help',
        icon: BookOpen,
      },
      {
        name: 'Billing',
        hint: 'Trial, plan and payments',
        group: 'Account',
        href: `/dashboard/${guildId}/billing`,
        icon: CreditCard,
      },
    ],
    [guildId],
  )

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-950">
        <Spinner label="Loading" />
      </div>
    )
  }

  if (error || !context) {
    return <AccessErrorScreen error={error} onRetry={load} guildId={guildId} />
  }

  const activeGuild = context.guild
  const meta = planMeta(activeGuild.premium_status)
  const freeDashboard = effectivePlanStatus(activeGuild) === 'expired'
    && !activeGuild.is_blacklisted
  const billingPage = pathname === `/dashboard/${guildId}/billing`
  const iconUrl =
    discordGuild?.icon && discordGuild.id
      ? DISCORD_GUILD_ICON(discordGuild.id, discordGuild.icon)
      : null

  const allItems = NAV_GROUPS.flatMap((group) => group.items)
  const activeItem =
    allItems.find((item) => pathname === `/dashboard/${guildId}${item.segment}`) ?? allItems[0]
  const isCaptain = context.captainTeamIds.length > 0
  // Overview, Settings, Billing and Help stay open to every member; every other
  // page needs its feature. A captain keeps War and Race for their own team.
  const navGroups = filterNavGroups(
    NAV_GROUPS,
    navViewer(context.access, context.captainTeamIds),
  )
  const initials = userLabel.slice(0, 2).toUpperCase()
  const railWidth = collapsed ? 'lg:w-[64px]' : 'lg:w-[248px]'
  const contentPad = collapsed ? 'lg:pl-[64px]' : 'lg:pl-[248px]'

  const navLinks = navGroups.flatMap((group) =>
    group.items.map((item) => ({
      ...item,
      group: group.label,
      href: `/dashboard/${guildId}${item.segment}`,
    })),
  )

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
            aria-label="Dashboard navigation"
            className={cn(
              // Chrome sits on the canvas as its own layer; the open mobile drawer is the
              // highest layer, so it floats over the page instead of reading as another card.
              // Frosted-glass chrome: translucent warm-black (dark) / white (light) with a
              // hairline edge, so the snow and ambient glow read behind the rail.
              'fixed inset-y-0 left-0 z-40 flex w-[268px] flex-col border-r border-white/[0.1] backdrop-blur-xl transition-[transform,width] duration-200 lg:translate-x-0',
              menuOpen && !isDesktop
                ? 'bg-ink-900/90 shadow-l'
                : 'bg-ink-900/70',
              railWidth,
              menuOpen ? 'translate-x-0' : '-translate-x-full',
            )}
          >
            {/* Brand row: identity first, and the collapse control lives where the eye
                lands when the rail changes width. */}
            <div
              className={cn(
                'flex items-center gap-2 px-3 pb-2 pt-3',
                collapsed && 'lg:flex-col lg:gap-1.5 lg:px-0',
              )}
            >
              <Link href="/" className="flex min-w-0 items-center gap-2.5" aria-label="Legends Assistant home">
                <Logo />
                <span className={cn('flex min-w-0 flex-col leading-none', collapsed && 'lg:hidden')}>
                  <span className="truncate text-[13px] font-medium tracking-tight text-slate-100">
                    Legends Assistant
                  </span>
                  <span className="mt-1 text-[10.5px] text-slate-500">Alliance operations</span>
                </span>
              </Link>
              <button
                type="button"
                ref={closeButtonRef}
                className={cn(
                  'ml-auto rounded-sm p-1.5 text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-slate-50 lg:hidden',
                )}
                onClick={() => setMenuOpen(false)}
                aria-label="Close navigation"
              >
                <X className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={toggleCollapsed}
                className={cn(
                  'ml-auto hidden rounded-sm p-1.5 text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-100 lg:block',
                  collapsed && 'lg:ml-0',
                )}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                aria-expanded={!collapsed}
                title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              >
                {collapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
            </div>

            {/* Profile: the report is right that account management belongs at the top.
                The avatar opens a menu; the server card underneath is the switcher. */}
            <div className="px-2.5" ref={profileRef}>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setProfileOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={profileOpen}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-sm border border-transparent px-1.5 py-1.5 text-left transition-colors hover:border-white/[0.1] hover:bg-white/[0.03]',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-white/[0.12] bg-white/[0.04] text-[10.5px] font-medium text-slate-300">
                    {initials}
                  </span>
                  <span className={cn('min-w-0 flex-1', collapsed && 'lg:hidden')}>
                    <span className="block truncate text-[12.5px] font-medium leading-4 text-slate-200">
                      {userLabel}
                    </span>
                    <span className="block truncate text-[10.5px] leading-3 text-slate-500">
                      Signed in with Discord
                    </span>
                  </span>
                  <ChevronsUpDown
                    className={cn('h-3.5 w-3.5 shrink-0 text-slate-600', collapsed && 'lg:hidden')}
                    aria-hidden
                  />
                </button>

                {profileOpen ? (
                  <div
                    role="menu"
                    aria-label="Account"
                    className={cn(
                      'popover-in elevated absolute left-0 right-0 top-full z-50 mt-1 p-1',
                      // The collapsed rail is 64px: let the menu spill out at a readable width.
                      collapsed && 'lg:left-0 lg:right-auto lg:w-[228px]',
                    )}
                  >
                    <p className="truncate px-2 py-1.5 text-[10.5px] text-slate-500">{userLabel}</p>
                    <Link
                      href={`/dashboard/${guildId}/settings`}
                      role="menuitem"
                      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.05] hover:text-slate-50"
                      onClick={() => setProfileOpen(false)}
                    >
                      <Settings className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      Settings
                    </Link>
                    <Link
                      href="/player/hub"
                      role="menuitem"
                      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.05] hover:text-slate-50"
                      onClick={() => setProfileOpen(false)}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      Player Hub
                    </Link>
                    <a
                      href={`mailto:${SUPPORT_EMAIL}`}
                      role="menuitem"
                      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.05] hover:text-slate-50"
                      onClick={() => setProfileOpen(false)}
                    >
                      <LifeBuoy className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      Support
                    </a>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={toggleCollapsed}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.05] hover:text-slate-50 lg:hidden',
                      )}
                    >
                      <PanelLeftClose className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      Collapse rail
                    </button>
                    <div className="my-1 h-px bg-white/[0.07]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={signOutToHome}
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-[12.5px] text-slate-300 transition-colors hover:bg-white/[0.05] hover:text-slate-50"
                    >
                      <LogOut className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                      Sign out
                    </button>
                  </div>
                ) : null}
              </div>

              <Link
                href="/dashboard"
                className={cn(
                  'group well mt-1 flex items-center gap-2.5 rounded-sm px-2 py-2 transition-colors hover:border-white/[0.16]',
                  collapsed && 'lg:mt-1.5 lg:justify-center lg:border-transparent lg:px-0',
                )}
                title="Switch server"
              >
                {iconUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={iconUrl}
                    alt=""
                    className="h-7 w-7 shrink-0 rounded-[2px] border border-white/[0.08] object-cover"
                  />
                ) : (
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-white/[0.08]">
                    <Server className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                )}
                <span className={cn('min-w-0 flex-1', collapsed && 'lg:hidden')}>
                  <span className="block truncate text-[12.5px] font-medium leading-4 text-slate-100">
                    {discordGuild?.name ?? 'Discord server'}
                  </span>
                  <span className="data-mono mt-0.5 block truncate text-[10px] leading-3 text-slate-500">
                    {guildId}
                  </span>
                </span>
                <ChevronsUpDown
                  className={cn(
                    'h-3.5 w-3.5 shrink-0 text-slate-600 transition-colors group-hover:text-slate-400',
                    collapsed && 'lg:hidden',
                  )}
                />
              </Link>
            </div>

            {/* Search: a sidebar without search is the first thing the reference report
                calls out. Collapsed, the same control is an icon. */}
            <div className="px-2.5 pt-2.5">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className={cn(
                  'field flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-[12px] text-slate-500 transition-colors hover:text-slate-300',
                  collapsed && 'lg:justify-center lg:px-0',
                )}
                aria-label="Search pages and actions"
              >
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className={cn('flex-1 text-left', collapsed && 'lg:hidden')}>Search…</span>
                <span
                  className={cn(
                    'data-mono hidden rounded-[2px] border border-white/[0.12] px-1 py-0.5 text-[10px] text-slate-500 sm:inline',
                    collapsed && 'lg:hidden',
                  )}
                >
                  ⌘K
                </span>
              </button>
            </div>

            <nav className="mt-3 flex-1 space-y-3.5 overflow-y-auto px-2.5 pb-3">
              {navGroups.map((group) => (
                <div key={group.label}>
                  <p
                    className={cn(
                      'mono-label mb-1 px-2 text-[10.5px] text-slate-600',
                      collapsed && 'lg:mb-1.5 lg:h-px lg:overflow-hidden lg:bg-white/[0.07] lg:text-transparent',
                    )}
                    aria-hidden={collapsed && isDesktop ? true : undefined}
                  >
                    {group.label}
                  </p>
                  <div className="space-y-px">
                    {group.items.map((item) => {
                      const href = `/dashboard/${guildId}${item.segment}`
                      const active = pathname === href
                      return (
                        <Link
                          key={item.name}
                          href={href}
                          title={item.hint}
                          aria-current={active ? 'page' : undefined}
                          className={cn(
                            'group relative flex items-center gap-2.5 rounded-sm border border-transparent px-2 py-1.5 text-[12.5px] font-medium transition-colors',
                            collapsed && 'lg:justify-center lg:px-0',
                            active
                              ? 'border-white/[0.07] bg-[var(--bg-elevated)] text-slate-50 shadow-s'
                              : 'text-slate-400 hover:bg-[var(--bg-elevated)] hover:text-slate-200',
                          )}
                        >
                          {active ? (
                            <span className="absolute left-0 top-1/2 h-3.5 w-[2px] -translate-y-1/2 bg-accent-500" />
                          ) : null}
                          <NavIcon icon={item.icon} active={active} collapsed={collapsed} />
                          <span className={cn('truncate', collapsed && 'lg:hidden')}>
                            {item.name}
                          </span>
                          {active && !collapsed ? (
                            <Check className="ml-auto h-3 w-3 text-accent-400/70" aria-hidden />
                          ) : null}
                        </Link>
                      )
                    })}
                  </div>
                </div>
              ))}
            </nav>

            {/* Footer: rarely used links pushed to the bottom, plus the plan nudge. */}
            <div className="border-t border-white/[0.07] p-2.5">
              <Link
                href="/player/hub"
                title="Player Hub — your individual pass, maze and island pings"
                className={cn(
                  'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
                  collapsed && 'lg:justify-center lg:px-0',
                )}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                <span className={cn('truncate', collapsed && 'lg:hidden')}>Player Hub</span>
              </Link>
              {activeGuild.premium_status !== 'premium' ? (
                <Link
                  href={`/dashboard/${guildId}/billing`}
                  className={cn(
                    'mb-2 flex items-center justify-between gap-2 border border-white/[0.08] px-2.5 py-2 transition-colors hover:border-white/[0.16]',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title={
                    activeGuild.premium_status === 'trial' && trialDaysLeft(activeGuild) > 0
                      ? `${trialDaysLeft(activeGuild)} of ${TRIAL_DAYS} trial days left`
                      : 'Free plan'
                  }
                >
                  <span className={cn('text-[11.5px] text-slate-400', collapsed && 'lg:hidden')}>
                    {activeGuild.premium_status === 'trial' && trialDaysLeft(activeGuild) > 0
                      ? `Free trial — ${trialDaysLeft(activeGuild)} of ${TRIAL_DAYS} days`
                      : 'Free plan'}
                  </span>
                  <CreditCard className="hidden h-3.5 w-3.5 text-slate-500 lg:block" aria-hidden />
                  <span
                    className={cn(
                      'text-[11.5px] font-medium text-slate-200',
                      collapsed && 'lg:hidden',
                    )}
                  >
                    Billing
                  </span>
                </Link>
              ) : null}

              <div className={cn('space-y-px', collapsed && 'lg:space-y-1')}>
                <button
                  type="button"
                  onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                >
                  {resolved === 'dark' ? (
                    <Sun className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  ) : (
                    <Moon className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  )}
                  <span className={cn(collapsed && 'lg:hidden')}>
                    {resolved === 'dark' ? 'Light theme' : 'Dark theme'}
                  </span>
                </button>
                <Link
                  href="/dashboard"
                  className={cn(
                    'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title="Switch server"
                >
                  <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  <span className={cn(collapsed && 'lg:hidden')}>Switch server</span>
                </Link>
                <Link
                  href="/help"
                  className={cn(
                    'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title="Help and guides"
                >
                  <BookOpen className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  <span className={cn(collapsed && 'lg:hidden')}>Help &amp; guides</span>
                </Link>
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className={cn(
                    'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title="Support"
                >
                  <HelpCircle className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  <span className={cn(collapsed && 'lg:hidden')}>Support</span>
                </a>
                <a
                  href={botInviteUrl(guildId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(
                    'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title="Invite the bot"
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  <span className={cn(collapsed && 'lg:hidden')}>Invite the bot</span>
                </a>
              </div>
            </div>
          </aside>

          <div className={cn('transition-[padding] duration-200', contentPad)}>
            <header className="sticky top-0 z-20 hidden border-b border-white/[0.1] bg-ink-900/70 backdrop-blur-xl lg:block">
              <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-4 px-6 lg:px-8">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="data-mono truncate text-[11px] text-slate-500">
                    {discordGuild?.name ?? 'Server'}
                  </span>
                  <span className="text-slate-700" aria-hidden>
                    /
                  </span>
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
                  <button
                    type="button"
                    onClick={() => setPaletteOpen(true)}
                    className="btn-elevated btn-press inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11.5px] text-slate-500 transition-colors hover:text-slate-200"
                    aria-label="Search pages and actions"
                  >
                    <Search className="h-3.5 w-3.5" aria-hidden />
                    Search
                    <span className="data-mono ml-1 text-[10px] text-slate-600">⌘K</span>
                  </button>
                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="inline-flex items-center gap-1.5 text-[12px] text-slate-500 transition-colors hover:text-slate-200"
                  >
                    <LifeBuoy className="h-3.5 w-3.5" aria-hidden />
                    Support
                  </a>
                </div>
              </div>
            </header>

            <header className="sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-white/[0.1] bg-ink-900/70 px-4 backdrop-blur-xl lg:hidden">
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="rounded-sm p-2 text-slate-300 transition-colors hover:bg-white/[0.06]"
                aria-label="Open navigation"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-medium leading-4 text-slate-100">
                  {discordGuild?.name ?? 'Dashboard'}
                </p>
                <p className="truncate text-[10.5px] leading-3 text-slate-500">
                  {activeItem?.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="rounded-sm p-2 text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-slate-100"
                aria-label="Search pages and actions"
              >
                <Search className="h-4 w-4" />
              </button>
              <Badge tone={meta.tone} dot>
                {meta.label}
              </Badge>
            </header>

            <main id="main" className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
              {context.locked ? (
                <div className="mb-4 flex items-start gap-2.5 border border-white/[0.08] border-l-2 border-l-danger-500/70 bg-white/[0.015] px-3.5 py-2.5">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-300" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] font-medium text-danger-300">Server blocked</p>
                    <p className="mt-0.5 text-[12.5px] leading-5 text-slate-400">
                      This server is blocked. Data is visible, but saving is locked for now.
                    </p>
                    <Link
                      href={`/dashboard/${guildId}/billing`}
                      className="mt-1 inline-block text-[12px] font-medium text-accent-300 hover:text-accent-200"
                    >
                      Activate a plan
                    </Link>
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
              {freeDashboard && !billingPage ? (
                <section className="surface mx-auto mt-6 max-w-xl p-6 text-center">
                  <p className="mono-label text-accent-500">Paid dashboard</p>
                  <h1 className="mt-2 text-[22px] font-semibold text-slate-50">
                    The dashboard is part of the paid plan.
                  </h1>
                  <p className="mt-2 text-[13px] leading-6 text-slate-400">
                    Free war reminders keep working in Discord. Upgrade to configure teams,
                    see the live war board, warnings and race or maze tracking here.
                  </p>
                  <Link
                    href={`/dashboard/${guildId}/billing`}
                    className="d2-btn d2-btn--primary mt-4 inline-flex"
                  >
                    See plans
                  </Link>
                </section>
              ) : (
                <div className="rise-in">{children}</div>
              )}
            </main>
          </div>

          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            links={navLinks}
            actions={paletteActions}
            onNavigate={(href) => {
              setPaletteOpen(false)
              router.push(href)
            }}
          />
        </div>
      </GuildContext.Provider>
    </ToastProvider>
  )
}

function AccessErrorScreen({
  error,
  onRetry,
  guildId,
}: {
  error: AccessError | null
  onRetry: () => void
  guildId: string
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
                href={botInviteUrl(guildId)}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass('primary')}
              >
                <ExternalLink className="h-4 w-4" />
                Invite the bot
              </a>
            ) : null}
            {error.kind === 'discord' ? (
              <Button onClick={() => void reconnectDiscord(`/dashboard/${guildId}`)}>
                <RefreshCw className="h-4 w-4" />
                Reconnect Discord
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
