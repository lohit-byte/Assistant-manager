import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LAST_SERVER_KEY, readLastServer, rememberServer, serverConsoleHref } from '../lib/last-server.ts'

function withStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial))
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    },
  })
  return store
}

test('remembers and reads the last server console', () => {
  const store = withStorage()
  rememberServer('1322740288678002698', 'Forged Beyond Worlds')
  assert.deepEqual(readLastServer(), { id: '1322740288678002698', name: 'Forged Beyond Worlds' })
  assert.equal(serverConsoleHref(readLastServer()), '/dashboard/1322740288678002698')
  assert.equal(serverConsoleHref(null), '/dashboard')
  assert.ok(store.has(LAST_SERVER_KEY))
})

test('ignores malformed or missing stored servers', () => {
  withStorage({ [LAST_SERVER_KEY]: 'not-json' })
  assert.equal(readLastServer(), null)
  withStorage({ [LAST_SERVER_KEY]: JSON.stringify({ id: 'abc' }) })
  assert.equal(readLastServer(), null)
  withStorage({ [LAST_SERVER_KEY]: JSON.stringify({ id: '123' }) })
  assert.deepEqual(readLastServer(), { id: '123', name: '' })
})

test('remembers only snowflake-like ids', () => {
  const store = withStorage()
  rememberServer('not-a-server', 'Nope')
  assert.equal(store.size, 0)
  assert.equal(readLastServer(), null)
})
