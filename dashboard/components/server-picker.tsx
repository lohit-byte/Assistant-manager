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
  Search,
  Server,
  Sparkles,
  Sun,
} from 'lucide-react'
import { createClient, signOutToHome } from '@/lib/supabase/client'
import { syncGuildMembership } from '@/lib/guild-sync'
import { canManageGuild, DiscordApiError, discordIdFromSession, fetchDiscordGuilds, type DiscordGuild } from '@/lib/discord'
import { BOT_INVITE_URL, DISCORD_GUILD_ICON, PLAN_META, SUPPORT_EMAIL } from '@/lib/constants'
import { Wordmark } from '@/components/brand'
import { getGuild, isAliasMember, listCaptainTeams } from '@/lib/data'
import { toDate } from '@/lib/format'
import { useTheme } from '@/lib/theme'
import type { Guild } from '@/lib/types'
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Spinner,
  TextInput,
  buttonClass,
} from '@/components/ui'

interface GuildCard {
  guild: DiscordGuild
  row: Guild | null
  /** Alias member of a premium server: dashboard opens in read-only mode. */
  readOnly: boolean
  /** The viewer captains at least one team here: dashboard opens with team-scoped write. */
  captain: boolean
}

type LoadError =
  | { kind: 'auth'; message: string }
  | { kind: 'discord'; message: string }
  | { kind: 'unknown'; message: string }

export default function ServerPicker() {
  const router = useRouter()
  const { resolved, setTheme } = useTheme()
  const [cards, setCards] = useState<GuildCard[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<LoadError | null>(null)
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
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

      if (!session.provider_token) {
        setError({
          kind: 'discord',
          message: 'Discord access expired. Sign out and sign in again to refresh your server list.',
        })
        return
      }

      // Same reason as /choose: `guilds` and `aliases` are RLS-scoped to the
      // caller's servers, so sync the membership rows for this login first.
      await syncGuildMembership(session.provider_token)

      const guilds = (await fetchDiscordGuilds(session.provider_token))
        .sort((a, b) => a.name.localeCompare(b.name))
      const discordId = discordIdFromSession(session.user)

      const rows = await Promise.allSettled(
        guilds.map(async (guild) => ({ guild, row: await getGuild(supabase, guild.id) })),
      )

      const resolved = rows
        .filter((item): item is PromiseFulfilledResult<Omit<GuildCard, 'readOnly' | 'captain'>> => item.status === 'fulfilled')
        .map((item) => item.value)

      // A captain row is an access grant on any plan, with no alias required, so captain
      // servers must show up even when the viewer cannot manage the server.
      const captainTeams = discordId ? await listCaptainTeams(supabase, discordId) : []
      const captainGuildIds = new Set(captainTeams.map((team) => String(team.guild_id)))

      // Managers see their servers. A premium server's alias members also see it,
      // read-only — same rule as the guild dashboard itself.
      const visible: GuildCard[] = []
      for (const card of resolved) {
        if (canManageGuild(card.guild)) {
          visible.push({ ...card, readOnly: false, captain: false })
          continue
        }
        if (captainGuildIds.has(card.guild.id)) {
          visible.push({ ...card, readOnly: false, captain: true })
          continue
        }
        if (!discordId || card.row?.premium_status !== 'premium') continue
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
      if (caught instanceof DiscordApiError) {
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
    if (!needle) return cards
    return cards.filter(
      (card) =>
        card.guild.name.toLowerCase().includes(needle) || card.guild.id.includes(needle),
    )
  }, [cards, query])

  const botServers = cards.filter((card) => card.row).length
  const memberViews = cards.filter((card) => card.readOnly).length
  const captainServers = cards.filter((card) => card.captain).length

  return (
    <div className="relative min-h-screen bg-ink-950 text-slate-100">
      <div className="bg-blueprint pointer-events-none absolute inset-x-0 top-0 h-72 opacity-60" aria-hidden />
      <div className="relative mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:py-14">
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
            <Button variant="ghost" size="sm" onClick={load} loading={loading}>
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

          <p className="mb-5 text-[12px] text-slate-500">
            Managers, team captains and premium alias members appear here.
          </p>

          {error ? (
            <Alert tone={error.kind === 'discord' ? 'amber' : 'red'} className="mb-5" title="Could not load servers">
              <div className="flex flex-wrap items-center gap-3">
                <span>{error.message}</span>
                {error.kind === 'discord' ? (
                  <Button size="sm" onClick={signOutToHome}>
                    Sign in again
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" onClick={load}>
                    Try again
                  </Button>
                )}
              </div>
            </Alert>
          ) : null}

          {loading ? (
            <Spinner label="Loading your servers" />
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="relative w-full sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <TextInput
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search"
                    className="pl-9"
                    aria-label="Search servers"
                  />
                </div>
                {memberViews || captainServers ? (
                  <span className="text-[11.5px] text-slate-500">
                    {memberViews ? `${memberViews} read-only` : null}
                    {memberViews && captainServers ? ' · ' : null}
                    {captainServers ? `${captainServers} as captain` : null}
                  </span>
                ) : null}
              </div>

              {filtered.length === 0 ? (
                <EmptyState
                  icon={<Server className="h-7 w-7" />}
                  title={cards.length === 0 ? 'No servers' : 'No matching servers'}
                  description={
                    cards.length === 0
                      ? 'Manage Server, a captain assignment or a premium alias is needed to see a server here.'
                      : 'Try a different search term.'
                  }
                  action={
                    cards.length === 0 ? (
                      <a
                        href={BOT_INVITE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={buttonClass('secondary', 'sm')}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Add the bot to a server
                      </a>
                    ) : null
                  }
                />
              ) : (
                <div className="border-t border-white/[0.07]">
                  {filtered.map(({ guild, row, readOnly, captain }) => {
                    const meta = PLAN_META[row?.premium_status ?? ''] ?? null
                    const daysLeft =
                      row?.premium_status === 'trial' && row.trial_ends_at
                        ? Math.max(
                            0,
                            Math.ceil(
                              ((toDate(row.trial_ends_at)?.getTime() ?? Date.now()) - Date.now()) /
                                86_400_000,
                            ),
                          )
                        : null

                    return (
                      <button
                        key={guild.id}
                        type="button"
                        onClick={() => router.push(`/dashboard/${guild.id}`)}
                        className="group flex w-full items-center gap-3 border-b border-white/[0.07] py-3 text-left transition-colors hover:bg-white/[0.02]"
                      >
                        {guild.icon ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={DISCORD_GUILD_ICON(guild.id, guild.icon)}
                            alt=""
                            className="h-9 w-9 shrink-0 rounded-sm border border-white/[0.08] object-cover"
                          />
                        ) : (
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm border border-white/[0.08] bg-white/[0.03]">
                            <Server className="h-4 w-4 text-slate-400" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13.5px] font-medium text-slate-100">{guild.name}</p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="data-mono text-[11.5px] text-slate-500">{guild.id}</span>
                            {!row ? (
                              <Badge tone="red" dot>
                                Bot not added
                              </Badge>
                            ) : row.is_blacklisted ? (
                              <Badge tone="red" dot>Blacklisted</Badge>
                            ) : meta ? (
                              <Badge tone={meta.tone} dot>
                                {meta.label}
                              </Badge>
                            ) : (
                              <Badge tone="slate" dot>Unknown plan</Badge>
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
                              <span className="text-[11.5px] text-slate-500">{daysLeft}d left</span>
                            ) : null}
                          </div>
                        </div>
                        <ArrowRight className="h-4 w-4 shrink-0 text-slate-600 transition-colors group-hover:text-slate-300" />
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          )}

          <p className="mt-6 text-[11.5px] leading-5 text-slate-600">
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
