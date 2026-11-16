import Link from 'next/link'
import { ArrowRight, Moon } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { listPublishedMazeEvents } from '@/lib/player-data'
import { buildMazeMoments } from '@/lib/maze'
import MazeTimeline from '@/components/player/maze-timeline'
import LocalDate from '@/components/player/local-date'
import PlanPicker from '@/components/player/plan-picker'
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader } from '@/components/ui'
import { buttonClass } from '@/lib/styles'

export const dynamic = 'force-dynamic'

export default async function PlayerMazePage() {
  const supabase = createClient()
  let events: Awaited<ReturnType<typeof listPublishedMazeEvents>> = []
  try {
    events = await listPublishedMazeEvents(supabase)
  } catch {
    // Keep the page honest with an empty state.
  }

  const now = Date.now()
  const event = events.find((item) => new Date(item.event_end).getTime() > now) ?? events[0] ?? null
  const moments = event ? buildMazeMoments(event.event_start, event.event_end, event.maze_type) : []

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Maze alerts"
        title="Never miss a discount window"
        description="The bot DMs you at every maze discount moment. The full timeline is visible now, before you buy."
        actions={
          <Link href="/player" className={buttonClass('secondary')}>
            All products
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardHeader
            title={event?.title ?? 'Maze timeline'}
            description={
              event ? (
                <>
                  <LocalDate value={event.event_start} /> → <LocalDate value={event.event_end} />
                </>
              ) : (
                'No maze event is published yet'
              )
            }
            icon={<Moon className="h-4 w-4" />}
            action={event ? <Badge tone="purple">{event.maze_type}</Badge> : null}
          />
          <CardBody>
            {event ? (
              <MazeTimeline moments={moments} />
            ) : (
              <EmptyState
                icon={<Moon className="h-7 w-7" />}
                title="No maze event published"
                description="When the operator publishes the next maze event, every discount window appears here."
              />
            )}
          </CardBody>
        </Card>

        <div className="space-y-5">
          <PlanPicker defaultPlan="player_monthly" />
          <Card>
            <CardBody className="text-xs leading-relaxed text-slate-500">
              Maze alerts are included in the same Player Pass as Progressive Islands. One renewal
              date, one DM channel. If a window happens while you are asleep, the DM is still waiting
              for you when you wake up.
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
