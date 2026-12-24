'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  ExternalLink,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Sun,
} from 'lucide-react'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { reconnectDiscord } from '@/lib/auth-actions'
import { getMyGuildsCached, syncGuildMembershipCached } from '@/lib/discord-session'
import { discordIdFromSession } from '@/lib/discord'
import { SessionExpiredError, type MyGuild } from '@/lib/guild-access'
import { BOT_INVITE_URL, DISCORD_GUILD_ICON, PLAN_META, SUPPORT_EMAIL, botInviteUrl } from '@/lib/constants'
import { Wordmark } from '@/components/brand'
import { getGuildsByIds, isAliasMember, listCaptainTeams } from '@/lib/data'
import { toDate } from '@/lib/format'
import { effectivePlanStatus } from '@/lib/plans'
import { useTheme } from '@/lib/theme'
import type { Guild } from '@/lib/types'
import { DataToolbar } from '@/components/data-table'
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Select,
  Skeleton,
  buttonClass,
} from '@/components/ui'

interface GuildCard {
  guild: MyGuild
  row: Guild | null
  /** Alias member of a server with the bot: dashboard opens in read-only mode. */
  readOnly: boolean
  /** The viewer captains at least one team here: dashboard opens with team-scoped write. */
  captain: boolean
}

type LoadError =
  | { kind: 'auth'; message: string }
  | { kind: 'discord'; message: string }
  | { kind: 'unknown'; message: string }

type SortMode = 'bot' | 'name' | 'recent' | 'trial'

const SORT_OPTIONS: { value: SortMode; label: string }[] = [
  { value: 'bot', label: 'Bot servers first' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'recent', label: 'Name Z–A' },
  { value: 'trial', label: 'Trial ending soon' },
]

/** Plan rank used by the trial sort: what needs attention first. */
function planRank(card: GuildCard): number {
  if (!card.row) return 5
  if (card.row.is_blacklisted) return 4
  const status = effectivePlanStatus(card.row)
  if (status === 'trial') return 1
  if (status === 'premium') return 0
  return 3
}

function daysLeftFor(card: GuildCard): number {
  if (!card.row || effectivePlanStatus(card.row) !== 'trial' || !card.row.trial_ends_at) {
    return Number.MAX_SAFE_INTEGER
  }
  return Math.max(
    0,
    Math.ceil(((toDate(card.row.trial_ends_at)?.getTime() ?? Date.now()) - Date.now()) / 86_400_000),
  )
}

export default function ServerPicker() {
  const router = useRouter()
  const { resolved, setTheme } = useTheme()
  const [cards, setCards] = useState<GuildCard[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<LoadError | null>(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortMode>('bot')

  const load = useCallback(async (force = false) => {
    setLoading(true)
    setError(null)
    const supabase = createClient()

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()

      if (!session) {
        router.replace('/')
        return
      }

      // The server list and the staff flag come from `guild_members` (bot-synced), not
      // from Discord: the OAuth provider token dies on the first Supabase refresh and used
      // to force a full re-authorization. Sync first only while a provider token is still
      // available, so a member the bot has not seen yet also shows up immediately.
      const userId = session.user.id
      const providerToken = session.provider_token
      const discordId = discordIdFromSession(session.user)
      if (providerToken) await syncGuildMembershipCached(providerToken, userId, force)

      const [guildList, captainTeams] = await Promise.all([
        getMyGuildsCached(userId, force),
        discordId ? listCaptainTeams(supabase, discordId) : Promise.resolve([]),
      ])
      const guilds = [...guildList].sort((a, b) => a.name.localeCompare(b.name))

      // One query for every server instead of one request per Discord server. A failed
      // lookup degrades to "bot not added" cards, as the old per-guild allSettled did.
      let rowsById = new Map<string, Guild>()
      try {
        rowsById = await getGuildsByIds(supabase, guilds.map((guild) => guild.id))
      } catch {
        rowsById = new Map()
      }
      const resolved = guilds.map((guild) => ({ guild, row: rowsById.get(guild.id) ?? null }))

      // A captain row is an access grant on any plan, with no alias required, so captain
      // servers must show up even when the viewer cannot manage the server.
      const captainGuildIds = new Set(captainTeams.map((team) => String(team.guild_id)))

      // Managers see their servers. Alias members of any non-blacklisted server
      // with the bot also see it, read-only — same rule as the guild dashboard.
      const visible: GuildCard[] = []
      for (const card of resolved) {
        if (card.guild.is_staff) {
          visible.push({ ...card, readOnly: false, captain: false })
          continue
        }
        if (captainGuildIds.has(card.guild.id)) {
          visible.push({ ...card, readOnly: false, captain: true })
          continue
        }
        if (!discordId || !card.row || card.row.is_blacklisted) continue
        if (await isAliasMember(supabase, card.guild.id, discordId)) {
          visible.push({ ...card, readOnly: true, captain: false })
        }
      }

      visible.sort((a, b) => {
        if (Boolean(a.row) !== Boolean(b.row)) return a.row ? -1 : 1
        return a.guild.name.localeCompare(b.guild.name)
      })

      setCards(visible)
    } catch (caught) {
      if (caught instanceof SessionExpiredError) {
        setError({ kind: 'discord', message: caught.message })
      } else {
        setError({
          kind: 'unknown',
          message: caught instanceof Error ? caught.message : 'Could not load your servers.',
        })
      }
    } finally {
      setLoading(false)
    }
  }, [router])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matches = needle
      ? cards.filter(
          (card) =>
            card.guild.name.toLowerCase().includes(needle) ||
            card.guild.id.includes(needle) ||
            (card.row ? PLAN_META[effectivePlanStatus(card.row)]?.label ?? '' : '')
              .toLowerCase()
              .includes(needle),
        )
      : cards.slice()

    matches.sort((a, b) => {
      if (sort === 'name') return a.guild.name.localeCompare(b.guild.name)
      if (sort === 'recent') return b.guild.name.localeCompare(a.guild.name)
      if (sort === 'trial') {
        const difference = daysLeftFor(a) - daysLeftFor(b)
        if (difference !== 0) return difference
        return planRank(a) - planRank(b)
      }
      // "Bot servers first": the servers you can actually open during a trial.
      const rank = planRank(a) - planRank(b)
      if (rank !== 0) return rank
      return a.guild.name.localeCompare(b.guild.name)
    })

    return matches
  }, [cards, query, sort])

  const botServers = cards.filter((card) => card.row).length
  const memberViews = cards.filter((card) => card.readOnly).length
  const captainServers = cards.filter((card) => card.captain).length

  return (
    <div className="relative min-h-screen text-slate-100">
      <div className="bg-blueprint pointer-events-none absolute inset-x-0 top-0 h-72 opacity-60" aria-hidden />
      <div className="winter-hero-glow" aria-hidden />
      <div className="relative z-10 mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:py-14">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.09] pb-4">
          <Wordmark />
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setTheme(resolved === 'light' ? 'dark' : 'light')}
              aria-label={resolved === 'light' ? 'Switch to dark appearance' : 'Switch to light appearance'}
              title={resolved === 'light' ? 'Switch to dark appearance' : 'Switch to light appearance'}
            >
              {resolved === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
              {resolved === 'light' ? 'Dark' : 'Light'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void load(true)} loading={loading}>
              <RefreshCw className="h-4 w-4" />
              Refresh
            </Button>
            <Button variant="secondary" size="sm" onClick={signOutToHome}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>

        <main id="main">
          <PageHeader
            title="Choose a server"
            description={`${cards.length} ${cards.length === 1 ? 'server' : 'servers'} · ${botServers} with the bot`}
            actions={
              <>
              <Link href="/player/hub" className={buttonClass('ghost')}>
                <Sparkles className="h-4 w-4" />
                Player Hub
              </Link>
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass('secondary')}
              >
                <Plus className="h-4 w-4" />
                Invite the bot
              </a>
              </>
            }
          />

          <p className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-4 text-slate-500">
            <span>Managers, team captains and alias members appear here.</span>
            {memberViews ? (
              <span className="text-slate-500">· {memberViews} read-only</span>
            ) : null}
            {captainServers ? (
              <span className="text-slate-500">· {captainServers} as team captain</span>
            ) : null}
          </p>

          {error ? (
            <Alert tone={error.kind === 'discord' ? 'amber' : 'red'} className="mb-5" title="Could not load servers">
              <div className="flex flex-wrap items-center gap-3">
                <span>{error.message}</span>
                {error.kind === 'discord' ? (
                  <Button size="sm" onClick={() => void reconnectDiscord('/dashboard')}>
                    Reconnect Discord
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => void load(true)}>
                    Try again
                  </Button>
                )}
              </div>
            </Alert>
          ) : null}

          {loading ? (
            <div className="surface p-4" aria-busy="true" aria-label="Loading your servers">
              <Skeleton lines={2} className="mb-4" />
              <Skeleton lines={7} />
            </div>
          ) : cards.length === 0 ? (
            <EmptyState
              icon={<Server className="h-7 w-7" aria-hidden />}
              title="No servers yet"
              description="Manage Server on a server with the bot, a captain assignment, or an alias is needed to see one here. Invite the bot first, then refresh."
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <a
                    href={BOT_INVITE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClass('primary', 'sm')}
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    Invite the bot
                  </a>
                  <Button size="sm" variant="secondary" onClick={() => void load(true)} loading={loading}>
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    Refresh
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="space-y-3">
              <div className="surface overflow-hidden">
                <DataToolbar
                  query={query}
                  onQueryChange={setQuery}
                  placeholder="Search servers by name or ID"
                  resultCount={filtered.length}
                  totalCount={cards.length}
                  actions={
                    <label className="flex items-center gap-1.5">
                      <span className="mono-label whitespace-nowrap">Sort</span>
                      <Select
                        value={sort}
                        onChange={(event) => setSort(event.target.value as SortMode)}
                        aria-label="Sort servers"
                        className="h-8 w-auto py-0 text-[12.5px]"
                      >
                        {SORT_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Select>
                    </label>
                  }
                />
              </div>

              {filtered.length === 0 ? (
                <div className="px-4 py-6">
                  <EmptyState
                    icon={<Server className="h-6 w-6" aria-hidden />}
                    title="No matching servers"
                    description={`Nothing here matches “${query.trim()}”. Search covers the server name, the server ID and the plan.`}
                    action={
                      <Button size="sm" variant="secondary" onClick={() => setQuery('')}>
                        Clear search
                      </Button>
                    }
                  />
                </div>
              ) : (
                <ul className="space-y-2" aria-label="Your servers">
                  {filtered.map(({ guild, row, readOnly, captain }) => {
                    const status = row ? effectivePlanStatus(row) : null
                    const meta = status ? PLAN_META[status] : null
                    const daysLeft =
                      status === 'trial' && row?.trial_ends_at
                        ? Math.max(
                            0,
                            Math.ceil(
                              ((toDate(row.trial_ends_at)?.getTime() ?? Date.now()) - Date.now()) /
                                86_400_000,
                            ),
                          )
                        : null

                    return (
                      <li
                        key={guild.id}
                        className="surface surface-lift flex items-center gap-2 p-1 pr-2 transition-colors hover:border-accent-500/40"
                      >
                        <button
                          type="button"
                          onClick={() => router.push(`/dashboard/${guild.id}`)}
                          aria-label={`Open the dashboard for ${guild.name}`}
                          className="group flex min-w-0 flex-1 items-center gap-3 rounded-sm px-2 py-2.5 text-left transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70"
                        >
                          {guild.icon ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={DISCORD_GUILD_ICON(guild.id, guild.icon)}
                              alt=""
                              className="well h-9 w-9 shrink-0 rounded-sm object-cover"
                            />
                          ) : (
                            <div className="well flex h-9 w-9 shrink-0 items-center justify-center rounded-sm">
                              <Server className="h-4 w-4 text-slate-400" aria-hidden />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-slate-100">
                              {guild.name}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="data-mono text-[11.5px] text-slate-500">
                                {guild.id}
                              </span>
                              {!row ? (
                                <Badge tone="red" dot>
                                  Bot not added
                                </Badge>
                              ) : row.is_blacklisted ? (
                                <Badge tone="red" dot>
                                  Blacklisted
                                </Badge>
                              ) : meta ? (
                                <Badge tone={meta.tone} dot>
                                  {meta.label}
                                </Badge>
                              ) : (
                                <Badge tone="slate" dot>
                                  Unknown plan
                                </Badge>
                              )}
                              {readOnly ? (
                                <Badge tone="slate" dot>
                                  Read-only
                                </Badge>
                              ) : null}
                              {captain ? (
                                <Badge tone="blue" dot>
                                  Team captain
                                </Badge>
                              ) : null}
                              {daysLeft !== null ? (
                                <span className="data-mono text-[11px] text-slate-500">
                                  {daysLeft === 1 ? '1 day left' : `${daysLeft} days left`}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-slate-500 transition-colors group-hover:text-accent-500">
                            <span className="hidden sm:inline">
                              {readOnly ? 'Open read-only' : 'Open'}
                            </span>
                            <ArrowRight className="h-4 w-4" aria-hidden />
                          </span>
                        </button>
                        {!row ? (
                          <a
                            href={botInviteUrl(guild.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={buttonClass('secondary', 'sm')}
                            title={`Add the bot to ${guild.name}`}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden />
                            Add bot
                          </a>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}

          <p className="mt-6 text-[11.5px] leading-5 text-slate-500">
            Missing a server? Invite the bot, refresh, and check Manage Server in Discord. Email{' '}
            <a
              href={`mailto:${SUPPORT_EMAIL}?subject=Dashboard%20access%20help`}
              className="text-slate-500 underline decoration-white/20 underline-offset-4 transition-colors hover:text-slate-300"
            >
              {SUPPORT_EMAIL}
            </a>{' '}
            with your server ID.
          </p>
        </main>
      </div>
    </div>
  )
}
