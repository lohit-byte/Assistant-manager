'use client'

import { useEffect, useMemo, useState } from 'react'
import { Plus, Save, Trash2, UserRound, Users, X } from 'lucide-react'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Divider,
  EmptyState,
  Field,
  Select,
  TextInput,
} from '@/components/ui'
import { useGuild } from '@/components/guild-shell'
import {
  addTeamCaptain,
  createTeam,
  deleteTeam,
  removeTeamCaptain,
  requestApproval,
  saveTeam,
  updateTeamCaptainSlot,
} from '@/lib/data'
import { needsOwnerApproval } from '@/lib/approvals'
import { createClient } from '@/lib/supabase/client'
import { effectiveTeamLimit, isPremiumActive, planLabel, teamLimitLabel } from '@/lib/plans'
import { aliasForDiscordId, isSnowflake, NO_ALIAS_LABEL } from '@/lib/format'
import {
  CAPTAIN_SLOTS,
  CAPTAIN_SLOT_LABELS,
  GUILD_SETUP_LABELS,
  MAX_TEAM_CAPTAINS,
  captainSlotError,
  effectiveCaptainSlot,
  isCaptainSlot,
  slotCounts,
  validateGuildSetup,
  type CaptainSlot,
  type GuildSetupErrors,
  type GuildSetupField,
  type GuildSetupValues,
} from '@/lib/setup'
import { useToast } from '@/lib/toast'
import type { Alias, Guild, Team, TeamCaptain } from '@/lib/types'

export interface TeamSetupProps {
  guild: Guild
  teams: Team[]
  /** Captain rows grouped by team id. */
  captainsByTeam: Record<number, TeamCaptain[]>
  aliases: Alias[]
  detectedWarChannels: string[]
  /** Reload the guild row and the teams snapshot after every write. */
  onChanged: () => Promise<void> | void
}

interface TeamDraft {
  name: string
  war_channel_id: string
  team_role_id: string
  race_channel_id: string
  race_role_id: string
}

interface EditorState {
  /** Null while creating a new team. */
  team: Team | null
  draft: TeamDraft
}

/** Channel/role fields a team edit can change; a non-owner sends only the changed ones. */
const TEAM_CHANNEL_FIELDS = ['war_channel_id', 'team_role_id', 'race_channel_id', 'race_role_id'] as const

const TEAM_FIELD_LABELS: Record<(typeof TEAM_CHANNEL_FIELDS)[number], string> = {
  war_channel_id: 'war channel',
  team_role_id: 'team role',
  race_channel_id: 'race channel',
  race_role_id: 'race role',
}

/** Colour only marks the slot in the captain list; the label carries the meaning. */
const CAPTAIN_SLOT_TONES: Record<CaptainSlot, 'blue' | 'slate' | 'green'> = {
  lead: 'blue',
  co_lead: 'slate',
  helper: 'green',
}

/** Only validation and write errors stay inline; successes are confirmed with a toast. */
type Feedback = { tone: 'red'; text: string } | null

/** Guild-row ids rendered in the text inputs; empty string means "not set". */
function guildSetupValues(row: Guild): GuildSetupValues {
  const id = (value: Guild['maze_channel_id']) =>
    value !== null && value !== undefined ? String(value) : ''
  return {
    maze_channel_id: id(row.maze_channel_id),
    absence_channel_id: id(row.absence_channel_id),
  }
}

function valuesFromTeam(team?: Team | null): TeamDraft {
  const channel = (id: Team['war_channel_id']) =>
    id !== null && id !== undefined ? String(id) : ''
  return {
    name: team?.name ?? '',
    war_channel_id: channel(team?.war_channel_id ?? null),
    team_role_id: channel(team?.team_role_id ?? null),
    race_channel_id: channel(team?.race_channel_id ?? null),
    race_role_id: channel(team?.race_role_id ?? null),
  }
}

/** Channel ids are Discord snowflakes; empty means "not linked". */
function validateChannelId(value: string, label: string): string | null {
  const clean = value.trim()
  if (!clean) return null
  if (!isSnowflake(clean)) return `${label} must be a Discord ID (17–20 digits), or empty.`
  return null
}

/**
 * Server configuration (Server setup / Teams feature): the maze and absence channels, plus
 * the teams (one war channel each) and their captains. TeamSetup owns every write; the setup
 * page only loads the extra rows it needs and reloads after each save.
 */
export function TeamSetup({
  guild,
  teams,
  captainsByTeam,
  aliases,
  detectedWarChannels,
  onChanged,
}: TeamSetupProps) {
  const { access } = useGuild()
  const [server, setServer] = useState<GuildSetupValues>(() => guildSetupValues(guild))
  const [serverErrors, setServerErrors] = useState<GuildSetupErrors>({})
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [captainAlias, setCaptainAlias] = useState('')
  const [captainId, setCaptainId] = useState('')
  /** Slot for the next captain added from either input; empty slots are optional. */
  const [captainSlot, setCaptainSlot] = useState<CaptainSlot>('co_lead')
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const toast = useToast()

  // The parent refreshes the guild row after a save; keep the server fields in sync with it.
  useEffect(() => {
    setServer(guildSetupValues(guild))
  }, [guild.guild_id, guild.maze_channel_id, guild.absence_channel_id])

  /** Editing a field clears its inline error; the next save re-validates everything. */
  const updateServer = (field: GuildSetupField, value: string) => {
    setServer((current) => ({ ...current, [field]: value }))
    setServerErrors((current) => ({ ...current, [field]: undefined }))
  }

  const maxTeams = effectiveTeamLimit(guild)
  const maxTeamsLabel = teamLimitLabel(maxTeams)
  const planText =
    guild.premium_status === 'trial'
      ? 'Free trial'
      : isPremiumActive(guild)
        ? planLabel(guild)
        : 'Expired'
  const atTeamLimit = teams.length >= maxTeams
  const detectedCount = detectedWarChannels.length

  const availableCaptainAliases = useMemo(() => {
    const teamId = editor?.team?.id
    const taken = new Set(
      (teamId !== undefined ? captainsByTeam[teamId] ?? [] : []).map((captain) =>
        String(captain.discord_id),
      ),
    )
    return aliases.filter((alias) => !taken.has(String(alias.discord_id)))
  }, [aliases, captainsByTeam, editor?.team?.id])

  const openNew = (prefill?: { war?: string }) => {
    setFeedback(null)
    setCaptainAlias('')
    setCaptainId('')
    setEditor({
      team: null,
      draft: {
        name: `Team ${teams.length + 1}`,
        war_channel_id: prefill?.war ?? '',
        team_role_id: '',
        race_channel_id: '',
        race_role_id: '',
      },
    })
  }

  const openEdit = (team: Team) => {
    setFeedback(null)
    setCaptainAlias('')
    setCaptainId('')
    setEditor({ team, draft: valuesFromTeam(team) })
  }

  const updateDraft = (patch: Partial<TeamDraft>) => {
    setEditor((current) => (current ? { ...current, draft: { ...current.draft, ...patch } } : current))
  }

  const reload = async () => {
    await onChanged()
  }

  const saveServer = async () => {
    setFeedback(null)
    const result = validateGuildSetup(server)
    if (!result.ok) {
      setServerErrors(result.errors)
      setFeedback({ tone: 'red', text: 'Check the highlighted IDs, then save again.' })
      return
    }
    setServerErrors({})

    setBusy('server')
    try {
      // Non-owner/creator staff queue the channel change for the owner; only the owner's or creator's own
      // click writes the guild row directly (Phase 2 approval queue).
      if (needsOwnerApproval(access)) {
        await requestApproval({
          guildId: String(guild.guild_id),
          kind: 'change_channels',
          payload: {
            maze_channel_id: result.update.maze_channel_id,
            absence_channel_id: result.update.absence_channel_id,
          },
          summary: `Change server channels — maze: ${result.update.maze_channel_id ?? 'not set'}, absence: ${result.update.absence_channel_id ?? 'not set'}.`,
        })
        await reload()
        toast.info(
          'Channel change sent to the owner',
          'The channels change only after the owner accepts.',
        )
        return
      }

      // One write for the channel fields. The deprecated role ids are carried through
      // unchanged so saving never clears a value the bot no longer reads.
      const { error } = await createClient()
        .from('guilds')
        .update(result.update)
        .eq('guild_id', guild.guild_id)
      if (error) throw new Error(error.message)
      await reload()
      toast.success('Server setup saved')
    } catch (caught) {
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not save the server settings.',
      })
    } finally {
      setBusy(null)
    }
  }

  const saveEditor = async () => {
    if (!editor) return
    setFeedback(null)
    const values = editor.draft
    const name = values.name.trim()
    const channelError =
      validateChannelId(values.war_channel_id, 'War channel ID') ??
      validateChannelId(values.team_role_id, 'Team role ID') ??
      validateChannelId(values.race_channel_id, 'Race channel ID') ??
      validateChannelId(values.race_role_id, 'Race role ID')
    if (!name || channelError) {
      setFeedback({ tone: 'red', text: channelError ?? 'Enter a team name.' })
      return
    }

    setBusy('team-save')
    try {
      const supabase = createClient()
      const guildId = String(guild.guild_id)
      if (editor.team) {
        // Editing an existing team: the owner writes directly, everyone else queues a
        // change_channels request with only the fields that actually changed.
        if (needsOwnerApproval(access)) {
          const team = editor.team
          const before = valuesFromTeam(team)
          const payload: Record<string, unknown> = { team_id: team.id }
          if (name !== team.name) payload.name = name
          for (const field of TEAM_CHANNEL_FIELDS) {
            const next = values[field].trim()
            if (next !== before[field].trim()) payload[field] = next || null
          }
          const changed = Object.keys(payload).filter((key) => key !== 'team_id')
          if (changed.length === 0) {
            setEditor(null)
            toast.info('Nothing to change', 'Edit the team name or a channel id first.')
            return
          }
          await requestApproval({
            guildId,
            kind: 'change_channels',
            payload,
            summary: `Change team “${team.name}” — ${changed
              .map((key) =>
                key === 'name' ? 'name' : TEAM_FIELD_LABELS[key as (typeof TEAM_CHANNEL_FIELDS)[number]],
              )
              .join(', ')} updated.`,
          })
          setEditor(null)
          await reload()
          toast.info(
            `Team “${team.name}” change sent to the owner`,
            'The team changes only after the owner accepts.',
          )
          return
        }
        await saveTeam(supabase, editor.team, { ...values, name })
      } else {
        await createTeam(supabase, guildId, { ...values, name })
      }
      setEditor(null)
      await reload()
      toast.success(`Team “${name}” saved`)
    } catch (caught) {
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not save the team.',
      })
    } finally {
      setBusy(null)
    }
  }

  const removeTeam = async (team: Team) => {
    const queued = needsOwnerApproval(access)
    if (
      !window.confirm(
        queued
          ? `Ask the owner to delete “${team.name}”? Its war data is kept — only the team and its captains are removed, and only after the owner accepts.`
          : `Delete “${team.name}”? Its war data is kept — only the team and its captains are removed.`,
      )
    ) {
      return
    }
    setBusy(`delete-${team.id}`)
    setFeedback(null)
    try {
      if (queued) {
        await requestApproval({
          guildId: String(guild.guild_id),
          kind: 'delete_team',
          payload: { team_id: team.id },
          summary: `Delete team “${team.name}” and its captain slots (war history is kept).`,
        })
        setEditor(null)
        await reload()
        toast.info(
          `Delete request for “${team.name}” sent to the owner`,
          'The team is removed only after the owner accepts.',
        )
        return
      }
      await deleteTeam(createClient(), team.id)
      setEditor(null)
      await reload()
      toast.success(`Team “${team.name}” deleted`)
    } catch (caught) {
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not delete the team.',
      })
    } finally {
      setBusy(null)
    }
  }

  const addCaptain = async (value: string) => {
    if (!editor?.team) return
    setFeedback(null)
    // Validate before writing: the same rules the data layer enforces, so a full slot shows
    // the limit message without a round-trip.
    const slotError = captainSlotError(captainsByTeam[editor.team.id] ?? [], captainSlot, value)
    if (slotError) {
      setFeedback({ tone: 'red', text: slotError })
      return
    }
    setBusy('captain-add')
    try {
      await addTeamCaptain(
        createClient(),
        String(guild.guild_id),
        editor.team.id,
        value,
        captainSlot,
      )
      setCaptainAlias('')
      setCaptainId('')
      await reload()
      toast.success(`${CAPTAIN_SLOT_LABELS[captainSlot]} added`)
    } catch (caught) {
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not add the captain.',
      })
    } finally {
      setBusy(null)
    }
  }

  const removeCaptain = async (captain: TeamCaptain) => {
    if (!editor?.team) return
    setBusy(`captain-${captain.discord_id}`)
    setFeedback(null)
    try {
      await removeTeamCaptain(createClient(), editor.team.id, String(captain.discord_id))
      await reload()
      toast.success('Captain removed')
    } catch (caught) {
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not remove the captain.',
      })
    } finally {
      setBusy(null)
    }
  }

  const changeCaptainSlot = async (captain: TeamCaptain, slot: CaptainSlot) => {
    if (!editor?.team || effectiveCaptainSlot(captain) === slot) return
    setFeedback(null)
    // The five-slot rules (the Co-lead cap is app-enforced; Lead and Helper are also DB
    // unique). The change keeps the same person on the team, so only the target slot counts.
    const slotError = captainSlotError(
      captainsByTeam[editor.team.id] ?? [],
      slot,
      captain.discord_id,
    )
    if (slotError) {
      setFeedback({ tone: 'red', text: slotError })
      return
    }
    setBusy(`captain-slot-${captain.discord_id}`)
    try {
      await updateTeamCaptainSlot(
        createClient(),
        String(guild.guild_id),
        editor.team.id,
        String(captain.discord_id),
        slot,
      )
      await reload()
      toast.success(`Slot changed to ${CAPTAIN_SLOT_LABELS[slot]}`)
    } catch (caught) {
      setFeedback({
        tone: 'red',
        text: caught instanceof Error ? caught.message : 'Could not change the captain slot.',
      })
    } finally {
      setBusy(null)
    }
  }

  const renderEditor = (current: EditorState, isNew: boolean) => {
    const team = current.team
    const drafts = current.draft
    const captains = team ? captainsByTeam[team.id] ?? [] : []
    const atCaptainLimit = captains.length >= MAX_TEAM_CAPTAINS
    const counts = slotCounts(captains)

    return (
      <div className="well space-y-4 p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="mono-label">{isNew ? 'New team' : 'Edit team'}</p>
          <button
            type="button"
            onClick={() => setEditor(null)}
            className="p-1 text-slate-500 transition-colors hover:text-slate-100"
            aria-label="Close team editor"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Team name">
            <TextInput
              value={drafts.name}
              onChange={(event) => updateDraft({ name: event.target.value })}
              placeholder="Team name"
            />
          </Field>
          <Field label="Team role ID">
            <TextInput
              value={drafts.team_role_id}
              onChange={(event) => updateDraft({ team_role_id: event.target.value })}
              placeholder="Role ID"
              inputMode="numeric"
              className="data-mono"
            />
          </Field>
          <Field label="War channel ID">
            <TextInput
              value={drafts.war_channel_id}
              onChange={(event) => updateDraft({ war_channel_id: event.target.value })}
              placeholder="Channel ID"
              inputMode="numeric"
              className="data-mono"
            />
          </Field>
        </div>

        <div className="space-y-3 border-t border-white/[0.07] pt-4">
          <div>
            <p className="mono-label">Race</p>
            <p className="mt-1 text-[11.5px] leading-4 text-slate-500">
              Optional. Race reminders go to the race channel and ping the race role; both fall back
              to the war channel and team role when empty.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Race channel ID" htmlFor="race-channel-id" hint="Leave empty to use the war channel">
              <TextInput
                id="race-channel-id"
                value={drafts.race_channel_id}
                onChange={(event) => updateDraft({ race_channel_id: event.target.value })}
                placeholder="Channel ID"
                inputMode="numeric"
                className="data-mono"
              />
            </Field>
            <Field label="Race role ID" htmlFor="race-role-id" hint="Leave empty to use the team role">
              <TextInput
                id="race-role-id"
                value={drafts.race_role_id}
                onChange={(event) => updateDraft({ race_role_id: event.target.value })}
                placeholder="Role ID"
                inputMode="numeric"
                className="data-mono"
              />
            </Field>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={saveEditor} loading={busy === 'team-save'} size="sm">
            <Save className="h-3.5 w-3.5" /> Save team
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setEditor(null)}>
            Cancel
          </Button>
          {team ? (
            <Button
              variant="danger"
              size="sm"
              className="ml-auto"
              onClick={() => removeTeam(team)}
              loading={busy === `delete-${team.id}`}
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete team
            </Button>
          ) : null}
        </div>

        {team ? (
          <p className="text-[11.5px] text-slate-500">Deleting keeps the team’s war history.</p>
        ) : null}

        <Divider />

        {team ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="mono-label">Captains</p>
              <span className="text-[11.5px] text-slate-500">
                Lead {counts.lead}/1 · Co-lead {counts.co_lead}/3 · Helper {counts.helper}/1
                {' · '}
                {captains.length}/{MAX_TEAM_CAPTAINS} filled
              </span>
            </div>

            {atCaptainLimit ? (
              <p className="text-[11.5px] text-slate-500">
                All five captain slots are filled (1 Lead, 3 Co-leads, 1 Helper). Remove one
                before adding another.
              </p>
            ) : null}

            {captains.length === 0 ? (
              <p className="text-[11.5px] text-slate-500">No captains yet.</p>
            ) : (
              <ul className="border-t border-white/[0.07]">
                {captains.map((captain, index) => {
                  const alias = aliasForDiscordId(aliases, captain.discord_id)
                  const slot = effectiveCaptainSlot(captain)
                  // A row read before the slot migration has no column to write, so it shows
                  // the effective Co-lead label only (the page must not break pre-migration).
                  const canEditSlot = isCaptainSlot(captain.slot)
                  const slotBusy = busy === `captain-slot-${captain.discord_id}`
                  return (
                    <li
                      key={String(captain.discord_id)}
                      className="flex items-center justify-between gap-3 border-b border-white/[0.07] py-1.5"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-[12.5px]">
                        <UserRound className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        <Badge tone={CAPTAIN_SLOT_TONES[slot]} dot>
                          {CAPTAIN_SLOT_LABELS[slot]}
                        </Badge>
                        <span className="truncate text-slate-200">{alias ?? NO_ALIAS_LABEL}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {canEditSlot ? (
                          <Select
                            value={slot}
                            onChange={(event) =>
                              void changeCaptainSlot(captain, event.target.value as CaptainSlot)
                            }
                            disabled={slotBusy}
                            aria-label={`Slot for ${alias ?? `captain ${index + 1}`}`}
                            className="w-[94px] shrink-0 text-[11.5px]"
                          >
                            {CAPTAIN_SLOTS.map((option) => (
                              <option key={option} value={option}>
                                {CAPTAIN_SLOT_LABELS[option]}
                              </option>
                            ))}
                          </Select>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => removeCaptain(captain)}
                          disabled={busy === `captain-${captain.discord_id}`}
                          className="p-1 text-slate-500 transition-colors hover:text-danger-300"
                          aria-label={`Remove captain ${alias ?? index + 1}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Add captain by alias">
                <div className="flex gap-2">
                  <Select
                    value={captainAlias}
                    onChange={(event) => setCaptainAlias(event.target.value)}
                    aria-label="Captain alias"
                    className="min-w-0 flex-1"
                  >
                    <option value="">Select alias</option>
                    {availableCaptainAliases.map((alias) => (
                      <option key={alias.id} value={String(alias.discord_id)}>
                        {alias.alias_name}
                      </option>
                    ))}
                  </Select>
                  <Select
                    value={captainSlot}
                    onChange={(event) => setCaptainSlot(event.target.value as CaptainSlot)}
                    aria-label="Captain slot"
                    className="w-[94px] shrink-0 text-[11.5px]"
                  >
                    {CAPTAIN_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>
                        {CAPTAIN_SLOT_LABELS[slot]}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!captainAlias || atCaptainLimit}
                    loading={busy === 'captain-add'}
                    onClick={() => void addCaptain(captainAlias)}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>
              </Field>
              <Field
                label="Add by Discord ID"
                hint="The new captain fills the slot selected above."
              >
                <div className="flex gap-2">
                  <TextInput
                    value={captainId}
                    onChange={(event) => setCaptainId(event.target.value)}
                    placeholder="Discord ID"
                    inputMode="numeric"
                    className="data-mono"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!captainId.trim() || atCaptainLimit}
                    loading={busy === 'captain-add'}
                    onClick={() => void addCaptain(captainId)}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>
              </Field>
            </div>
          </div>
        ) : (
          <p className="text-[11.5px] text-slate-500">Save the team to add captains.</p>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {feedback ? (
        <Alert tone={feedback.tone} onDismiss={() => setFeedback(null)}>
          {feedback.text}
        </Alert>
      ) : null}

      <section id="setup-roles" className="scroll-mt-20">
        <Card>
          <CardHeader
            title="Channels"
            description="The bot reads these channel IDs. Empty means not set."
          />
        <CardBody className="space-y-4">
          <div>
            <p className="mono-label mb-2">Channels</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={GUILD_SETUP_LABELS.maze_channel_id}
                error={serverErrors.maze_channel_id}
              >
                <TextInput
                  value={server.maze_channel_id}
                  onChange={(event) => updateServer('maze_channel_id', event.target.value)}
                  placeholder="Channel ID"
                  inputMode="numeric"
                  className="data-mono"
                />
              </Field>
              <Field
                label={GUILD_SETUP_LABELS.absence_channel_id}
                error={serverErrors.absence_channel_id}
                hint="Players post absences there as “alias 19 Nov - 21 Nov” (or with times). Staff can still use !war absent add."
              >
                <TextInput
                  value={server.absence_channel_id}
                  onChange={(event) => updateServer('absence_channel_id', event.target.value)}
                  placeholder="Channel ID"
                  inputMode="numeric"
                  className="data-mono"
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
            <p className="text-[12px] text-slate-500">
              {planText} · {maxTeamsLabel === 'Unlimited' ? 'unlimited teams' : `${maxTeamsLabel} ${maxTeams === 1 ? 'team' : 'teams'} max`}
            </p>
            <Button onClick={saveServer} loading={busy === 'server'} size="sm">
              <Save className="h-3.5 w-3.5" /> Save
            </Button>
          </div>
        </CardBody>
        </Card>
      </section>

      <section id="setup-teams" className="scroll-mt-20">
        <Card>
          <CardHeader
            title="Subteams"
          description={
            maxTeamsLabel === 'Unlimited' ? `${teams.length} teams · no limit` : `${teams.length}/${maxTeams} teams`
          }
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => openNew()}
              disabled={atTeamLimit || editor?.team === null}
            >
              <Plus className="h-3.5 w-3.5" /> Add team
            </Button>
          }
        />
        <CardBody className="space-y-3">
          {atTeamLimit ? (
            <p className="text-[12px] text-slate-500">
              Team limit reached. Delete a team to add another.
            </p>
          ) : null}

          {teams.length === 0 ? (
            <EmptyState
              icon={<Users className="h-7 w-7" />}
              title="No teams"
              description="Add a team to link its war channel"
            />
          ) : (
            <div className="border-t border-white/[0.07]">
              {teams.map((team) => {
                const captains = captainsByTeam[team.id] ?? []
                const isEditing = editor?.team?.id === team.id
                return (
                  <div key={team.id} className="border-b border-white/[0.07]">
                    <div className="flex items-center justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-slate-200">{team.name}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-slate-500">
                          <span>
                            War{' '}
                            {team.war_channel_id ? (
                              <span className="data-mono text-slate-400">
                                {String(team.war_channel_id)}
                              </span>
                            ) : (
                              <span className="text-warn-300">not linked</span>
                            )}
                          </span>
                          <span>
                            Race{' '}
                            {team.race_channel_id || team.race_role_id ? (
                              <span className="data-mono text-slate-400">
                                {team.race_channel_id ? String(team.race_channel_id) : 'war'}
                                {team.race_role_id ? ` · role ${String(team.race_role_id)}` : ''}
                              </span>
                            ) : (
                              <span className="text-slate-500">same as war</span>
                            )}
                          </span>
                          <span>
                            Captains{' '}
                            <span className="text-slate-400">
                              {captains.length === 0
                                ? 'none'
                                : captains
                                    .map((captain) => {
                                      const alias =
                                        aliasForDiscordId(aliases, captain.discord_id) ??
                                        NO_ALIAS_LABEL
                                      const label =
                                        CAPTAIN_SLOT_LABELS[effectiveCaptainSlot(captain)]
                                      return `${alias} (${label})`
                                    })
                                    .join(', ')}
                            </span>
                          </span>
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => (isEditing ? setEditor(null) : openEdit(team))}
                        >
                          {isEditing ? 'Close' : 'Edit'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete ${team.name}`}
                          loading={busy === `delete-${team.id}`}
                          onClick={() => void removeTeam(team)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                    {isEditing && editor ? (
                      <div className="pb-4">{renderEditor(editor, false)}</div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          {editor && editor.team === null ? <div className="pt-1">{renderEditor(editor, true)}</div> : null}
        </CardBody>
        </Card>
      </section>

      {detectedCount > 0 ? (
        <Card>
          <CardHeader
            title="Detected channels"
            description="War activity recorded here with no team yet"
          />
          <CardBody>
            <ul className="border-t border-white/[0.07]">
              {detectedWarChannels.map((channelId) => (
                <li
                  key={`war-${channelId}`}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] py-2.5"
                >
                  <span className="flex items-center gap-2">
                    <Badge tone="amber" dot>
                      War
                    </Badge>
                    <span className="data-mono text-[12px] text-slate-400">{channelId}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={atTeamLimit}
                    onClick={() => openNew({ war: channelId })}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add as team
                  </Button>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
    </div>
  )
}
