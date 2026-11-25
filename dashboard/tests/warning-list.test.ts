import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Warning } from '../lib/types.ts'

/**
 * `lib/data.ts` imports its sibling modules without file extensions (the Next bundler resolves
 * them); Node's built-in type stripping does not. The `before` hook installs a tiny resolver for
 * this test only, so the pure warning-list helpers are exercised from the real module instead of
 * a copied fixture.
 */
type WarningListModule = typeof import('../lib/data.ts')

let helpers: WarningListModule

before(async () => {
  const nodeModule = (await import('node:module')) as unknown as {
    registerHooks?: (hooks: {
      resolve: (
        specifier: string,
        context: Record<string, unknown>,
        nextResolve: (specifier: string, context: Record<string, unknown>) => unknown,
      ) => unknown
    }) => void
  }
  nodeModule.registerHooks?.({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (error) {
        if (specifier.startsWith('.') && !specifier.endsWith('.ts')) {
          return nextResolve(`${specifier}.ts`, context)
        }
        throw error
      }
    },
  })
  helpers = await import('../lib/data.ts')
})

function warning(id: number, status: string | null, created_at: string | null): Warning {
  return {
    id,
    guild_id: '1',
    discord_id: '42',
    reason: null,
    issued_by: null,
    status,
    source: null,
    channel_id: null,
    war_start: null,
    alias_name: null,
    attacks: null,
    required: null,
    warned_at: null,
    cleared_at: null,
    cleared_by: null,
    cleared_reason: null,
    ping_status: null,
    ping_status_reason: null,
    pinged_at: null,
    created_at,
  }
}

test('warningStatusRank puts pending before warned and legacy rows', () => {
  assert.equal(helpers.warningStatusRank('pending'), 0)
  assert.equal(helpers.warningStatusRank('warned'), 1)
  assert.equal(helpers.warningStatusRank(null), 1)
  assert.equal(helpers.warningStatusRank(undefined), 1)
  // A cleared warning is history: it sits below the two live states.
  assert.equal(helpers.warningStatusRank('cleared'), 2)
})

test('sortWarningsForList shows pending first, then newest first in each group', () => {
  const sorted = helpers.sortWarningsForList([
    warning(1, 'warned', '2026-11-01T10:00:00Z'),
    warning(2, 'pending', '2026-11-02T10:00:00Z'),
    warning(3, 'pending', '2026-11-03T10:00:00Z'),
    warning(4, 'warned', '2026-11-04T10:00:00Z'),
  ])
  assert.deepEqual(
    sorted.map((row) => row.id),
    [3, 2, 4, 1],
  )
})

test('sortWarningsForList does not mutate its input and tolerates a missing timestamp', () => {
  const rows = [
    warning(1, 'pending', null),
    warning(2, 'pending', null),
    warning(3, 'warned', '2026-11-04T10:00:00Z'),
  ]
  const sorted = helpers.sortWarningsForList(rows)
  assert.deepEqual(
    rows.map((row) => row.id),
    [1, 2, 3],
  )
  assert.deepEqual(
    sorted.map((row) => row.id),
    [2, 1, 3],
  )
})

test('normaliseWarEntries upgrades legacy strings and keeps ids', () => {
  assert.deepEqual(
    helpers.normaliseWarEntries([' Alice ', { name: ' Bob ', id: '123' }, null]),
    [{ name: 'Alice' }, { name: 'Bob', id: '123' }],
  )
  assert.deepEqual(helpers.normaliseWarEntries(null), [])
  assert.deepEqual(helpers.normaliseWarEntries('nope'), [])
})

test('warEntryIdentity prefers the Discord id, else the lowercase name', () => {
  assert.equal(helpers.warEntryIdentity({ name: 'Alice', id: '123' }), 'id:123')
  assert.equal(helpers.warEntryIdentity({ name: ' Alice ' }), 'name:alice')
  assert.equal(helpers.warEntryIdentity('Alice'), 'name:alice')
  assert.equal(helpers.warEntryIdentity(null), '')
})

test('nextMissingExcluded appends staff removals and clears players added back', () => {
  const current = [{ name: 'alice', id: '1' }, 'legacy']
  const next = helpers.nextMissingExcluded(current, {
    removed: [{ name: 'bob', id: '2' }, { name: 'bob', id: '2' }],
    added: [{ name: 'ALICE', id: '1' }],
  })
  // Alice is re-added, so her exclusion is cleared; the legacy name is untouched; Bob is
  // appended once even though he appeared twice.
  assert.deepEqual(next, [{ name: 'legacy' }, { name: 'bob', id: '2' }])
})

test('nextMissingExcluded clears an exclusion by name when the player has no id', () => {
  const next = helpers.nextMissingExcluded([{ name: 'Alice', id: '1' }], {
    added: [{ name: 'alice' }],
  })
  assert.deepEqual(next, [])
})

test('nextMissingExcluded does not mutate the current exclusions', () => {
  const current = [{ name: 'alice', id: '1' }]
  const next = helpers.nextMissingExcluded(current, { removed: [{ name: 'bob', id: '2' }] })
  assert.notEqual(next, current)
  assert.deepEqual(current, [{ name: 'alice', id: '1' }])
})
