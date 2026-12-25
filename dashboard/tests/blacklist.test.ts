import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isUserBlacklisted } from '../lib/blacklist.ts'
import { ensurePlayerTrial } from '../lib/player-trial-server.ts'

function fakeService(options: {
  blacklisted?: boolean | null
  passes?: unknown[]
  insertError?: { code?: string; message?: string } | null
}) {
  const writes: Array<Record<string, unknown>> = []
  const service = {
    from(table: string) {
      if (table === 'users') {
        return {
          select: () => ({
            eq: () => ({
              limit: async () => ({
                data: options.blacklisted === null ? null : [{ is_blacklisted: options.blacklisted ?? false }],
                error: options.blacklisted === null ? { message: 'lookup failed' } : null,
              }),
            }),
          }),
        }
      }
      if (table === 'player_passes') {
        return {
          select: () => ({
            eq: () => ({ limit: async () => ({ data: options.passes ?? [], error: null }) }),
          }),
          insert: async (row: Record<string, unknown>) => {
            writes.push(row)
            return { error: options.insertError ?? null }
          },
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
  return { service: service as unknown as SupabaseClient, writes }
}

test('ensurePlayerTrial refuses a blacklisted account and writes no pass', async () => {
  const { service, writes } = fakeService({ blacklisted: true })
  const result = await ensurePlayerTrial(service, '123456789012345678')
  assert.deepEqual(result, { started: false, reason: 'blacklisted' })
  assert.equal(writes.length, 0)
})

test('ensurePlayerTrial still starts a trial for a clean first-time player', async () => {
  const { service, writes } = fakeService({ blacklisted: false })
  const result = await ensurePlayerTrial(service, '123456789012345678')
  assert.deepEqual(result, { started: true, reason: 'started' })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].external_ref, 'trial:123456789012345678')
})

test('ensurePlayerTrial keeps any previous pass history as the trial gate', async () => {
  const { service, writes } = fakeService({ blacklisted: false, passes: [{ id: 1 }] })
  const result = await ensurePlayerTrial(service, '123456789012345678')
  assert.deepEqual(result, { started: false, reason: 'pass_history' })
  assert.equal(writes.length, 0)
})

test('ensurePlayerTrial fails closed when the blacklist lookup fails', async () => {
  const { service, writes } = fakeService({ blacklisted: null, passes: [] })
  const result = await ensurePlayerTrial(service, '123456789012345678')
  assert.deepEqual(result, { started: false, reason: 'error' })
  assert.equal(writes.length, 0)
})

test('isUserBlacklisted reads the users flag and fails closed on a missing lookup', async () => {
  const flagged = {
    from: () => ({
      select: () => ({ eq: () => ({ limit: async () => ({ data: [{ is_blacklisted: true }], error: null }) }) }),
    }),
  } as unknown as SupabaseClient
  assert.equal(await isUserBlacklisted(flagged, '1'), true)

  const missing = {
    from: () => ({
      select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: null }) }) }),
    }),
  } as unknown as SupabaseClient
  assert.equal(await isUserBlacklisted(missing, '1'), false)

  const broken = {
    from: () => ({
      select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { message: 'boom' } }) }) }),
    }),
  } as unknown as SupabaseClient
  assert.equal(await isUserBlacklisted(broken, '1'), null)
})
