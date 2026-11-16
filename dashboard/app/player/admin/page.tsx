'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { CalendarClock, Layers, Map, Pencil, Plus, Trash2 } from 'lucide-react'
import AdminGuard from '@/components/player/admin-guard'
import LadderEditor from '@/components/player/ladder-editor'
import ScheduleGenerator from '@/components/player/schedule-generator'
import { createClient } from '@/lib/supabase/client'
import { FIXTURE_LADDER } from '@/lib/island-fixture'
import { parseLadder, type IslandLadder } from '@/lib/island'
import { mazeWindowSpan } from '@/lib/maze'
import type { MazeType } from '@/lib/maze'
import { MAZE_WINDOWS, type MazeWindow } from '@/lib/constants'
import {
  deleteIslandEvent,
  deleteMazeEvent,
  listAllIslandEvents,
  listAllMazeEvents,
  getMazeWindows,
  isMazeEventConfirmed,
  listIslandSchedules,
  mazeEventMoments,
  mazeEventTitle,
  saveIslandEvent,
  saveMazeEvent,
  setIslandEventPublished,
  type IslandEventRow,
  type IslandScheduleRow,
  type MazeEventRow,
} from '@/lib/player-data'
import { formatDate, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Field,
  PageHeader,
  Select,
  Spinner,
  TextInput,
  buttonClass,
} from '@/components/ui'

type Tab = 'maze' | 'islands' | 'schedules'

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

const EMPTY_ISLAND_LADDER: IslandLadder = {
  event_kind: 'cells',
  duration_hours: 96,
  nodes: [],
  drop: { ...FIXTURE_LADDER.drop },
}

export default function PlayerAdminPage() {
  return (
    <AdminGuard>
      <AdminContent />
    </AdminGuard>
  )
}

function AdminContent() {
  const [tab, setTab] = useState<Tab>('maze')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  const [mazeEvents, setMazeEvents] = useState<MazeEventRow[]>([])
  const [mazeWindows, setMazeWindows] = useState<MazeWindow[]>(MAZE_WINDOWS)
  const [islandEvents, setIslandEvents] = useState<IslandEventRow[]>([])
  const [schedules, setSchedules] = useState<IslandScheduleRow[]>([])
  const [activeIslandId, setActiveIslandId] = useState<number | null>(null)

  const [mazeDraft, setMazeDraft] = useState<{
    id?: number
    title: string
    maze_type: MazeType
    event_start: string
    event_end: string
    published: boolean
  }>({ title: '', maze_type: '7d', event_start: '', event_end: '', published: false })

  const [islandDraft, setIslandDraft] = useState<{
    id?: number
    title: string
    slug: string
    kind: 'cells' | 'vault' | 'relics'
    event_start: string
    event_end: string
    published: boolean
    is_fixture: boolean
    ladder: IslandLadder
  }>({
    title: '',
    slug: '',
    kind: 'cells',
    event_start: '',
    event_end: '',
    published: false,
    is_fixture: false,
    ladder: EMPTY_ISLAND_LADDER,
  })

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const supabase = createClient()
    try {
      const [mazeRows, islandRows, windows] = await Promise.all([
        listAllMazeEvents(supabase),
        listAllIslandEvents(supabase),
        getMazeWindows(supabase),
      ])
      setMazeEvents(mazeRows)
      setIslandEvents(islandRows)
      setMazeWindows(windows)
      const firstIsland = activeIslandId ?? islandRows[0]?.id ?? null
      setActiveIslandId(firstIsland)
      if (firstIsland) setSchedules(await listIslandSchedules(supabase, firstIsland))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load admin data')
    } finally {
      setLoading(false)
    }
  }, [activeIslandId])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refreshSchedules = useCallback(async () => {
    if (!activeIslandId) {
      setSchedules([])
      return
    }
    try {
      setSchedules(await listIslandSchedules(createClient(), activeIslandId))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load schedules')
    }
  }, [activeIslandId])

  useEffect(() => {
    void refreshSchedules()
  }, [refreshSchedules])

  const selectedIsland = useMemo(
    () => islandEvents.find((event) => event.id === activeIslandId) ?? null,
    [activeIslandId, islandEvents],
  )

  const saveMaze = async () => {
    setError(null)
    try {
      if (!mazeDraft.title.trim()) throw new Error('Give the maze event a title')
      const start = fromDateTimeLocal(mazeDraft.event_start)
      const end = fromDateTimeLocal(mazeDraft.event_end)
      if (!start || !end) throw new Error('Set the event start and end')
      if (new Date(end) <= new Date(start)) throw new Error('The end must be after the start')
      await saveMazeEvent(createClient(), {
        id: mazeDraft.id,
        title: mazeDraft.title,
        event_start: start,
        event_end: end,
        maze_type: mazeDraft.maze_type,
        published: mazeDraft.published,
      })
      setFeedback(mazeDraft.id ? 'Maze event updated.' : 'Maze event created.')
      setMazeDraft({ title: '', maze_type: '7d', event_start: '', event_end: '', published: false })
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the maze event')
    }
  }

  const editMaze = (event: MazeEventRow) => {
    setMazeDraft({
      id: event.id,
      title: mazeEventTitle(event),
      maze_type: event.maze_type,
      event_start: toDateTimeLocal(event.event_start),
      event_end: toDateTimeLocal(event.event_end),
      published: isMazeEventConfirmed(event),
    })
    setTab('maze')
  }

  const saveIsland = async () => {
    setError(null)
    try {
      parseLadder(islandDraft.ladder)
      if (!islandDraft.title.trim()) throw new Error('Give the island event a title')
      const start = fromDateTimeLocal(islandDraft.event_start)
      const end = fromDateTimeLocal(islandDraft.event_end)
      if (!start || !end) throw new Error('Set the event start and end')
      if (new Date(end) <= new Date(start)) throw new Error('The end must be after the start')
      await saveIslandEvent(createClient(), {
        id: islandDraft.id,
        slug: islandDraft.slug || slugify(islandDraft.title),
        kind: islandDraft.kind,
        title: islandDraft.title,
        event_start: start,
        event_end: end,
        ladder: islandDraft.ladder,
        is_fixture: islandDraft.is_fixture,
        published: islandDraft.published,
      })
      setFeedback(islandDraft.id ? 'Island event updated.' : 'Island event created.')
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the island event')
    }
  }

  const editIsland = (event: IslandEventRow) => {
    setIslandDraft({
      id: event.id,
      title: event.title,
      slug: event.slug,
      kind: event.kind,
      event_start: toDateTimeLocal(event.event_start),
      event_end: toDateTimeLocal(event.event_end),
      published: event.published,
      is_fixture: event.is_fixture,
      ladder: event.ladder,
    })
    setActiveIslandId(event.id)
    setTab('islands')
  }

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="Operator"
        title="Player products"
        description="Publish the platform maze event, island events and their skip schedules. Players buy one pass; the bot DMs them."
        actions={
          <Link href="/player/admin/passes" className={buttonClass('secondary')}>
            Passes & grants
          </Link>
        }
      />

      {feedback ? (
        <Alert tone="green" onDismiss={() => setFeedback(null)}>
          {feedback}
        </Alert>
      ) : null}
      {error ? (
        <Alert tone="red" title="Something went wrong" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {(
          [
            { key: 'maze', label: 'Maze event', icon: CalendarClock },
            { key: 'islands', label: 'Island events', icon: Map },
            { key: 'schedules', label: 'Schedules', icon: Layers },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
              tab === item.key
                ? 'border-indigo-400/40 bg-indigo-500/10 text-white'
                : 'border-white/[0.08] bg-white/[0.02] text-slate-400 hover:text-slate-200'
            }`}
          >
            <item.icon className="h-4 w-4" />
            {item.label}
          </button>
        ))}
      </div>

      {loading ? <Spinner label="Loading operator data…" /> : null}

      {tab === 'maze' && !loading ? (
        <div className="grid gap-5 xl:grid-cols-2">
          <Card>
            <CardHeader
              title={mazeDraft.id ? 'Edit maze event' : 'New maze event'}
              description="Discount moments are generated from the end time"
              icon={<CalendarClock className="h-4 w-4" />}
            />
            <CardBody className="space-y-3">
              <Field label="Title">
                <TextInput
                  value={mazeDraft.title}
                  onChange={(change) => setMazeDraft({ ...mazeDraft, title: change.target.value })}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Type">
                  <Select
                    value={mazeDraft.maze_type}
                    onChange={(change) =>
                      setMazeDraft({ ...mazeDraft, maze_type: change.target.value as MazeType })
                    }
                  >
                    <option value="7d">7-day</option>
                    <option value="3d">3-day</option>
                  </Select>
                </Field>
                <Field label="Start">
                  <TextInput
                    type="datetime-local"
                    value={mazeDraft.event_start}
                    onChange={(change) =>
                      setMazeDraft({ ...mazeDraft, event_start: change.target.value })
                    }
                  />
                </Field>
                <Field label="End">
                  <TextInput
                    type="datetime-local"
                    value={mazeDraft.event_end}
                    onChange={(change) => setMazeDraft({ ...mazeDraft, event_end: change.target.value })}
                  />
                </Field>
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={mazeDraft.published}
                  onChange={(change) =>
                    setMazeDraft({ ...mazeDraft, published: change.target.checked })
                  }
                />
                Published on the Player pages
              </label>
              <div className="flex flex-wrap gap-2">
                <Button onClick={saveMaze}>
                  <Plus className="h-4 w-4" />
                  {mazeDraft.id ? 'Save changes' : 'Create event'}
                </Button>
                {mazeDraft.id ? (
                  <Button
                    variant="secondary"
                    onClick={() =>
                      setMazeDraft({
                        title: '',
                        maze_type: '7d',
                        event_start: '',
                        event_end: '',
                        published: false,
                      })
                    }
                  >
                    New event
                  </Button>
                ) : null}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Maze events"
              description={`${mazeEvents.length} saved`}
              icon={<CalendarClock className="h-4 w-4" />}
            />
            <CardBody className="space-y-2">
              {mazeEvents.length === 0 ? (
                <p className="text-sm text-slate-500">No maze events yet.</p>
              ) : (
                mazeEvents.map((event) => (
                  <div
                    key={event.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5"
                  >
                    <div>
                      <p className="text-sm font-semibold text-white">{mazeEventTitle(event)}</p>
                      <p className="text-xs text-slate-500">
                        {formatDate(event.event_start)} → {formatDate(event.event_end)} ·{' '}
                        {mazeEventMoments(event, mazeWindows).length} discount moments
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={isMazeEventConfirmed(event) ? 'green' : 'slate'}>
                        {isMazeEventConfirmed(event) ? 'Published' : 'Draft'}
                      </Badge>
                      <button
                        type="button"
                        onClick={() => editMaze(event)}
                        className="rounded p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-white"
                        aria-label="Edit maze event"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Delete “${mazeEventTitle(event)}”?`)) return
                          await deleteMazeEvent(createClient(), event.id)
                          await load()
                        }}
                        className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-300"
                        aria-label="Delete maze event"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Discount windows"
              description={`${mazeWindows.length} windows · hour 0 to hour ${mazeWindowSpan(mazeWindows)} · shared with the team calendar`}
              icon={<Layers className="h-4 w-4" />}
            />
            <CardBody className="space-y-2">
              {mazeWindows.map((window) => (
                <div
                  key={`${window.start}-${window.end}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-sm"
                >
                  <span className="text-slate-300">
                    Hour {window.start} → {window.end}
                  </span>
                  <span className="data-mono text-slate-100">{window.percent}</span>
                </div>
              ))}
              <p className="pt-1 text-xs leading-5 text-slate-500">
                Players get one DM at the start of each window. Staff edit this ladder on the
                server maze page or with <span className="data-mono">!maze windows set</span>; the
                player pages and DMs follow the same table.
              </p>
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === 'islands' && !loading ? (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title={islandDraft.id ? 'Edit island event' : 'New island event'}
              description="Capture the ladder, then generate schedules in the next tab"
              icon={<Map className="h-4 w-4" />}
            />
            <CardBody className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Title">
                  <TextInput
                    value={islandDraft.title}
                    onChange={(change) => {
                      const title = change.target.value
                      setIslandDraft({
                        ...islandDraft,
                        title,
                        slug: islandDraft.id ? islandDraft.slug : slugify(title),
                      })
                    }}
                  />
                </Field>
                <Field label="Slug" hint="Public URL: /player/islands/<slug>">
                  <TextInput
                    value={islandDraft.slug}
                    onChange={(change) =>
                      setIslandDraft({ ...islandDraft, slug: slugify(change.target.value) })
                    }
                  />
                </Field>
                <Field label="Kind">
                  <Select
                    value={islandDraft.kind}
                    onChange={(change) =>
                      setIslandDraft({
                        ...islandDraft,
                        kind: change.target.value as 'cells' | 'vault' | 'relics',
                      })
                    }
                  >
                    <option value="cells">Cells</option>
                    <option value="vault">Vault</option>
                    <option value="relics">Relics</option>
                  </Select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Start">
                    <TextInput
                      type="datetime-local"
                      value={islandDraft.event_start}
                      onChange={(change) =>
                        setIslandDraft({ ...islandDraft, event_start: change.target.value })
                      }
                    />
                  </Field>
                  <Field label="End">
                    <TextInput
                      type="datetime-local"
                      value={islandDraft.event_end}
                      onChange={(change) =>
                        setIslandDraft({ ...islandDraft, event_end: change.target.value })
                      }
                    />
                  </Field>
                </div>
              </div>

              <LadderEditor
                ladder={islandDraft.ladder}
                onChange={(ladder) => setIslandDraft({ ...islandDraft, ladder })}
              />

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="secondary"
                  onClick={() =>
                    setIslandDraft({
                      ...islandDraft,
                      ladder: { ...FIXTURE_LADDER },
                      is_fixture: true,
                    })
                  }
                >
                  Load fixture ladder
                </Button>
                <label className="flex items-center gap-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    checked={islandDraft.published}
                    onChange={(change) =>
                      setIslandDraft({ ...islandDraft, published: change.target.checked })
                    }
                  />
                  Published
                </label>
                <Button onClick={saveIsland}>
                  <Plus className="h-4 w-4" />
                  {islandDraft.id ? 'Save changes' : 'Create event'}
                </Button>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Island events"
              description={`${islandEvents.length} saved`}
              icon={<Map className="h-4 w-4" />}
            />
            <CardBody className="space-y-2">
              {islandEvents.map((event) => (
                <div
                  key={event.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5"
                >
                  <div>
                    <p className="text-sm font-semibold text-white">{event.title}</p>
                    <p className="text-xs text-slate-500">
                      {formatDate(event.event_start)} → {formatDate(event.event_end)} · slug{' '}
                      {event.slug}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={event.published ? 'green' : 'slate'}>
                      {event.published ? 'Published' : 'Draft'}
                    </Badge>
                    <button
                      type="button"
                      onClick={() => editIsland(event)}
                      className="rounded p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-white"
                      aria-label="Edit island event"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await setIslandEventPublished(createClient(), event.id, !event.published)
                        await load()
                      }}
                      className="rounded border border-white/[0.1] px-2 py-1 text-xs text-slate-300 hover:bg-white/[0.06]"
                    >
                      {event.published ? 'Unpublish' : 'Publish'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(`Delete “${event.title}” and its schedules?`)) return
                        await deleteIslandEvent(createClient(), event.id)
                        await load()
                      }}
                      className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-300"
                      aria-label="Delete island event"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === 'schedules' && !loading ? (
        <div className="space-y-4">
          <Card>
            <CardBody>
              <Field label="Island event" hint="Schedules belong to one event">
                <Select
                  value={String(activeIslandId ?? '')}
                  onChange={(change) => setActiveIslandId(Number(change.target.value) || null)}
                >
                  <option value="">Choose an event…</option>
                  {islandEvents.map((event) => (
                    <option key={event.id} value={event.id}>
                      {event.title} ({formatDate(event.event_start)})
                    </option>
                  ))}
                </Select>
              </Field>
            </CardBody>
          </Card>

          {selectedIsland ? (
            <ScheduleGenerator
              event={selectedIsland}
              schedules={schedules}
              onChanged={() => void refreshSchedules()}
            />
          ) : (
            <p className="text-sm text-slate-500">Create an island event first.</p>
          )}
        </div>
      ) : null}
    </div>
  )
}
