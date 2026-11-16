/**
 * Record the signed-in user's Discord server memberships in `guild_members`
 * before the dashboard reads any guild-scoped row.
 *
 * Best effort by design: if it fails (expired provider token, Discord down), the
 * bot's periodic sync is the fallback and the caller still gets the normal
 * "sign in again" / "not added" states. Never throws into the page load.
 */
export async function syncGuildMembership(providerToken: string): Promise<void> {
  try {
    await fetch('/api/guild/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerToken }),
    })
  } catch {
    // Ignore: the bot keeps guild_members up to date in the background.
  }
}
