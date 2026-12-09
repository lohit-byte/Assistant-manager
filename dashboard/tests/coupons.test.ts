import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { DAY_MS } from '../lib/stacking.ts'
import {
  COUPON_EXPIRY_DAYS,
  COUPON_GIFTED_MONTHS_PER_YEAR,
  COUPON_USES_ALLIANCE,
  COUPON_USES_TEAM,
  couponExternalRef,
  couponMaxUses,
  disablePassCouponForOrder,
  ensureYearlyPassCoupon,
  formatCouponCode,
  generateCouponCode,
  hashCouponCode,
  isGiftPassRef,
  isYearlyPlanId,
  isValidCouponCode,
  issueGuildPassCoupon,
  listGuildPassCoupons,
  normalizeCouponCode,
  redeemPassCoupon,
} from '../lib/coupons.ts'

/**
 * Coupon v2: a paid yearly server invoice mints one gift coupon (Team 5 uses,
 * Alliance 10, legacy yearly 5). One use grants one gifted Player Pass month;
 * only a SHA-256 hash is ever stored. Redemption rules (expiry, per-player
 * reuse, yearly cap, active paid pass, last-use serialisation) live inside the
 * mla_redeem_pass_coupon transaction, which local node --test cannot run, so the
 * RPC is faked here with row-lock semantics.
 */

type Row = Record<string, unknown>
interface RpcReply {
  data: unknown
  error: { message: string; code?: string } | null
}
type RpcHandler = (args: Row) => RpcReply | Promise<RpcReply>

const NOW = new Date('2030-01-01T00:00:00.000Z')
const NOW_MS = NOW.getTime()
const CODE = 'ABCD1234EF5678ABCD12'
const CODE_HASH = hashCouponCode(CODE)
const COUPON_ID = '11111111-1111-4111-8111-111111111111'
const GUILD_ID = '123456789012345678'
const PLAYER = '222222222222222222'

const at = (offsetDays: number): string => new Date(NOW_MS + offsetDays * DAY_MS).toISOString()
const realNow = (): number => Date.now()

/* ------------------------------------------------------------------ fakes -- */

class FakeQuery {
  private filters: Array<[string, unknown]> = []
  private inFilters: Array<[string, unknown[]]> = []
  private op: 'select' | 'update' = 'select'
  private payload: Row = {}
  private db: FakeClient
  private table: string

  constructor(db: FakeClient, table: string) {
    this.db = db
    this.table = table
  }

  select(_columns = '*'): FakeQuery {
    return this
  }

  order(): FakeQuery {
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

  update(payload: Row): FakeQuery {
    this.op = 'update'
    this.payload = payload
    return this
  }

  maybeSingle(): Promise<{ data: Row | null; error: null }> {
    return Promise.resolve({ data: this.matched()[0] ?? null, error: null })
  }

  private matched(): Row[] {
    return (this.db.tables[this.table] ?? []).filter(
      (row) =>
        this.filters.every(([column, value]) => row[column] === value) &&
        this.inFilters.every(([column, values]) => values.includes(row[column])),
    )
  }

  then<T>(
    onfulfilled?: (value: { data: Row[]; error: null }) => T,
    onrejected?: (reason: unknown) => T,
  ): Promise<T> {
    const matched = this.matched()
    if (this.op === 'update') {
      for (const row of matched) Object.assign(row, this.payload)
    }
    return Promise.resolve({ data: matched, error: null }).then(onfulfilled, onrejected)
  }
}

class FakeClient {
  tables: Record<string, Row[]>
  calls: Array<{ name: string; args: Row }> = []
  handlers: Record<string, RpcHandler> = {}
  /** Serialises RPC calls the way the SQL row lock serialises redemptions. */
  private queue: Promise<unknown> = Promise.resolve()
  /** What the fake SQL now() returns; tests seed rows against it. */
  clockMs: number = Date.now()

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
    const run = () => Promise.resolve(handler(args))
    const reply = this.queue.then(run)
    this.queue = reply.catch(() => undefined)
    return reply
  }
}

const client = (db: FakeClient): SupabaseClient => db as unknown as SupabaseClient

function couponRow(overrides: Row = {}): Row {
  return {
    id: COUPON_ID,
    guild_id: GUILD_ID,
    provider: 'paddle',
    order_id: 'txn_1',
    plan_id: 'team_yearly',
    code_hash: null,
    code_version: 0,
    uses: 0,
    max_uses: COUPON_USES_TEAM,
    status: 'unissued',
    created_at: at(-1),
    issued_at: null,
    expires_at: null,
    ...overrides,
  }
}

function issuedRow(overrides: Row = {}): Row {
  return couponRow({
    code_hash: CODE_HASH,
    code_version: 1,
    status: 'active',
    issued_at: at(-1),
    expires_at: at(COUPON_EXPIRY_DAYS),
    ...overrides,
  })
}

/** mla_create_pass_coupon: idempotent on (provider, order_id). */
function installCreateRpc(db: FakeClient): void {
  db.handlers['mla_create_pass_coupon'] = (args) => {
    const rows = db.tables.player_pass_coupons ??= []
    let coupon = rows.find(
      (row) => row.provider === args.p_provider && row.order_id === args.p_order_id,
    )
    const created = !coupon
    if (!coupon) {
      coupon = couponRow({
        id: String(args.p_order_id) === 'txn_alliance'
          ? '33333333-3333-4333-8333-333333333333'
          : COUPON_ID,
        provider: args.p_provider,
        order_id: args.p_order_id,
        plan_id: args.p_plan_id,
        max_uses: couponMaxUses(args.p_plan_id as string | null),
      })
      rows.push(coupon)
    }
    return {
      data: {
        created,
        id: coupon.id,
        status: coupon.status,
        uses: coupon.uses,
        max_uses: coupon.max_uses,
        expires_at: coupon.expires_at,
      },
      error: null,
    }
  }
}

/** mla_issue_pass_coupon: issue or regenerate; expiry keeps its first anchor. */
function installIssueRpc(db: FakeClient): void {
  db.handlers['mla_issue_pass_coupon'] = (args) => {
    const coupon = (db.tables.player_pass_coupons ?? []).find((row) => row.id === args.p_coupon_id)
    if (!coupon) return { data: { error: 'not_found' }, error: null }
    if (!/^[0-9a-f]{64}$/.test(String(args.p_code_hash))) {
      return { data: { error: 'invalid_hash' }, error: null }
    }
    if (coupon.status === 'disabled') return { data: { error: 'disabled' }, error: null }
    if (coupon.status === 'exhausted') return { data: { error: 'exhausted' }, error: null }
    if (
      coupon.status === 'expired' ||
      (coupon.expires_at !== null && Date.parse(String(coupon.expires_at)) <= realNow())
    ) {
      coupon.status = 'expired'
      return { data: { error: 'expired' }, error: null }
    }
    const hadHash = typeof coupon.code_hash === 'string' && coupon.code_hash.length > 0
    const codeVersion = Number(coupon.code_version ?? 0) + 1
    const expiresAt =
      typeof coupon.expires_at === 'string'
        ? coupon.expires_at
        : new Date(realNow() + COUPON_EXPIRY_DAYS * DAY_MS).toISOString()
    coupon.code_hash = args.p_code_hash
    coupon.code_version = codeVersion
    coupon.issued_at = coupon.issued_at ?? new Date(realNow()).toISOString()
    coupon.expires_at = expiresAt
    coupon.status = 'active'
    return {
      data: {
        ok: true,
        id: coupon.id,
        event: hadHash ? 'regenerate' : 'issue',
        code_version: codeVersion,
        status: 'active',
        uses: coupon.uses,
        max_uses: coupon.max_uses,
        uses_left: Math.max(0, Number(coupon.max_uses) - Number(coupon.uses)),
        expires_at: expiresAt,
      },
      error: null,
    }
  }
}

/**
 * mla_redeem_pass_coupon: advisory lock + coupon row lock, then every refusal
 * rule, then the stacked-pass grant. Calls are serialised by FakeClient.rpc.
 */
function installRedeemRpc(db: FakeClient): void {
  db.handlers['mla_redeem_pass_coupon'] = (args) => {
    const nowMs = db.clockMs
    const coupons = db.tables.player_pass_coupons ?? []
    const coupon = coupons.find((row) => row.code_hash === args.p_code_hash)
    if (!coupon) return { data: { error: 'not_found' }, error: null }
    if (coupon.status === 'disabled') return { data: { error: 'disabled' }, error: null }
    if (coupon.status === 'unissued' || !coupon.code_hash) {
      return { data: { error: 'not_issued' }, error: null }
    }
    if (
      coupon.status === 'expired' ||
      (coupon.expires_at !== null && Date.parse(String(coupon.expires_at)) <= nowMs)
    ) {
      coupon.status = 'expired'
      return { data: { error: 'expired' }, error: null }
    }
    if (coupon.status === 'exhausted' || Number(coupon.uses) >= Number(coupon.max_uses)) {
      return { data: { error: 'exhausted' }, error: null }
    }
    const discordId = String(args.p_discord_id)
    const uses = db.tables.player_pass_coupon_uses ??= []
    if (uses.some((row) => row.coupon_id === coupon.id && row.discord_id === discordId)) {
      return { data: { error: 'already_used' }, error: null }
    }
    const yearAgo = nowMs - 365 * DAY_MS
    const giftedThisYear = uses.filter(
      (row) =>
        row.discord_id === discordId &&
        row.revoked_at == null &&
        Date.parse(String(row.created_at)) > yearAgo,
    ).length
    if (giftedThisYear >= COUPON_GIFTED_MONTHS_PER_YEAR) {
      return { data: { error: 'yearly_limit' }, error: null }
    }
    const passes = db.tables.player_passes ??= []
    const activePaid = passes.some(
      (row) =>
        row.discord_id === discordId &&
        row.status === 'active' &&
        (row.kind === 'player_monthly' || row.kind === 'player_yearly') &&
        !String(row.external_ref ?? '').startsWith('trial:') &&
        !String(row.external_ref ?? '').startsWith('passcoupon:'),
    )
    if (activePaid) return { data: { error: 'active_pass' }, error: null }

    const expectedIds = Array.isArray(args.p_expected_ids) ? args.p_expected_ids : []
    for (const row of passes) {
      if (row.status === 'active' && expectedIds.includes(row.id)) row.status = 'expired'
    }
    const nextId = passes.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
    passes.push({
      id: nextId,
      discord_id: discordId,
      kind: 'player_monthly',
      status: 'active',
      source: 'manual',
      external_ref: args.p_external_ref,
      starts_at: args.p_starts_at,
      expires_at: args.p_expires_at,
      paid_amount: args.p_paid_amount,
      paid_currency: args.p_currency,
      ledger: args.p_ledger,
    })
    const usesAfter = Number(coupon.uses) + 1
    coupon.uses = usesAfter
    coupon.status = usesAfter >= Number(coupon.max_uses) ? 'exhausted' : 'active'
    uses.push({
      coupon_id: coupon.id,
      discord_id: discordId,
      external_ref: args.p_external_ref,
      created_at: new Date(nowMs).toISOString(),
      revoked_at: null,
    })
    return {
      data: {
        ok: true,
        coupon_id: coupon.id,
        uses_left: Math.max(0, Number(coupon.max_uses) - usesAfter),
        expires_at: args.p_expires_at,
        pass_id: String(nextId),
      },
      error: null,
    }
  }
}

/** mla_disable_pass_coupon + mla_finish_coupon_revocation (refund path). */
function installDisableRpcs(db: FakeClient): void {
  db.handlers['mla_disable_pass_coupon'] = (args) => {
    const coupon = (db.tables.player_pass_coupons ?? []).find(
      (row) => row.provider === args.p_provider && row.order_id === args.p_order_id,
    )
    if (!coupon) return { data: { found: false }, error: null }
    coupon.status = 'disabled'
    const uses = (db.tables.player_pass_coupon_uses ?? [])
      .filter((row) => row.coupon_id === coupon.id && row.revoked_at == null)
      .map((row) => ({ external_ref: row.external_ref, discord_id: row.discord_id }))
    return {
      data: {
        found: true,
        id: coupon.id,
        coupon_id: coupon.id,
        guild_id: coupon.guild_id,
        order_id: coupon.order_id,
        plan_id: coupon.plan_id,
        buyer_discord_id: coupon.buyer_discord_id,
        uses,
      },
      error: null,
    }
  }
  db.handlers['mla_finish_coupon_revocation'] = (args) => {
    const refs = Array.isArray(args.p_refs) ? args.p_refs : []
    for (const row of db.tables.player_pass_coupon_uses ?? []) {
      if (row.coupon_id === args.p_coupon_id && refs.includes(row.external_ref)) {
        row.revoked_at = new Date(realNow()).toISOString()
      }
    }
    return { data: { ok: true, revoked: refs.length }, error: null }
  }

  // Lock the Door: a refund books the gifted value it could not take back. The
  // real record RPC is idempotent on (coupon id, use ref); the fake mirrors
  // that key so a retried webhook cannot double-book the same use.
  db.handlers['mla_coupon_debt_balance'] = () => ({ data: 0, error: null })
  db.handlers['mla_record_coupon_debt'] = (args) => {
    const rows = db.tables.coupon_debts ??= []
    const key = String(args.p_coupon_id) + ':' + String(args.p_external_ref)
    if (!rows.some((row) => row.key === key)) {
      rows.push({
        key,
        discord_id: args.p_discord_id,
        amount_usd: args.p_amount_usd,
        order_id: args.p_order_id,
      })
    }
    return { data: { ok: true }, error: null }
  }
}

function redemptionDb(overrides: Row = {}): FakeClient {
  const db = new FakeClient({
    player_pass_coupons: [issuedRow(overrides)],
    player_pass_coupon_uses: [],
    player_passes: [],
  })
  db.clockMs = NOW_MS
  installRedeemRpc(db)
  return db
}

function redeem(
  db: FakeClient,
  code = CODE,
  discordId = PLAYER,
  now: Date = NOW,
) {
  return redeemPassCoupon(client(db), { code, discordId, now })
}

/* ------------------------------------------------------------------ codes -- */

test('coupon rules constants match the v2 rules table', async () => {
  const coupons = await import('../lib/coupons.ts')
  assert.equal(COUPON_USES_TEAM, 5)
  assert.equal(COUPON_USES_ALLIANCE, 10)
  assert.equal(COUPON_EXPIRY_DAYS, 90)
  assert.equal(COUPON_GIFTED_MONTHS_PER_YEAR, 3)
  // v1 exposed a single COUPON_USES constant; v2 replaced it with per-plan ones.
  assert.equal('COUPON_USES' in coupons, false)
})

test('generated codes are 20 random uppercase hex characters', () => {
  const first = generateCouponCode()
  const second = generateCouponCode()
  assert.match(first, /^[A-F0-9]{20}$/)
  assert.equal(first.length, 20)
  assert.notEqual(first, second)
  assert.ok(isValidCouponCode(first))
  assert.equal(normalizeCouponCode(formatCouponCode(first)), first)
  assert.equal(formatCouponCode(first), first.replace(/(.{4})(?=.)/g, '$1-'))
})

test('pasted codes are normalised before validation and hashing', () => {
  assert.equal(normalizeCouponCode(' abcd-1234 efgh '), 'ABCD1234EFGH')
  assert.equal(normalizeCouponCode(CODE.toLowerCase()), CODE)
  assert.equal(normalizeCouponCode(formatCouponCode(CODE)), CODE)
  assert.equal(isValidCouponCode(CODE), true)
  for (const bad of ['', 'ABCD-1234', 'ABCD1234EF5678ABCD1', 'ABCD1234EF5678ABCD123', 'ZZZZ1234EF5678ABCD12']) {
    assert.equal(isValidCouponCode(bad), false, bad)
  }
})

test('only sha256(normalised code) is used as the stored value', () => {
  const expected = createHash('sha256').update(CODE, 'utf8').digest('hex')
  assert.equal(hashCouponCode(CODE), expected)
  assert.equal(hashCouponCode(formatCouponCode(CODE.toLowerCase())), expected)
  assert.match(expected, /^[0-9a-f]{64}$/)
  assert.notEqual(expected, CODE)
})

test('yearly plans earn a coupon, monthly plans do not', () => {
  for (const plan of ['team_yearly', 'alliance_yearly', 'elite_yearly', 'elite']) {
    assert.equal(isYearlyPlanId(plan), true, plan)
  }
  for (const plan of ['team_monthly', 'alliance_monthly', 'player_monthly', 'trial', null, undefined, '']) {
    assert.equal(isYearlyPlanId(plan), false, String(plan))
  }
})

test('Team and legacy yearly get 5 uses, Alliance gets 10', () => {
  assert.equal(couponMaxUses('team_yearly'), COUPON_USES_TEAM)
  assert.equal(couponMaxUses('elite_yearly'), COUPON_USES_TEAM)
  assert.equal(couponMaxUses('elite'), COUPON_USES_TEAM)
  assert.equal(couponMaxUses('alliance_yearly'), COUPON_USES_ALLIANCE)
  assert.equal(couponMaxUses(null), COUPON_USES_TEAM)
  // Gift refs are recognisable and never look like a paid provider ref.
  const ref = couponExternalRef(COUPON_ID, PLAYER)
  assert.equal(ref, 'passcoupon:' + COUPON_ID + ':' + PLAYER)
  assert.equal(isGiftPassRef(ref), true)
  assert.equal(isGiftPassRef('txn_paid'), false)
})

/* ---------------------------------------------------------------- minting -- */

test('a paid yearly invoice mints one coupon; a replay returns the same row', async () => {
  const db = new FakeClient()
  installCreateRpc(db)
  const input = {
    provider: 'paddle' as const,
    orderId: 'txn_1',
    guildId: GUILD_ID,
    planId: 'team_yearly',
  }

  const first = await ensureYearlyPassCoupon(client(db), input)
  const replay = await ensureYearlyPassCoupon(client(db), input)

  assert.equal(first?.created, true)
  assert.equal(replay?.created, false)
  assert.equal(first?.couponId, replay?.couponId)
  assert.equal(first?.maxUses, COUPON_USES_TEAM)
  assert.equal(first?.uses, 0)
  // The mint never hands out a code: the bargain response would leak it. Only
  // an explicit issue from Billing returns plaintext.
  assert.equal(first !== null && 'code' in first, false)
  assert.equal(db.tables.player_pass_coupons.length, 1)
  assert.equal(db.calls.length, 2)
  assert.deepEqual(Object.keys(db.calls[0].args).sort(), [
    'p_buyer_discord_id',
    'p_guild_id',
    'p_order_id',
    'p_plan_id',
    'p_provider',
  ])
})

test('an Alliance yearly invoice mints a 10-use coupon', async () => {
  const db = new FakeClient()
  installCreateRpc(db)
  const mint = await ensureYearlyPassCoupon(client(db), {
    provider: 'paddle',
    orderId: 'txn_alliance',
    guildId: GUILD_ID,
    planId: 'alliance_yearly',
  })
  assert.equal(mint?.maxUses, COUPON_USES_ALLIANCE)
  assert.equal(mint?.created, true)
})

test('a legacy yearly plan still mints a 5-use coupon', async () => {
  const db = new FakeClient()
  installCreateRpc(db)
  for (const [index, planId] of Array.from(['elite_yearly', 'elite'].entries())) {
    const mint = await ensureYearlyPassCoupon(client(db), {
      provider: 'paddle',
      orderId: 'txn_legacy_' + index,
      guildId: GUILD_ID,
      planId,
    })
    assert.equal(mint?.maxUses, COUPON_USES_TEAM, planId)
  }
})

test('monthly plans and trials mint nothing, ever', async () => {
  const db = new FakeClient()
  installCreateRpc(db)
  for (const planId of ['team_monthly', 'alliance_monthly', 'player_monthly', 'trial', null, undefined]) {
    const mint = await ensureYearlyPassCoupon(client(db), {
      provider: 'cashfree',
      orderId: 'txn_monthly',
      guildId: GUILD_ID,
      planId,
    })
    assert.equal(mint, null, String(planId))
  }
  assert.equal(db.calls.length, 0)
})

test('minting is skipped when the migration is not applied yet', async () => {
  const db = new FakeClient()
  db.handlers['mla_create_pass_coupon'] = () => ({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' },
  })
  const mint = await ensureYearlyPassCoupon(client(db), {
    provider: 'paddle',
    orderId: 'txn_1',
    guildId: GUILD_ID,
    planId: 'team_yearly',
  })
  assert.equal(mint, null)
})

test('a buyer with an open coupon debt is not minted a new gift coupon', async () => {
  const db = new FakeClient()
  installCreateRpc(db)
  db.handlers['mla_coupon_debt_balance'] = () => ({ data: 1.99, error: null })

  const mint = await ensureYearlyPassCoupon(client(db), {
    provider: 'paddle',
    orderId: 'txn_debt',
    guildId: GUILD_ID,
    planId: 'team_yearly',
    buyerDiscordId: PLAYER,
  })

  assert.equal(mint, null)
  assert.equal(db.calls.filter((call) => call.name === 'mla_create_pass_coupon').length, 0)
  assert.deepEqual(db.calls[0], {
    name: 'mla_coupon_debt_balance',
    args: { p_discord_id: PLAYER },
  })
})

/* ------------------------------------------------------- issue / regenerate -- */

test('issuing returns the plaintext once and stores only its hash', async () => {
  const db = new FakeClient({ player_pass_coupons: [couponRow()] })
  installIssueRpc(db)

  const result = await issueGuildPassCoupon(client(db), { couponId: COUPON_ID, guildId: GUILD_ID })
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.match(result.code, /^[A-F0-9]{20}$/)
  assert.equal(result.codeVersion, 1)
  assert.equal(result.usesLeft, COUPON_USES_TEAM)
  // 90 days from first issue, not from regeneration.
  const window = Date.parse(String(result.expiresAt)) - realNow()
  assert.ok(Math.abs(window - COUPON_EXPIRY_DAYS * DAY_MS) < 10_000, 'expiry ~90 days')

  const stored = db.tables.player_pass_coupons[0]
  assert.equal(stored.code_hash, hashCouponCode(result.code))
  assert.equal(stored.status, 'active')
  assert.equal(stored.code_version, 1)
  // The plaintext code exists nowhere in the database stub.
  assert.equal(JSON.stringify(db.tables).includes(result.code), false)
  const issueCall = db.calls.find((call) => call.name === 'mla_issue_pass_coupon')
  assert.equal(issueCall?.args.p_code_hash, hashCouponCode(result.code))
  assert.notEqual(issueCall?.args.p_code_hash, result.code)
})

test('only a 64-char lowercase sha256 hash reaches the issue RPC', async () => {
  const db = new FakeClient({ player_pass_coupons: [couponRow()] })
  installIssueRpc(db)
  const result = await issueGuildPassCoupon(client(db), { couponId: COUPON_ID, guildId: GUILD_ID })
  assert.equal(result.ok, true)
  const hash = String(db.calls[0].args.p_code_hash)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(hash, hash.toLowerCase())
})

test('regenerating kills the old code, keeps the used count and the expiry anchor', async () => {
  const db = new FakeClient({ player_pass_coupons: [couponRow()] })
  installIssueRpc(db)

  const first = await issueGuildPassCoupon(client(db), { couponId: COUPON_ID, guildId: GUILD_ID })
  assert.equal(first.ok, true)
  if (!first.ok) return
  const firstExpiry = String(first.expiresAt)

  // Spend two uses with the first code. The issue RPC anchors expiry at the
  // real clock, so redeem against "now" instead of the fixed test clock.
  installRedeemRpc(db)
  const live = new Date()
  assert.equal((await redeem(db, first.code, '100000000000000001', live)).ok, true)
  assert.equal((await redeem(db, first.code, '100000000000000002', live)).ok, true)
  assert.equal(db.tables.player_pass_coupons[0].uses, 2)

  const second = await issueGuildPassCoupon(client(db), { couponId: COUPON_ID, guildId: GUILD_ID })
  assert.equal(second.ok, true)
  if (!second.ok) return
  assert.notEqual(second.code, first.code)
  assert.equal(second.codeVersion, 2)
  assert.equal(second.usesLeft, COUPON_USES_TEAM - 2)
  assert.equal(second.expiresAt, firstExpiry)

  // The old hash is replaced, so the old code resolves to no coupon.
  db.tables.player_passes = []
  const oldCodeResult = await redeem(db, first.code, '100000000000000003', live)
  assert.deepEqual(oldCodeResult, { ok: false, error: 'not_found' })
  const newCodeResult = await redeem(db, second.code, '100000000000000003', live)
  assert.equal(newCodeResult.ok, true)
  assert.equal(db.tables.player_pass_coupons[0].uses, 3)
})

test('issue refuses disabled, exhausted and expired coupons', async () => {
  for (const [status, error] of [
    ['disabled', 'disabled'],
    ['exhausted', 'exhausted'],
    ['expired', 'expired'],
  ] as const) {
    const db = new FakeClient({ player_pass_coupons: [couponRow({ status })] })
    installIssueRpc(db)
    const result = await issueGuildPassCoupon(client(db), {
      couponId: COUPON_ID,
      guildId: GUILD_ID,
    })
    assert.deepEqual(result, { ok: false, error }, status)
  }
})

test('issue refuses an unknown coupon, another guild and a malformed id', async () => {
  const db = new FakeClient({ player_pass_coupons: [couponRow()] })
  installIssueRpc(db)

  assert.deepEqual(
    await issueGuildPassCoupon(client(db), { couponId: '99999999-9999-4999-8999-999999999999', guildId: GUILD_ID }),
    { ok: false, error: 'not_found' },
  )
  assert.deepEqual(
    await issueGuildPassCoupon(client(db), { couponId: COUPON_ID, guildId: '999999999999999999' }),
    { ok: false, error: 'not_found' },
  )
  assert.deepEqual(
    await issueGuildPassCoupon(client(db), { couponId: 'not-a-uuid', guildId: GUILD_ID }),
    { ok: false, error: 'not_found' },
  )
})

test('Billing lists coupons with uses left and an expiry-aware status', async () => {
  const db = new FakeClient({
    player_pass_coupons: [
      issuedRow({ id: 'a0000000-0000-4000-8000-000000000001', uses: 2, status: 'active' }),
      issuedRow({ id: 'a0000000-0000-4000-8000-000000000002', expires_at: at(-1), status: 'active' }),
      issuedRow({ id: 'a0000000-0000-4000-8000-000000000003', status: 'disabled' }),
      couponRow({ id: 'a0000000-0000-4000-8000-000000000004', status: 'unissued' }),
    ],
  })
  const list = await listGuildPassCoupons(client(db), GUILD_ID, NOW)
  const byId = new Map(list.map((coupon) => [coupon.id, coupon]))
  const active = byId.get('a0000000-0000-4000-8000-000000000001')
  assert.equal(active?.status, 'active')
  assert.equal(active?.usesLeft, COUPON_USES_TEAM - 2)
  // Past expiry reads as expired even before the RPC flips the row.
  assert.equal(byId.get('a0000000-0000-4000-8000-000000000002')?.status, 'expired')
  assert.equal(byId.get('a0000000-0000-4000-8000-000000000003')?.status, 'disabled')
  assert.equal(byId.get('a0000000-0000-4000-8000-000000000004')?.status, 'unissued')
  // Nothing returned by the list is a code.
  assert.equal(JSON.stringify(list).includes(CODE), false)
  assert.deepEqual(await listGuildPassCoupons(client(db), 'not-a-guild', NOW), [])
})

/* ------------------------------------------------------------- redemption -- */

test('one use grants exactly one gifted month and consumes one use', async () => {
  const db = redemptionDb()
  const result = await redeem(db, formatCouponCode(CODE))

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.usesLeft, COUPON_USES_TEAM - 1)
  assert.equal(result.expiresAt, at(30))
  assert.equal(db.tables.player_pass_coupons[0].uses, 1)

  const grant = db.calls.find((call) => call.name === 'mla_redeem_pass_coupon')?.args
  assert.equal(grant?.p_starts_at, NOW.toISOString())
  assert.equal(grant?.p_expires_at, at(30))
  assert.equal(grant?.p_currency, 'USD')
  assert.equal(grant?.p_paid_amount, 1.99)
  assert.equal(grant?.p_external_ref, couponExternalRef(COUPON_ID, PLAYER))

  const pass = db.tables.player_passes[0]
  assert.equal(pass.kind, 'player_monthly')
  assert.equal(pass.source, 'manual')
  assert.equal(pass.status, 'active')
  assert.equal(pass.external_ref, couponExternalRef(COUPON_ID, PLAYER))
  assert.equal(pass.expires_at, at(30))
  // Only the hash is used to find the coupon, never the plaintext.
  assert.equal(grant?.p_code_hash, CODE_HASH)
})

test('gift time stacks on gift time but not on a paid pass', async () => {
  const db = redemptionDb()
  db.tables.player_passes = [
    {
      id: 7,
      discord_id: PLAYER,
      kind: 'player_monthly',
      status: 'active',
      source: 'manual',
      external_ref: couponExternalRef('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', PLAYER),
      starts_at: at(-20),
      expires_at: at(10),
      ledger: [],
      paid_currency: 'USD',
    },
  ]
  const result = await redeem(db)
  assert.equal(result.ok, true)
  const grant = db.calls.find((call) => call.name === 'mla_redeem_pass_coupon')?.args
  // The remaining 10 gift days plus the new 30-day month.
  assert.equal(grant?.p_expires_at, at(40))
  assert.deepEqual(grant?.p_expected_ids, [7])
})

test('a player with an active paid pass is refused before any use is recorded', async () => {
  const db = redemptionDb()
  db.tables.player_passes = [
    {
      id: 1,
      discord_id: PLAYER,
      kind: 'player_yearly',
      status: 'active',
      source: 'paddle',
      external_ref: 'txn_paid',
      starts_at: at(-100),
      expires_at: at(265),
      ledger: [],
      paid_currency: 'USD',
    },
  ]
  const result = await redeem(db)
  assert.deepEqual(result, { ok: false, error: 'active_pass' })
  assert.equal(db.tables.player_pass_coupons[0].uses, 0)
  assert.equal(db.calls.filter((call) => call.name === 'mla_redeem_pass_coupon').length, 0)
})

test('the same player cannot redeem the same coupon twice', async () => {
  const db = redemptionDb()
  const first = await redeem(db)
  assert.equal(first.ok, true)

  const second = await redeem(db)
  assert.deepEqual(second, { ok: false, error: 'already_used' })
  assert.equal(db.tables.player_pass_coupons[0].uses, 1)
  assert.equal(db.tables.player_passes.length, 1)
})

test('the coupon is exhausted after the last use and refuses the next player', async () => {
  const db = redemptionDb()
  for (let use = 0; use < COUPON_USES_TEAM; use += 1) {
    const result = await redeem(db, CODE, '30000000000000000' + use)
    assert.equal(result.ok, true, 'use ' + use)
    if (result.ok) assert.equal(result.usesLeft, COUPON_USES_TEAM - 1 - use)
  }
  assert.equal(db.tables.player_pass_coupons[0].status, 'exhausted')
  assert.equal(db.tables.player_pass_coupons[0].uses, COUPON_USES_TEAM)

  const refused = await redeem(db, CODE, '399999999999999999')
  assert.deepEqual(refused, { ok: false, error: 'exhausted' })
  assert.equal(db.tables.player_pass_coupons[0].uses, COUPON_USES_TEAM)
})

test('two concurrent redemptions of the last use grant exactly one pass', async () => {
  const db = redemptionDb({ uses: COUPON_USES_TEAM - 1 })
  const [a, b] = await Promise.all([
    redeem(db, CODE, '400000000000000001'),
    redeem(db, CODE, '400000000000000002'),
  ])
  const outcomes = [a, b]
  assert.equal(outcomes.filter((result) => result.ok).length, 1)
  assert.equal(
    outcomes.filter((result) => !result.ok && result.error === 'exhausted').length,
    1,
  )
  assert.equal(db.tables.player_pass_coupons[0].uses, COUPON_USES_TEAM)
  assert.equal(db.tables.player_pass_coupons[0].status, 'exhausted')
  assert.equal(db.tables.player_passes.length, 1)
})

test('a coupon is expired after 90 days and flips its status', async () => {
  const db = redemptionDb({ expires_at: at(-1) })
  const result = await redeem(db)
  assert.deepEqual(result, { ok: false, error: 'expired' })
  assert.equal(db.tables.player_pass_coupons[0].status, 'expired')
  assert.equal(db.tables.player_pass_coupons[0].uses, 0)
  assert.equal(db.tables.player_passes.length, 0)
})

test('more than 3 gifted months in a rolling 365 days is refused', async () => {
  const db = redemptionDb()
  db.tables.player_pass_coupon_uses = [1, 2, 3].map((index) => ({
    coupon_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb' + index,
    discord_id: PLAYER,
    external_ref: 'passcoupon:other:' + PLAYER,
    created_at: at(-index * 30),
    revoked_at: null,
  }))

  const refused = await redeem(db)
  assert.deepEqual(refused, { ok: false, error: 'yearly_limit' })
  assert.equal(db.tables.player_pass_coupons[0].uses, 0)
  assert.equal(db.tables.player_passes.length, 0)
})

test('uses older than a year or revoked uses do not count toward the yearly cap', async () => {
  const db = redemptionDb()
  db.tables.player_pass_coupon_uses = [
    {
      coupon_id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
      discord_id: PLAYER,
      external_ref: 'passcoupon:old:' + PLAYER,
      created_at: at(-400),
      revoked_at: null,
    },
    {
      coupon_id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      discord_id: PLAYER,
      external_ref: 'passcoupon:revoked:' + PLAYER,
      created_at: at(-10),
      revoked_at: at(-9),
    },
    {
      coupon_id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3',
      discord_id: PLAYER,
      external_ref: 'passcoupon:recent:' + PLAYER,
      created_at: at(-5),
      revoked_at: null,
    },
  ]
  const result = await redeem(db)
  assert.equal(result.ok, true)
  assert.equal(db.tables.player_pass_coupons[0].uses, 1)
})

test('unknown coupon codes are refused as not_found', async () => {
  const db = redemptionDb()
  const result = await redeem(db, 'FFFFFFFFFFFFFFFFFFFF')
  assert.deepEqual(result, { ok: false, error: 'not_found' })
  assert.equal(db.tables.player_passes.length, 0)
})

test('malformed codes are refused before any database work', async () => {
  const db = redemptionDb()
  for (const code of ['', 'too-short', 'ABCD-1234', 'ZZZZ1234EF5678ABCD12']) {
    assert.deepEqual(await redeem(db, code), { ok: false, error: 'invalid_code' }, code)
  }
  assert.deepEqual(await redeem(db, CODE, 'not-a-discord-id'), { ok: false, error: 'invalid_code' })
  assert.equal(db.calls.length, 0)
})

test('a stale preview is retried; three stale previews report busy', async () => {
  const db = redemptionDb()
  let calls = 0
  const redeemHandler = db.handlers['mla_redeem_pass_coupon']
  db.handlers['mla_redeem_pass_coupon'] = (args) => {
    calls += 1
    if (calls === 1) return { data: { stale: true, activeIds: [5] }, error: null }
    return redeemHandler(args)
  }
  const retried = await redeem(db)
  assert.equal(retried.ok, true)
  assert.equal(calls, 2)

  const busyDb = redemptionDb()
  busyDb.handlers['mla_redeem_pass_coupon'] = () => ({ data: { stale: true }, error: null })
  const busy = await redeem(busyDb)
  assert.deepEqual(busy, { ok: false, error: 'busy' })
  assert.equal(busyDb.tables.player_pass_coupons[0].uses, 0)
})

test('coupons are unavailable before the migration is applied', async () => {
  const db = new FakeClient({ player_pass_coupons: [issuedRow()] })
  db.handlers['mla_redeem_pass_coupon'] = () => ({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' },
  })
  const result = await redeem(db)
  assert.deepEqual(result, { ok: false, error: 'unavailable' })
})

/* ----------------------------------------------------------------- refund -- */

test('a refund disables the coupon and revokes only its gifted months', async () => {
  const giftRef = couponExternalRef(COUPON_ID, PLAYER)
  const db = new FakeClient({
    player_pass_coupons: [issuedRow({ uses: 1 })],
    player_pass_coupon_uses: [
      {
        coupon_id: COUPON_ID,
        discord_id: PLAYER,
        external_ref: giftRef,
        created_at: new Date(realNow() - 10 * DAY_MS).toISOString(),
        revoked_at: null,
      },
    ],
    player_passes: [
      {
        id: 9,
        discord_id: PLAYER,
        kind: 'player_monthly',
        status: 'expired',
        source: 'manual',
        external_ref: giftRef,
        starts_at: at(-30),
        expires_at: at(0),
        ledger: [],
        paid_currency: 'USD',
      },
      {
        id: 10,
        discord_id: PLAYER,
        kind: 'player_monthly',
        status: 'active',
        source: 'manual',
        external_ref: 'stacked-row',
        starts_at: new Date(realNow() - 10 * DAY_MS).toISOString(),
        expires_at: new Date(realNow() + 50 * DAY_MS).toISOString(),
        ledger: [
          { provider: 'paddle', ref: 'txn_paid', kind: 'player_monthly', value: 1.99, currency: 'USD' },
          { provider: 'manual', ref: giftRef, kind: 'player_monthly', value: 1.99, currency: 'USD' },
        ],
        paid_amount: 3.98,
        paid_currency: 'USD',
      },
    ],
  })
  installDisableRpcs(db)

  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_1'), true)
  assert.equal(db.tables.player_pass_coupons[0].status, 'disabled')

  const active = db.tables.player_passes.find((row) => row.id === 10) as Row
  const ledger = active.ledger as Row[]
  assert.equal(ledger.length, 1)
  assert.equal(ledger[0].ref, 'txn_paid')
  assert.equal(active.paid_amount, 1.99)
  // The paid 30 days stay: only the gifted month is cut from the term.
  const activeExpiry = Date.parse(String(active.expires_at)) - realNow()
  assert.ok(Math.abs(activeExpiry - 30 * DAY_MS) < 10_000, 'paid month kept')

  const oldGrant = db.tables.player_passes.find((row) => row.id === 9) as Row
  assert.equal(oldGrant.status, 'revoked')

  // Replayed refund: the coupon stays disabled, no time is removed twice.
  const expiryBefore = active.expires_at
  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_1'), true)
  assert.equal(active.expires_at, expiryBefore)
  assert.equal(db.tables.player_pass_coupons[0].status, 'disabled')
  assert.equal(db.calls.filter((call) => call.name === 'mla_finish_coupon_revocation').length, 1)
})

/** A refunded coupon with one redeemed use; only the player's pass differs. */
function refundFixture(passes: Row[]): FakeClient {
  const giftRef = couponExternalRef(COUPON_ID, PLAYER)
  const db = new FakeClient({
    player_pass_coupons: [issuedRow({ uses: 1, buyer_discord_id: PLAYER })],
    player_pass_coupon_uses: [
      {
        coupon_id: COUPON_ID,
        discord_id: PLAYER,
        external_ref: giftRef,
        created_at: new Date(realNow() - 10 * DAY_MS).toISOString(),
        revoked_at: null,
      },
    ],
    player_passes: passes,
  })
  installDisableRpcs(db)
  return db
}

/** The pass the gift month was granted to, already fully used up. */
function consumedGiftPass(): Row {
  return {
    id: 9,
    discord_id: PLAYER,
    kind: 'player_monthly',
    status: 'expired',
    source: 'manual',
    external_ref: couponExternalRef(COUPON_ID, PLAYER),
    starts_at: new Date(realNow() - 60 * DAY_MS).toISOString(),
    expires_at: new Date(realNow() - 30 * DAY_MS).toISOString(),
    ledger: [],
    paid_currency: 'USD',
  }
}

test('a fully consumed gift month books one gift value of debt', async () => {
  const giftRef = couponExternalRef(COUPON_ID, PLAYER)
  const db = refundFixture([consumedGiftPass()])

  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_1'), true)

  const records = db.calls.filter((call) => call.name === 'mla_record_coupon_debt')
  assert.equal(records.length, 1)
  assert.equal(records[0].args.p_amount_usd, 1.99)
  assert.equal(records[0].args.p_discord_id, PLAYER)
  assert.equal(records[0].args.p_coupon_id, COUPON_ID)
  assert.equal(records[0].args.p_external_ref, giftRef)
  assert.equal(db.tables.coupon_debts.length, 1)
  assert.equal(db.tables.coupon_debts[0].amount_usd, 1.99)

  // A retried provider event finds no live use left: it books nothing again.
  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_1'), true)
  assert.equal(db.calls.filter((call) => call.name === 'mla_record_coupon_debt').length, 1)
  assert.equal(db.tables.coupon_debts.length, 1)
  assert.equal(db.calls.filter((call) => call.name === 'mla_finish_coupon_revocation').length, 1)
})

test('a refund that recovers the whole gift month books no debt', async () => {
  const giftRef = couponExternalRef(COUPON_ID, PLAYER)
  const db = refundFixture([
    {
      id: 10,
      discord_id: PLAYER,
      kind: 'player_monthly',
      status: 'active',
      source: 'manual',
      external_ref: giftRef,
      starts_at: new Date(realNow()).toISOString(),
      expires_at: new Date(realNow() + 30 * DAY_MS).toISOString(),
      ledger: [],
      paid_currency: 'USD',
    },
  ])

  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_1'), true)

  // The revocation took the whole month back, so the player owes nothing.
  assert.equal(db.calls.filter((call) => call.name === 'mla_record_coupon_debt').length, 0)
  assert.equal((db.tables.coupon_debts ?? []).length, 0)
  assert.equal(db.tables.player_passes[0].status, 'revoked')
})

test('a retried refund does not double-book the same use ref', async () => {
  const db = refundFixture([consumedGiftPass()])
  let failFinish = true
  const finish = db.handlers['mla_finish_coupon_revocation']
  db.handlers['mla_finish_coupon_revocation'] = (args) => {
    if (failFinish) return { data: null, error: { message: 'connection reset' } }
    return finish(args)
  }

  await assert.rejects(
    disablePassCouponForOrder(client(db), 'paddle', 'txn_1'),
    /Could not record the coupon revocation: connection reset/,
  )
  // The debt was booked, but the revocation did not finish, so the use stays live.
  assert.equal(db.calls.filter((call) => call.name === 'mla_record_coupon_debt').length, 1)
  assert.equal(db.tables.coupon_debts.length, 1)

  failFinish = false
  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_1'), true)
  // The retry asks to book again; the (coupon, use ref) key refuses the duplicate.
  assert.equal(db.calls.filter((call) => call.name === 'mla_record_coupon_debt').length, 2)
  assert.equal(db.tables.coupon_debts.length, 1)
  assert.equal(db.tables.coupon_debts[0].amount_usd, 1.99)
})

test('a refund for an order without a coupon is a no-op', async () => {
  const db = new FakeClient()
  installDisableRpcs(db)
  assert.equal(await disablePassCouponForOrder(client(db), 'paddle', 'txn_unknown'), false)
})

test('refund handling is skipped when the migration is not applied yet', async () => {
  const db = new FakeClient()
  db.handlers['mla_disable_pass_coupon'] = () => ({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' },
  })
  assert.equal(await disablePassCouponForOrder(client(db), 'cashfree', 'g1_abc'), false)
})
