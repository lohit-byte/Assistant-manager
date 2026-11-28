import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Alias, War, WarEntry } from '../lib/types.ts'

/**
 * `lib/data.ts` imports its sibling modules without file extensions (the Next bundler resolves
 * them); Node's built-in type stripping does not. Same resolver shim as the other data tests, so
 * the real helpers are exercised instead of a copied fixture.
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
    war_start: '2026-11-25T00:00:00Z',
    phase: 'attack',
    missing_list: [],
    missing_excluded: [],
    absent_list: [],
    attack_counts: {},
    is_active: true,
    status_message_id: null,
    team_role_id: null,
    ...patch,
    name: patch.name ?? null,
    name_war_start: patch.name_war_start ?? null,
  }
}

function alias(discordId: string, name: string, id = 1): Pick<Alias, 'alias_name' | 'discord_id'> {
  return { id, alias_name: name, discord_id: discordId } as Alias
}

test('the in-game override credits the attacks, folds every alias key and clears the lists', () => {
  const result = helpers.nextPlayerAttackOverride({
    war: war({
      attack_counts: { sam: 1, sammy: 2, alex: 6 },
      missing_list: [{ name: 'sam', id: '42' }, { name: 'alex', id: '7' }],
      missing_excluded: [{ name: 'sam', id: '42' }],
    }),
    alias: 'Sam',
    discordId: '42',
    aliases: [alias('42', 'sam'), alias('42', 'sammy', 2)],
    attacks: 9,
    required: 6,
  })

  // Capped at the requirement, and only the player's own keys move.
  assert.equal(result.attacks, 6)
  assert.equal(result.previousAttacks, 3)
  assert.deepEqual(result.attackCounts, { sam: 6, alex: 6 })
  assert.deepEqual(result.missingList, [{ name: 'alex', id: '7' }])
  // The exclusion is dropped: the bot may chase them again if the count ever falls short.
  assert.deepEqual(result.missingExcluded, [])
  assert.deepEqual(result.auditRows, [
    {
      guild_id: '1',
      channel_id: '2',
      war_start: '2026-11-25T00:00:00Z',
      discord_id: '42',
      player_name: 'sam',
      attacks: 3,
      source: 'staff',
    },
  ])
})

test('a partial count keeps the player on the missing list and only logs the difference', () => {
  const result = helpers.nextPlayerAttackOverride({
    war: war({
      attack_counts: { sam: 1 },
      missing_list: [{ name: 'sam', id: '42' }],
      missing_excluded: [{ name: 'sam', id: '42' }],
    }),
    alias: 'sam',
    discordId: '42',
    aliases: [alias('42', 'sam')],
    attacks: 4,
    required: 6,
  })

  assert.equal(result.attacks, 4)
  assert.equal(result.previousAttacks, 1)
  assert.deepEqual(result.attackCounts, { sam: 4 })
  assert.deepEqual(result.missingList, [{ name: 'sam', id: '42' }])
  assert.equal(result.auditRows[0].attacks, 3)
})

test('a downwards override logs a negative audit row and clears the exclusion', () => {
  const result = helpers.nextPlayerAttackOverride({
    war: war({
      attack_counts: { sam: 6 },
      missing_excluded: [{ name: 'sam', id: '42' }],
    }),
    alias: 'sam',
    discordId: '42',
    aliases: [alias('42', 'sam')],
    attacks: 2,
    required: 6,
  })

  assert.equal(result.attacks, 2)
  assert.equal(result.auditRows[0].attacks, -4)
  assert.deepEqual(result.missingExcluded, [])
})

test('a negative or non-numeric count is clamped to zero', () => {
  const result = helpers.nextPlayerAttackOverride({
    war: war({ attack_counts: { sam: 6 } }),
    alias: 'sam',
    discordId: '42',
    aliases: [],
    attacks: Number.NaN,
    required: 6,
  })
  assert.equal(result.attacks, 0)
  assert.deepEqual(result.attackCounts, { sam: 0 })
})

test('a legacy name-only missing row is still removed, and nothing is logged when the count is unchanged', () => {
  const result = helpers.nextPlayerAttackOverride({
    war: war({
      attack_counts: { sam: 6 },
      missing_list: ['sam'] as unknown as WarEntry[],
      missing_excluded: [],
    }),
    alias: 'sam',
    discordId: null,
    aliases: [],
    attacks: 6,
    required: 6,
  })

  assert.deepEqual(result.missingList, [])
  assert.deepEqual(result.attackCounts, { sam: 6 })
  assert.deepEqual(result.auditRows, [])
})

/** Minimal Supabase stub: records the write ops and the filters applied to each. */
interface WriteOp {
  table: string
  kind: string
  payload: Record<string, unknown> | null
  filters: Array<[string, unknown]>
}

function writeClient(error: { message: string } | null = null) {
  const ops: WriteOp[] = []
  function builder(op: WriteOp) {
    const chain = {
      update(payload: Record<string, unknown>) {
        op.kind = 'update'
        op.payload = payload
        return chain
      },
      delete() {
        op.kind = 'delete'
        return chain
      },
      eq(column: string, value: unknown) {
        op.filters.push([column, value])
        return chain
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve({ data: null, error }).then(resolve, reject)
      },
    }
    return chain
  }
  const client = {
    from(table: string) {
      const op: WriteOp = { table, kind: '', payload: null, filters: [] }
      ops.push(op)
      return builder(op)
    },
  } as unknown as SupabaseClient
  return { client, ops }
}

test('clearWarning marks the row cleared with who/why and drops its queued ping', async () => {
  const { client, ops } = writeClient()

  await helpers.clearWarning(client, '100', 7, {
    clearedBy: '42',
    reason: 'Attacked in game — not reported',
  })

  assert.equal(ops.length, 2)
  assert.equal(ops[0].table, 'warnings')
  assert.equal(ops[0].kind, 'update')
  assert.equal(ops[0].payload?.status, 'cleared')
  assert.equal(ops[0].payload?.cleared_by, '42')
  assert.equal(ops[0].payload?.cleared_reason, 'Attacked in game — not reported')
  assert.match(String(ops[0].payload?.cleared_at), /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(ops[0].filters, [
    ['id', 7],
    ['guild_id', '100'],
  ])
  // A ping still sitting in the queue must not @mention a player staff just cleared.
  assert.equal(ops[1].table, 'war_pings')
  assert.equal(ops[1].kind, 'delete')
  assert.deepEqual(ops[1].filters, [['warning_id', 7]])
})

test('clearWarning surfaces a database failure and leaves the ping queue alone', async () => {
  const { client, ops } = writeClient({ message: 'boom' })

  await assert.rejects(
    () =>
      helpers.clearWarning(client, '100', 7, { clearedBy: null, reason: '' }),
    /Could not clear the warning/,
  )
  assert.equal(ops.length, 1)
  assert.equal(ops[0].table, 'warnings')
})
