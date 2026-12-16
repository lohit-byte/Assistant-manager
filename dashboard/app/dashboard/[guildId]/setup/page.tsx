'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Check, RefreshCw } from 'lucide-react'
import { useGuild } from '@/components/guild-shell'
import { FeatureOnlyPanel } from '@/components/staff-only'
import { ApprovalsPanel } from '@/components/approvals-panel'
import { StaffAppointments } from '@/components/staff-appointments'
import { TeamSetup } from '@/components/team-setup'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EffortBadge,
  GoalProgress,
  PageHeader,
  Reassurance,
  Spinner,
  buttonClass,
} from '@/components/ui'
import { getTeamsOverview } from '@/lib/data'
import { createClient } from '@/lib/supabase/client'
import { effectiveTeamLimit } from '@/lib/plans'
import { buildSetupSummary } from '@/lib/setup'
import { canManageStaff } from '@/lib/permissions'
import { canDecideApprovals } from '@/lib/approvals'
import type { Alias, TeamCaptain } from '@/lib/types'

/**
 * Server setup page (Server setup OR Teams feature; owner/creator always hold both): progress
 * at a glance, then a numbered checklist that points at the forms which own every write.
 * TeamSetup owns team creation, channel linking, captains, the maze channel and the absence
 * channel; StaffAppointments owns the owner/creator-only staff list. This page only loads what it
 * needs and keeps it fresh.
 */
export default function SetupPage() {
  const { canUseFeature } = useGuild()
  if (!canUseFeature('server_setup') && !canUseFeature('teams')) {
    return <FeatureOnlyPanel features={['server_setup', 'teams']} />
  }
  return <SetupContent />
}

function SetupContent() {
  const { guildId, guild, access, teams, refresh } = useGuild()
  const [captainsByTeam, setCaptainsByTeam] = useState<Record<number, TeamCaptain[]>>({})
  const [aliases, setAliases] = useState<Alias[]>([])
  const [detectedWarChannels, setDetectedWarChannels] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') setRefreshing(true)
      else setLoading(true)
      setError(null)

      try {
        const overview = await getTeamsOverview(createClient(), guildId)
        setCaptainsByTeam(
          Object.fromEntries(
            overview.teams.map((snapshot) => [snapshot.team.id, snapshot.captains]),
          ),
        )
        setAliases(overview.aliases)
        setDetectedWarChannels(overview.detectedWarChannels)
      } catch (caught) {
        // A missing teams/team_captains migration (or any failed read) must not block the
        // role fields: keep the last snapshot and let TeamSetup show its empty state.
        setError(
          caught instanceof Error ? caught.message : 'Could not load the team snapshot.',
        )
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [guildId],
  )

  useEffect(() => {
    void load()
  }, [load])

  // TeamSetup calls this after every write: refresh the shell (guild row + teams) first, then
  // reload captains, aliases and detected channels so the same page reflects the change.
  const onChanged = useCallback(async () => {
    await refresh()
    await load('refresh')
  }, [load, refresh])

  // Staff are appointed below, so the checklist is the two channel ids and the
  // first team.
  const setup = buildSetupSummary({
    teamCount: teams.length,
    maxTeams: effectiveTeamLimit(guild),
    mazeChannelId: guild.maze_channel_id,
    absenceChannelId: guild.absence_channel_id,
  })
  const totalIdFields = setup.tasks.filter((task) => task.key !== 'teams').length
  const remainingFields = setup.tasks.filter(
    (task) => task.key !== 'teams' && !task.configured,
  ).length

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Server setup"
        description="Channels, teams, captains and staff appointments for this server"
        actions={
          <>
            <Link href={`/dashboard/${guildId}`} className={buttonClass('ghost', 'sm')}>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              Overview
            </Link>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void load('refresh')}
              loading={refreshing}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Refresh
            </Button>
          </>
        }
      />

      {error ? (
        <Alert tone="amber" className="mb-4" title="Could not load the team snapshot">
          {error} The channel fields still save.
        </Alert>
      ) : null}

      {loading ? (
        <Spinner label="Loading team data" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-4 lg:sticky lg:top-16 lg:self-start">
            <Card>
              <CardHeader title="Progress" description="The bot is already in the server" />
              <CardBody className="space-y-3">
                <GoalProgress
                  value={setup.configured}
                  max={setup.total}
                  headStart={0.2}
                  label="Setup checklist"
                  hint={`${setup.configured} of ${setup.total} steps set · the installed bot is the head start`}
                />
                <EffortBadge
                  text={
                    remainingFields === 0
                      ? `${totalIdFields} of ${totalIdFields} ID fields set`
                      : `${remainingFields} of ${totalIdFields} ID fields left · one Save`
                  }
                />
                <Reassurance
                  items={[
                    `One Save writes all ${totalIdFields} ID fields`,
                    'Team changes save immediately',
                    'Empty means “not set”, not an error',
                  ]}
                />
              </CardBody>
            </Card>

            <Card>
              <CardHeader title="What the bot reads" />
              <CardBody className="space-y-2 text-[11.5px] leading-5 text-slate-500">
                <p>
                  Staff: the server owner, Administrator and Manage Server count automatically,
                  plus the people appointed with the Staff appointments block below.
                </p>
                <p>The maze channel receives discount pings.</p>
                <p>The absence channel collects date-range absence posts.</p>
                <p>Each team owns one war channel and its captains.</p>
              </CardBody>
            </Card>
          </aside>

          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader
                title="Setup steps"
                description={`${setup.configured} of ${setup.total} done`}
                action={
                  setup.next ? (
                    <span className="text-[11.5px] text-warn-300">Next: {setup.next.label}</span>
                  ) : (
                    <Badge tone="green" dot>
                      Complete
                    </Badge>
                  )
                }
              />
              <ol className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
                {setup.tasks.map((task, index) => {
                  const isNext = setup.next?.key === task.key
                  return (
                    <li
                      key={task.key}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3"
                    >
                      <span className="data-mono w-5 shrink-0 text-[11px] text-slate-500">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span
                        className={
                          task.configured
                            ? 'flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] bg-sage-500/20 text-sage-400'
                            : 'flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-white/[0.2]'
                        }
                        aria-hidden
                      >
                        {task.configured ? <Check className="h-2.5 w-2.5" /> : null}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-slate-200">
                          {task.label}
                          {isNext ? <span className="mono-label">next</span> : null}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">{task.value}</p>
                      </div>
                      {task.configured ? (
                        <Badge tone="green" dot>
                          Set
                        </Badge>
                      ) : (
                        <a
                          href={task.key === 'teams' ? '#setup-teams' : '#setup-roles'}
                          className={buttonClass('secondary', 'sm')}
                        >
                          {task.key === 'teams' ? 'Add team' : 'Set ID'}
                        </a>
                      )}
                    </li>
                  )
                })}
              </ol>
            </Card>

            {canManageStaff(access) ? (
              <StaffAppointments guildId={guildId} aliases={aliases} />
            ) : null}

            {canDecideApprovals(access) ? (
              <ApprovalsPanel guildId={guildId} aliases={aliases} />
            ) : null}

            <TeamSetup
              guild={guild}
              teams={teams}
              captainsByTeam={captainsByTeam}
              aliases={aliases}
              detectedWarChannels={detectedWarChannels}
              onChanged={onChanged}
            />
          </div>
        </div>
      )}
    </div>
  )
}
