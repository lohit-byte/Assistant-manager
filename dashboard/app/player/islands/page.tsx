import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getDiscordUserId } from '@/lib/discord'
import { listMyIslandPlans, listPublishedIslandEvents, type IslandPlanRow } from '@/lib/player-data'
import PlanPicker from '@/components/player/plan-picker'
import IslandEventsList, {
  type IslandEventListItem,
  type IslandEventStatus,
} from '@/components/player/island-events-list'
import { PlayerMast } from '@/components/player/player-mast'
import {
  AlertRow,
  BoardHeading,
  BoardRows,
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

export default async function PlayerIslandsPage() {
  const supabase = await createClient()
  let events: Awaited<ReturnType<typeof listPublishedIslandEvents>> = []
  try {
    events = await listPublishedIslandEvents(supabase)
  } catch {
    // Empty state below.
  }

  // A signed-in player's own plans: the target node they picked per event.
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  const myPlans: Record<number, IslandPlanRow> = {}
  if (discordId) {
    try {
      for (const plan of await listMyIslandPlans(supabase, discordId)) {
        myPlans[plan.event_id] = plan
      }
    } catch {
      // The list stays useful without the personal line.
    }
  }

  const targetLabel = (event: (typeof events)[number], plan: IslandPlanRow): string => {
    const nodes = (event.ladder?.nodes ?? []).filter((node) => !node.ignored)
    return nodes[plan.target_index - 1]?.label ?? `node ${plan.target_index}`
  }

  const now = Date.now()
  const live = events.filter(
    (event) =>
      new Date(event.event_start).getTime() <= now && new Date(event.event_end).getTime() >= now,
  )
  const upcoming = events.filter((event) => new Date(event.event_start).getTime() > now)
  const ended = events
    .filter((event) => new Date(event.event_end).getTime() < now)
    .sort((a, b) => new Date(b.event_end).getTime() - new Date(a.event_end).getTime())
  const ordered = [...live, ...upcoming, ...ended]

  const listItems: IslandEventListItem[] = ordered.map((event) => {
    const start = new Date(event.event_start).getTime()
    const end = new Date(event.event_end).getTime()
    const status: IslandEventStatus = end < now ? 'ended' : start > now ? 'upcoming' : 'live'
    const plan = myPlans[event.id]
    return {
      id: event.id,
      slug: event.slug,
      title: event.title,
      kindLabel: event.kind ? KIND_LABEL[event.kind] ?? event.kind : '',
      eventStart: event.event_start,
      eventEnd: event.event_end,
      status,
      targetLabel: plan ? targetLabel(event, plan) : null,
      totalGems: plan ? plan.total_gems : null,
    }
  })

  return (
    <div>
      <PlayerMast
        label="Progressive Islands"
        title="Skip schedules, pinged at the right minute."
        lede="Set your target reward and the cheapest gem path to it is computed for you. Every claim and collect is listed with the exact time the bot will DM you, in your own timezone, before you decide anything."
        actions={
          <Link href="/player/maze" className={boardButtonClass('md')}>
            Maze alerts
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        }
      />

      <div className="grid gap-8 lg:grid-cols-[1.15fr_0.85fr] lg:items-start lg:gap-10">
        <div className="space-y-8">
          {listItems.length > 0 ? (
            <IslandEventsList events={listItems} signedIn={Boolean(discordId)} />
          ) : (
            <Sheet>
              <SheetHead left={<h2 className="text-[13px] font-medium leading-5 text-sheet-ink">Published events</h2>} right="none yet" />
              <div className="px-4 py-4 sm:px-5">
                <p className="max-w-[48ch] text-[13px] leading-5 text-sheet-ink">
                  No island event is published right now. When the next event opens, this sheet
                  lists it so you can pick your target node and start pings.
                </p>
                <ul className="mt-4">
                  <AlertRow time="Open" label="Each published island event appears here" />
                  <AlertRow time="Pick" label="Your target node, then the cheapest gem path" />
                  <AlertRow time="Sign-in" label="The bot DMs you 2 minutes after each step" />
                </ul>
              </div>
            </Sheet>
          )}

          <section>
            <BoardHeading title="What you pick" note="Before you commit" />
            <BoardRows
              items={[
                {
                  label: 'A target node',
                  detail: 'The reward you are playing for; every earlier node is cleared on the way',
                },
                {
                  label: 'A ping time',
                  detail: 'Each claim or collect, plus the 2 minute cushion before the next one',
                },
                {
                  label: 'A gem cost',
                  detail: 'The least gems that still reach your target, or the in-game price when not captured',
                },
              ]}
            />
          </section>
        </div>

        <PlanPicker />
      </div>
    </div>
  )
}
