'use client'

import { useEffect, useState } from 'react'
import { Alert } from '@/components/ui'
import { cn, formatDuration } from '@/lib/format'

interface BotHealth {
  lastSeen: string | null
  startedAt: string | null
  commit: string | null
  stale: boolean
}

interface SchemaHealth {
  version: string | null
  expected: string
  ok: boolean
  reason: 'not_configured' | 'read_failed' | null
}

interface HealthPayload {
  commit: string | null
  bot?: BotHealth
  schema?: SchemaHealth
}

function shortSha(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim()
  return clean ? clean.slice(0, 7) : null
}

/** "just now" / "3m ago" / "2h 4m ago" from the heartbeat timestamp. */
function lastSeenLabel(lastSeen: string | null): string {
  if (!lastSeen) return 'never'
  const at = Date.parse(lastSeen)
  if (!Number.isFinite(at)) return 'unknown'
  const ago = Date.now() - at
  if (ago < 60_000) return 'just now'
  return `${formatDuration(ago)} ago`
}

/**
 * Compact bot status for the operator console, read from the deployment's own /api/health
 * endpoint. The heartbeat is best-effort: a missing table, missing env or an outage shows
 * "unknown/stale" here instead of breaking the page.
 */
export default function BotStatus() {
  const [health, setHealth] = useState<HealthPayload | null>(null)
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetch('/api/health', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('health'))))
      .then((payload: HealthPayload) => {
        if (!cancelled) setHealth(payload)
      })
      .catch(() => {
        if (!cancelled) setUnavailable(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (unavailable) {
    return (
      <div className="border border-white/[0.08] bg-white/[0.015] px-3.5 py-2.5 text-[12.5px] leading-5 text-slate-500">
        Bot status unavailable — /api/health could not be read.
      </div>
    )
  }

  if (!health) {
    return (
      <div
        className="border border-white/[0.08] bg-white/[0.015] px-3.5 py-2.5 text-[12.5px] leading-5 text-slate-500"
        aria-busy="true"
      >
        Checking the bot…
      </div>
    )
  }

  const bot = health.bot ?? null
  const botSha = shortSha(bot?.commit)
  const deploySha = shortSha(health.commit)
  const online = Boolean(bot && bot.lastSeen && !bot.stale)
  // A response without the bot block (an older deploy) is treated as stale, not healthy.
  const stale = bot ? bot.stale : true
  const commitMismatch = Boolean(botSha && deploySha && botSha !== deploySha)
  // A missing/short-lived heartbeat is stale, never a third "unknown" state: the operator either
  // sees a fresh heartbeat (online) or needs to act (stale/offline).
  const label = online ? 'Bot online' : 'Bot stale'
  const schema = health.schema ?? null
  const schemaMissing = Boolean(schema && !schema.ok)

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border border-white/[0.08] bg-white/[0.015] px-3.5 py-2.5 text-[12.5px] leading-5">
        <span className="flex items-center gap-1.5 font-medium text-slate-200">
          <span
            className={cn('h-1.5 w-1.5 rounded-full', online ? 'bg-accent-500' : 'bg-slate-500')}
            aria-hidden
          />
          {label}
        </span>
        <span className="text-slate-400">last seen {lastSeenLabel(bot?.lastSeen ?? null)}</span>
        <span className="data-mono text-[11.5px] text-slate-500">
          bot {botSha ?? 'unknown commit'}
        </span>
        <span className="ml-auto text-[11.5px] text-slate-500">
          dashboard {deploySha ?? 'local'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border border-white/[0.08] bg-white/[0.015] px-3.5 py-2.5 text-[12.5px] leading-5">
        <span className="text-slate-400">database schema</span>
        <span className="data-mono text-[11.5px] text-slate-500">
          {schema?.version ?? (schema?.reason === 'not_configured' ? 'not configured' : 'unknown')}
        </span>
        {schema && !schema.ok ? (
          <span className="text-[11.5px] text-amber-400">
            deploy expects {schema.expected}
          </span>
        ) : (
          <span className="ml-auto text-[11.5px] text-slate-500">up to date</span>
        )}
      </div>

      {stale || commitMismatch || schemaMissing ? (
        <Alert tone="amber" title="Bot needs attention">
          {[
            stale
              ? bot?.lastSeen
                ? `The last heartbeat was ${lastSeenLabel(bot.lastSeen)}: reminders, war-end and warning pings stop until the bot writes again.`
                : 'No bot heartbeat found — the bot may be offline or the heartbeat table is not deployed yet.'
              : null,
            commitMismatch
              ? `The bot is running ${botSha} but this dashboard deploy is ${deploySha}. Restart the bot host so it picks up the push.`
              : null,
            schemaMissing
              ? schema?.reason === 'not_configured'
                ? 'The database schema version cannot be read (service role not configured); run shared/apply-migrations.sh to check for pending migration files.'
                : `The database is at ${schema?.version ?? 'an unknown version'} but this deploy expects ${schema?.expected ?? 'a newer migration'}. Run shared/apply-migrations.sh before restarting the bot.`
              : null,
          ]
            .filter((part): part is string => Boolean(part))
            .join(' ')}
        </Alert>
      ) : null}
    </div>
  )
}
