import { parseMyGuilds, SessionExpiredError, type MyGuild } from './guild-access'
import { syncGuildMembership } from './guild-sync'

/**
 * Per-tab, in-memory memo for the two slow calls every page in the sign-in chain
 * (/choose -> /dashboard -> /dashboard/[id]) used to repeat:
 *
 *  - `GET /api/guild/mine` — the caller's servers, membership and staff flag, read from
 *    `guild_members` (bot-synced) instead of Discord's `/users/@me/guilds`, and
 *  - the best-effort `/api/guild/sync` write that keeps those rows fresh for a member the
 *    bot has not seen yet (used only when the OAuth provider token is still available).
 *
 * Nothing is persisted and the cache is keyed by the Supabase user id, so a different
 * account can never read it. Dying on a full page load is fine: the route is cheap, and
 * the expensive Discord roundtrips are gone for good.
 *
 * This is a speed-up, not a permission check. Access stays enforced by Postgres row-level
 * security (which reads the same `guild_members` table).
 */
const TTL_MS = 2 * 60_000

interface Entry<T> {
  userId: string
  at: number
  promise: Promise<T>
}

let guildsEntry: Entry<MyGuild[]> | null = null
let syncEntry: Entry<boolean> | null = null

function fresh<T>(entry: Entry<T> | null, userId: string): entry is Entry<T> {
  return entry !== null && entry.userId === userId && Date.now() - entry.at < TTL_MS
}

/** The signed-in user's servers; concurrent and repeat callers share one request. */
export function getMyGuildsCached(userId: string, force = false): Promise<MyGuild[]> {
  if (!force && fresh(guildsEntry, userId)) return guildsEntry.promise
  const promise = fetchMyGuilds()
  const entry: Entry<MyGuild[]> = { userId, at: Date.now(), promise }
  guildsEntry = entry
  // Never pin a failure (expired session, deploy hiccup): the next caller must retry.
  promise.catch(() => {
    if (guildsEntry === entry) guildsEntry = null
  })
  return promise
}

async function fetchMyGuilds(): Promise<MyGuild[]> {
  const response = await fetch('/api/guild/mine', { cache: 'no-store' })
  if (response.status === 401) {
    throw new SessionExpiredError('Your session has expired. Reconnect Discord to continue.')
  }
  if (!response.ok) {
    throw new Error('Could not load your Discord servers. Try again in a moment.')
  }
  return parseMyGuilds(await response.json())
}

/** Records the user's Discord memberships once per TTL instead of once per page. */
export function syncGuildMembershipCached(
  providerToken: string,
  userId: string,
  force = false,
): Promise<void> {
  if (!force && fresh(syncEntry, userId)) return syncEntry.promise.then(() => undefined)
  const entry: Entry<boolean> = {
    userId,
    at: Date.now(),
    promise: syncGuildMembership(providerToken),
  }
  syncEntry = entry
  // A failed sync is best effort, but it must not be pinned for the TTL: drop it so
  // the next page in the sign-in chain tries again.
  entry.promise.then((ok) => {
    if (!ok && syncEntry === entry) syncEntry = null
  })
  return entry.promise.then(() => undefined)
}
