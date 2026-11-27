import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { listRaceEvents, RACE_FEED_LIMIT } from '../lib/race.ts'
import type { RaceEvent } from '../lib/types.ts'

/**
 * The Overview race feed read. The bot's `race_events` table is created by a
 * hand-pasted migration, so an error (missing table, RLS, network) must always
 * become an empty feed instead of throwing into the page's load().
 */
type FeedReply = { data: unknown[] | null; error: { message: string } | null }

function event(id: number, patch: Partial<RaceEvent> = {}): RaceEvent {
  return {
    id,
    guild_id: '100',
    channel_id: '10',
    discord_id: '20',
    player_name: 'Alice',
    command: 'race set dyp 15',
    reply: 'DYP target set to 15.',
    created_at: '2026-11-27T12:34:00+00:00',
    ...patch,
  }
}

/** A minimal chainable Supabase query builder that records what the read asked for. */
function fakeClient(reply: FeedReply | (() => never)) {
  const calls = {
    table: '',
    columns: '',
    eq: [] as Array<[string, unknown]>,
    order: [] as Array<[string, unknown]>,
    limits: [] as number[],
  }
  const query = {
    select(columns: string) {
      calls.columns = columns
      return query
    },
    eq(column: string, value: unknown) {
      calls.eq.push([column, value])
      return query
    },
    order(column: string, options?: unknown) {
      calls.order.push([column, options])
      return query
    },
    limit(count: number) {
      calls.limits.push(count)
      if (typeof reply === 'function') return Promise.reject(reply())
      const data =
        reply.data && reply.data.length > count ? reply.data.slice(0, count) : reply.data
      return Promise.resolve({ data, error: reply.error })
    },
  }
  const client = {
    from(table: string) {
      calls.table = table
      return query
    },
  } as unknown as SupabaseClient
  return { client, calls }
}

test('listRaceEvents reads the guild feed newest first, capped at the default limit', async () => {
  const rows = Array.from({ length: 12 }, (_, index) => event(12 - index))
  const { client, calls } = fakeClient({ data: rows, error: null })

  const feed = await listRaceEvents(client, '100')

  assert.equal(feed.length, RACE_FEED_LIMIT)
  assert.equal(RACE_FEED_LIMIT, 8)
  assert.equal(calls.table, 'race_events')
  assert.equal(calls.columns, '*')
  assert.deepEqual(calls.eq, [['guild_id', '100']])
  assert.deepEqual(calls.order, [['created_at', { ascending: false }]])
  assert.deepEqual(calls.limits, [8])
})

test('listRaceEvents keeps the requested limit', async () => {
  const rows = [event(3), event(2), event(1)]
  const { client, calls } = fakeClient({ data: rows, error: null })

  const feed = await listRaceEvents(client, '100', 2)

  assert.equal(feed.length, 2)
  assert.deepEqual(calls.limits, [2])
})

test('listRaceEvents maps rows to RaceEvent objects unchanged', async () => {
  const rows = [
    event(2, { player_name: 'Alice', command: 'dyp done', reply: 'Alice counted for DYP — 3/10.' }),
    event(1, { player_name: 'Bob', command: 'je progress 4', reply: 'JE progress set to 4.', channel_id: null }),
  ]
  const { client } = fakeClient({ data: rows, error: null })

  const feed = await listRaceEvents(client, '100', 8)

  assert.deepEqual(feed, rows)
})

test('listRaceEvents returns [] when the query reports an error (missing table)', async () => {
  const { client } = fakeClient({ data: null, error: { message: 'relation "race_events" does not exist' } })
  assert.deepEqual(await listRaceEvents(client, '100'), [])
})

test('listRaceEvents returns [] when the query throws', async () => {
  const { client } = fakeClient(() => {
    throw new Error('fetch failed')
  })
  assert.deepEqual(await listRaceEvents(client, '100'), [])
})

test('listRaceEvents returns [] for an empty table', async () => {
  const { client } = fakeClient({ data: [], error: null })
  assert.deepEqual(await listRaceEvents(client, '100'), [])
})
