import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight, Layers, Map } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getIslandEventBySlug, listPublishedIslandSchedules } from '@/lib/player-data'
import LocalDate from '@/components/player/local-date'
import SchedulePreview from '@/components/player/schedule-preview'
import { Badge, Card, CardBody, CardHeader, PageHeader } from '@/components/ui'
import { buttonClass } from '@/lib/styles'

export const dynamic = 'force-dynamic'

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

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Progressive Islands"
        title={event.title}
        description={
          <>
            <LocalDate value={event.event_start} /> → <LocalDate value={event.event_end} /> ·{' '}
            {event.kind}
          </>
        }
        actions={
          <Link href="/player/islands" className={buttonClass('secondary')}>
            All events
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
        <Card>
          <CardHeader
            title="Event details"
            description="What the schedule is built from"
            icon={<Map className="h-4 w-4" />}
          />
          <CardBody className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Badge tone="purple">{nodeCount} nodes</Badge>
              <Badge tone="slate">{event.ladder?.duration_hours ?? 0}h event</Badge>
              {event.is_fixture ? <Badge tone="amber">Fixture ladder</Badge> : null}
            </div>
            <div className="space-y-2 text-sm text-slate-400">
              <p>
                Schedules are generated from the live ladder. Each step is a skip or a natural
                collect; the ping arrives 2 minutes after the step so you have time to collect.
              </p>
              <p>
                Pick the variant that fits your play time. Your choice is remembered in this browser
                and restored in your Player Hub after sign-in.
              </p>
            </div>
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs text-slate-500">
              <p className="flex items-center gap-1.5 font-semibold text-slate-300">
                <Layers className="h-3.5 w-3.5 text-indigo-300" /> One Player Pass
              </p>
              <p className="mt-1.5">
                The pass covers this event and every other island event, plus maze discount alerts.
              </p>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="My schedule"
            description="Preview every ping before paying"
            icon={<Layers className="h-4 w-4" />}
          />
          <CardBody>
            <SchedulePreview
              eventId={event.id}
              eventStart={event.event_start}
              schedules={schedules}
            />
          </CardBody>
        </Card>
      </div>
    </div>
  )
}
