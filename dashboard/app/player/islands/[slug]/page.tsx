import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getIslandEventBySlug, listPublishedIslandSchedules } from '@/lib/player-data'
import LocalDate from '@/components/player/local-date'
import SchedulePreview from '@/components/player/schedule-preview'
import { PlayerMast } from '@/components/player/player-mast'
import {
  AlertRow,
  FactRow,
  Sheet,
  SheetHead,
  boardButtonClass,
} from '@/components/player/player-sheet'

export const dynamic = 'force-dynamic'

const KIND_LABEL: Record<string, string> = {
  cells: 'Cells',
  vault: 'Vault',
  relics: 'Relics',
}

export default async function IslandEventPage({ params }: { params: { slug: string } }) {
  const supabase = createClient()

  let event = null
  let schedules: Awaited<ReturnType<typeof listPublishedIslandSchedules>> = []
  try {
    event = await getIslandEventBySlug(supabase, params.slug)
    if (event && event.published) {
      schedules = await listPublishedIslandSchedules(supabase, event.id)
    }
  } catch {
    notFound()
  }

  if (!event || !event.published) notFound()

  const nodeCount = event.ladder?.nodes?.filter((node) => !node.ignored).length ?? 0
  const durationHours = event.ladder?.duration_hours ?? 0

  return (
    <div>
      <PlayerMast
        label="Progressive Islands"
        title={event.title}
        lede={
          <>
            <LocalDate value={event.event_start} mode="dateTime" /> →{' '}
            <LocalDate value={event.event_end} mode="dateTime" />. Pick a schedule below and see
            every ping time before you commit.
          </>
        }
        actions={
          <Link href="/player/islands" className={boardButtonClass('lg')}>
            All events
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        }
        terms={[
          { term: 'Trial', value: '7 days free, full access' },
          { term: 'Card', value: 'not needed for the trial' },
          {
            term: 'Then',
            value: (
              <>
                $6/mo or $49/yr
                <span className="block text-slate-500">₹299/mo or ₹2499/yr</span>
              </>
            ),
          },
          { term: 'Day 8', value: 'paused until you pay' },
        ]}
      />

      <div className="grid gap-8 lg:grid-cols-[0.85fr_1.15fr] lg:items-start lg:gap-10">
        <div className="space-y-8">
          <Sheet>
            <SheetHead
              left={<h2 className="text-[13px] font-medium leading-5 text-sheet-ink">Event</h2>}
              right={KIND_LABEL[event.kind] ?? event.kind}
            />
            <div className="px-4 py-3 sm:px-5">
              <FactRow term="Nodes">{nodeCount}</FactRow>
              <FactRow term="Window">{durationHours ? `${durationHours} hours` : 'not listed'}</FactRow>
              <FactRow term="Kind">{KIND_LABEL[event.kind] ?? event.kind}</FactRow>
              <FactRow term="Ladder">{event.is_fixture ? 'Fixture ladder' : 'Live ladder'}</FactRow>
              <p className="mt-4 text-[12.5px] leading-5 text-sheet-muted">
                Schedules are generated from the live ladder. Each step is a skip or a natural
                collect, and the ping arrives 2 minutes after it so you have time to collect.
              </p>
            </div>
          </Sheet>

          <Sheet>
            <SheetHead
              left={<h2 className="text-[13px] font-medium leading-5 text-sheet-ink">One pass</h2>}
              right="maze + every island event"
            />
            <div className="px-4 py-3 sm:px-5">
              <ul>
                <AlertRow time="This event" label="Every schedule the operator publishes" />
                <AlertRow time="Later" label="Future events on the same pass, no new purchase" />
                <AlertRow time="Maze" label="Discount DMs at each window, included" />
                <AlertRow time="Chat" label="One DM channel, one renewal date" />
              </ul>
            </div>
          </Sheet>
        </div>

        <Sheet>
          <SheetHead
            left={
              <div>
                <h2 className="text-[13px] font-medium leading-5 text-sheet-ink">My schedule</h2>
                <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                  Preview every ping before paying
                </p>
              </div>
            }
            right={`${schedules.length} ${schedules.length === 1 ? 'option' : 'options'}`}
          />
          <SchedulePreview
            eventId={event.id}
            eventStart={event.event_start}
            schedules={schedules}
          />
        </Sheet>
      </div>
    </div>
  )
}
