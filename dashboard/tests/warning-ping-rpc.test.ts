import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * `lib/data.ts` imports its siblings without file extensions (the Next bundler resolves
 * them); Node's built-in type stripping does not. Same resolver shim as warning-list.test.ts,
 * so the real `sendWarPing` is exercised instead of a copied fixture.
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

interface RpcCall {
  name: string
  args: Record<string, unknown>
}

/**
 * Minimal Supabase stub: only `rpc` exists, so any accidental table read/write fails the
 * test loudly. `sendWarPing` must be one atomic RPC, never two inserts.
 */
function rpcClient(error: { code: string; hint: string | null } | null = null) {
  const calls: RpcCall[] = []
  const client = {
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      return { data: 1, error }
    },
  } as unknown as SupabaseClient
  return { client, calls }
}

const target = {
  channelId: '123456789012345678',
  discordId: '987654321098765432',
  aliasName: 'sam',
  attacks: 2,
  required: 6,
  warStart: '2026-11-23T12:00:00+00:00',
}

test('sendWarPing records the warning and queues the ping in one RPC', async () => {
  const { client, calls } = rpcClient()

  await helpers.sendWarPing(client, '100', target, null)

  assert.equal(calls.length, 1, 'one write, not two')
  assert.equal(calls[0].name, 'issue_manual_warning')
  const args = calls[0].args
  assert.equal(args.p_guild_id, '100')
  assert.equal(args.p_channel_id, target.channelId)
  assert.equal(args.p_war_start, target.warStart)
  // Snowflakes stay text so PostgreSQL casts them without JS number rounding.
  assert.equal(args.p_discord_id, target.discordId)
  assert.equal(args.p_alias_name, 'sam')
  assert.equal(args.p_attacks, 2)
  assert.equal(args.p_required, 6)
  assert.match(String(args.p_reason), /2\/6/)
  assert.equal(args.p_requested_by, null)
})

test('sendWarPing refuses a duplicate warning instead of queueing twice', async () => {
  const { client } = rpcClient({ code: 'P0002', hint: 'already_issued' })

  await assert.rejects(
    () => helpers.sendWarPing(client, '100', target, null),
    /already has a warning for this war/,
  )
})

test('sendWarPing explains a warning with no war start', async () => {
  const { client } = rpcClient({ code: '22023', hint: 'missing_war' })

  await assert.rejects(
    () => helpers.sendWarPing(client, '100', { ...target, warStart: null }, null),
    /no start time yet/,
  )
})

test('sendWarPing surfaces an unexpected database failure', async () => {
  const { client } = rpcClient({ code: 'XX000', hint: null })

  await assert.rejects(
    () => helpers.sendWarPing(client, '100', target, null),
    /Could not send the warning ping/,
  )
})
