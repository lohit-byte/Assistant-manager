import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/** The bot writes this row once a minute; older than three misses its freshness budget. */
const BOT_STALE_MS = 180_000

interface BotHeartbeatRow {
  last_seen_at: string | null
  started_at: string | null
  commit_sha: string | null
}

interface BotHealth {
  lastSeen: string | null
  startedAt: string | null
  commit: string | null
  /** True when the heartbeat is missing or older than three minutes. */
  stale: boolean
}

/**
 * Bot health is read through the service-role client: `bot_heartbeat` is service-role only and
 * has no browser policy. It is best-effort — a missing table, missing env or a database outage
 * must never fail the deployment probe, so the response keeps `ok: true` and reports
 * `lastSeen: null, stale: true` instead.
 */
async function readBotHealth(): Promise<BotHealth> {
  try {
    const supabase = createServiceClient()
    const { data, error } = await supabase
      .from('bot_heartbeat')
      .select('last_seen_at, started_at, commit_sha')
      .eq('id', 1)
      .maybeSingle()
    if (error) throw new Error(error.message)

    const row = (data as BotHeartbeatRow | null) ?? null
    const lastSeen = row?.last_seen_at ?? null
    const seenAt = lastSeen ? Date.parse(lastSeen) : Number.NaN
    const stale = !Number.isFinite(seenAt) || Date.now() - seenAt > BOT_STALE_MS
    return {
      lastSeen,
      startedAt: row?.started_at ?? null,
      commit: row?.commit_sha ?? null,
      stale,
    }
  } catch {
    return { lastSeen: null, startedAt: null, commit: null, stale: true }
  }
}

/**
 * Deployment probe for the ship pipeline.
 *
 * Vercel exposes the deployed commit as `VERCEL_GIT_COMMIT_SHA`, so comparing
 * `commit` here with `git rev-parse HEAD` proves the push actually reached
 * production instead of just reaching GitHub. The `bot` block does the same for
 * the bot host: its heartbeat carries the commit the bot process is running.
 */
export async function GET() {
  const bot = await readBotHealth()
  return NextResponse.json(
    {
      ok: true,
      commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
      environment: process.env.VERCEL_ENV ?? 'local',
      bot,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  )
}
