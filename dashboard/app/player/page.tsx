import Link from 'next/link'
import { ArrowRight, Sparkles } from 'lucide-react'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { getDiscordUserId } from '@/lib/discord'
import { ensurePlayerTrial } from '@/lib/player-trial-server'
import { isPassActive, isTrialPass, trialDaysLeft } from '@/lib/player-trial'
import {
  getMazeWindows,
  listMyPasses,
  listPublishedIslandEvents,
  listPublishedMazeEvents,
  mazeEventMoments,
  mazeEventTitle,
  type PlayerPassRow,
} from '@/lib/player-data'
import { MAZE_WINDOWS, type MazeWindow } from '@/lib/constants'
import MazeTimeline from '@/components/player/maze-timeline'
import LocalDate from '@/components/player/local-date'
import PlanPicker from '@/components/player/plan-picker'
import { PlayerMast } from '@/components/player/player-mast'
import {
  AlertRow,
  BoardHeading,
  BoardRows,
  Sheet,
  SheetHead,
  boardButtonClass,
} from '@/components/player/player-sheet'
import { formatDate } from '@/lib/format'

export const dynamic = 'force-dynamic'

export default async function PlayerLandingPage() {
  const supabase = createClient()
  const now = Date.now()

  let mazeEvent = null
  let islandEvents: Awaited<ReturnType<typeof listPublishedIslandEvents>> = []
  let mazeWindows: MazeWindow[] = MAZE_WINDOWS
  try {
    const [mazeEvents, events, windows] = await Promise.all([
      listPublishedMazeEvents(supabase),
      listPublishedIslandEvents(supabase),
      getMazeWindows(supabase),
    ])
    mazeEvent = mazeEvents[0] ?? null
    islandEvents = events.filter((event) => new Date(event.event_end).getTime() >= now)
    mazeWindows = windows
  } catch {
    // Public pages stay useful even when the database is unreachable.
  }

  const moments = mazeEvent ? mazeEventMoments(mazeEvent, mazeWindows) : []
  const nextEvent = islandEvents[0] ?? null

  // The individual page is also the post-login landing: signing in with Discord
  // here (the same account the bot sees in a DM) starts the one-time 7-day trial.
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const discordId = getDiscordUserId(user)
  let activePass: PlayerPassRow | null = null
  let trialHistory = false
  let trialDays: number | null = null
  if (discordId) {
    try {
      await ensurePlayerTrial(createServiceClient(), discordId)
    } catch {
      // Service role not configured locally: the hub's /api/player/trial retries.
    }
    try {
      const passes = await listMyPasses(supabase, discordId)
      trialHistory = passes.some(isTrialPass)
      const now = new Date()
      activePass =
        passes
          .filter((pass) => isPassActive(pass, now))
          .sort((a, b) => (a.expires_at ?? '').localeCompare(b.expires_at ?? ''))
          .at(-1) ?? null
      if (activePass && isTrialPass(activePass)) {
        trialDays = trialDaysLeft(activePass.expires_at, now)
      }
    } catch {
      // A missing pass table must not break the public page.
    }
  }

  return (
    <div>
      <PlayerMast
        label="Player pass"
        title="Maze discounts and island skips, on your time."
        lede="The bot DMs you when a maze discount opens and at every island skip you choose. No server, no admin, no spreadsheet: one pass for one player, in your own timezone."
        actions={
          <Link href="/player/hub" className={boardButtonClass('lg')}>
            My Player Hub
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

      {discordId ? (
        <div className="mb-8">
          <Sheet>
            <SheetHead
              left={
                <h2 className="flex items-center gap-1.5 text-[13px] font-medium leading-5 text-sheet-ink">
                  <Sparkles className="h-3.5 w-3.5 text-sheet-mark-ink" aria-hidden />
                  Your Player Pass
                </h2>
              }
              right={activePass ? 'active' : 'not active'}
            />
            <div className="px-4 py-4 sm:px-5">
              {activePass ? (
                <>
                  <p className="text-[15px] leading-6 text-sheet-ink">
                    {isTrialPass(activePass)
                      ? `Free trial · ${trialDays ?? 0} days left`
                      : `Paid plan · ${activePass.kind === 'player_yearly' ? 'yearly' : 'monthly'}`}
                  </p>
                  <p className="mt-1 text-[12.5px] leading-5 text-sheet-muted">
                    Everything is unlocked — island plans, pings and maze discount DMs — until{' '}
                    {formatDate(activePass.expires_at)}.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-[15px] leading-6 text-sheet-ink">
                    Please subscribe to enable premium features.
                  </p>
                  <p className="mt-1 text-[12.5px] leading-5 text-sheet-muted">
                    {trialHistory
                      ? 'Your 7-day trial has ended. Your island plans are saved and resume as soon as a Player Pass is active.'
                      : 'Start the 7-day free trial below; no card is needed.'}
                  </p>
                </>
              )}
              <Link href="/player/hub" className={boardButtonClass('md', 'mt-4')}>
                Open my Player Hub
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>
          </Sheet>
        </div>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[1.15fr_0.85fr] lg:items-start lg:gap-10">
        <div className="space-y-8">
          <Sheet>
            <SheetHead
              left={
                <div>
                  <h2 className="text-[13px] font-medium leading-5 text-sheet-ink">
                    Next maze discounts
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                    {mazeEvent ? mazeEventTitle(mazeEvent) : 'The fixed 7-day schedule'}
                  </p>
                </div>
              }
              right={
                mazeEvent ? (
                  <LocalDate value={mazeEvent.event_end} mode="dateTime" />
                ) : (
                  'times from the event start'
                )
              }
            />
            <div className="px-4 py-3 sm:px-5">
              <MazeTimeline moments={moments} />
              <p className="mt-3 border-t border-sheet-line/12 pt-3 text-[11.5px] leading-4 text-sheet-muted">
                Times are shown in your local timezone. The bot DMs you as each window opens, so a
                window during the night is still waiting for you in the morning.
              </p>
            </div>
          </Sheet>

          <Sheet>
            <SheetHead
              left={
                <div>
                  <h2 className="text-[13px] font-medium leading-5 text-sheet-ink">
                    Progressive Islands
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-sheet-muted">
                    Skip schedules, pinged at the right minute
                  </p>
                </div>
              }
              right={nextEvent ? nextEvent.kind : 'next event'}
            />
            <div className="px-4 py-3 sm:px-5">
              {nextEvent ? (
                <>
                  <p className="text-[15px] leading-6 text-sheet-ink">{nextEvent.title}</p>
                  <p className="mt-1 text-[12px] leading-5 text-sheet-muted">
                    <LocalDate value={nextEvent.event_start} mode="dateTime" /> →{' '}
                    <LocalDate value={nextEvent.event_end} mode="dateTime" />
                  </p>
                  <Link
                    href={`/player/islands/${nextEvent.slug}`}
                    className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-sheet-mark-ink hover:underline"
                  >
                    Preview every ping time
                    <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                </>
              ) : (
                <ul>
                  <AlertRow
                    time="Open"
                    label="Pick the schedule that fits your play time"
                    note="appears when the operator publishes the event"
                  />
                  <AlertRow
                    time="Ping"
                    label="Every skip and collect appears with its time"
                    note="in your local timezone"
                  />
                  <AlertRow
                    time="Sign-in"
                    label="The bot DMs you 2 minutes after each step"
                    note="one ping channel"
                  />
                </ul>
              )}
            </div>
          </Sheet>

          <section>
            <BoardHeading title="What the bot sends" note="Player pass" />
            <BoardRows
              items={[
                {
                  label: 'Maze discounts',
                  detail: `A DM as each of the ${mazeWindows.length} discount windows opens while the event is live`,
                },
                {
                  label: 'Island skips',
                  detail: 'A DM 2 minutes after each step in the schedule you chose',
                },
                {
                  label: 'Local time',
                  detail: 'Stored in UTC, shown in your own timezone everywhere',
                },
                {
                  label: 'One channel',
                  detail: 'One DM channel and one renewal date for both products',
                },
              ]}
            />
          </section>
        </div>

        <div className="space-y-8">
          <PlanPicker />

          <div className="border border-white/[0.12] p-5">
            <p className="text-[11.5px] font-medium leading-4 text-slate-500">Server staff</p>
            <h2 className="mt-1.5 font-display text-lg font-semibold tracking-tight text-slate-100">
              Run a team server?
            </h2>
            <p className="mt-2 max-w-[42ch] text-[13px] leading-5 text-slate-400">
              War phase timers, missing attacks and aliases are on the team dashboard, billed per
              server. The Player Pass only covers maze and island alerts for you.
            </p>
            <Link href="/#server" className={boardButtonClass('md', 'mt-4')}>
              Open the war board
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
