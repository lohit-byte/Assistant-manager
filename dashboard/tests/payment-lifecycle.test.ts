import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  cashfreeRefundOrderId,
  paddleRevocationTarget,
  revokeCashfreeOrder,
  revokePaddleEntitlement,
  shortenGuildPremiumEnd,
  shortenedPremiumEnd,
} from '../lib/payment-lifecycle.ts'

type Row = Record<string, unknown>

/** Minimal stand-in for the PostgREST builder the lifecycle helpers use. */
class FakeQuery {
  private filters: Array<[string, unknown]> = []
  private inFilters: Array<[string, unknown[]]> = []
  private op: 'select' | 'update' = 'select'
  private payload: Row = {}
  private db: FakeClient
  private tableName: string

  constructor(db: FakeClient, tableName: string) {
    this.db = db
    this.tableName = tableName
  }

  select(_columns = '*') {
    // PostgREST's update().select() still updates and returns the rows.
    if (this.op !== 'update') this.op = 'select'
    return this
  }

  update(payload: Row) {
    this.op = 'update'
    this.payload = payload
    return this
  }

  eq(column: string, value: unknown) {
    this.filters.push([column, value])
    return this
  }

  in(column: string, values: unknown[]) {
    this.inFilters.push([column, values])
    return this
  }

  maybeSingle() {
    return Promise.resolve({ data: this.matched()[0] ?? null, error: null })
  }

  private matched(): Row[] {
    return (this.db.tables[this.tableName] ?? []).filter(
      (row) =>
        this.filters.every(([column, value]) => row[column] === value) &&
        this.inFilters.every(([column, values]) => values.includes(row[column])),
    )
  }

  private run() {
    const rows = this.matched()
    if (this.op === 'update') {
      for (const row of rows) Object.assign(row, this.payload)
    }
    return { data: rows, error: null }
  }

  then<T>(
    onfulfilled?: (value: { data: Row[]; error: null }) => T,
    onrejected?: (reason: unknown) => T,
  ) {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected)
  }
}

class FakeClient {
  tables: Record<string, Row[]>

  constructor(tables: Record<string, Row[]>) {
    this.tables = tables
  }

  from(tableName: string) {
    this.tables[tableName] ??= []
    return new FakeQuery(this, tableName)
  }

  // Coupon revocations are SQL RPCs; the lifecycle tests exercise the pass and
  // guild writes, so an unknown-coupon result keeps them focused.
  rpc() {
    return Promise.resolve({ data: { found: false }, error: null })
  }
}

function fakeClient(tables: Record<string, Row[]>): SupabaseClient {
  return new FakeClient(tables) as unknown as SupabaseClient
}

test('a refund adjustment revokes the pass and expires the server plan it paid for', async () => {
  const target = paddleRevocationTarget('adjustment.updated', {
    id: 'adj_1',
    action: 'refund',
    status: 'approved',
    transactionId: 'txn_1',
    subscriptionId: 'sub_1',
  })
  assert.ok(target)

  const tables: Record<string, Row[]> = {
    processed_orders: [
      { provider: 'paddle', order_id: 'txn_1', guild_id: '100' },
      { provider: 'paddle', order_id: 'sub_1', guild_id: '100' },
    ],
    player_passes: [
      { id: 1, discord_id: '7', status: 'active', source: 'paddle', external_ref: 'txn_1' },
      { id: 2, discord_id: '8', status: 'active', source: 'paddle', external_ref: 'txn_unrelated' },
    ],
    guilds: [
      { guild_id: '100', premium_status: 'premium', plan: 'pro_monthly' },
      { guild_id: '200', premium_status: 'premium', plan: 'starter_monthly' },
    ],
  }
  const result = await revokePaddleEntitlement(fakeClient(tables), target)

  assert.deepEqual(result, { matchedOrders: 2, revokedPasses: 1, expiredGuilds: 1 })
  assert.equal(tables.player_passes[0].status, 'revoked')
  assert.equal(tables.player_passes[1].status, 'active', 'an unrelated pass is untouched')
  assert.equal(tables.guilds[0].premium_status, 'expired')
  assert.equal(tables.guilds[0].plan, null)
  assert.equal(tables.guilds[1].premium_status, 'premium', 'an unrelated guild is untouched')
})

test('a chargeback is matched by its subscription id too', async () => {
  const target = paddleRevocationTarget('adjustment.created', {
    id: 'adj_2',
    action: 'chargeback',
    status: 'completed',
    transactionId: null,
    subscriptionId: 'sub_9',
  })
  assert.ok(target)
  assert.deepEqual(target.refs, ['sub_9'])

  const tables: Record<string, Row[]> = {
    processed_orders: [{ provider: 'paddle', order_id: 'sub_9', guild_id: '100' }],
    player_passes: [{ id: 3, status: 'active', source: 'paddle', external_ref: 'sub_9' }],
    guilds: [{ guild_id: '100', premium_status: 'premium', plan: 'elite_yearly' }],
  }
  const result = await revokePaddleEntitlement(fakeClient(tables), target)

  assert.deepEqual(result, { matchedOrders: 1, revokedPasses: 1, expiredGuilds: 1 })
  assert.equal(tables.player_passes[0].status, 'revoked')
  assert.equal(tables.guilds[0].premium_status, 'expired')
  assert.equal(tables.guilds[0].plan, null)
})

test('non-reversing adjustments and other events never revoke anything', () => {
  const base = {
    id: 'adj_3',
    action: 'refund',
    status: 'approved',
    transactionId: 'txn_3',
    subscriptionId: null,
  }
  assert.equal(paddleRevocationTarget('adjustment.created', { ...base, action: 'credit' }), null)
  assert.equal(
    paddleRevocationTarget('adjustment.created', { ...base, action: 'chargeback_reverse' }),
    null,
  )
  assert.equal(
    paddleRevocationTarget('adjustment.created', { ...base, status: 'pending_approval' }),
    null,
  )
  assert.equal(
    paddleRevocationTarget('adjustment.updated', { ...base, status: 'reversed' }),
    null,
  )
  assert.equal(paddleRevocationTarget('transaction.completed', base), null)
  assert.equal(paddleRevocationTarget('adjustment.created', null), null)
  assert.equal(
    paddleRevocationTarget('adjustment.created', { ...base, transactionId: null }),
    null,
  )
})

test('a cancellation shortens access to the current period end and never extends it', async () => {
  assert.equal(
    shortenedPremiumEnd('2030-02-01T00:00:00.000Z', '2030-01-15T00:00:00.000Z'),
    '2030-01-15T00:00:00.000Z',
  )
  // A period end later than the paid end is not an extension.
  assert.equal(
    shortenedPremiumEnd('2030-01-15T00:00:00.000Z', '2030-02-01T00:00:00.000Z'),
    null,
  )
  // Nothing to shorten: manual lifetime grant, or no usable period end.
  assert.equal(shortenedPremiumEnd(null, '2030-01-15T00:00:00.000Z'), null)
  assert.equal(shortenedPremiumEnd('2030-02-01T00:00:00.000Z', null), null)
  assert.equal(shortenedPremiumEnd('not-a-date', '2030-01-15T00:00:00.000Z'), null)

  const tables: Record<string, Row[]> = {
    guilds: [{ guild_id: '100', premium_status: 'premium', premium_ends_at: '2030-02-01T00:00:00.000Z' }],
  }
  const client = fakeClient(tables)
  const shortened = await shortenGuildPremiumEnd(
    client,
    '100',
    '2030-02-01T00:00:00.000Z',
    '2030-01-15T00:00:00.000Z',
  )
  assert.equal(shortened, '2030-01-15T00:00:00.000Z')
  assert.equal(tables.guilds[0].premium_ends_at, '2030-01-15T00:00:00.000Z')
  // Already shortened: a repeated cancellation event writes nothing.
  assert.equal(
    await shortenGuildPremiumEnd(
      client,
      '100',
      '2030-01-15T00:00:00.000Z',
      '2030-01-15T00:00:00.000Z',
    ),
    null,
  )
})

test('only a successful Cashfree refund event is processed', () => {
  const refund = (status: string) => ({
    type: 'REFUND_STATUS_WEBHOOK',
    data: { refund: { order_id: 'g100_s_abc', refund_status: status } },
  })
  assert.equal(cashfreeRefundOrderId(refund('SUCCESS')), 'g100_s_abc')
  assert.equal(cashfreeRefundOrderId(refund('PENDING')), null)
  assert.equal(cashfreeRefundOrderId(refund('FAILED')), null)
  assert.equal(cashfreeRefundOrderId({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: {} }), null)
  assert.equal(cashfreeRefundOrderId({ type: 'REFUND_STATUS_WEBHOOK', data: {} }), null)
  assert.equal(cashfreeRefundOrderId(null), null)
})

test('a Cashfree refund revokes the matching pass or server plan from processed_orders', async () => {
  const tables: Record<string, Row[]> = {
    processed_orders: [
      { provider: 'cashfree', order_id: 'g100_s_abc', guild_id: '100' },
      { provider: 'cashfree', order_id: 'p7_pm_xyz', discord_id: '7' },
      { provider: 'paddle', order_id: 'txn_other', guild_id: '200' },
    ],
    player_passes: [
      { id: 1, status: 'active', source: 'cashfree', external_ref: 'p7_pm_xyz' },
      { id: 2, status: 'active', source: 'paddle', external_ref: 'txn_other' },
    ],
    guilds: [
      { guild_id: '100', premium_status: 'premium', plan: 'starter_monthly' },
      { guild_id: '200', premium_status: 'premium', plan: 'pro_monthly' },
    ],
  }
  const client = fakeClient(tables)

  const server = await revokeCashfreeOrder(client, 'g100_s_abc')
  assert.deepEqual(server, { matchedOrders: 1, revokedPasses: 0, expiredGuilds: 1 })
  assert.equal(tables.guilds[0].premium_status, 'expired')
  assert.equal(tables.guilds[0].plan, null)

  const player = await revokeCashfreeOrder(client, 'p7_pm_xyz')
  assert.deepEqual(player, { matchedOrders: 1, revokedPasses: 1, expiredGuilds: 0 })
  assert.equal(tables.player_passes[0].status, 'revoked')
  assert.equal(tables.player_passes[1].status, 'active', 'the Paddle pass is untouched')
  assert.equal(tables.guilds[1].premium_status, 'premium', 'unrelated guild untouched')

  const unknown = await revokeCashfreeOrder(client, 'g999_e_zzz')
  assert.deepEqual(unknown, { matchedOrders: 0, revokedPasses: 0, expiredGuilds: 0 })
})
