import { fetchDiscordGuilds, type DiscordGuild } from './discord'
import { syncGuildMembership } from './guild-sync'

/**
 * Per-tab, in-memory memo for the two slow Discord-backed calls that every page in the
 * sign-in chain (/choose -> /dashboard -> /dashboard/[id]) used to repeat:
 *
 *  - the `/api/guild/sync` round trip (which itself calls Discord twice), and
 *  - the browser's `/users/@me/guilds` call.
 *
 * Nothing is persisted: the cache lives in module memory, so it dies on a full page load,
 * and it is keyed by the Supabase user id so a different account can never read it. The
 * provider token is never stored here; it is only passed through.
 *
 * This is a speed-up, not a permission check. Access is enforced by Postgres row-level
 * security and by the server routes; the Discord guild list only decides what the UI shows.
 * `force` bypasses the cache (the Refresh buttons use it).
 */
const TTL_MS = 2 * 60_000

interface Entry<T> {
  userId: string
  at: number
  promise: Promise<T>
}

let guildsEntry: Entry<DiscordGuild[]> | null = null
let syncEntry: Entry<boolean> | null = null

function fresh<T>(entry: Entry<T> | null, userId: string): entry is Entry<T> {
  return entry !== null && entry.userId === userId && Date.now() - entry.at < TTL_MS
}

/** The signed-in user's Discord servers; concurrent and repeat callers share one request. */
export function getDiscordGuildsCached(
  providerToken: string,
  userId: string,
  force = false,
): Promise<DiscordGuild[]> {
  if (!force && fresh(guildsEntry, userId)) return guildsEntry.promise
  const promise = fetchDiscordGuilds(providerToken)
  const entry: Entry<DiscordGuild[]> = { userId, at: Date.now(), promise }
  guildsEntry = entry
  // Never keep a failure (expired token, Discord 429/5xx): the next caller must retry.
  promise.catch(() => {
    if (guildsEntry === entry) guildsEntry = null
  })
  return promise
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
