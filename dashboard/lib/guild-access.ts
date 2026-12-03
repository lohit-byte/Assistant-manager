/**
 * The signed-in user's servers, as the dashboard needs them: the Discord server id, the
 * display name/icon (mirrored into `guilds` by the bot) and whether the bot marked the
 * user as staff in that server.
 *
 * This replaces the old `/users/@me/guilds` dependency. Supabase does not refresh OAuth
 * provider tokens, so relying on `session.provider_token` meant a full Discord
 * re-authorization roughly every access-token lifetime. The data here comes from
 * `guild_members`, which the bot keeps current (startup, join/leave, role changes, and a
 * five-minute pass), so it never expires.
 */
export interface MyGuild {
  id: string
  name: string
  icon: string | null
  /** Manage Server / Administrator / the server's configured staff role (bot's rule). */
  is_staff: boolean
}

/** Thrown when the Supabase session behind `/api/guild/mine` is no longer valid. */
export class SessionExpiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionExpiredError'
  }
}

/**
 * Validate the `/api/guild/mine` payload. Unknown or malformed entries are dropped
 * rather than trusted, so a bad response can only hide a server, never fake access.
 */
export function parseMyGuilds(value: unknown): MyGuild[] {
  const rows =
    value && typeof value === 'object' ? (value as { guilds?: unknown }).guilds : null
  if (!Array.isArray(rows)) return []

  const guilds: MyGuild[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const record = row as Record<string, unknown>
    // Strings only: an 18-digit Discord id as a JSON number has already lost precision
    // by the time it reaches JavaScript, so a numeric id is never trustworthy here.
    const rawId = typeof record.id === 'string' ? record.id.trim() : ''
    if (!/^\d{5,25}$/.test(rawId)) continue
    guilds.push({
      id: rawId,
      name:
        typeof record.name === 'string' && record.name.trim()
          ? record.name.trim()
          : `Server ${rawId}`,
      icon: typeof record.icon === 'string' && record.icon ? record.icon : null,
      is_staff: record.is_staff === true,
    })
  }
  return guilds
}
