'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  Bell,
  BellOff,
  Check,
  Clock,
  Flag,
  Plus,
  RefreshCw,
  Save,
  Send,
  Users,
  X,
} from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { FeatureOnlyPanel } from '@/components/staff-only'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Field,
  PageHeader,
  ProgressBar,
  Select,
  Skeleton,
  TextArea,
  TextInput,
  Toggle,
} from '@/components/ui'
import { createClient } from '@/lib/supabase/client'
import { useToast } from '@/lib/toast'
import {
  deleteRaceIgnore,
  listAliases,
  listRaceIgnores,
  listRacePingState,
  listRaceSheets,
  listRaceStates,
  listTeamPlayers,
  queueRacePing,
  saveRaceIgnore,
  saveRaceSheet,
  saveRaceState,
} from '@/lib/data'
import { isDypComplete, nextNode, parseSheetTarget, sheetOptions, visibleRaceTeams } from '@/lib/race'
import { parseNodeSheet } from '@/lib/node-sheet'
import { formatDateTime, isGuildActive } from '@/lib/format'
import type { Alias, RaceIgnore, RacePingState, RaceSheet, RaceSheetNode, RaceState } from '@/lib/types'

const PING_INTERVALS = [15, 30, 45, 60, 90, 120]
const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const EXAMPLE_SHEET = {
  '1.1': { ofa: 'Hatch 53 monsters', dyp: '13 Breed any monster', je: '5 Craft runes' },
  '1.2': { ofa: 'Hatch 60 monsters', dyp: '13 Hatch any monster', je: '6 Craft runes' },
}

function emptyRace(guildId: string, team: { id: number | string; war_channel_id: unknown; race_channel_id?: unknown }): RaceState {
  const channel = team.race_channel_id ?? team.war_channel_id
  return {
    guild_id: guildId,
    channel_id: channel ? String(channel) : '',
    team_id: Number(team.id),
    is_active: false,
    lap: 0,
    node: 0,
    node_started_at: null,
    sheet_name: null,
    ofa_task: null,
    ofa_target: null,
    ofa_holder_id: null,
    ofa_done: false,
    dyp_task: null,
    dyp_target: 0,
    dyp_progress: 0,
    dyp_contributors: [],
    je_task: null,
    je_target: null,
    je_progress: '0',
    je_done: false,
    ping_enabled: true,
    ping_interval_minutes: 60,
    quiet_start_hour: 8,
    quiet_end_hour: 23,
    ping_ofa: false,
    ping_je: false,
    timezone_roles: {},
    ping_requested_at: null,
    updated_at: null,
  }
}

function hourLabel(hour: number): string {
  const suffix = hour >= 12 ? 'pm' : 'am'
  const base = hour % 12 === 0 ? 12 : hour % 12
  return base + suffix
}

export default function RacePage() {
  const { canUseFeature, captainTeamIds } = useGuild()
  // Owners/staff need the Race feature; a captain keeps their own team's boards.
  if (!canUseFeature('race') && captainTeamIds.length === 0) {
    return <FeatureOnlyPanel features={['race']} />
  }
  return <RaceContent />
}

function RaceContent() {
  const { guildId, guild, isStaff, teams, captainTeamIds, locked } = useGuild()
  const toast = useToast()
  const supabase = useMemo(() => createClient(), [])

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [states, setStates] = useState<RaceState[]>([])
  const [sheets, setSheets] = useState<RaceSheet[]>([])
  const [aliases, setAliases] = useState<Alias[]>([])
  const [ignores, setIgnores] = useState<RaceIgnore[]>([])
  const [roster, setRoster] = useState<{ discord_id: string }[]>([])
  const [pingState, setPingState] = useState<RacePingState[]>([])

  const [selectedTeamId, setSelectedTeamId] = useState<string>('')
  // Staff manage every team; a team lead/co-lead only the teams they captain.
  const teamOptions = useMemo(
    () => visibleRaceTeams(teams, isStaff, captainTeamIds),
    [teams, isStaff, captainTeamIds],
  )
  const team = useMemo(
    () => teamOptions.find((row) => String(row.id) === selectedTeamId) ?? teamOptions[0],
    [teamOptions, selectedTeamId],
  )

  const [draft, setDraft] = useState<RaceState | null>(null)
  const [sheetName, setSheetName] = useState('Race sheet')
  const [sheetJson, setSheetJson] = useState(JSON.stringify(EXAMPLE_SHEET, null, 2))
  const [sheetNodes, setSheetNodes] = useState<Record<string, RaceSheetNode> | null>(null)
  const [sheetWarnings, setSheetWarnings] = useState<string[]>([])
  const [pickNode, setPickNode] = useState('')
  const [aliasDraft, setAliasDraft] = useState('')
  const [tzText, setTzText] = useState('{}')
  const fileRef = useRef<HTMLInputElement | null>(null)

  const premium = guild ? isGuildActive(guild) : false
  const canManage = Boolean(team) && premium && (isStaff || captainTeamIds.includes(Number(team?.id)))
  // The node sheet is shared by every team, so uploading it stays a staff action.
  const canManageSheets = premium && isStaff

  const aliasName = useMemo(() => {
    const map = new Map<string, string>()
    for (const row of aliases) map.set(String(row.discord_id), row.alias_name)
    return map
  }, [aliases])

  const aliasByLower = useMemo(() => {
    const map = new Map<string, Alias>()
    for (const row of aliases) map.set(row.alias_name.trim().toLowerCase(), row)
    return map
  }, [aliases])

  const pingMap = useMemo(() => {
    const map = new Map<string, RacePingState>()
    for (const row of pingState) map.set(String(row.discord_id), row)
    return map
  }, [pingState])

  const ignoreMap = useMemo(() => {
    const map = new Map<string, RaceIgnore>()
    for (const row of ignores) map.set(String(row.discord_id), row)
    return map
  }, [ignores])

  const contributors = useMemo(
    () => new Set((draft?.dyp_contributors ?? []).map(String)),
    [draft?.dyp_contributors],
  )

  const pending = useMemo(
    () => roster.filter((row) => !contributors.has(String(row.discord_id))),
    [roster, contributors],
  )

  const extraDone = useMemo(
    () => Array.from(contributors).filter((id) => !roster.some((row) => row.discord_id === id)),
    [contributors, roster],
  )

  const sheetList = useMemo(() => sheetOptions(sheetNodes ?? {}), [sheetNodes])

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') setLoading(true)
      setError(null)
      try {
        const [allStates, allSheets, allAliases, allIgnores] = await Promise.all([
          listRaceStates(supabase, guildId),
          listRaceSheets(supabase, guildId),
          listAliases(supabase, guildId),
          listRaceIgnores(supabase, guildId),
        ])
        setStates(allStates)
        setSheets(allSheets)
        setAliases(allAliases)
        setIgnores(allIgnores.filter((row) => new Date(row.until).getTime() > Date.now()))
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load race data')
      } finally {
        if (mode === 'initial') setLoading(false)
      }
    },
    [guildId, supabase],
  )

  useEffect(() => {
    void load()
  }, [load])

  // Team -> current race row. The channel is the team's race channel when set, else its war channel.
  useEffect(() => {
    if (!team) {
      setDraft(null)
      return
    }
    const channel = String(team.race_channel_id ?? team.war_channel_id ?? '')
    const row =
      states.find((item) => item.team_id !== null && Number(item.team_id) === Number(team.id)) ??
      states.find((item) => String(item.channel_id) === channel)
    setDraft(row ? { ...row } : emptyRace(guildId, team))
    setTzText(JSON.stringify((row?.timezone_roles ?? {}), null, 2))
  }, [team, states, guildId])

  // Auto-open the sheet the node was started from (or the first saved sheet).
  useEffect(() => {
    if (!sheets.length || sheetNodes) return
    const row = sheets.find((sheet) => sheet.name === draft?.sheet_name) ?? sheets[0]
    if (row) loadSheetIntoEditor(row)
  }, [sheets, draft?.sheet_name, sheetNodes])

  useEffect(() => {
    let cancelled = false
    async function loadTeam() {
      if (!team) return
      try {
        const [players, pings] = await Promise.all([
          listTeamPlayers(supabase, [Number(team.id)]),
          draft?.channel_id ? listRacePingState(supabase, draft.channel_id) : Promise.resolve([]),
        ])
        if (!cancelled) {
          setRoster(players.map((row) => ({ discord_id: String(row.discord_id) })))
          setPingState(pings)
        }
      } catch {
        if (!cancelled) {
          setRoster([])
          setPingState([])
        }
      }
    }
    void loadTeam()
    return () => {
      cancelled = true
    }
  }, [team, draft?.channel_id, supabase])

  const save = useCallback(
    async (patch: Partial<RaceState>, label: string) => {
      if (!team || !draft) return false
      setBusy(label)
      try {
        const payload = {
          ...draft,
          ...patch,
          guild_id: guildId,
          channel_id: patch.channel_id ?? draft.channel_id,
          team_id: Number(team.id),
        }
        const saved = await saveRaceState(supabase, payload)
        setDraft({ ...saved })
        setStates((rows) => [...rows.filter((row) => String(row.channel_id) !== String(saved.channel_id)), saved])
        toast.success(label)
        return true
      } catch (err) {
        toast.error(label + ' failed', err instanceof Error ? err.message : undefined)
        return false
      } finally {
        setBusy(null)
      }
    },
    [draft, guildId, supabase, team, toast],
  )

  async function toggleRace(next: boolean) {
    if (!draft) return
    const patch: Partial<RaceState> = { is_active: next }
    if (next && draft.node === 0 && draft.lap === 0 && sheetList.length > 0) {
      const first = sheetList[0]
      const node = (sheetNodes ?? {})[first.key]
      if (node) Object.assign(patch, nodePatch(first.lap, first.node, node))
    }
    await save(patch, next ? 'Race reminders on' : 'Race reminders off')
  }

  function nodePatch(lap: number, node: number, entry: RaceSheetNode): Partial<RaceState> {
    return {
      lap,
      node,
      ofa_task: entry.ofa,
      ofa_target: entry.ofa,
      ofa_done: false,
      ofa_holder_id: null,
      dyp_task: entry.dyp,
      dyp_target: parseSheetTarget(entry.dyp) ?? 0,
      dyp_progress: 0,
      dyp_contributors: [],
      je_task: entry.je,
      je_target: entry.je,
      je_progress: '0',
      je_done: false,
      node_started_at: new Date().toISOString(),
    }
  }

  async function applyNode(lap: number, node: number) {
    const entry = (sheetNodes ?? {})[lap + '.' + node]
    if (!entry) {
      toast.error('That node is not in the loaded sheet')
      return
    }
    await save(nodePatch(lap, node, entry), 'Node ' + lap + '.' + node + ' loaded')
  }

  async function advanceNode() {
    if (!draft) return
    const next = nextNode(draft.lap, draft.node)
    const entry = (sheetNodes ?? {})[next.lap + '.' + next.node]
    if (!entry) {
      toast.error('No sheet for node ' + next.lap + '.' + next.node, 'Jump to a node from the sheet below')
      return
    }
    await save(nodePatch(next.lap, next.node, entry), 'Advanced to ' + next.lap + '.' + next.node)
  }

  async function markDone(discordId: string, label?: string) {
    if (!draft) return
    if (contributors.has(discordId)) {
      toast.warn((label ?? aliasName.get(discordId) ?? 'That player') + ' is already marked done')
      return
    }
    const nextContributors = [...(draft.dyp_contributors ?? []), discordId]
    await save(
      {
        dyp_contributors: nextContributors,
        dyp_progress: Math.min(draft.dyp_target, nextContributors.length),
      },
      'Marked ' + (label ?? aliasName.get(discordId) ?? 'player') + ' done',
    )
  }

  async function addByAlias() {
    const needle = aliasDraft.trim().toLowerCase()
    if (!needle) return
    const match = aliasByLower.get(needle)
    if (!match) {
      toast.error('No alias named "' + aliasDraft.trim() + '"', 'Add the alias on the Aliases page first')
      return
    }
    if (!draft?.dyp_contributors.includes(String(match.discord_id))) {
      await save(
        {
          dyp_contributors: [...(draft?.dyp_contributors ?? []), String(match.discord_id)],
          dyp_progress: Math.min(draft?.dyp_target ?? 0, (draft?.dyp_contributors.length ?? 0) + 1),
        },
        'Marked ' + match.alias_name + ' done',
      )
    }
    setAliasDraft('')
  }

  async function unmark(discordId: string) {
    if (!draft) return
    const nextContributors = (draft.dyp_contributors ?? []).filter((id) => String(id) !== discordId)
    await save(
      {
        dyp_contributors: nextContributors,
        dyp_progress: Math.min(draft.dyp_target, nextContributors.length),
      },
      'Removed ' + (aliasName.get(discordId) ?? 'player') + ' from done',
    )
  }

  async function pingPlayer(discordId: string) {
    if (!draft) return
    try {
      await queueRacePing(supabase, {
        guild_id: guildId,
        channel_id: draft.channel_id,
        discord_id: discordId,
        requested_by: null,
      })
      toast.success('Ping queued for ' + (aliasName.get(discordId) ?? 'that player'), 'The bot sends it on its next tick (under a minute)')
    } catch (err) {
      toast.error('Could not queue the ping', err instanceof Error ? err.message : undefined)
    }
  }

  async function mutePlayer(discordId: string, hours: number) {
    try {
      await saveRaceIgnore(supabase, {
        guild_id: guildId,
        discord_id: discordId,
        until: new Date(Date.now() + hours * 3600_000).toISOString(),
      })
      setIgnores((rows) => [
        ...rows.filter((row) => String(row.discord_id) !== discordId),
        { guild_id: guildId, discord_id: discordId, until: new Date(Date.now() + hours * 3600_000).toISOString() },
      ])
      toast.success('Muted ' + (aliasName.get(discordId) ?? 'player') + ' for ' + hours + 'h')
    } catch (err) {
      toast.error('Could not mute race pings', err instanceof Error ? err.message : undefined)
    }
  }

  async function unmutePlayer(discordId: string) {
    try {
      await deleteRaceIgnore(supabase, guildId, discordId)
      setIgnores((rows) => rows.filter((row) => String(row.discord_id) !== discordId))
      toast.success('Pings restored')
    } catch (err) {
      toast.error('Could not unmute race pings', err instanceof Error ? err.message : undefined)
    }
  }

  async function refreshSheets() {
    try {
      setSheets(await listRaceSheets(supabase, guildId))
    } catch (err) {
      toast.error('Could not refresh sheets', err instanceof Error ? err.message : undefined)
    }
  }

  function loadSheetIntoEditor(row: RaceSheet) {
    setSheetName(row.name)
    setSheetJson(JSON.stringify(row.nodes, null, 2))
    setSheetNodes(row.nodes)
    setSheetWarnings([])
    setPickNode('')
  }

  async function validateSheet(text: string) {
    try {
      const parsed = parseNodeSheet(JSON.parse(text))
      setSheetNodes(parsed.nodes)
      setSheetWarnings(parsed.warnings)
      if (parsed.warnings.length === 0) toast.success('Sheet OK', Object.keys(parsed.nodes).length + ' nodes')
      else toast.warn('Sheet loaded with warnings', parsed.warnings.length + ' node(s) skipped')
      return parsed.nodes
    } catch (err) {
      setSheetNodes(null)
      setSheetWarnings([err instanceof Error ? err.message : 'Invalid JSON'])
      toast.error('Sheet is not valid JSON')
      return null
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return
    const text = await file.text()
    setSheetJson(text)
    await validateSheet(text)
  }

  async function saveSheet() {
    if (!team) return
    setBusy('sheet')
    try {
      const parsed = sheetNodes ?? (await validateSheet(sheetJson))
      if (!parsed) return
      const saved = await saveRaceSheet(supabase, { guild_id: guildId, name: sheetName.trim() || 'Race sheet', nodes: parsed })
      setSheets((rows) => [...rows.filter((row) => row.name !== saved.name), saved])
      if (draft && draft.sheet_name !== saved.name) await save({ sheet_name: saved.name }, 'Sheet saved')
      else toast.success('Sheet saved')
    } catch (err) {
      toast.error('Could not save sheet', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(null)
    }
  }

  const remaining = draft ? Math.max(0, draft.dyp_target - draft.dyp_progress) : 0
  const atTarget = draft ? isDypComplete(draft) : false
  const raceChannel = team ? String(team.race_channel_id ?? team.war_channel_id ?? '') : ''
  const usingWarChannel = team ? !team.race_channel_id : false

  if (loading && !draft) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        eyebrow="Race"
        title="Team race"
        description="Remind the players who still owe their DYP for the current node. Staff set the node, the target and the ping rules; the bot only pings players who are awake and not done."
        actions={
          <Button variant="secondary" size="sm" onClick={() => load('refresh')} loading={loading}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
        }
      />

      {error ? (
        <Alert tone="red" title="Could not load race data" className="mb-4">
          {error}
        </Alert>
      ) : null}

      {!premium ? (
        <Alert tone="amber" title="Race is part of the paid plan" className="mb-4">
          Race reminders and saves need a paid plan or an active trial. War tracking, reminders,
          aliases and one team stay free.{' '}
          <Link href={'/dashboard/' + guildId + '/billing'} className="underline">
            See plans
          </Link>
          .
        </Alert>
      ) : null}

      {teamOptions.length === 0 ? (
        <Card>
          <CardBody>
            {teams.length === 0 ? (
              <EmptyState
                title="No teams yet"
                description="Race runs per team. Add a team and (optionally) its race channel in Server setup."
                action={
                  <Link href={'/dashboard/' + guildId + '/setup'} className="text-[13px] underline">
                    Open Server setup
                  </Link>
                }
              />
            ) : (
              <EmptyState
                title="Race is managed by team leads"
                description="Staff with the Race feature and a team's lead or co-leads can open that team's race board."
              />
            )}
          </CardBody>
        </Card>
      ) : null}

      {teamOptions.length > 0 && draft && team ? (
        <div className="space-y-4">
          <Card>
            <CardBody className="flex flex-wrap items-end gap-4">
              <Field label="Team" className="w-full sm:w-64" htmlFor="race-team">
                <Select id="race-team" value={String(team.id)} onChange={(event) => setSelectedTeamId(event.target.value)}>
                  {teamOptions.map((row) => (
                    <option key={row.id} value={String(row.id)}>
                      {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-medium text-slate-300">Race channel</p>
                <p className="mt-1.5 truncate text-[13px] text-slate-500">
                  {raceChannel ? (
                    <>
                      <span className="font-mono text-slate-300">{raceChannel}</span> — reminders post here
                      {usingWarChannel ? ' (fallback: the team war channel)' : ''}
                    </>
                  ) : (
                    'Set a race or war channel for this team in Server setup'
                  )}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Badge tone={draft.is_active ? 'green' : 'slate'} dot>
                  {draft.is_active ? 'Reminders on' : 'Reminders off'}
                </Badge>
                <Toggle
                  checked={draft.is_active}
                  onChange={toggleRace}
                  label="Race on"
                  disabled={!canManage}
                  description={canManage ? 'Start or stop the DYP pings' : 'Staff or team lead only'}
                />
              </div>
            </CardBody>
          </Card>

          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <div className="min-w-0 space-y-4">
              <Card>
                <CardHeader
                  title={
                    <span className="flex items-center gap-2">
                      <Flag className="h-4 w-4 text-accent-500" /> Current node
                    </span>
                  }
                  description="The node the bot is reminding about. Next node follows the sheet, five nodes per lap."
                  action={
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="secondary" onClick={advanceNode} disabled={!canManage}>
                        Next node
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => save({ ping_enabled: false }, 'Node cleared')}
                        disabled={!canManage}
                      >
                        Clear pings
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => save({ ping_requested_at: new Date().toISOString() }, 'Ping wave queued')}
                        disabled={!canManage}
                      >
                        <Send className="h-4 w-4" /> Ping wave
                      </Button>
                    </div>
                  }
                />
                <CardBody className="space-y-4">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    <p className="font-mono text-[22px] text-slate-100">
                      {draft.node === 0 ? 'No node loaded' : 'Lap ' + draft.lap + '.' + draft.node}
                    </p>
                    {draft.node_started_at ? (
                      <p className="text-[12.5px] text-slate-500">started {formatDateTime(draft.node_started_at)}</p>
                    ) : null}
                    <Badge tone={atTarget ? 'green' : 'amber'} dot>
                      {atTarget ? 'DYP complete' : remaining + ' DYP left'}
                    </Badge>
                  </div>
                  <ProgressBar
                    value={draft.dyp_progress}
                    max={Math.max(1, draft.dyp_target)}
                    tone={atTarget ? 'green' : 'purple'}
                    label={draft.dyp_progress + ' / ' + (draft.dyp_target || '—') + ' DYP'}
                  />
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <Field label="Jump to a sheet node" htmlFor="race-jump">
                      <Select id="race-jump" value={pickNode} onChange={(event) => setPickNode(event.target.value)}>
                        <option value="">Pick a node…</option>
                        {sheetList.map((row) => (
                          <option key={row.key} value={row.key}>
                            {row.key}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <div className="flex items-end">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          const [lap, node] = pickNode.split('.').map(Number)
                          if (pickNode && lap && node) void applyNode(lap, node)
                        }}
                        disabled={!canManage || !pickNode}
                      >
                        Load node
                      </Button>
                    </div>
                  </div>
                </CardBody>
              </Card>

              <div className="grid gap-4 md:grid-cols-3">
                <Card>
                  <CardHeader title="DYP" description="Do your part — one contribution per player" />
                  <CardBody className="space-y-3">
                    <Field label="Task" htmlFor="dyp-task">
                      <TextInput
                        id="dyp-task"
                        value={draft.dyp_task ?? ''}
                        onChange={(event) => setDraft({ ...draft, dyp_task: event.target.value })}
                        placeholder="13 Breed any monster"
                        disabled={!canManage}
                      />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Required" htmlFor="dyp-target">
                        <TextInput
                          id="dyp-target"
                          type="number"
                          min={0}
                          value={draft.dyp_target}
                          onChange={(event) =>
                            setDraft({ ...draft, dyp_target: Math.max(0, Number(event.target.value) || 0) })
                          }
                          disabled={!canManage}
                        />
                      </Field>
                      <Field label="Done" htmlFor="dyp-progress">
                        <TextInput
                          id="dyp-progress"
                          type="number"
                          min={0}
                          value={draft.dyp_progress}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              dyp_progress: Math.max(0, Math.min(draft.dyp_target, Number(event.target.value) || 0)),
                            })
                          }
                          disabled={!canManage}
                        />
                      </Field>
                    </div>
                    <Button size="sm" onClick={() => save({}, 'DYP saved')} disabled={!canManage}>
                      <Save className="h-4 w-4" /> Save DYP
                    </Button>
                    <p className="text-[11.5px] text-slate-500">{draft.dyp_contributors.length} player(s) marked done</p>
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader title="OFA" description="One for all — one player's big task" />
                  <CardBody className="space-y-3">
                    <Field label="Task" htmlFor="ofa-task">
                      <TextInput
                        id="ofa-task"
                        value={draft.ofa_task ?? ''}
                        onChange={(event) => setDraft({ ...draft, ofa_task: event.target.value })}
                        placeholder="Hatch 53 monsters"
                        disabled={!canManage}
                      />
                    </Field>
                    <Field label="Assigned to" htmlFor="ofa-holder">
                      <Select
                        id="ofa-holder"
                        value={draft.ofa_holder_id ? String(draft.ofa_holder_id) : ''}
                        onChange={(event) => setDraft({ ...draft, ofa_holder_id: event.target.value || null })}
                        disabled={!canManage}
                      >
                        <option value="">Unassigned</option>
                        {aliases.map((row) => (
                          <option key={row.discord_id} value={String(row.discord_id)}>
                            {row.alias_name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Toggle
                      checked={draft.ofa_done}
                      onChange={(value) => setDraft({ ...draft, ofa_done: value })}
                      label="OFA done"
                      disabled={!canManage}
                    />
                    <Toggle
                      checked={draft.ping_ofa}
                      onChange={(value) => setDraft({ ...draft, ping_ofa: value })}
                      label="Ping the holder"
                      description="Remind them until it is marked done"
                      disabled={!canManage}
                    />
                    <Button size="sm" onClick={() => save({}, 'OFA saved')} disabled={!canManage}>
                      <Save className="h-4 w-4" /> Save OFA
                    </Button>
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader title="JE" description="Joint effort — the team shares one target" />
                  <CardBody className="space-y-3">
                    <Field label="Task" htmlFor="je-task">
                      <TextInput
                        id="je-task"
                        value={draft.je_task ?? ''}
                        onChange={(event) => setDraft({ ...draft, je_task: event.target.value })}
                        placeholder="5 Craft runes"
                        disabled={!canManage}
                      />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Target" htmlFor="je-target">
                        <TextInput
                          id="je-target"
                          value={draft.je_target ?? ''}
                          onChange={(event) => setDraft({ ...draft, je_target: event.target.value })}
                          disabled={!canManage}
                        />
                      </Field>
                      <Field label="Progress" htmlFor="je-progress">
                        <TextInput
                          id="je-progress"
                          value={draft.je_progress}
                          onChange={(event) => setDraft({ ...draft, je_progress: event.target.value })}
                          disabled={!canManage}
                        />
                      </Field>
                    </div>
                    <Toggle
                      checked={draft.je_done}
                      onChange={(value) => setDraft({ ...draft, je_done: value })}
                      label="JE done"
                      disabled={!canManage}
                    />
                    <Toggle
                      checked={draft.ping_je}
                      onChange={(value) => setDraft({ ...draft, ping_je: value })}
                      label="Ping the team"
                      description="Nudge awake players for the remaining JE"
                      disabled={!canManage}
                    />
                    <Button size="sm" onClick={() => save({}, 'JE saved')} disabled={!canManage}>
                      <Save className="h-4 w-4" /> Save JE
                    </Button>
                  </CardBody>
                </Card>
              </div>

              <Card>
                <CardHeader
                  title={
                    <span className="flex items-center gap-2">
                      <Users className="h-4 w-4 text-slate-400" /> Who still owes DYP
                    </span>
                  }
                  description="Mark done by alias or one tap, ping one player now, or mute them for a while. Players who did it in game can be added here even if they are not on the roster."
                  action={
                    <div className="flex items-center gap-2">
                      <Badge tone="slate">
                        {pending.length} of {roster.length || '—'} left
                      </Badge>
                    </div>
                  }
                />
                <CardBody className="space-y-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Add by alias" className="min-w-[200px] flex-1" htmlFor="race-alias">
                      <TextInput
                        id="race-alias"
                        value={aliasDraft}
                        onChange={(event) => setAliasDraft(event.target.value)}
                        placeholder="Player alias (e.g. Thornpike)"
                        disabled={!canManage}
                        list="race-alias-options"
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void addByAlias()
                        }}
                      />
                    </Field>
                    <datalist id="race-alias-options">
                      {aliases.map((row) => (
                        <option key={row.discord_id} value={row.alias_name} />
                      ))}
                    </datalist>
                    <Button size="sm" onClick={addByAlias} disabled={!canManage || !aliasDraft.trim()}>
                      <Plus className="h-4 w-4" /> Add done
                    </Button>
                  </div>

                  {roster.length === 0 ? (
                    <div className="text-[13px] text-slate-500">
                      No team roster recorded yet. Add players to this team in Server setup, or add them by alias above.
                    </div>
                  ) : pending.length === 0 ? (
                    <div className="text-[13px] text-emerald-300">Everyone on the roster is marked done.</div>
                  ) : (
                    <div className="divide-y divide-white/[0.05]">
                      {pending.map((row) => {
                        const pinged = pingMap.get(row.discord_id)
                        const muted = ignoreMap.get(row.discord_id)
                        return (
                          <div
                            key={row.discord_id}
                            className="flex flex-col gap-1.5 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2"
                          >
                            <span className="min-w-0 truncate text-[13px] text-slate-200 sm:flex-1">
                              {aliasName.get(row.discord_id) ?? row.discord_id}
                              {muted ? <Badge tone="amber" className="ml-2">muted</Badge> : null}
                            </span>
                            <span className="text-[11.5px] text-slate-500 sm:flex-none">
                              {pinged ? pinged.ping_count + ' ping(s) · ' + formatDateTime(pinged.last_ping_at) : 'not pinged yet'}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5 sm:flex-none">
                              <Button size="sm" variant="secondary" disabled={!canManage} onClick={() => markDone(row.discord_id)}>
                                <Check className="h-3.5 w-3.5" /> Done
                              </Button>
                              <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => pingPlayer(row.discord_id)} title="Ping this player now">
                                <Bell className="h-3.5 w-3.5" /> Ping
                              </Button>
                              {muted ? (
                                <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => unmutePlayer(row.discord_id)} title="Unmute pings">
                                  <BellOff className="h-3.5 w-3.5" /> Unmute
                                </Button>
                              ) : (
                                <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => mutePlayer(row.discord_id, 3)} title="Mute race pings for 3 hours">
                                  <BellOff className="h-3.5 w-3.5" /> Mute 3h
                                </Button>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {ignores.length > 0 ? (
                    <div className="space-y-1 border-t border-white/[0.07] pt-3">
                      <p className="mono-label">Muted</p>
                      {ignores.map((row) => (
                        <div key={row.discord_id} className="flex items-center gap-3 py-1">
                          <span className="min-w-0 flex-1 truncate text-[12.5px] text-slate-400">
                            {aliasName.get(String(row.discord_id)) ?? String(row.discord_id)}
                          </span>
                          <span className="flex items-center gap-1 text-[11.5px] text-slate-500">
                            <Clock className="h-3 w-3" /> until {formatDateTime(row.until)}
                          </span>
                          <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => unmutePlayer(row.discord_id)}>
                            <X className="h-3.5 w-3.5" /> Unmute
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {extraDone.length > 0 ? (
                    <div className="space-y-1 border-t border-white/[0.07] pt-3">
                      <p className="mono-label">Marked done (not on roster)</p>
                      {extraDone.map((id) => (
                        <div key={id} className="flex items-center gap-3 py-1">
                          <span className="min-w-0 flex-1 truncate text-[12.5px] text-slate-400">
                            {aliasName.get(id) ?? id}
                          </span>
                          <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => unmark(id)}>
                            <X className="h-3.5 w-3.5" /> Undo
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </CardBody>
              </Card>
            </div>

            <div className="min-w-0 space-y-4">
              <Card>
                <CardHeader
                  title="Ping rules"
                  description="Frequency sets the gap between waves and the per-player gap."
                />
                <CardBody className="space-y-3">
                  <Toggle
                    checked={draft.ping_enabled}
                    onChange={(value) => setDraft({ ...draft, ping_enabled: value })}
                    label="DYP reminders"
                    disabled={!canManage}
                  />
                  <Field label="Every" htmlFor="race-interval">
                    <Select
                      id="race-interval"
                      value={String(draft.ping_interval_minutes)}
                      onChange={(event) => setDraft({ ...draft, ping_interval_minutes: Number(event.target.value) })}
                      disabled={!canManage}
                    >
                      {PING_INTERVALS.map((minutes) => (
                        <option key={minutes} value={String(minutes)}>
                          {minutes} minutes
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <p className="text-[11.5px] leading-4 text-slate-500">
                    One wave every {draft.ping_interval_minutes} minutes; each player is pinged at most once per
                    interval and twice per node.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Quiet from" htmlFor="quiet-start">
                      <Select
                        id="quiet-start"
                        value={String(draft.quiet_start_hour)}
                        onChange={(event) => setDraft({ ...draft, quiet_start_hour: Number(event.target.value) })}
                        disabled={!canManage}
                      >
                        {HOURS.map((hour) => (
                          <option key={hour} value={String(hour)}>
                            {hourLabel(hour)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Quiet until" htmlFor="quiet-end">
                      <Select
                        id="quiet-end"
                        value={String(draft.quiet_end_hour)}
                        onChange={(event) => setDraft({ ...draft, quiet_end_hour: Number(event.target.value) })}
                        disabled={!canManage}
                      >
                        {HOURS.map((hour) => (
                          <option key={hour} value={String(hour)}>
                            {hourLabel(hour)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <Field
                    label="Timezone roles"
                    hint={'Role id → UTC offset in minutes, for roles whose names do not say UTC+X. Example {"123": 330}'}
                    htmlFor="tz-roles"
                  >
                    <TextArea
                      id="tz-roles"
                      value={tzText}
                      onChange={(event) => setTzText(event.target.value)}
                      className="font-mono text-[12px]"
                      disabled={!canManage}
                    />
                  </Field>
                  <Button
                    size="sm"
                    onClick={() => {
                      try {
                        const parsed = tzText.trim() ? JSON.parse(tzText) : {}
                        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('Expected an object')
                        void save({ timezone_roles: parsed }, 'Ping rules saved')
                      } catch (err) {
                        toast.error('Timezone roles must be a JSON object', err instanceof Error ? err.message : undefined)
                      }
                    }}
                    disabled={!canManage}
                  >
                    <Save className="h-4 w-4" /> Save ping rules
                  </Button>
                  <p className="text-[11.5px] leading-4 text-slate-500">
                    Quiet hours use each player&apos;s own clock from their timezone role. A player without a
                    timezone role stays eligible at any hour and can mute with <span className="font-mono">!ignore 3h</span>.
                  </p>
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="Node sheet"
                  description="Upload the JSON sheet once, then load any node from it."
                  action={
                    <Button size="sm" variant="ghost" onClick={refreshSheets}>
                      <RefreshCw className="h-3.5 w-3.5" />
                    </Button>
                  }
                />
                <CardBody className="space-y-3">
                  {sheets.length > 0 ? (
                    <Field label="Saved sheets" htmlFor="sheet-select">
                      <Select
                        id="sheet-select"
                        value={draft.sheet_name ?? ''}
                        onChange={(event) => {
                          const row = sheets.find((sheet) => sheet.name === event.target.value)
                          if (row) loadSheetIntoEditor(row)
                        }}
                      >
                        <option value="">Pick a sheet…</option>
                        {sheets.map((row) => (
                          <option key={row.name} value={row.name}>
                            {row.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  ) : null}

                  <Field label="Sheet name" htmlFor="sheet-name">
                    <TextInput
                      id="sheet-name"
                      value={sheetName}
                      onChange={(event) => setSheetName(event.target.value)}
                      disabled={!canManageSheets}
                    />
                  </Field>

                  <div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="application/json,.json"
                      className="hidden"
                      onChange={(event) => void onFile(event.target.files?.[0])}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()} disabled={!canManageSheets}>
                        Upload JSON
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void validateSheet(sheetJson)}>
                        Validate
                      </Button>
                    </div>
                  </div>

                  <Field label="Sheet JSON" htmlFor="sheet-json" hint={'{"1.1": {"ofa": "…", "dyp": "…", "je": "…"}}'}>
                    <TextArea
                      id="sheet-json"
                      value={sheetJson}
                      onChange={(event) => setSheetJson(event.target.value)}
                      className="min-h-[150px] font-mono text-[12px]"
                      disabled={!canManageSheets}
                    />
                  </Field>

                  {sheetWarnings.length > 0 ? (
                    <Alert tone="amber" title={sheetWarnings.length + ' node(s) skipped'}>
                      <ul className="list-disc pl-4">
                        {sheetWarnings.slice(0, 4).map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    </Alert>
                  ) : null}

                  {sheetNodes ? <p className="text-[11.5px] text-slate-500">{sheetList.length} node(s) loaded from the sheet</p> : null}

                  <Button size="sm" onClick={saveSheet} loading={busy === 'sheet'} disabled={!canManageSheets}>
                    <Save className="h-4 w-4" /> Save sheet
                  </Button>
                  {!isStaff ? (
                    <p className="text-[11.5px] leading-4 text-slate-500">
                      Staff with the Race feature can change the shared node sheet; team leads can load nodes from it.
                    </p>
                  ) : null}
                </CardBody>
              </Card>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
