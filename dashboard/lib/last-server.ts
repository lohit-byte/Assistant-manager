/**
 * Remembers the last server console the user opened, so switching between the
 * player hub and server console lands where they left off instead of on the
 * server picker. Browser-only and best-effort: private mode may block storage.
 */
export const LAST_SERVER_KEY = 'legends-last-server'

export interface LastServer {
  id: string
  name: string
}

export function rememberServer(id: string, name?: string | null): void {
  if (typeof window === 'undefined' || !/^\d+$/.test(id)) return
  try {
    window.localStorage.setItem(
      LAST_SERVER_KEY,
      JSON.stringify({ id, name: (name ?? '').trim() }),
    )
  } catch {
    // Storage can be unavailable (private mode); /dashboard still works.
  }
}

export function readLastServer(): LastServer | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(LAST_SERVER_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<LastServer>
    if (typeof value.id !== 'string' || !/^\d+$/.test(value.id)) return null
    return { id: value.id, name: typeof value.name === 'string' ? value.name : '' }
  } catch {
    return null
  }
}

export function serverConsoleHref(server: LastServer | null): string {
  return server ? `/dashboard/${server.id}` : '/dashboard'
}
