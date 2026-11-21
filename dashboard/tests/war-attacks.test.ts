import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Alias, War, WarEntry } from '../lib/types.ts'

/**
 * `lib/data.ts` imports its sibling modules without file extensions (the Next bundler resolves
 * them); Node's built-in type stripping does not. The `before` hook installs a tiny resolver for
 * this test only, so the real data helpers are exercised instead of a copied fixture.
 */
type DataModule = typeof import('../lib/data.ts')

let helpers: DataModule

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

function war(patch: Partial<War> = {}): War {
  return {
    guild_id: '1',
    channel_id: '2',
    war_start: '2026-11-20T00:00:00Z',
    phase: 'attack',
    missing_list: [],
    missing_excluded: [],
    absent_list: [],
    attack_counts: {},
    is_active: true,
    status_message_id: null,
    team_role_id: null,
    ...patch,
  }
}

function alias(id: number, discordId: string, name: string): Alias {
  return { id, guild_id: '1', discord_id: discordId, alias_name: name }
}

test('isValidAttacksRequired accepts only whole numbers from 1 to 6', () => {
  for (const value of [1, 2, 3, 4, 5, 6]) {
    assert.equal(helpers.isValidAttacksRequired(value), true, `expected ${value} to be valid`)
  }
  for (const value of [0, -1, 7, 8, 1.5, 6.5, NaN, Infinity, '3', null, undefined]) {
    assert.equal(helpers.isValidAttacksRequired(value), false, `expected ${String(value)} to be invalid`)
  }
})

test('clampAttacksRequired keeps in-range values and clamps the rest', () => {
  assert.equal(helpers.clampAttacksRequired(3), 3)
  assert.equal(helpers.clampAttacksRequired(1), 1)
  assert.equal(helpers.clampAttacksRequired(6), 6)
  assert.equal(helpers.clampAttacksRequired(0), 1)
  assert.equal(helpers.clampAttacksRequired(-4), 1)
  assert.equal(helpers.clampAttacksRequired(9), 6)
  assert.equal(helpers.clampAttacksRequired(3.7), 3)
  // A broken/absent value falls back to the ML-wars default instead of promising 0 attacks.
  assert.equal(helpers.clampAttacksRequired(NaN), 6)
  assert.equal(helpers.clampAttacksRequired(Infinity), 6)
})

test('saveWarSettings refuses a requirement outside 1..6 before writing', async () => {
  let upserts = 0
  const supabase = {
    from() {
      return {
        async upsert() {
          upserts += 1
          return { error: null }
        },
      }
    },
  } as unknown as SupabaseClient

  for (const invalid of [0, 7, -1, 2.5]) {
    await assert.rejects(
      () =>
        helpers.saveWarSettings(supabase, '1', {
          attacks_required: invalid,
          exempt_absent: true,
        }),
      /Required attacks must be between 1 and 6\./,
    )
  }
  assert.equal(upserts, 0, 'invalid settings must not reach the database')

  await helpers.saveWarSettings(supabase, '1', { attacks_required: 6, exempt_absent: true })
  assert.equal(upserts, 1)
})

test('nextPlayerAttackReset removes every alias key of the player and keeps other counts', () => {
  const current = war({
    attack_counts: { alice: 2, ALICE_ML: 2, bob: 3 },
    missing_excluded: [{ name: 'Alice' }, { name: 'bob', id: '20' }],
  })
  const result = helpers.nextPlayerAttackReset({
    war: current,
    alias: 'Alice',
    discordId: '10',
    aliases: [alias(1, '10', 'Alice'), alias(2, '10', 'Alice_ML')],
  })

  assert.deepEqual(result.attackCounts, { bob: 3 })
  // The previous total is every alias key, not just the displayed one: 2 + 2.
  assert.equal(result.previousAttacks, 4)
  // The reset player's exclusion is cleared so the bot chases them again.
  assert.deepEqual(result.missingExcluded, [{ name: 'bob', id: '20' }])
  // Active war: back on the missing list, name lower-cased like every other writer.
  assert.deepEqual(result.missingList, [{ name: 'alice', id: '10' }])
  assert.deepEqual(result.missingEntry, { name: 'alice', id: '10' })
})

test('nextPlayerAttackReset removes the row alias even without an aliases row and dedupes the list', () => {
  const result = helpers.nextPlayerAttackReset({
    war: war({
      attack_counts: { Ghost: 1, kept: 2 },
      missing_list: [{ name: 'ghost', id: '30' }],
    }),
    alias: 'Ghost',
    discordId: '30',
    aliases: [alias(1, '30', 'Ghost')],
  })
  assert.deepEqual(result.attackCounts, { kept: 2 })
  // Already on the missing list (same id, different case): no duplicate row.
  assert.deepEqual(result.missingList, [{ name: 'ghost', id: '30' }])
  assert.equal(result.missingEntry, null)
})

test('nextPlayerAttackReset only clears exclusions when the war has ended', () => {
  const result = helpers.nextPlayerAttackReset({
    war: war({
      is_active: false,
      attack_counts: { alice: 4, bob: 1 },
      missing_list: [{ name: 'bob', id: '20' }],
      missing_excluded: [{ name: 'alice', id: '10' }],
    }),
    alias: 'Alice',
    discordId: '10',
    aliases: [alias(1, '10', 'Alice')],
  })
  assert.deepEqual(result.attackCounts, { bob: 1 })
  assert.deepEqual(result.missingExcluded, [])
  // A finished war's missing/warning rows must stay exactly as they are.
  assert.deepEqual(result.missingList, [{ name: 'bob', id: '20' }])
  assert.equal(result.missingEntry, null)
})

test('nextPlayerAttackReset handles a legacy name-only row and does not mutate the war', () => {
  const current = war({
    attack_counts: { alice: 1 },
    missing_list: [{ name: 'bob' }],
    // Legacy rows may still hold plain strings in the JSONB arrays.
    missing_excluded: ['legacy' as unknown as WarEntry],
    absent_list: [{ name: 'alice' }],
  })
  const snapshot = JSON.parse(JSON.stringify(current))
  const result = helpers.nextPlayerAttackReset({
    war: current,
    alias: 'Alice',
    discordId: null,
    aliases: [],
  })

  assert.deepEqual(result.attackCounts, {})
  assert.deepEqual(result.missingList, [{ name: 'bob' }, { name: 'alice' }])
  assert.deepEqual(result.missingExcluded, [{ name: 'legacy' }])
  // Absences are a separate list and are never rewritten by a reset.
  assert.deepEqual(current, snapshot)
  assert.deepEqual(current.absent_list, [{ name: 'alice' }])
})
