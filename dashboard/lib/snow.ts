/**
 * Snow-effect preference, stored per browser.
 *
 * Kept separate from the theme preference so staff can turn the seasonal canvas off without
 * changing appearance. Reads are SSR-safe and tolerate storage being blocked (private mode).
 */

export type SnowPreference = 'on' | 'off'

export const SNOW_STORAGE_KEY = 'legends-snow'

/** Fired on window whenever the preference changes, so the toggle and canvas stay in sync. */
export const SNOW_CHANGE_EVENT = 'legends-snow-change'

export function readSnowPreference(): SnowPreference {
  if (typeof window === 'undefined') return 'on'
  try {
    return window.localStorage.getItem(SNOW_STORAGE_KEY) === 'off' ? 'off' : 'on'
  } catch {
    return 'on'
  }
}

export function writeSnowPreference(next: SnowPreference): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SNOW_STORAGE_KEY, next)
  } catch {
    // Private mode: the event below still updates this page view.
  }
  window.dispatchEvent(new CustomEvent<SnowPreference>(SNOW_CHANGE_EVENT, { detail: next }))
}

/** Subscribe to this tab's changes and to `storage` events from other tabs. Returns teardown. */
export function subscribeSnowPreference(handler: (next: SnowPreference) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onLocal = (event: Event) => {
    const detail = (event as CustomEvent<SnowPreference>).detail
    handler(detail === 'off' ? 'off' : 'on')
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SNOW_STORAGE_KEY) handler(readSnowPreference())
  }
  window.addEventListener(SNOW_CHANGE_EVENT, onLocal)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(SNOW_CHANGE_EVENT, onLocal)
    window.removeEventListener('storage', onStorage)
  }
}
