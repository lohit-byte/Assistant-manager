import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getDiscordUserId } from '@/lib/discord'
import { getIslandEventBySlug, getMyIslandPlan, listMyPasses } from '@/lib/player-data'
import { isPassActive } from '@/lib/player-trial'
import LocalDate from '@/components/player/local-date'
import IslandPlanner from '@/components/player/island-planner'
import { PlayerMast } from '@/components/player/player-mast'
import { BoardHeading, BoardRows, boardButtonClass } from '@/components/player/player-sheet'

export const dynamic = 'force-dynamic'

const KIND_LABEL: Record<string, string> = {
  cells: 'Cells',
  vault: 'Vault',
  relics: 'Relics',
}

export default async function IslandEventPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const supabase = await createClient()

  let event = null
  try {
    event = await getIslandEventBySlug(supabase, slug)
  } catch {
    notFound()
  }
  if (!event || !event.published) notFound()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)

  let plan = null
  let passActive = false
  if (discordId) {
    plan = await getMyIslandPlan(supabase, discordId, event.id)
    try {
      const passes = await listMyPasses(supabase, discordId)
      passActive = passes.some((pass) => isPassActive(pass, new Date()))
    } catch {
      // The page still renders; the API rejects saving without an active pass.
    }
  }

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
            <LocalDate value={event.event_end} mode="dateTime" />. Set your target node and the
            least-gem path is computed for you; the bot DMs you at each step.
          </>
        }
        actions={
          <Link href="/player/islands" className={boardButtonClass('md')}>
            All events
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        }
        terms={[
          { term: 'Nodes', value: String(nodeCount) },
          { term: 'Window', value: durationHours ? `${durationHours} hours` : 'not listed' },
          { term: 'Ladder', value: event.is_fixture ? 'Fixture ladder' : 'Live ladder' },
          { term: 'Type', value: KIND_LABEL[event.kind] ?? event.kind },
        ]}
      />

      <IslandPlanner
        eventId={event.id}
        eventSlug={event.slug}
        eventEnd={event.event_end}
        ladder={event.ladder}
        initialPlan={plan}
        signedIn={Boolean(discordId)}
        passActive={passActive}
      />

      <section className="mt-10">
        <BoardHeading title="One pass" note="Maze + every island event" />
        <BoardRows
          items={[
            { label: 'This event', detail: 'Your own target node and least-gem plan' },
            { label: 'Pings', detail: 'A DM at every claim moment, with the gem estimate' },
            { label: 'Missed one?', detail: 'Re-enter progress and the plan is rebuilt' },
            { label: 'Maze', detail: 'Discount DMs at each window, included' },
          ]}
        />
        <p className="mt-4 max-w-[64ch] text-[12.5px] leading-5 text-slate-500">
          The item pools keep filling until the event ends, and you can collect them even when the
          pool is not full. The plan never reserves time it does not need.
        </p>
      </section>
    </div>
  )
}
