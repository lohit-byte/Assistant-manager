'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  CalendarClock,
  ExternalLink,
  Layers,
  Map,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import LadderEditor from '@/components/player/ladder-editor'
import BotStatus from '@/components/operator/bot-status'
import { createClient } from '@/lib/supabase/client'
import { FIXTURE_LADDER } from '@/lib/island-fixture'
import {
  ISLAND_KINDS,
  normalizeLadderKind,
  parseLadder,
  type IslandKind,
  type IslandLadder,
} from '@/lib/island'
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
  mazeEventMoments,
  mazeEventTitle,
  saveIslandEvent,
  saveMazeEvent,
  setIslandEventPublished,
  type IslandEventRow,
  type MazeEventRow,
} from '@/lib/player-data'
import { formatDateTime, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format'
import { BulkBar, DataTable, DataToolbar, useDataTable, type Column } from '@/components/data-table'
import { ConfirmDialog, Modal, Tabs } from '@/components/overlays'
import { useToast } from '@/lib/toast'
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
  Select,
  Skeleton,
  TextInput,
  Toggle,
  buttonClass,
} from '@/components/ui'

type Tab = 'maze' | 'islands'
type StatusFilter = 'all' | 'published' | 'draft'
type DeleteTarget = { kind: Tab; ids: number[] } | null

const PLAYER_ORIGIN = 'https://drlohithealth.com'

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/** A published event only reaches players while it is running; a live draft is a mistake. */
function isIslandEventLive(
  event: Pick<IslandEventRow, 'event_start' | 'event_end'>,
): boolean {
  const now = Date.now()
  return (
    new Date(event.event_start).getTime() <= now && new Date(event.event_end).getTime() >= now
  )
}

function emptyIslandLadder(kind: IslandKind = 'cells'): IslandLadder {
  return {
    event_kind: kind,
    duration_hours: ISLAND_KINDS[kind].duration_hours,
    nodes: [],
    drop: { ...FIXTURE_LADDER.drop },
  }
}

/**
 * A new island event is published by default: an operator creates it because the
 * event is running, and a saved draft silently hides it from every player page.
 * The Published switch in the form turns it back into a draft when needed.
 */
function emptyIslandDraft(kind: IslandKind = 'cells') {
  return {
    title: '',
    slug: '',
    kind,
    event_start: '',
    event_end: '',
    published: true,
    is_fixture: false,
    ladder: emptyIslandLadder(kind),
  }
}

/**
 * Operator-only page (guarded by the `player_admins` allowlist and by RLS).
 *
 * Players never create events: they pick a target node and their own pings on
 * the Player Hub. This page only publishes what the game offers — the maze
 * calendar row, and each island event with its captured ladder — and it never
 * needs a per-player schedule.
 */
export default function PlayerAdminPage() {
  return <AdminContent />
}

function AdminContent() {
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('maze')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloading, setReloading] = useState(false)

  const [mazeEvents, setMazeEvents] = useState<MazeEventRow[]>([])
  const [mazeWindows, setMazeWindows] = useState<MazeWindow[]>(MAZE_WINDOWS)
  const [islandEvents, setIslandEvents] = useState<IslandEventRow[]>([])

  const [mazeFilter, setMazeFilter] = useState<StatusFilter>('all')
  const [islandFilter, setIslandFilter] = useState<StatusFilter>('all')
  const [kindFilter, setKindFilter] = useState<'all' | 'cells' | 'vault' | 'relics'>('all')

  const [mazeModal, setMazeModal] = useState(false)
  const [islandModal, setIslandModal] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null)
  const [deleting, setDeleting] = useState(false)
  const [pendingIds, setPendingIds] = useState<Set<string | number>>(() => new Set())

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
    kind: IslandKind
    event_start: string
    event_end: string
    published: boolean
    is_fixture: boolean
    ladder: IslandLadder
  }>(() => emptyIslandDraft())

  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (options?.silent) setReloading(true)
    else setLoading(true)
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
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load admin data')
    } finally {
      setLoading(false)
      setReloading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /* ------------------------------------------------------------ maze */

  const resetMazeDraft = () =>
    setMazeDraft({ title: '', maze_type: '7d', event_start: '', event_end: '', published: false })

  const openNewMaze = () => {
    resetMazeDraft()
    setMazeModal(true)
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
    setMazeModal(true)
  }

  const saveMaze = async () => {
    setSaving(true)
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
      toast.success(
        mazeDraft.id ? 'Maze event updated' : 'Maze event created',
        mazeDraft.published
          ? 'Published. Players see it on the maze page now.'
          : 'Saved as a draft. It stays off the player pages.',
      )
      setMazeModal(false)
      resetMazeDraft()
      await load({ silent: true })
    } catch (caught) {
      toast.error(
        'Could not save the maze event',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setSaving(false)
    }
  }

  /* --------------------------------------------------------- islands */

  const resetIslandDraft = (kind: IslandKind = 'cells') => setIslandDraft(emptyIslandDraft(kind))

  const openNewIsland = () => {
    // A new event starts on the kind the operator is already filtering by.
    resetIslandDraft(kindFilter === 'all' ? 'cells' : kindFilter)
    setIslandModal(true)
  }

  const changeIslandKind = (kind: IslandKind) => {
    // The ladder carries its own copy of the kind and window: keep them in step
    // before the operator adds a single node.
    setIslandDraft({
      ...islandDraft,
      kind,
      ladder: normalizeLadderKind(islandDraft.ladder, kind),
    })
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
      // Repair older rows saved before the kind was normalised into the ladder.
      ladder: normalizeLadderKind(event.ladder, event.kind),
    })
    setIslandModal(true)
  }

  const saveIsland = async () => {
    setSaving(true)
    try {
      const ladder = normalizeLadderKind(islandDraft.ladder, islandDraft.kind)
      parseLadder(ladder)
      if (!islandDraft.title.trim()) throw new Error('Give the island event a title')
      const start = fromDateTimeLocal(islandDraft.event_start)
      const end = fromDateTimeLocal(islandDraft.event_end)
      if (!start || !end) throw new Error('Set the event start and end')
      if (new Date(end) <= new Date(start)) throw new Error('The end must be after the start')
      const slug = islandDraft.slug || slugify(islandDraft.title)
      if (!slug) throw new Error('Give the island event a title so it gets a public link')
      const savedSlug = await saveIslandEvent(createClient(), {
        id: islandDraft.id,
        slug,
        kind: islandDraft.kind,
        title: islandDraft.title,
        event_start: start,
        event_end: end,
        ladder,
        is_fixture: islandDraft.is_fixture,
        published: islandDraft.published,
      })
      toast.success(
        islandDraft.id ? 'Island event updated' : 'Island event created',
        `Public link: ${PLAYER_ORIGIN}/player/islands/${savedSlug}`,
      )
      setIslandModal(false)
      if (!islandDraft.id) resetIslandDraft()
      await load({ silent: true })
    } catch (caught) {
      toast.error(
        'Could not save the island event',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setSaving(false)
    }
  }

  /* ------------------------------------------------- publish / delete */

  const toggleIslandPublished = async (event: IslandEventRow) => {
    const next = !event.published
    const snapshot = islandEvents
    setPendingIds((set) => new Set(set).add(event.id))
    // Optimistic: the publish switch renders immediately and reconciles in the background.
    setIslandEvents((current) =>
      current.map((row) => (row.id === event.id ? { ...row, published: next } : row)),
    )
    try {
      await setIslandEventPublished(createClient(), event.id, next)
      toast.success(
        next ? 'Island event published' : 'Island event unpublished',
        next
          ? 'The public link is live for players.'
          : 'The public link no longer lists it. Saved player schedules are untouched.',
      )
    } catch (caught) {
      setIslandEvents(snapshot)
      toast.error(
        'Could not change publishing',
        caught instanceof Error ? caught.message : undefined,
      )
    } finally {
      setPendingIds((set) => {
        const copy = new Set(set)
        copy.delete(event.id)
        return copy
      })
    }
  }

  const bulkPublish = async (published: boolean) => {
    const islandIds = Array.from(islandSelection) as number[]
    if (islandIds.length === 0) return
    const snapshot = islandEvents
    setPendingIds((set) => {
      const copy = new Set(set)
      islandIds.forEach((id) => copy.add(id))
      return copy
    })
    setIslandEvents((current) =>
      current.map((row) => (islandIds.includes(row.id) ? { ...row, published } : row)),
    )
    try {
      for (const id of islandIds) {
        await setIslandEventPublished(createClient(), id, published)
      }
      toast.success(
        published
          ? `${islandIds.length} island events published`
          : `${islandIds.length} island events unpublished`,
        published
          ? 'Their public links are live for players.'
          : 'Their public links no longer list them.',
      )
      islandSelectionClear()
    } catch (caught) {
      setIslandEvents(snapshot)
      toast.error(
        'Could not change all of them',
        caught instanceof Error ? caught.message : undefined,
      )
      // Some of the writes may have landed before the failure.
      void load({ silent: true })
    } finally {
      setPendingIds((set) => {
        const copy = new Set(set)
        islandIds.forEach((id) => copy.delete(id))
        return copy
      })
    }
  }

  const requestDelete = (kind: Tab, ids: number[]) => setDeleteTarget({ kind, ids })

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    const { kind, ids } = deleteTarget
    try {
      for (const id of ids) {
        if (kind === 'maze') await deleteMazeEvent(createClient(), id)
        else await deleteIslandEvent(createClient(), id)
      }
      if (kind === 'maze') {
        setMazeEvents((current) => current.filter((row) => !ids.includes(row.id)))
        mazeSelectionClear()
      } else {
        setIslandEvents((current) => current.filter((row) => !ids.includes(row.id)))
        islandSelectionClear()
      }
      toast.success(
        ids.length === 1 ? 'Event deleted' : `${ids.length} events deleted`,
        kind === 'maze'
          ? 'The row is gone from this list and from the team calendar.'
          : 'The event and its public link are gone. Saved player schedules are untouched.',
      )
      setDeleteTarget(null)
    } catch (caught) {
      toast.error('Could not delete', caught instanceof Error ? caught.message : undefined)
      // Part of a bulk delete may have landed: reread instead of trusting local state.
      void load({ silent: true })
    } finally {
      setDeleting(false)
    }
  }

  /* ------------------------------------------------------- table data */

  const mazeRows = useMemo(
    () =>
      mazeEvents.filter((event) =>
        mazeFilter === 'all'
          ? true
          : mazeFilter === 'published'
            ? isMazeEventConfirmed(event)
            : !isMazeEventConfirmed(event),
      ),
    [mazeEvents, mazeFilter],
  )

  const islandRows = useMemo(
    () =>
      islandEvents.filter((event) => {
        const statusOk =
          islandFilter === 'all'
            ? true
            : islandFilter === 'published'
              ? event.published
              : !event.published
        const kindOk = kindFilter === 'all' ? true : event.kind === kindFilter
        return statusOk && kindOk
      }),
    [islandEvents, islandFilter, kindFilter],
  )

  const liveIslandDrafts = useMemo(
    () => islandEvents.filter((event) => !event.published && isIslandEventLive(event)),
    [islandEvents],
  )

  const mazeColumns = useMemo<Column<MazeEventRow>[]>(
    () => [
      {
        key: 'title',
        header: 'Event',
        value: (event) => mazeEventTitle(event),
        sortable: true,
        cell: (event) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-100">{mazeEventTitle(event)}</p>
            <p className="mono-label mt-0.5">
              {event.maze_type === '3d' ? '3-day maze' : '7-day maze'} · sourced from the team
              calendar
            </p>
          </div>
        ),
      },
      {
        key: 'start',
        header: 'Starts',
        value: (event) => new Date(event.event_start).getTime(),
        sortable: true,
        cell: (event) => (
          <span className="data-mono whitespace-nowrap text-[12px] text-slate-300">
            {formatDateTime(event.event_start)}
          </span>
        ),
      },
      {
        key: 'end',
        header: 'Ends',
        value: (event) => new Date(event.event_end).getTime(),
        sortable: true,
        hideBelow: 'md',
        cell: (event) => (
          <span className="data-mono whitespace-nowrap text-[12px] text-slate-400">
            {formatDateTime(event.event_end)}
          </span>
        ),
      },
      {
        key: 'moments',
        header: 'Discount moments',
        align: 'right',
        value: (event) => mazeEventMoments(event, mazeWindows).length,
        sortable: true,
        hideBelow: 'lg',
        cell: (event) => (
          <span className="data-mono text-slate-300">
            {mazeEventMoments(event, mazeWindows).length}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        value: (event) => (isMazeEventConfirmed(event) ? 'Published' : 'Not published'),
        sortable: true,
        cell: (event) => (
          <Badge tone={isMazeEventConfirmed(event) ? 'green' : 'slate'} dot>
            {isMazeEventConfirmed(event) ? 'Published' : 'Not published'}
          </Badge>
        ),
      },
      {
        key: 'actions',
        header: '',
        align: 'right',
        cell: (event) => (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={() => editMaze(event)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Edit ${mazeEventTitle(event)}`}
              title="Edit"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => requestDelete('maze', [event.id])}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:bg-danger-500/10 hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Delete ${mazeEventTitle(event)}`}
              title="Delete"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        ),
      },
    ],
    // mazeWindows feeds the "discount moments" column, so it is a real dependency.
    [mazeWindows],
  )

  // Rebuilt every render on purpose: the cells close over the current event list, so a
  // memoised column array would keep stale publish/delete handlers.
  const islandColumns: Column<IslandEventRow>[] = [
      {
        key: 'title',
        header: 'Event',
        value: (event) => event.title,
        sortable: true,
        cell: (event) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-100">{event.title}</p>
            <p className="mono-label mt-0.5 truncate">/player/islands/{event.slug}</p>
          </div>
        ),
      },
      {
        key: 'kind',
        header: 'Kind',
        value: (event) => event.kind,
        sortable: true,
        hideBelow: 'md',
        cell: (event) => <span className="capitalize text-slate-300">{event.kind}</span>,
      },
      {
        key: 'start',
        header: 'Starts',
        value: (event) => new Date(event.event_start).getTime(),
        sortable: true,
        hideBelow: 'sm',
        cell: (event) => (
          <span className="data-mono whitespace-nowrap text-[12px] text-slate-300">
            {formatDateTime(event.event_start)}
          </span>
        ),
      },
      {
        key: 'end',
        header: 'Ends',
        value: (event) => new Date(event.event_end).getTime(),
        sortable: true,
        hideBelow: 'lg',
        cell: (event) => (
          <span className="data-mono whitespace-nowrap text-[12px] text-slate-400">
            {formatDateTime(event.event_end)}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        value: (event) => (event.published ? 'Published' : isIslandEventLive(event) ? 'Live, draft' : 'Draft'),
        sortable: true,
        cell: (event) =>
          event.published ? (
            <Badge tone="green" dot>
              Published
            </Badge>
          ) : isIslandEventLive(event) ? (
            <Badge tone="amber" dot>
              Live, not published
            </Badge>
          ) : (
            <Badge tone="slate" dot>
              Draft
            </Badge>
          ),
      },
      {
        key: 'actions',
        header: '',
        align: 'right',
        cell: (event) => (
          <div className="flex items-center justify-end gap-1">
            <Link
              href={`/player/islands/${event.slug}`}
              target="_blank"
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Open the public page for ${event.title}`}
              title="Open the public page"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </Link>
            <button
              type="button"
              onClick={() => void toggleIslandPublished(event)}
              className="btn-elevated btn-press inline-flex h-7 items-center rounded-sm border px-2 text-[11.5px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={
                event.published
                  ? `Unpublish ${event.title}`
                  : `Publish ${event.title}`
              }
              aria-pressed={event.published}
            >
              {event.published ? 'Unpublish' : 'Publish'}
            </button>
            <button
              type="button"
              onClick={() => editIsland(event)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Edit ${event.title}`}
              title="Edit"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => requestDelete('islands', [event.id])}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-500 transition-colors hover:bg-danger-500/10 hover:text-danger-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
              aria-label={`Delete ${event.title}`}
              title="Delete"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        ),
      },
  ]

  const mazeTable = useDataTable<MazeEventRow>({
    rows: mazeRows,
    columns: mazeColumns,
    getRowId: (event) => event.id,
    searchKeys: (event) => `${mazeEventTitle(event)} ${event.maze_type} ${event.status}`,
    initialSortKey: 'start',
    initialSortDirection: 'desc',
  })

  const islandTable = useDataTable<IslandEventRow>({
    rows: islandRows,
    columns: islandColumns,
    getRowId: (event) => event.id,
    searchKeys: (event) => `${event.title} ${event.slug} ${event.kind}`,
    initialSortKey: 'start',
    initialSortDirection: 'desc',
  })

  const mazeSelection = mazeTable.selectedIds
  const islandSelection = islandTable.selectedIds
  const mazeSelectionClear = mazeTable.clearSelection
  const islandSelectionClear = islandTable.clearSelection

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operator"
        title="Events & ladders"
        description="Operator-only. Publish the game's events once; every player then picks their own target node and pings in the Player Hub."
        actions={
          <>
            <Button variant="ghost" onClick={() => void load()} loading={reloading}>
              <RefreshCw className="h-4 w-4" aria-hidden />
              Refresh
            </Button>
            <Link href="/operator/passes" className={buttonClass('secondary')}>
              Passes & grants
            </Link>
          </>
        }
      />

      <BotStatus />

      <Alert tone="slate" title="This page is not part of the player product">
        Players never see or need it: they only set a target node and their pings. Only Discord ids in
        the <span className="font-semibold">player_admins</span> table can open it.
      </Alert>

      {error ? (
        <Alert tone="red" title="Could not load operator data">
          <div className="flex flex-wrap items-center gap-3">
            <span>{error}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              Try again
            </Button>
          </div>
        </Alert>
      ) : null}

      <Tabs
        tabs={[
          { id: 'maze', label: 'Maze events', count: mazeEvents.length, icon: <CalendarClock className="h-3.5 w-3.5" aria-hidden /> },
          { id: 'islands', label: 'Island events', count: islandEvents.length, icon: <Map className="h-3.5 w-3.5" aria-hidden /> },
        ]}
        active={tab}
        onChange={(id) => setTab(id as Tab)}
        ariaLabel="Event type"
      />

      {loading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading operator data">
          <Card>
            <div className="border-b border-white/[0.07] px-5 py-3.5">
              <Skeleton lines={1} className="w-48" />
            </div>
            <div className="px-5 py-4">
              <Skeleton lines={7} />
            </div>
          </Card>
          <Card>
            <div className="px-5 py-4">
              <Skeleton lines={4} />
            </div>
          </Card>
        </div>
      ) : (
        <div
          role="tabpanel"
          aria-label={tab === 'maze' ? 'Maze events' : 'Island events'}
        >
          {tab === 'maze' ? (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="Maze events"
              description="One row per maze. Confirmed rows are what players see; anything else stays on this list."
              icon={<CalendarClock className="h-4 w-4" aria-hidden />}
              action={
                <Button size="sm" onClick={openNewMaze}>
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  New maze event
                </Button>
              }
            />
            <DataToolbar
              query={mazeTable.query}
              onQueryChange={mazeTable.setQuery}
              placeholder="Search maze events"
              filters={[
                {
                  id: 'status',
                  label: 'Status',
                  value: mazeFilter,
                  options: [
                    { value: 'all', label: 'All statuses' },
                    { value: 'published', label: 'Published' },
                    { value: 'draft', label: 'Not published' },
                  ],
                  onChange: (value) => setMazeFilter(value as StatusFilter),
                },
              ]}
              resultCount={mazeTable.rows.length}
              totalCount={mazeTable.totalCount}
            />
            {mazeSelection.size > 0 ? (
              <BulkBar count={mazeSelection.size} onClear={mazeTable.clearSelection}>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => requestDelete('maze', Array.from(mazeSelection) as number[])}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  Delete selected
                </Button>
              </BulkBar>
            ) : null}
            <DataTable
              rows={mazeTable.rows}
              columns={mazeColumns}
              getRowId={(event) => event.id}
              selectable
              selectedIds={mazeSelection}
              onSelectedChange={mazeTable.setSelectedIds}
              onRowClick={editMaze}
              pendingIds={pendingIds}
              query={mazeTable.query}
              onClearQuery={() => mazeTable.setQuery('')}
              ariaLabel="Maze events"
              empty={
                mazeTable.query.trim() || mazeFilter !== 'all' ? undefined : (
                  <EmptyState
                    icon={<CalendarClock className="h-6 w-6" aria-hidden />}
                    title="No maze events yet"
                    description="Publish the next maze once the game announces its start. Discount windows are generated from the end time."
                    action={
                      <Button size="sm" onClick={openNewMaze}>
                        <Plus className="h-3.5 w-3.5" aria-hidden />
                        New maze event
                      </Button>
                    }
                  />
                )
              }
            />
          </Card>

          <Card>
            <CardHeader
              title="Discount windows"
              description={`${mazeWindows.length} windows · hour 0 to hour ${mazeWindowSpan(mazeWindows)} · shared with the team calendar`}
              icon={<Layers className="h-4 w-4" aria-hidden />}
            />
            <CardBody className="space-y-2">
              {mazeWindows.map((window) => (
                <div
                  key={`${window.start}-${window.end}`}
                  className="flex items-center justify-between gap-3 border-b border-white/[0.07] py-2 last:border-0"
                >
                  <span className="text-[12.5px] text-slate-300">
                    Hour <span className="data-mono">{window.start}</span> →{' '}
                    <span className="data-mono">{window.end}</span>
                  </span>
                  <span className="data-mono text-slate-100">{window.percent}</span>
                </div>
              ))}
              <p className="pt-1 text-[11.5px] leading-4 text-slate-500">
                Players get one DM at the start of each window. Staff edit this ladder on the
                server maze page or with <span className="data-mono">!maze windows set</span>; the
                player pages and DMs follow the same table.
              </p>
            </CardBody>
          </Card>
        </div>
      ) : (
        <Card>
          <CardHeader
            title="Island events"
            description="Capture the ladder once. Players choose their own target from it."
            icon={<Map className="h-4 w-4" aria-hidden />}
            action={
              <Button size="sm" onClick={openNewIsland}>
                <Plus className="h-3.5 w-3.5" aria-hidden />
                New island event
              </Button>
            }
          />
          <DataToolbar
            query={islandTable.query}
            onQueryChange={islandTable.setQuery}
            placeholder="Search island events"
            filters={[
              {
                id: 'status',
                label: 'Status',
                value: islandFilter,
                options: [
                  { value: 'all', label: 'All statuses' },
                  { value: 'published', label: 'Published' },
                  { value: 'draft', label: 'Draft' },
                ],
                onChange: (value) => setIslandFilter(value as StatusFilter),
              },
              {
                id: 'kind',
                label: 'Kind',
                value: kindFilter,
                options: [
                  { value: 'all', label: 'All kinds' },
                  { value: 'cells', label: 'Cells' },
                  { value: 'vault', label: 'Vault' },
                  { value: 'relics', label: 'Relics' },
                ],
                onChange: (value) => setKindFilter(value as 'all' | 'cells' | 'vault' | 'relics'),
              },
            ]}
            resultCount={islandTable.rows.length}
            totalCount={islandTable.totalCount}
          />
          {liveIslandDrafts.length > 0 ? (
            <div className="border-b border-white/[0.07] px-4 py-2.5 sm:px-5">
              <Alert tone="amber" title={`${liveIslandDrafts.length} live event${liveIslandDrafts.length === 1 ? ' is' : 's are'} not published`}>
                Players cannot see {liveIslandDrafts.length === 1 ? 'it' : 'them'} on /player/islands
                while it stays a draft. Publish the row to make the event live for players.
              </Alert>
            </div>
          ) : null}
          {islandSelection.size > 0 ? (
            <BulkBar count={islandSelection.size} onClear={islandTable.clearSelection}>
              <Button
                size="sm"
                variant="success"
                onClick={() => void bulkPublish(true)}
                disabled={pendingIds.size > 0}
              >
                Publish
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void bulkPublish(false)}
                disabled={pendingIds.size > 0}
              >
                Unpublish
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => requestDelete('islands', Array.from(islandSelection) as number[])}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                Delete
              </Button>
            </BulkBar>
          ) : null}
          <DataTable
            rows={islandTable.rows}
            columns={islandColumns}
            getRowId={(event) => event.id}
            selectable
            selectedIds={islandSelection}
            onSelectedChange={islandTable.setSelectedIds}
            onRowClick={editIsland}
            pendingIds={pendingIds}
            query={islandTable.query}
            onClearQuery={() => islandTable.setQuery('')}
            ariaLabel="Island events"
            empty={
              islandTable.query.trim() || islandFilter !== 'all' || kindFilter !== 'all' ? (
                undefined
              ) : (
                <EmptyState
                  icon={<Map className="h-6 w-6" aria-hidden />}
                  title="No island events yet"
                  description="Create the event, capture the ladder once, and every player can pick their own target node."
                  action={
                    <Button size="sm" onClick={openNewIsland}>
                      <Plus className="h-3.5 w-3.5" aria-hidden />
                      New island event
                    </Button>
                  }
                />
              )
            }
          />
        </Card>
          )}
        </div>
      )}

      <Modal
        open={mazeModal}
        onClose={() => {
          if (!saving) setMazeModal(false)
        }}
        title={mazeDraft.id ? 'Edit maze event' : 'New maze event'}
        description="Discount moments are generated from the end time."
        size="md"
        dismissOnBackdrop={!saving}
        footer={
          <>
            {mazeDraft.id ? (
              <Button
                variant="ghost"
                onClick={resetMazeDraft}
                disabled={saving}
                className="mr-auto"
              >
                Clear form
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => setMazeModal(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void saveMaze()} loading={saving}>
              {mazeDraft.id ? 'Save changes' : 'Create event'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Title">
            <TextInput
              value={mazeDraft.title}
              onChange={(change) => setMazeDraft({ ...mazeDraft, title: change.target.value })}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)_minmax(0,1fr)]">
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
                onChange={(change) =>
                  setMazeDraft({ ...mazeDraft, event_end: change.target.value })
                }
              />
            </Field>
          </div>
          <div className="border-t border-white/[0.07] pt-4">
            <Toggle
              checked={mazeDraft.published}
              onChange={(published) => setMazeDraft({ ...mazeDraft, published })}
              label="Published on the Player pages"
              description="Off saves the row as a draft so only this list shows it."
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={islandModal}
        onClose={() => {
          if (!saving) setIslandModal(false)
        }}
        title={islandDraft.id ? 'Edit island event' : 'New island event'}
        description="Capture the ladder once. Players choose their own target from it."
        size="lg"
        dismissOnBackdrop={!saving}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() =>
                setIslandDraft({
                  ...islandDraft,
                  ladder: normalizeLadderKind({ ...FIXTURE_LADDER }, islandDraft.kind),
                  is_fixture: true,
                })
              }
              disabled={saving}
              className="mr-auto"
            >
              Load fixture ladder
            </Button>
            <Button variant="secondary" onClick={() => setIslandModal(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void saveIsland()} loading={saving}>
              {islandDraft.id ? 'Save changes' : 'Create event'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title">
              <TextInput
                value={islandDraft.title}
                onChange={(change) => {
                  const title = change.target.value
                  setIslandDraft({
                    ...islandDraft,
                    title,
                    // The public link follows a new event's title; an existing
                    // event keeps the link players may already have saved.
                    slug: islandDraft.id ? islandDraft.slug : slugify(title),
                  })
                }}
              />
            </Field>
            <Field label="Kind">
              <Select
                value={islandDraft.kind}
                onChange={(change) => changeIslandKind(change.target.value as IslandKind)}
              >
                <option value="cells">Cells</option>
                <option value="vault">Vault</option>
                <option value="relics">Relics</option>
              </Select>
            </Field>
            <Field label="Starts in game">
              <TextInput
                type="datetime-local"
                value={islandDraft.event_start}
                onChange={(change) =>
                  setIslandDraft({ ...islandDraft, event_start: change.target.value })
                }
              />
            </Field>
            <Field label="Ends in game">
              <TextInput
                type="datetime-local"
                value={islandDraft.event_end}
                onChange={(change) =>
                  setIslandDraft({ ...islandDraft, event_end: change.target.value })
                }
              />
            </Field>
            <div className="sm:col-span-2">
              <Field
                label="Public link"
                hint={
                  islandDraft.slug
                    ? `${PLAYER_ORIGIN}/player/islands/${islandDraft.slug}`
                    : 'Filled from the title automatically — you never need to type it.'
                }
              >
                <div className="flex items-center gap-2">
                  <TextInput
                    value={islandDraft.slug}
                    placeholder="auto"
                    onChange={(change) =>
                      setIslandDraft({ ...islandDraft, slug: slugify(change.target.value) })
                    }
                  />
                  {islandDraft.slug ? (
                    <Link
                      href={`/player/islands/${islandDraft.slug}`}
                      target="_blank"
                      className={buttonClass('ghost', 'sm')}
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden />
                      Open
                    </Link>
                  ) : null}
                </div>
              </Field>
            </div>
          </div>

          <LadderEditor
            ladder={islandDraft.ladder}
            kind={islandDraft.kind}
            onChange={(ladder) => setIslandDraft({ ...islandDraft, ladder })}
          />

          <div className="border-t border-white/[0.07] pt-4">
            <Toggle
              checked={islandDraft.published}
              onChange={(published) => setIslandDraft({ ...islandDraft, published })}
              label="Published"
              description="Published events appear on /player/islands and in the player hub."
            />
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null)
        }}
        onConfirm={() => void confirmDelete()}
        title={
          deleteTarget
            ? deleteTarget.ids.length > 1
              ? `Delete ${deleteTarget.ids.length} events?`
              : 'Delete this event?'
            : 'Delete event?'
        }
        description={
          deleteTarget?.kind === 'maze'
            ? 'The row is removed from the operator list and from the team calendar. This cannot be undone.'
            : 'The event and its public link are removed. Player schedules saved against it stay in the database but lose their event. This cannot be undone.'
        }
        confirmLabel={deleteTarget && deleteTarget.ids.length > 1 ? `Delete ${deleteTarget.ids.length}` : 'Delete'}
        tone="danger"
        loading={deleting}
      />
    </div>
  )
}
