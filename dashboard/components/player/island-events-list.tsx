'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { DataTable, DataToolbar, type Column } from '@/components/data-table'
import { Tabs } from '@/components/overlays'
import LocalDate from '@/components/player/local-date'
import { Sheet, SheetHead } from '@/components/player/player-sheet'
import { Badge, EmptyState, buttonClass } from '@/components/ui'
import { cn } from '@/lib/format'

export type IslandEventStatus = 'live' | 'upcoming' | 'ended'

export interface IslandEventListItem {
  id: number
  slug: string
  title: string
  kindLabel: string
  eventStart: string
  eventEnd: string
  status: IslandEventStatus
  /** The player's saved target for this event, when there is one. */
  targetLabel: string | null
  totalGems: number | null
}

const STATUS_LABEL: Record<IslandEventStatus, string> = {
  live: 'Live',
  upcoming: 'Upcoming',
  ended: 'Ended',
}

const STATUS_TONE: Record<IslandEventStatus, 'green' | 'blue' | 'slate'> = {
  live: 'green',
  upcoming: 'blue',
  ended: 'slate',
}

/** One line for the saved plan: the target node and the computed gem total. */
function targetLine(row: IslandEventListItem): string {
  if (!row.targetLabel) return 'No target yet'
  if (row.totalGems === null) return `${row.targetLabel} · gem price not captured`
  return `${row.targetLabel} · ~${row.totalGems} gems`
}

function EventRows({ events, signedIn }: { events: IslandEventListItem[]; signedIn: boolean }) {
  return (
    <ul aria-label="Island events">
      {events.map((event) => (
        <li key={event.id} className="border-t border-sheet-line/12 first:border-t-0">
          <Link
            href={`/player/islands/${event.slug}`}
            className="group flex items-start justify-between gap-4 px-4 py-4 transition-colors hover:bg-sheet-line/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70 sm:px-5"
          >
            <div className="min-w-0">
              <p className="text-[13px] leading-5 text-sheet-ink group-hover:underline">
                {event.title}
              </p>
              <p className="data-mono mt-1 text-[11px] leading-4 text-sheet-muted">
                <LocalDate value={event.eventStart} /> → <LocalDate value={event.eventEnd} />
                {event.kindLabel ? ` · ${event.kindLabel}` : ''}
              </p>
              <p
                className={cn(
                  'mt-1 text-[11.5px] leading-4',
                  event.targetLabel ? 'text-sheet-mark-ink' : 'text-sheet-muted',
                )}
              >
                {event.targetLabel
                  ? targetLine(event)
                  : signedIn
                    ? 'Set your target node →'
                    : 'Pick a target node after sign-in'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3 pt-0.5">
              <span
                className={cn(
                  'text-[11.5px] font-medium leading-4',
                  event.status === 'live'
                    ? 'text-sheet-mark-ink'
                    : event.status === 'ended'
                      ? 'text-sheet-muted'
                      : 'text-sheet-muted',
                )}
              >
                {STATUS_LABEL[event.status]}
              </span>
              <ArrowRight
                className="h-4 w-4 text-sheet-muted transition-transform group-hover:translate-x-0.5"
                aria-hidden
              />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  )
}

/**
 * Island events list. Small lists keep the paper-sheet timetable; once there are more than
 * six events the same rows become a searchable board table, so a long season never turns
 * into a scroll. Status tabs are the shared rail in both cases.
 */
export default function IslandEventsList({
  events,
  signedIn,
}: {
  events: IslandEventListItem[]
  signedIn: boolean
}) {
  const [tab, setTab] = useState<'all' | IslandEventStatus>('all')
  const [query, setQuery] = useState('')

  const useTable = events.length > 6

  const byTab = useMemo(
    () => (tab === 'all' ? events : events.filter((event) => event.status === tab)),
    [events, tab],
  )

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return byTab
    return byTab.filter(
      (event) =>
        event.title.toLowerCase().includes(term) ||
        event.kindLabel.toLowerCase().includes(term) ||
        (event.targetLabel ?? '').toLowerCase().includes(term),
    )
  }, [byTab, query])

  const counts = useMemo(
    () => ({
      all: events.length,
      live: events.filter((event) => event.status === 'live').length,
      upcoming: events.filter((event) => event.status === 'upcoming').length,
      ended: events.filter((event) => event.status === 'ended').length,
    }),
    [events],
  )

  const columns: Column<IslandEventListItem>[] = [
    {
      key: 'title',
      header: 'Event',
      sortable: true,
      value: (row) => row.title,
      cell: (row) => (
        <div className="min-w-0">
          <p className="text-[13px] leading-5 text-slate-100">{row.title}</p>
          <p className="data-mono mt-0.5 text-[11px] leading-4 text-slate-500">
            <LocalDate value={row.eventStart} /> → <LocalDate value={row.eventEnd} />
          </p>
        </div>
      ),
    },
    {
      key: 'kind',
      header: 'Type',
      hideBelow: 'sm',
      sortable: true,
      value: (row) => row.kindLabel,
      cell: (row) => <span className="text-[12.5px] text-slate-400">{row.kindLabel || '—'}</span>,
    },
    {
      key: 'target',
      header: 'Your target',
      sortable: true,
      value: (row) => row.targetLabel ?? '',
      cell: (row) =>
        row.targetLabel ? (
          <span className="text-[12.5px] text-slate-300">{targetLine(row)}</span>
        ) : (
          <span className="text-[12px] text-slate-500">
            {signedIn ? 'Set target →' : 'Sign in'}
          </span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      value: (row) => row.status,
      cell: (row) => (
        <Badge tone={STATUS_TONE[row.status]} dot>
          {STATUS_LABEL[row.status]}
        </Badge>
      ),
    },
  ]

  return (
    <div>
      <Tabs
        ariaLabel="Island event views"
        variant="underline"
        active={tab}
        onChange={(id) => setTab(id as 'all' | IslandEventStatus)}
        tabs={[
          { id: 'all', label: 'All', count: counts.all },
          { id: 'live', label: 'Live', count: counts.live },
          { id: 'upcoming', label: 'Upcoming', count: counts.upcoming },
          { id: 'ended', label: 'Ended', count: counts.ended },
        ]}
      />

      <div role="tabpanel" id="island-events" aria-label="Island events" className="mt-4">
        {useTable ? (
          <div className="surface overflow-hidden">
            <DataToolbar
              query={query}
              onQueryChange={setQuery}
              placeholder="Search island events"
              resultCount={visible.length}
              totalCount={byTab.length}
              actions={
                visible.length === 0 && query ? (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className={buttonClass('ghost', 'sm')}
                  >
                    Clear
                  </button>
                ) : undefined
              }
            />
            <DataTable
              rows={visible}
              columns={columns}
              getRowId={(row) => row.id}
              rowHref={(row) => `/player/islands/${row.slug}`}
              ariaLabel="Island events"
              density="compact"
              query={query}
              onClearQuery={() => setQuery('')}
              empty={
                <EmptyState
                  title="No island events in this view"
                  description="Switch to another view or clear the search."
                  action={
                    <button
                      type="button"
                      onClick={() => {
                        setTab('all')
                        setQuery('')
                      }}
                      className={buttonClass('secondary', 'sm')}
                    >
                      Show every event
                    </button>
                  }
                />
              }
            />
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            title="No island events in this view"
            description="Switch to another view; every published event stays listed."
            action={
              <button
                type="button"
                onClick={() => setTab('all')}
                className={buttonClass('secondary', 'sm')}
              >
                Show every event
              </button>
            }
          />
        ) : (
          <Sheet>
            <SheetHead
              left={
                <h2 className="text-[13px] font-medium leading-5 text-sheet-ink">
                  Published events
                </h2>
              }
              right={`${visible.length} ${visible.length === 1 ? 'event' : 'events'}`}
            />
            <EventRows events={visible} signedIn={signedIn} />
          </Sheet>
        )}
      </div>
    </div>
  )
}
