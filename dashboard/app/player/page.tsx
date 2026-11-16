import Link from 'next/link'
import { ArrowRight, CalendarClock, Check, Map, Moon, Sparkles, Swords } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { listPublishedIslandEvents, listPublishedMazeEvents } from '@/lib/player-data'
import { buildMazeMoments } from '@/lib/maze'
import MazeTimeline from '@/components/player/maze-timeline'
import LocalDate from '@/components/player/local-date'
import PlanPicker from '@/components/player/plan-picker'
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader } from '@/components/ui'
import { buttonClass } from '@/lib/styles'

export const dynamic = 'force-dynamic'

export default async function PlayerLandingPage() {
  const supabase = createClient()
  const now = Date.now()

  let mazeEvent = null
  let islandEvents: Awaited<ReturnType<typeof listPublishedIslandEvents>> = []
  try {
    const [mazeEvents, events] = await Promise.all([
      listPublishedMazeEvents(supabase),
      listPublishedIslandEvents(supabase),
    ])
    mazeEvent =
      mazeEvents.find((event) => new Date(event.event_end).getTime() > now) ?? mazeEvents[0] ?? null
    islandEvents = events.filter((event) => new Date(event.event_end).getTime() >= now)
  } catch {
    // Public pages stay useful even when the database is unreachable.
  }

  const moments = mazeEvent
    ? buildMazeMoments(mazeEvent.event_start, mazeEvent.event_end, mazeEvent.maze_type)
    : []
  const nextEvent = islandEvents[0] ?? null

  return (
    <div className="space-y-10">
      <PageHeader
        eyebrow="For individual players"
        title="Maze alerts and island pings, one pass"
        description="No server admin needed. One pass covers maze discount DMs and Progressive Islands skip-time DMs — in your local time, from the bot."
        actions={
          <Link href="/player/hub" className={buttonClass('secondary')}>
            My Player Hub
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1.05fr_0.95fr]">
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="Live now"
              description="Value before you sign up: the next windows and events"
              icon={<CalendarClock className="h-4 w-4" />}
            />
            <CardBody className="space-y-4">
              {mazeEvent ? (
                <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-2 text-sm font-semibold text-white">
                      <Moon className="h-4 w-4 text-indigo-300" /> {mazeEvent.title}
                    </p>
                    <Badge tone="purple">
                      Ends <LocalDate value={mazeEvent.event_end} />
                    </Badge>
                  </div>
                  <div className="mt-3">
                    <MazeTimeline moments={moments} />
                  </div>
                </div>
              ) : (
                <EmptyState
                  icon={<Moon className="h-7 w-7" />}
                  title="No maze event published yet"
                  description="Maze discount alerts start when the operator publishes the next event."
                />
              )}

              {nextEvent ? (
                <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-2 text-sm font-semibold text-white">
                      <Map className="h-4 w-4 text-indigo-300" /> {nextEvent.title}
                    </p>
                    <Badge tone="green" dot>
                      {nextEvent.kind}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    <LocalDate value={nextEvent.event_start} /> → <LocalDate value={nextEvent.event_end} />
                  </p>
                  <Link
                    href={`/player/islands/${nextEvent.slug}`}
                    className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-indigo-300 hover:text-indigo-200"
                  >
                    Preview my island schedule <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              ) : (
                <EmptyState
                  icon={<Map className="h-7 w-7" />}
                  title="No island event published yet"
                  description="When the next Progressive Islands event opens, its skip schedules appear here."
                />
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="How the pings work"
              description="Factual, no pressure"
              icon={<Sparkles className="h-4 w-4" />}
            />
            <CardBody>
              <ul className="space-y-2.5 text-sm text-slate-300">
                {[
                  'Maze: a DM at each 10%, 20% and 30% discount window while the event is live.',
                  'Islands: a DM at every skip time +2 minutes for the schedule you choose.',
                  'Times are stored in UTC and shown in your local timezone everywhere.',
                  'One tap to connect Discord is all it takes for the bot to DM you.',
                  'Cancel anytime: access runs to the end of the paid period.',
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                    {item}
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        </div>

        <div className="space-y-5">
          <PlanPicker />
          <Card>
            <CardBody className="text-sm text-slate-400">
              <p className="flex items-center gap-2 font-semibold text-slate-200">
                <Swords className="h-4 w-4 text-indigo-300" /> Run a team server?
              </p>
              <p className="mt-2 leading-relaxed">
                War tracking, warnings and aliases are on the team dashboard. Maze and Islands stay
                on the Player Pass — teams no longer pay for them.
              </p>
              <Link
                href="/dashboard"
                className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-indigo-300 hover:text-indigo-200"
              >
                Team dashboard <ArrowRight className="h-4 w-4" />
              </Link>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
