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
  try {
    event = await getIslandEventBySlug(supabase, params.slug)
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

      <div className="grid gap-8 lg:grid-cols-[0.72fr_1.28fr] lg:items-start lg:gap-10">
        <div className="space-y-8">
          <Sheet>
            <SheetHead
              left={<h2 className="text-[13px] font-medium leading-5 text-sheet-ink">Event</h2>}
              right={KIND_LABEL[event.kind] ?? event.kind}
            />
            <div className="px-4 py-3 sm:px-5">
              <FactRow term="Nodes">{nodeCount}</FactRow>
              <FactRow term="Window">{durationHours ? `${durationHours} hours` : 'not listed'}</FactRow>
              <FactRow term="Ladder">{event.is_fixture ? 'Fixture ladder' : 'Live ladder'}</FactRow>
              <FactRow term="Ends">
                <LocalDate value={event.event_end} mode="dateTime" />
              </FactRow>
              <p className="mt-4 text-[12.5px] leading-5 text-sheet-muted">
                The item pools keep filling until the event ends, and you can collect them even
                when the pool is not full. The plan never reserves time it does not need.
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
                <AlertRow time="This event" label="Your own target node and least-gem plan" />
                <AlertRow time="Pings" label="A DM at every claim moment, with the gem estimate" />
                <AlertRow time="Missed one?" label="Re-enter progress and the plan is rebuilt" />
                <AlertRow time="Maze" label="Discount DMs at each window, included" />
              </ul>
            </div>
          </Sheet>
        </div>

        <IslandPlanner
          eventId={event.id}
          eventSlug={event.slug}
          eventEnd={event.event_end}
          ladder={event.ladder}
          initialPlan={plan}
          signedIn={Boolean(discordId)}
          passActive={passActive}
        />
      </div>
    </div>
  )
}
