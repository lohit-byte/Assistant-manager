import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getDiscordUserId } from '@/lib/discord'
import { listMyIslandPlans, listPublishedIslandEvents, type IslandPlanRow } from '@/lib/player-data'
import LocalDate from '@/components/player/local-date'
import PlanPicker from '@/components/player/plan-picker'
import { PlayerMast } from '@/components/player/player-mast'
import {
  AlertRow,
  BoardHeading,
  BoardRows,
  Sheet,
  SheetHead,
} from '@/components/player/player-sheet'

export const dynamic = 'force-dynamic'

const KIND_LABEL: Record<string, string> = {
  cells: 'Cells',
  vault: 'Vault',
  relics: 'Relics',
}

export default async function PlayerIslandsPage() {
  const supabase = createClient()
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

  return (
    <div>
      <PlayerMast
        label="Progressive Islands"
        title="Skip schedules, pinged at the right minute."
        lede="Set your target reward and the cheapest gem path to it is computed for you. Every claim and collect is listed with the exact time the bot will DM you, in your own timezone, before you decide anything."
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

      <div className="grid gap-8 lg:grid-cols-[1.15fr_0.85fr] lg:items-start lg:gap-10">
        <div className="space-y-8">
          <Sheet>
            <SheetHead
              left={<h2 className="text-[13px] font-medium leading-5 text-sheet-ink">Published events</h2>}
              right={
                ordered.length === 0
                  ? 'none yet'
                  : `${ordered.length} ${ordered.length === 1 ? 'event' : 'events'}`
              }
            />
            {ordered.length === 0 ? (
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
            ) : (
              <ul>
                {ordered.map((event) => {
                  const isLive = new Date(event.event_start).getTime() <= now
                  const isEnded = new Date(event.event_end).getTime() < now
                  return (
                    <li key={event.id} className="border-t border-sheet-line/12 first:border-t-0">
                      <Link
                        href={`/player/islands/${event.slug}`}
                        className="group flex items-start justify-between gap-4 px-4 py-4 transition-colors hover:bg-sheet-line/[0.03] sm:px-5"
                      >
                        <div className="min-w-0">
                          <p className="text-[14px] leading-5 text-sheet-ink group-hover:underline">
                            {event.title}
                          </p>
                          <p className="data-mono mt-1 text-[11px] leading-4 text-sheet-muted">
                            <LocalDate value={event.event_start} /> →{' '}
                            <LocalDate value={event.event_end} />
                            {event.kind ? ` · ${KIND_LABEL[event.kind] ?? event.kind}` : ''}
                          </p>
                          {myPlans[event.id] ? (
                            <p className="mt-1 text-[11.5px] leading-4 text-sheet-mark-ink">
                              Your target: {targetLabel(event, myPlans[event.id])}
                              {myPlans[event.id].total_gems === null
                                ? ' · gem price not captured'
                                : ` · ~${myPlans[event.id].total_gems} gems`}
                            </p>
                          ) : (
                            <p className="mt-1 text-[11.5px] leading-4 text-sheet-muted">
                              {discordId ? 'Set your target node →' : 'Pick a target node after sign-in'}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-3 pt-0.5">
                          <span
                            className={`text-[11.5px] font-medium leading-4 ${
                              isEnded
                                ? 'text-sheet-muted'
                                : isLive
                                  ? 'text-sheet-mark-ink'
                                  : 'text-sheet-muted'
                            }`}
                          >
                            {isEnded ? 'Ended' : isLive ? 'Live' : 'Upcoming'}
                          </span>
                          <ArrowRight
                            className="h-4 w-4 text-sheet-muted transition-transform group-hover:translate-x-0.5"
                            aria-hidden
                          />
                        </div>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
          </Sheet>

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
