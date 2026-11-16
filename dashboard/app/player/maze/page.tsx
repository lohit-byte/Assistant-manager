import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { mazeWindowSpan } from '@/lib/maze'
import {
  getMazeWindows,
  listPublishedMazeEvents,
  mazeEventMoments,
  mazeEventTitle,
} from '@/lib/player-data'
import { MAZE_WINDOWS, type MazeWindow } from '@/lib/constants'
import MazeTimeline from '@/components/player/maze-timeline'
import LocalDate from '@/components/player/local-date'
import PlanPicker from '@/components/player/plan-picker'
import { PlayerMast } from '@/components/player/player-mast'
import {
  BoardHeading,
  BoardRows,
  Sheet,
  SheetHead,
  boardButtonClass,
} from '@/components/player/player-sheet'

export const dynamic = 'force-dynamic'

export default async function PlayerMazePage() {
  const supabase = createClient()
  let events: Awaited<ReturnType<typeof listPublishedMazeEvents>> = []
  let windows: MazeWindow[] = MAZE_WINDOWS
  try {
    const [rows, ladder] = await Promise.all([listPublishedMazeEvents(supabase), getMazeWindows(supabase)])
    events = rows
    windows = ladder
  } catch {
    // Keep the page honest with the fixed schedule.
  }

  const event = events[0] ?? null
  const moments = event ? mazeEventMoments(event, windows) : []

  return (
    <div>
      <PlayerMast
        label="Maze alerts"
        title="Never miss a discount window."
        lede={`A maze event runs for seven days, and its discounts only open in ${windows.length} short windows. The bot DMs you as each window starts, with the percentage, in your local time. The full schedule is visible before you pay.`}
        actions={
          <Link href="/player" className={boardButtonClass('lg')}>
            All products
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

      <div className="grid gap-8 lg:grid-cols-[1.1fr_0.9fr] lg:items-start lg:gap-10">
        <div className="space-y-8">
          <Sheet>
            <SheetHead
              left={
                <div>
                  <h2 className="text-[13px] font-medium leading-5 text-sheet-ink">
                    {event ? mazeEventTitle(event) : 'The 7-day schedule'}
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                    {event ? (
                      <>
                        <LocalDate value={event.event_start} mode="dateTime" /> →{' '}
                        <LocalDate value={event.event_end} mode="dateTime" />
                      </>
                    ) : (
                      `${windows.length} discount windows, from hour 0 to hour ${mazeWindowSpan(windows)}`
                    )}
                  </p>
                </div>
              }
              right={
                event ? `${event.maze_type === '3d' ? '3-day' : '7-day'} event` : 'not published yet'
              }
            />
            <div className="px-4 py-3 sm:px-5">
              <MazeTimeline moments={moments} />
              <p className="mt-3 border-t border-sheet-line/12 pt-3 text-[11.5px] leading-4 text-sheet-muted">
                {event
                  ? 'Times are shown in your local timezone. Past windows stay on the sheet so you can see what you missed and what is next.'
                  : `The windows are fixed to the event clock. When the operator publishes the next event, its start date turns these ${windows.length} rows into exact local times.`}
              </p>
            </div>
          </Sheet>

          <section>
            <BoardHeading title="How a maze pass works" note="No schedule to build" />
            <BoardRows
              items={[
                {
                  label: 'Start the trial',
                  detail: 'Sign in with Discord. The trial starts on its own, with every alert on.',
                },
                {
                  label: 'Pick nothing',
                  detail: 'Maze alerts cover every discount window; there is no schedule to build.',
                },
                {
                  label: 'Get the DM',
                  detail: 'One message at each window opening, with the percentage and the time left.',
                },
              ]}
            />
          </section>
        </div>

        <PlanPicker defaultPlan="player_monthly" />
      </div>
    </div>
  )
}
