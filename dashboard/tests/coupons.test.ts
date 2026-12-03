import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COUPON_USES,
  couponExternalRef,
  disablePassCouponForOrder,
  ensureYearlyPassCoupon,
  formatCouponCode,
  generateCouponCode,
  isYearlyPlanId,
  isValidCouponCode,
  normalizeCouponCode,
  redeemPassCoupon,
} from '../lib/coupons.ts'

/* ------------------------------------------------------------------ fakes -- */

type Row = Record<string, unknown>

interface RpcError {
  message: string
  code?: string
}

class FakeQuery {
  private filters: Array<[string, unknown]> = []
  private db: FakeDb
  private table: string
  private action: 'select' | 'update'
  private payload: Row

  constructor(db: FakeDb, table: string, action: 'select' | 'update', payload: Row = {}) {
    this.db = db
    this.table = table
    this.action = action
    this.payload = payload
  }

  eq(column: string, value: unknown): FakeQuery {
    this.filters.push([column, value])
    return this
  }

  select(): FakeQuery {
    return this
  }

  order(): FakeQuery {
    return this
  }

  private rows(): Row[] {
    const all = this.db.tables[this.table] ?? []
    return all.filter((row) => this.filters.every(([column, value]) => row[column] === value))
  }

  maybeSingle(): Promise<{ data: Row | null; error: null }> {
    return Promise.resolve({ data: this.rows()[0] ?? null, error: null })
  }

  update(payload: Row): FakeQuery {
    const next = new FakeQuery(this.db, this.table, 'update', payload)
    next.filters = this.filters
    return next
  }

  then(
    resolve: (value: { data: Row[]; error: null }) => unknown,
    reject?: (reason: unknown) => unknown,
  ): Promise<unknown> {
    if (this.action === 'update') {
      for (const row of this.rows()) Object.assign(row, this.payload)
      return Promise.resolve({ data: [], error: null }).then(resolve, reject)
    }
    return Promise.resolve({ data: this.rows(), error: null }).then(resolve, reject)
  }
}

class FakeDb {
  tables: Record<string, Row[]> = {
    player_pass_coupons: [],
    player_pass_coupon_uses: [],
    player_pass_coupon_attempts: [],
    player_passes: [],
  }
  calls: Array<{ name: string; args: Row }> = []
  handlers: Record<string, (args: Row) => { data: unknown; error: RpcError | null }> = {}

  from(table: string): FakeQuery {
    return new FakeQuery(this, table, 'select')
  }

  rpc(name: string, args: Row): Promise<{ data: unknown; error: RpcError | null }> {
    this.calls.push({ name, args })
    const handler = this.handlers[name]
    if (!handler) throw new Error('unexpected rpc ' + name)
    return Promise.resolve(handler(args))
  }
}

function couponRow(overrides: Row = {}): Row {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    code: 'ABCD1234EF5678ABCD12',
    guild_id: '123456789012345678',
    provider: 'paddle',
    order_id: 'txn_1',
    plan_id: 'team_yearly',
    uses: 0,
    max_uses: COUPON_USES,
    status: 'active',
    ...overrides,
  }
}

/* ------------------------------------------------------------------- codes -- */

test('coupon codes are 20 random hex characters and paste-tolerant', () => {
  const code = generateCouponCode()
  assert.equal(code.length, 20)
  assert.match(code, /^[A-F0-9]{20}$/)
  assert.ok(isValidCouponCode(code))
  assert.notEqual(generateCouponCode(), code)
  assert.equal(normalizeCouponCode(formatCouponCode(code)), code)
  assert.equal(normalizeCouponCode('abcd-1234 efgh'), 'ABCD1234EFGH')
  assert.equal(isValidCouponCode('too-short'), false)
})

test('only yearly plans earn a coupon', () => {
  for (const plan of ['team_yearly', 'alliance_yearly', 'elite_yearly', 'elite']) {
    assert.equal(isYearlyPlanId(plan), true, plan)
  }
  for (const plan of ['team_monthly', 'alliance_monthly', null, undefined]) {
    assert.equal(isYearlyPlanId(plan), false, String(plan))
  }
})

/* --------------------------------------------------------------- creation -- */

test('a yearly invoice mints one coupon and a replay returns the same one', async () => {
  const db = new FakeDb()
  let created = 0
  db.handlers['mla_create_pass_coupon'] = () => {
    created += 1
    return {
      data: { created: created === 1, code: 'ABCD1234EF5678ABCD12', uses: 0, max_uses: COUPON_USES },
      error: null,
    }
  }

  const first = await ensureYearlyPassCoupon(db as never, {
    provider: 'paddle',
    orderId: 'txn_1',
    guildId: '123456789012345678',
    planId: 'team_yearly',
  })
  const replay = await ensureYearlyPassCoupon(db as never, {
    provider: 'paddle',
    orderId: 'txn_1',
    guildId: '123456789012345678',
    planId: 'team_yearly',
  })

  assert.equal(first?.created, true)
  assert.equal(replay?.created, false)
  assert.equal(first?.code, replay?.code)
  assert.equal(first?.usesLeft, 10)
  assert.equal(db.calls.length, 2)
  assert.equal(db.calls[0].args.p_provider, 'paddle')
  assert.equal(db.calls[0].args.p_plan_id, 'team_yearly')
})

test('a monthly invoice mints nothing', async () => {
  const db = new FakeDb()
  const result = await ensureYearlyPassCoupon(db as never, {
    provider: 'paddle',
    orderId: 'txn_monthly',
    guildId: '123456789012345678',
    planId: 'team_monthly',
  })
  assert.equal(result, null)
  assert.equal(db.calls.length, 0)
})

test('coupon creation is skipped when the migration is not applied yet', async () => {
  const db = new FakeDb()
  db.handlers['mla_create_pass_coupon'] = () => ({
    data: null,
    error: { message: 'Could not find the function public.mla_create_pass_coupon', code: 'PGRST202' },
  })
  const result = await ensureYearlyPassCoupon(db as never, {
    provider: 'cashfree',
    orderId: 'g123_abc',
    guildId: '123456789012345678',
    planId: 'team_yearly',
  })
  assert.equal(result, null)
})

/* ------------------------------------------------------------- redemption -- */

function redemptionDb(options: { failGrant?: boolean } = {}) {
  const db = new FakeDb()
  const row = couponRow()
  db.tables.player_pass_coupons = [row]
  db.tables.player_passes = []
  const used = new Set<string>()

  db.handlers['mla_redeem_pass_coupon'] = (args) => {
    if (options.failGrant) {
      return { data: null, error: { message: 'mla_apply_stacked_pass failed', code: 'XX000' } }
    }
    const discordId = String(args.p_discord_id)
    if (used.has(discordId)) return { data: { error: 'already_used' }, error: null }
    if (Number(row.uses) >= Number(row.max_uses)) return { data: { error: 'exhausted' }, error: null }
    used.add(discordId)
    row.uses = Number(row.uses) + 1
    if (Number(row.uses) >= Number(row.max_uses)) row.status = 'exhausted'
    return {
      data: {
        ok: true,
        uses_left: Number(row.max_uses) - Number(row.uses),
        expires_at: '2027-01-03T00:00:00.000Z',
      },
      error: null,
    }
  }
  return { db, row, used }
}

test('redeeming grants exactly one pass and refuses the same user twice', async () => {
  const { db, row } = redemptionDb()
  const first = await redeemPassCoupon(db as never, {
    code: 'abcd-1234-ef56-78ab-cd12',
    discordId: '222222222222222222',
  })
  assert.deepEqual(first, { ok: true, expiresAt: '2027-01-03T00:00:00.000Z', usesLeft: 9 })
  assert.equal(row.uses, 1)

  const second = await redeemPassCoupon(db as never, {
    code: 'ABCD1234EF5678ABCD12',
    discordId: '222222222222222222',
  })
  assert.deepEqual(second, { ok: false, error: 'already_used' })
  assert.equal(row.uses, 1)
})

test('the last use cannot be handed out twice', async () => {
  const { db, row } = redemptionDb()
  row.uses = COUPON_USES - 1

  const first = await redeemPassCoupon(db as never, {
    code: String(row.code),
    discordId: '222222222222222222',
  })
  assert.equal(first.ok, true)
  assert.equal((first as { usesLeft: number }).usesLeft, 0)
  assert.equal(row.status, 'exhausted')

  const second = await redeemPassCoupon(db as never, {
    code: String(row.code),
    discordId: '333333333333333333',
  })
  assert.deepEqual(second, { ok: false, error: 'exhausted' })
  assert.equal(row.uses, COUPON_USES)
})

test('a stale stacked-pass preview is retried, not recorded', async () => {
  const db = new FakeDb()
  db.tables.player_pass_coupons = [couponRow()]
  let calls = 0
  db.handlers['mla_redeem_pass_coupon'] = () => {
    calls += 1
    if (calls === 1) return { data: { stale: true, activeIds: [5] }, error: null }
    return { data: { ok: true, uses_left: 9, expires_at: '2027-01-03T00:00:00.000Z' }, error: null }
  }

  const result = await redeemPassCoupon(db as never, {
    code: 'ABCD1234EF5678ABCD12',
    discordId: '222222222222222222',
  })
  assert.equal(result.ok, true)
  assert.equal(calls, 2)
})

test('a failed pass grant throws and records nothing', async () => {
  const { db, row } = redemptionDb({ failGrant: true })
  await assert.rejects(
    redeemPassCoupon(db as never, { code: String(row.code), discordId: '222222222222222222' }),
    /Could not redeem the coupon/,
  )
  assert.equal(row.uses, 0)
})

test('unknown and disabled coupons are refused before any pass work', async () => {
  const db = new FakeDb()
  const missing = await redeemPassCoupon(db as never, {
    code: 'ABCD1234EF5678ABCD12',
    discordId: '222222222222222222',
  })
  assert.deepEqual(missing, { ok: false, error: 'not_found' })

  db.tables.player_pass_coupons = [couponRow({ status: 'disabled' })]
  const disabled = await redeemPassCoupon(db as never, {
    code: 'ABCD1234EF5678ABCD12',
    discordId: '222222222222222222',
  })
  assert.deepEqual(disabled, { ok: false, error: 'disabled' })
})

test('a lifetime pass is not consumed by a redemption attempt', async () => {
  const db = new FakeDb()
  db.tables.player_pass_coupons = [couponRow()]
  db.tables.player_passes = [
    {
      id: 1,
      discord_id: '222222222222222222',
      kind: 'player_yearly',
      status: 'active',
      expires_at: null,
      external_ref: null,
    },
  ]
  const result = await redeemPassCoupon(db as never, {
    code: 'ABCD1234EF5678ABCD12',
    discordId: '222222222222222222',
  })
  assert.deepEqual(result, { ok: false, error: 'lifetime' })
  assert.equal(db.calls.filter((call) => call.name === 'mla_redeem_pass_coupon').length, 0)
})

/* ----------------------------------------------------------------- refund -- */

test('a refund disables the coupon and removes only the coupon pass time', async () => {
  const db = new FakeDb()
  const coupon = couponRow()
  db.tables.player_pass_coupons = [coupon]
  const ref = couponExternalRef(String(coupon.id), '222222222222222222')
  db.tables.player_passes = [
    {
      id: 9,
      discord_id: '222222222222222222',
      kind: 'player_monthly',
      status: 'expired',
      source: 'manual',
      external_ref: ref,
      starts_at: '2026-12-01T00:00:00.000Z',
      expires_at: '2027-01-01T00:00:00.000Z',
      ledger: [],
      paid_currency: 'USD',
    },
    {
      id: 10,
      discord_id: '222222222222222222',
      kind: 'player_monthly',
      status: 'active',
      source: 'manual',
      external_ref: 'other-order',
      starts_at: '2026-12-01T00:00:00.000Z',
      expires_at: '2027-02-01T00:00:00.000Z',
      ledger: [
        { provider: 'paddle', ref: 'txn_paid', kind: 'player_monthly', value: 5, currency: 'USD' },
        { provider: 'manual', ref, kind: 'player_monthly', value: 5, currency: 'USD' },
      ],
      paid_currency: 'USD',
    },
  ]
  db.handlers['mla_disable_pass_coupon'] = () => {
    // The real function disables the row and hands back the refs to revoke.
    coupon.status = 'disabled'
    return {
      data: { found: true, uses: [{ external_ref: ref, discord_id: '222222222222222222' }] },
      error: null,
    }
  }

  const disabled = await disablePassCouponForOrder(db as never, 'paddle', 'txn_1')
  assert.equal(disabled, true)
  assert.equal(coupon.status, 'disabled')

  const active = db.tables.player_passes.find((row) => row.id === 10) as Row
  const ledger = active.ledger as Row[]
  assert.equal(ledger.length, 1)
  assert.equal(ledger[0].ref, 'txn_paid')
  // The refunded coupon day was half of the 60-day stack, so the paid term is
  // cut to its own 30 days instead of losing the whole pass.
  assert.equal(typeof active.expires_at, 'string')
  assert.equal(new Date(String(active.expires_at)).getTime() > new Date('2026-12-20').getTime(), true)

  const replay = await disablePassCouponForOrder(db as never, 'paddle', 'txn_1')
  assert.equal(replay, true)
})

test('refund on an order with no coupon is a no-op', async () => {
  const db = new FakeDb()
  db.handlers['mla_disable_pass_coupon'] = () => ({ data: { found: false }, error: null })
  assert.equal(await disablePassCouponForOrder(db as never, 'paddle', 'txn_unknown'), false)
})

test('refund disable is skipped when the migration is not applied yet', async () => {
  const db = new FakeDb()
  db.handlers['mla_disable_pass_coupon'] = () => ({
    data: null,
    error: { message: 'Could not find the function public.mla_disable_pass_coupon', code: 'PGRST202' },
  })
  assert.equal(await disablePassCouponForOrder(db as never, 'cashfree', 'g1_abc'), false)
})
