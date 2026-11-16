import Link from 'next/link'
import { ArrowRight, Map } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { listPublishedIslandEvents } from '@/lib/player-data'
import LocalDate from '@/components/player/local-date'
import { Badge, Card, CardBody, EmptyState, PageHeader } from '@/components/ui'
import { buttonClass } from '@/lib/styles'

export const dynamic = 'force-dynamic'

export default async function PlayerIslandsPage() {
  const supabase = createClient()
  let events: Awaited<ReturnType<typeof listPublishedIslandEvents>> = []
  try {
    events = await listPublishedIslandEvents(supabase)
  } catch {
    // Empty state below.
  }

  const now = Date.now()

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Progressive Islands"
        title="Skip schedules, pinged at the right minute"
        description="Pick a schedule, see every ping time in your local timezone, and let the bot DM you at each skip time +2 minutes."
        actions={
          <Link href="/player" className={buttonClass('secondary')}>
            All products
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      {events.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              icon={<Map className="h-7 w-7" />}
              title="No island event published yet"
              description="The operator publishes the event and its schedules from the admin page. Check back when the next event opens."
            />
          </CardBody>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {events.map((event) => {
            const live = new Date(event.event_start).getTime() <= now
            const ended = new Date(event.event_end).getTime() < now
            return (
              <Link
                key={event.id}
                href={`/player/islands/${event.slug}`}
                className="surface group p-5 transition-colors hover:border-white/[0.14]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-white">{event.title}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      <LocalDate value={event.event_start} /> → <LocalDate value={event.event_end} />
                    </p>
                  </div>
                  {ended ? (
                    <Badge tone="slate">Ended</Badge>
                  ) : live ? (
                    <Badge tone="green" dot>
                      Live
                    </Badge>
                  ) : (
                    <Badge tone="blue">Upcoming</Badge>
                  )}
                </div>
                <p className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-indigo-300">
                  Preview schedules
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </p>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
