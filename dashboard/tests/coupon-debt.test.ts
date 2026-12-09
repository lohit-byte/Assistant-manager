import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { DAY_MS } from '../lib/stacking.ts'
import { PLAYER_PLANS } from '../lib/player-pricing.ts'
import {
  COUPON_GIFT_VALUE_USD,
  GIFT_DAILY_RATE_USD,
  couponDebtUsd,
  couponShortfallUsd,
  recordCouponDebt,
  remainingGiftValueUsd,
  settleCouponDebt,
} from '../lib/coupon-debt.ts'

/**
 * The "Lock the Door" debt rule: a refunded yearly invoice books the value of
 * gifted Player Pass time a player already consumed. These helpers talk to
 * Supabase through RPCs / one table query, so the client is an in-memory stub
 * here; the SQL itself is covered by the migration.
 */

type Row = Record<string, unknown>
interface RpcReply {
  data: unknown
  error: { message: string; code?: string } | null
}
type RpcHandler = (args: Row) => RpcReply | Promise<RpcReply>

class FakeQuery {
  private filters: Array<[string, unknown]> = []
  private inFilters: Array<[string, unknown[]]> = []
  private db: FakeClient
  private table: string

  constructor(db: FakeClient, table: string) {
    this.db = db
    this.table = table
  }

  select(_columns = '*'): FakeQuery {
    return this
  }

  eq(column: string, value: unknown): FakeQuery {
    this.filters.push([column, value])
    return this
  }

  in(column: string, values: unknown[]): FakeQuery {
    this.inFilters.push([column, values])
    return this
  }

  maybeSingle(): Promise<{ data: Row | null; error: null }> {
    return Promise.resolve({ data: this.matched()[0] ?? null, error: null })
  }

  then<T>(
    onfulfilled?: (value: { data: Row[]; error: null }) => T,
    onrejected?: (reason: unknown) => T,
  ): Promise<T> {
    return Promise.resolve({ data: this.matched(), error: null }).then(onfulfilled, onrejected)
  }

  private matched(): Row[] {
    return (this.db.tables[this.table] ?? []).filter(
      (row) =>
        this.filters.every(([column, value]) => row[column] === value) &&
        this.inFilters.every(([column, values]) => values.includes(row[column])),
    )
  }
}

class FakeClient {
  tables: Record<string, Row[]>
  calls: Array<{ name: string; args: Row }> = []
  handlers: Record<string, RpcHandler> = {}

  constructor(tables: Record<string, Row[]> = {}) {
    this.tables = tables
  }

  from(table: string): FakeQuery {
    this.tables[table] ??= []
    return new FakeQuery(this, table)
  }

  rpc(name: string, args: Row): Promise<RpcReply> {
    this.calls.push({ name, args })
    const handler = this.handlers[name]
    if (!handler) return Promise.reject(new Error('unexpected rpc ' + name))
    return Promise.resolve(handler(args))
  }
}

const client = (db: FakeClient): SupabaseClient => db as unknown as SupabaseClient

const NOW = new Date('2030-01-01T00:00:00.000Z')
const NOW_MS = NOW.getTime()
const DISCORD_ID = '123456789012345678'

function passRow(overrides: Row = {}): Row {
  return {
    id: 1,
    discord_id: DISCORD_ID,
    kind: 'player_monthly',
    status: 'active',
    source: 'manual',
    external_ref: 'passcoupon:coupon-1:' + DISCORD_ID,
    starts_at: new Date(NOW_MS).toISOString(),
    expires_at: new Date(NOW_MS + 10 * DAY_MS).toISOString(),
    ...overrides,
  }
}

/* -------------------------------------------------------------- gift value -- */

test('one coupon gift is one monthly Player Pass in USD', () => {
  assert.equal(COUPON_GIFT_VALUE_USD, PLAYER_PLANS.player_monthly.prices.USD)
  assert.equal(COUPON_GIFT_VALUE_USD, 1.99)
  assert.equal(GIFT_DAILY_RATE_USD, COUPON_GIFT_VALUE_USD / 30)
})

test('couponShortfallUsd books the value the revocation did not recover', () => {
  // Nothing recovered: the whole gift month is owed.
  assert.equal(couponShortfallUsd(0), COUPON_GIFT_VALUE_USD)
  // The revocation recovered the full gifted month: nothing owed.
  assert.equal(couponShortfallUsd(COUPON_GIFT_VALUE_USD), 0)
  assert.equal(couponShortfallUsd(COUPON_GIFT_VALUE_USD + 5), 0)
  // A partial recovery owes only the difference, in cents.
  assert.equal(couponShortfallUsd(1), 0.99)
  assert.equal(couponShortfallUsd(1.326), 0.66)
  assert.equal(couponShortfallUsd(1.324), 0.67)
  // Negative / non-finite inputs cannot produce a negative or infinite debt.
  assert.equal(couponShortfallUsd(-5), COUPON_GIFT_VALUE_USD)
  assert.equal(couponShortfallUsd(Number.NaN), COUPON_GIFT_VALUE_USD)
  assert.equal(couponShortfallUsd(Number.POSITIVE_INFINITY), COUPON_GIFT_VALUE_USD)
})

/* ------------------------------------------------------------------- debt -- */

test('couponDebtUsd reads and rounds an open debt', async () => {
  const db = new FakeClient()
  db.handlers['mla_coupon_debt_balance'] = () => ({ data: '3.456', error: null })
  assert.equal(await couponDebtUsd(client(db), DISCORD_ID), 3.46)
  assert.deepEqual(db.calls[0], {
    name: 'mla_coupon_debt_balance',
    args: { p_discord_id: DISCORD_ID },
  })

  db.handlers['mla_coupon_debt_balance'] = () => ({ data: 2.5, error: null })
  assert.equal(await couponDebtUsd(client(db), DISCORD_ID), 2.5)
})

test('couponDebtUsd treats zero, negative and invalid balances as no debt', async () => {
  const db = new FakeClient()
  for (const data of [0, -1, '0', 'nonsense', null, undefined]) {
    db.handlers['mla_coupon_debt_balance'] = () => ({ data, error: null })
    assert.equal(await couponDebtUsd(client(db), DISCORD_ID), 0, String(data))
  }
})

test('couponDebtUsd needs a numeric Discord id and never calls the RPC without one', async () => {
  const db = new FakeClient()
  for (const id of [null, undefined, '', 'abc', '123abc', ' 123']) {
    assert.equal(await couponDebtUsd(client(db), id), 0, String(id))
  }
  assert.equal(db.calls.length, 0)
})

test('couponDebtUsd returns 0 on a pre-migration database', async () => {
  const db = new FakeClient()
  for (const error of [
    { code: 'PGRST202', message: 'Could not find the function public.mla_coupon_debt_balance' },
    { code: '42P01', message: 'relation "coupon_debt" does not exist' },
    { message: 'function does not exist' },
  ]) {
    db.handlers['mla_coupon_debt_balance'] = () => ({ data: null, error })
    assert.equal(await couponDebtUsd(client(db), DISCORD_ID), 0, error.message)
  }
})

test('couponDebtUsd throws on any other database error', async () => {
  const db = new FakeClient()
  db.handlers['mla_coupon_debt_balance'] = () => ({
    data: null,
    error: { code: '57014', message: 'statement timeout' },
  })
  await assert.rejects(
    couponDebtUsd(client(db), DISCORD_ID),
    /Could not read the coupon debt: statement timeout/,
  )
})

/* ---------------------------------------------------------------- booking -- */

function debtInput(overrides: Row = {}) {
  return {
    discordId: DISCORD_ID,
    couponId: 'coupon-1',
    externalRef: 'passcoupon:coupon-1:' + DISCORD_ID,
    orderId: 'txn_1',
    planId: 'team_yearly',
    amountUsd: 1.234,
    detail: { provider: 'paddle' },
    ...overrides,
  }
}

test('recordCouponDebt books the rounded amount with its identifying fields', async () => {
  const db = new FakeClient()
  db.handlers['mla_record_coupon_debt'] = () => ({ data: { ok: true }, error: null })

  assert.equal(await recordCouponDebt(client(db), debtInput()), true)
  assert.deepEqual(db.calls[0], {
    name: 'mla_record_coupon_debt',
    args: {
      p_discord_id: DISCORD_ID,
      p_amount_usd: 1.23,
      p_coupon_id: 'coupon-1',
      p_external_ref: 'passcoupon:coupon-1:' + DISCORD_ID,
      p_order_id: 'txn_1',
      p_plan_id: 'team_yearly',
      p_detail: { provider: 'paddle' },
    },
  })

  // No detail object is sent as NULL, never as an empty object.
  assert.equal(await recordCouponDebt(client(db), debtInput({ amountUsd: 2.999, detail: undefined })), true)
  assert.equal(db.calls[1].args.p_amount_usd, 3)
  assert.equal(db.calls[1].args.p_detail, null)
})

test('recordCouponDebt refuses a zero, negative or non-numeric amount', async () => {
  const db = new FakeClient()
  db.handlers['mla_record_coupon_debt'] = () => ({ data: { ok: true }, error: null })
  for (const amountUsd of [0, -1, Number.NaN]) {
    assert.equal(await recordCouponDebt(client(db), debtInput({ amountUsd })), false, String(amountUsd))
  }
  assert.equal(db.calls.length, 0)
})

test('recordCouponDebt tolerates a missing function', async () => {
  const db = new FakeClient()
  for (const error of [
    { code: 'PGRST202', message: 'Could not find the function public.mla_record_coupon_debt' },
    { message: 'function does not exist' },
  ]) {
    db.handlers['mla_record_coupon_debt'] = () => ({ data: null, error })
    assert.equal(await recordCouponDebt(client(db), debtInput()), false, error.message)
  }
})

test('recordCouponDebt throws on any other database error', async () => {
  const db = new FakeClient()
  db.handlers['mla_record_coupon_debt'] = () => ({
    data: null,
    error: { code: '23503', message: 'foreign key violation' },
  })
  await assert.rejects(
    recordCouponDebt(client(db), debtInput()),
    /Could not record the coupon debt: foreign key violation/,
  )
})

/* ----------------------------------------------------------------- settle -- */

test('settleCouponDebt maps the operator RPC result', async () => {
  const db = new FakeClient()
  db.handlers['mla_settle_coupon_debt'] = () => ({
    data: { ok: true, settled: 2, amount_usd: 3.456 },
    error: null,
  })
  assert.deepEqual(await settleCouponDebt(client(db), DISCORD_ID, 'refund recovered'), {
    ok: true,
    settled: 2,
    amountUsd: 3.46,
  })
  assert.deepEqual(db.calls[0], {
    name: 'mla_settle_coupon_debt',
    args: { p_discord_id: DISCORD_ID, p_note: 'refund recovered' },
  })

  db.handlers['mla_settle_coupon_debt'] = () => ({
    data: { ok: false, error: 'forbidden' },
    error: null,
  })
  assert.deepEqual(await settleCouponDebt(client(db), DISCORD_ID, null), {
    ok: false,
    settled: 0,
    amountUsd: 0,
    error: 'forbidden',
  })
})

test('settleCouponDebt reports unavailable before the migration', async () => {
  const db = new FakeClient()
  db.handlers['mla_settle_coupon_debt'] = () => ({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function public.mla_settle_coupon_debt' },
  })
  assert.deepEqual(await settleCouponDebt(client(db), DISCORD_ID, null), {
    ok: false,
    settled: 0,
    amountUsd: 0,
    error: 'unavailable',
  })
})

test('settleCouponDebt throws on any other database error', async () => {
  const db = new FakeClient()
  db.handlers['mla_settle_coupon_debt'] = () => ({
    data: null,
    error: { code: '57014', message: 'statement timeout' },
  })
  await assert.rejects(
    settleCouponDebt(client(db), DISCORD_ID, null),
    /Could not settle the coupon debt: statement timeout/,
  )
})

/* ------------------------------------------------------- remaining value -- */

test('remainingGiftValueUsd sums active pass days at the gift daily rate', async () => {
  const db = new FakeClient({
    player_passes: [
      passRow({ id: 1, expires_at: new Date(NOW_MS + 10 * DAY_MS).toISOString() }),
      passRow({
        id: 2,
        kind: 'player_yearly',
        expires_at: new Date(NOW_MS + 20 * DAY_MS).toISOString(),
      }),
    ],
  })
  const value = await remainingGiftValueUsd(client(db), DISCORD_ID, NOW)
  assert.ok(Math.abs(value - 30 * GIFT_DAILY_RATE_USD) < 1e-9, String(value))
})

test('remainingGiftValueUsd ignores trial time, expired passes and other plans', async () => {
  const db = new FakeClient({
    player_passes: [
      passRow({ id: 1 }),
      // Trial time has no paid value.
      passRow({
        id: 2,
        external_ref: 'trial:' + DISCORD_ID,
        expires_at: new Date(NOW_MS + 100 * DAY_MS).toISOString(),
      }),
      // Status already expired: the query filter drops it.
      passRow({
        id: 3,
        status: 'expired',
        expires_at: new Date(NOW_MS + 100 * DAY_MS).toISOString(),
      }),
      // Active but with no time left: worth nothing today.
      passRow({ id: 4, expires_at: new Date(NOW_MS - DAY_MS).toISOString() }),
      // Not a Player Pass kind.
      passRow({ id: 5, kind: 'team_monthly' }),
      // Another player's pass.
      passRow({ id: 6, discord_id: '999999999999999999' }),
    ],
  })
  const value = await remainingGiftValueUsd(client(db), DISCORD_ID, NOW)
  assert.ok(Math.abs(value - 10 * GIFT_DAILY_RATE_USD) < 1e-9, String(value))
})

test('remainingGiftValueUsd returns 0 when every active pass has expired', async () => {
  const db = new FakeClient({
    player_passes: [
      passRow({ id: 1, expires_at: new Date(NOW_MS - 30 * DAY_MS).toISOString() }),
    ],
  })
  assert.equal(await remainingGiftValueUsd(client(db), DISCORD_ID, NOW), 0)
})

test('remainingGiftValueUsd treats a pass without an end as unbounded', async () => {
  const db = new FakeClient({
    player_passes: [passRow({ expires_at: null })],
  })
  assert.equal(
    await remainingGiftValueUsd(client(db), DISCORD_ID, NOW),
    Number.POSITIVE_INFINITY,
  )
})
