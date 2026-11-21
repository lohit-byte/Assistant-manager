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
  Check,
  ChevronRight,
  ChevronsUpDown,
  CornerDownLeft,
  CreditCard,
  Crown,
  ExternalLink,
  Eye,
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
  UserRound,
  Users,
  X,
} from 'lucide-react'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { syncGuildMembership } from '@/lib/guild-sync'
import {
  canManageGuild,
  DiscordApiError,
  discordIdFromSession,
  fetchDiscordGuilds,
  type DiscordGuild,
} from '@/lib/discord'
import {
  DISCORD_GUILD_ICON,
  PLAN_META,
  SUPPORT_EMAIL,
  TRIAL_DAYS,
  botInviteUrl,
} from '@/lib/constants'
import { getGuild, isAliasMember, listTeamCaptains, listTeams } from '@/lib/data'
import { cn, isGuildActive, toDate } from '@/lib/format'
import type { Guild, Team } from '@/lib/types'
import { Badge, Button, Card, CardBody, Spinner, buttonClass } from '@/components/ui'
import { BrandMark } from '@/components/brand'
import { ToastProvider } from '@/lib/toast'
import { useTheme } from '@/lib/theme'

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
  const [isStaff, setIsStaff] = useState(false)
  const [readOnly, setReadOnly] = useState(false)
  const [teams, setTeams] = useState<Team[]>([])
  const [captainTeamIds, setCaptainTeamIds] = useState<number[]>([])
  const [discordGuild, setDiscordGuild] = useState<DiscordGuild | null>(null)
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

  const locked = guild ? !isGuildActive(guild) : false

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
    return <AccessErrorScreen error={error} onRetry={load} guildId={guildId} />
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
          isCaptain ? CAPTAIN_SEGMENTS.has(item.segment) : !STAFF_ONLY_SEGMENTS.has(item.segment),
        ),
      })).filter((group) => group.items.length > 0)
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
              'fixed inset-y-0 left-0 z-40 flex w-[268px] flex-col border-r border-white/[0.08] bg-ink-950 transition-[transform,width] duration-200 lg:translate-x-0',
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
                      'popover-in absolute left-0 right-0 top-full z-50 mt-1 border border-white/[0.14] bg-ink-800 p-1 shadow-[0_16px_40px_rgba(0,0,0,0.45)]',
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
                  'group mt-1 flex items-center gap-2.5 rounded-sm border border-white/[0.08] px-2 py-2 transition-colors hover:border-white/[0.16]',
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
                  'flex w-full items-center gap-2 rounded-sm border border-white/[0.1] bg-white/[0.02] px-2 py-1.5 text-[12px] text-slate-500 transition-colors hover:border-white/[0.2] hover:text-slate-300',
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
                      'mono-label mb-1 px-2 text-[10.5px] uppercase tracking-[0.08em] text-slate-600',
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
                              ? 'border-white/[0.07] bg-white/[0.05] text-slate-50'
                              : 'text-slate-400 hover:bg-white/[0.03] hover:text-slate-200',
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
              {context.isStaff && activeGuild.premium_status !== 'premium' ? (
                <Link
                  href={`/dashboard/${guildId}/billing`}
                  className={cn(
                    'mb-2 flex items-center justify-between gap-2 border border-white/[0.08] px-2.5 py-2 transition-colors hover:border-white/[0.16]',
                    collapsed && 'lg:justify-center lg:px-0',
                  )}
                  title={`${trialDaysLeft(activeGuild)} of ${TRIAL_DAYS} trial days left`}
                >
                  <span className={cn('text-[11.5px] text-slate-400', collapsed && 'lg:hidden')}>
                    {activeGuild.premium_status === 'trial'
                      ? `Free trial — ${trialDaysLeft(activeGuild)} of ${TRIAL_DAYS} days`
                      : 'Plan expired'}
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
                  title={resolved === 'dark' ? 'Switch to paper theme' : 'Switch to board theme'}
                >
                  {resolved === 'dark' ? (
                    <Sun className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  ) : (
                    <Moon className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
                  )}
                  <span className={cn(collapsed && 'lg:hidden')}>
                    {resolved === 'dark' ? 'Paper theme' : 'Board theme'}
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
            <header className="sticky top-0 z-20 hidden border-b border-white/[0.08] bg-ink-950 lg:block">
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
                    className="inline-flex items-center gap-1.5 rounded-sm border border-white/[0.1] px-2 py-1 text-[11.5px] text-slate-500 transition-colors hover:border-white/[0.2] hover:text-slate-200"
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

            <header className="sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-white/[0.08] bg-ink-950 px-4 lg:hidden">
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
              <div className="rise-in">{children}</div>
            </main>
          </div>

          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            links={navLinks}
            guildId={guildId}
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

/**
 * ⌘K palette. One input, arrow-key selection, Enter to go. It searches the console's
 * pages plus the three account actions that are otherwise two clicks deep.
 */
function CommandPalette({
  open,
  onClose,
  links,
  guildId,
  onNavigate,
}: {
  open: boolean
  onClose: () => void
  links: { name: string; hint: string; group: string; href: string }[]
  guildId: string
  onNavigate: (href: string) => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const actions = useMemo(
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
        name: 'Billing',
        hint: 'Trial, plan and payments',
        group: 'Account',
        href: `/dashboard/${guildId}/billing`,
        icon: CreditCard,
      },
    ],
    [guildId],
  )

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const rows = [...links, ...actions].map((row) => ({
      ...row,
      icon: 'icon' in row ? (row.icon as typeof Search) : (ChevronRight as typeof Search),
    }))
    if (!needle) return rows
    return rows.filter((row) =>
      `${row.name} ${row.hint} ${row.group}`.toLowerCase().includes(needle),
    )
  }, [actions, links, query])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setCursor(0)
      return
    }
    const id = window.setTimeout(() => inputRef.current?.focus(), 30)
    return () => window.clearTimeout(id)
  }, [open])

  useEffect(() => {
    setCursor(0)
  }, [query])

  if (!open) return null

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCursor((current) => (results.length === 0 ? 0 : (current + 1) % results.length))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCursor((current) =>
        results.length === 0 ? 0 : (current - 1 + results.length) % results.length,
      )
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const target = results[cursor]
      if (target) onNavigate(target.href)
    }
  }

  return (
    <div className="fixed inset-0 z-[95] flex items-start justify-center p-4 pt-[14vh]">
      <div
        className="overlay-in absolute inset-0 bg-black/75"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search pages and actions"
        className="modal-in surface relative z-10 w-full max-w-[520px] overflow-hidden"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pages and actions…"
            aria-label="Search pages and actions"
            className="w-full bg-transparent text-[13px] text-slate-100 placeholder:text-slate-600 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="data-mono shrink-0 rounded-[2px] border border-white/[0.12] px-1.5 py-0.5 text-[10px] text-slate-500 transition-colors hover:text-slate-200"
            aria-label="Close search"
          >
            ESC
          </button>
        </div>
        <div className="max-h-[46vh] overflow-y-auto p-1.5">
          {results.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12.5px] text-slate-500">
              Nothing matches “{query}”.
            </p>
          ) : (
            results.map((row, index) => {
              const Icon = row.icon
              return (
                <button
                  key={`${row.group}-${row.name}`}
                  type="button"
                  onClick={() => onNavigate(row.href)}
                  onMouseEnter={() => setCursor(index)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left transition-colors',
                    index === cursor ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]',
                  )}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      index === cursor ? 'text-accent-400' : 'text-slate-500',
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium text-slate-100">
                      {row.name}
                    </span>
                    <span className="block truncate text-[11px] text-slate-500">{row.hint}</span>
                  </span>
                  <span className="mono-label shrink-0 text-[10.5px] text-slate-600">
                    {row.group}
                  </span>
                  {index === cursor ? (
                    <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden />
                  ) : null}
                </button>
              )
            })
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-white/[0.08] px-3.5 py-2 text-[10.5px] text-slate-600">
          <span className="flex items-center gap-1">
            <UserRound className="h-3 w-3" aria-hidden />↑↓ to move
          </span>
          <span className="flex items-center gap-1">
            <CornerDownLeft className="h-3 w-3" aria-hidden />to open
          </span>
        </div>
      </div>
    </div>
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
