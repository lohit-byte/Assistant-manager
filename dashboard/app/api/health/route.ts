import { NextResponse } from 'next/server'
import { EXPECTED_SCHEMA_VERSION, type SchemaHealth } from '@/lib/schema'
import { createServiceClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'
// The bot block must reflect the database on every probe: never let Next's fetch cache serve a
// heartbeat read from before the bot came up.
export const fetchCache = 'force-no-store'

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
  /** Why the heartbeat is unreadable, when it is: null on a successful read. */
  reason: 'not_configured' | 'read_failed' | null
}

/**
 * Bot health is read through the service-role client: `bot_heartbeat` is service-role only and
 * has no browser policy. It is best-effort — a missing table, missing env or a database outage
 * must never fail the deployment probe, so the response keeps `ok: true` and reports
 * `lastSeen: null, stale: true` instead.
 */
async function readBotHealth(): Promise<BotHealth> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return { lastSeen: null, startedAt: null, commit: null, stale: true, reason: 'not_configured' }
  }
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
      reason: null,
    }
  } catch {
    return { lastSeen: null, startedAt: null, commit: null, stale: true, reason: 'read_failed' }
  }
}

/**
 * Schema drift check. `public.schema_version()` reads the migration ledger the
 * migration runner (shared/apply-migrations.sh) maintains; a database behind the
 * deploy is exactly the "one missed file" failure the ledger exists to catch.
 * Best-effort like the bot block: a missing function (deploy before migration)
 * reports `ok: false` without failing the probe.
 */
async function readSchemaHealth(): Promise<SchemaHealth> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return {
      version: null,
      expected: EXPECTED_SCHEMA_VERSION,
      ok: false,
      reason: 'not_configured',
    }
  }
  try {
    const supabase = createServiceClient()
    const { data, error } = await supabase.rpc('schema_version')
    if (error) throw new Error(error.message)
    const version = typeof data === 'string' && data ? data : null
    return {
      version,
      expected: EXPECTED_SCHEMA_VERSION,
      ok: version === EXPECTED_SCHEMA_VERSION,
      reason: version ? null : 'read_failed',
    }
  } catch {
    return {
      version: null,
      expected: EXPECTED_SCHEMA_VERSION,
      ok: false,
      reason: 'read_failed',
    }
  }
}

/**
 * Deployment probe for the ship pipeline.
 *
 * Forkrail exposes the deployed commit as `FORKRAIL_GIT_COMMIT_SHA`, so comparing
 * `commit` here with `git rev-parse HEAD` proves the push actually reached
 * production instead of just reaching GitHub. The `bot` block does the same for
 * the bot host: its heartbeat carries the commit the bot process is running.
 */
export async function GET() {
  const [bot, schema] = await Promise.all([readBotHealth(), readSchemaHealth()])
  return NextResponse.json(
    {
      ok: true,
      commit: process.env.FORKRAIL_GIT_COMMIT_SHA ?? null,
      environment: process.env.FORKRAIL_ENV ?? 'local',
      bot,
      schema,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  )
}
