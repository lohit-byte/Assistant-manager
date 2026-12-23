import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  DAY_MS,
  isPaidPassRow,
  PLAN_CHANGE_CONFIRMATION_CODE,
  planChangeGuard,
  passChangeGuard,
  previewPassPurchase,
  previewGuildPlanChange,
  stackedGuildTerm,
  stackedPassWindow,
  type PassRowLike,
} from '../lib/stacking.ts'
import { UNLIMITED_TEAMS } from '../lib/plans.ts'
import { applyGuildSubscription } from '../lib/subscription.ts'
import { grantStackedPass, revokePlayerPassValue } from '../lib/player-data.ts'

/**
 * Value-prorated stacking: a second purchase before the term ends converts the
 * remaining paid value at the old plan's rate into days of the newly purchased
 * plan. Same plan + same currency therefore always means "add the full period",
 * while an upgrade/downgrade never destroys paid value.
 */

type Row = Record<string, unknown>

class FakeQuery {
  private filters: Array<[string, unknown]> = []
  private inFilters: Array<[string, unknown[]]> = []
  private op: 'select' | 'update' | 'insert' | 'upsert' = 'select'
  private payload: Row | Row[] = {}
  private db: FakeClient
  private table: string

  constructor(db: FakeClient, table: string) {
    this.db = db
    this.table = table
  }

  select(_columns = '*') {
    return this
  }

  update(payload: Row) {
    this.op = 'update'
    this.payload = payload
    return this
  }

  insert(payload: Row | Row[]) {
    this.op = 'insert'
    this.payload = payload
    return this
  }

  upsert(payload: Row | Row[]) {
    this.op = 'upsert'
    this.payload = payload
    return this
  }

  eq(column: string, value: unknown) {
    this.filters.push([column, value])
    return this
  }

  is(column: string, value: unknown) {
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
    return (this.db.tables[this.table] ?? []).filter(
      (row) =>
        this.filters.every(([column, value]) => row[column] === value) &&
        this.inFilters.every(([column, values]) => values.includes(row[column])),
    )
  }

  private run(): { data: Row[] | null; error: { code: string; message: string } | null } {
    if (this.op === 'insert') {
      const rows = Array.isArray(this.payload) ? this.payload : [this.payload]
      const existing = this.db.tables[this.table] ?? []
      // The production unique index: one active paid pass per player.
      for (const row of rows) {
        const externalRef = row.external_ref
        if (
          externalRef != null &&
          existing.some(
            (other) => other.source === row.source && other.external_ref === externalRef,
          )
        ) {
          return {
            data: null,
            error: {
              code: '23505',
              message: 'duplicate key value violates unique constraint "player_passes_external_ref"',
            },
          }
        }
        const isActivePaid =
          row.status === 'active' &&
          !String(row.external_ref ?? '').startsWith('trial:') &&
          (row.kind === 'player_monthly' || row.kind === 'player_yearly')
        if (
          isActivePaid &&
          existing.some(
            (other) =>
              other.status === 'active' &&
              other.discord_id === row.discord_id &&
              !String(other.external_ref ?? '').startsWith('trial:'),
          )
        ) {
          return {
            data: null,
            error: {
              code: '23505',
              message:
                'duplicate key value violates unique constraint "player_passes_one_active_paid"',
            },
          }
        }
      }
      this.db.tables[this.table] = [...existing, ...rows.map((row) => ({ ...row }))]
      this.db.inserts.push({ table: this.table, rows })
      return { data: null, error: null }
    }

    if (this.op === 'upsert') {
      const incoming = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[]
      const rows = (this.db.tables[this.table] ??= [])
      for (const row of incoming) {
        const key = row.guild_id ?? row.id
        const index = rows.findIndex((item) => (item.guild_id ?? item.id) === key)
        if (index >= 0) rows[index] = { ...rows[index], ...row }
        else rows.push({ ...row })
      }
      return { data: null, error: null }
    }

    const rows = this.matched()
    if (this.op === 'update') {
      this.db.beforeUpdate?.(this.table, rows)
      // Re-match after the hook may have simulated a concurrent writer.
      const current = this.matched()
      for (const row of current) Object.assign(row, this.payload)
      return { data: current, error: null }
    }
    return { data: rows, error: null }
  }

  then<T>(
    onfulfilled?: (value: ReturnType<FakeQuery['run']>) => T,
    onrejected?: (reason: unknown) => T,
  ) {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected)
  }
}

class FakeClient {
  tables: Record<string, Row[]>
  inserts: Array<{ table: string; rows: Row[] }> = []
  beforeUpdate?: (table: string, rows: Row[]) => void

  constructor(tables: Record<string, Row[]>) {
    this.tables = tables
  }

  /** When set, simulate the SQL ledger function; otherwise report it missing. */
  ledgerRpc = false

  rpc(name: string, args: Record<string, unknown>) {
    if (this.ledgerRpc && name === 'mla_apply_stacked_pass') {
      const active = this.tables.player_passes ?? []
      const ids = (args.p_expected_ids as number[]) ?? []
      for (const row of active) {
        if (ids.includes(row.id as number) && row.status === 'active') row.status = 'expired'
      }
      const nextId = active.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
      active.push({
        id: nextId,
        discord_id: args.p_discord_id,
        kind: args.p_kind,
        status: 'active',
        source: args.p_source,
        external_ref: args.p_external_ref,
        starts_at: args.p_starts_at,
        expires_at: args.p_expires_at,
        paid_amount: args.p_paid_amount,
        paid_currency: args.p_currency,
        ledger: args.p_ledger,
      })
      this.tables.player_passes = active
      return Promise.resolve({ data: { stale: false, id: nextId }, error: null })
    }
    // No SQL in the offline harness: report the function as missing so the
    // tested code takes its deploy-before-migration fallback.
    return Promise.resolve({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' },
    })
  }

  from(table: string) {
    this.tables[table] ??= []
    return new FakeQuery(this, table)
  }
}

const NOW = new Date('2030-01-01T00:00:00Z')

type PassRow = PassRowLike & { discord_id?: string; source?: string; [key: string]: unknown }

function pass(overrides: Partial<PassRow>): PassRow {
  return {
    id: 1,
    discord_id: '111111111111111111',
    kind: 'player_monthly',
    status: 'active',
    source: 'paddle',
    external_ref: 'tx_old',
    starts_at: '2029-12-12T00:00:00.000Z',
    expires_at: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
    ...overrides,
  }
}

test('same guild plan simply adds the full period', () => {
  const term = stackedGuildTerm({
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
    plan: 'starter_monthly',
    maxTeams: 1,
    newPlan: 'starter_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(term.premiumEndsAt, '2030-02-10T00:00:00.000Z')
  assert.equal(term.plan, 'starter_monthly')
  assert.equal(term.maxTeams, 1)
  assert.equal(term.lifetime, false)
})

test('guild upgrade converts remaining starter value into pro days', () => {
  const term = stackedGuildTerm({
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
    plan: 'starter_monthly',
    maxTeams: 1,
    newPlan: 'pro_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(term.plan, 'pro_monthly')
  assert.equal(term.maxTeams, 3)
  assert.equal(term.premiumEndsAt, '2030-02-07T16:34:21.894Z')
})

test('an unknown legacy plan keeps its remaining days instead of truncating', () => {
  const term = stackedGuildTerm({
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
    plan: 'legacy_tier',
    maxTeams: 5,
    newPlan: 'starter_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(term.premiumEndsAt, '2030-02-10T00:00:00.000Z', '10 remaining + 30 bought')
})

test('guild purchase without an active paid term starts a fresh period', () => {
  const term = stackedGuildTerm({
    premiumStatus: 'trial',
    premiumEndsAt: null,
    plan: null,
    maxTeams: 1,
    newPlan: 'elite_yearly',
    currency: 'USD',
    now: NOW,
  })
  assert.equal(term.plan, 'elite_yearly')
  assert.equal(term.premiumEndsAt, '2031-01-01T00:00:00.000Z')
})

test('guild lifetime access is never shortened by a purchase', () => {
  const term = stackedGuildTerm({
    premiumStatus: 'premium',
    premiumEndsAt: null,
    plan: 'starter_monthly',
    maxTeams: 1,
    newPlan: 'elite_yearly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(term.premiumEndsAt, null)
  assert.equal(term.lifetime, true)
  assert.equal(term.plan, 'elite_yearly')
  assert.equal(term.maxTeams, 1_000_000)
})

test('a lifetime grant is not downgraded by a narrower purchase', () => {
  const term = stackedGuildTerm({
    premiumStatus: 'premium',
    premiumEndsAt: null,
    plan: 'elite_yearly',
    maxTeams: 1_000_000,
    newPlan: 'starter_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(term.lifetime, true)
  assert.equal(term.plan, 'elite_yearly', 'capacity stays unlimited')
  assert.equal(term.maxTeams, 1_000_000)
})

test('player pass upgrade converts the remaining monthly value into yearly days', () => {
  const window = stackedPassWindow({
    activePasses: [pass({})],
    newPlan: 'player_yearly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(window.expiresAt, '2031-01-18T05:33:44.034Z')
  assert.deepEqual(window.expireIds, [1])
  assert.equal(window.lifetime, false)
})

test('player pass downgrade keeps the paid value as monthly days', () => {
  const window = stackedPassWindow({
    activePasses: [
      pass({
        kind: 'player_yearly',
        expires_at: new Date(NOW.getTime() + 100 * DAY_MS).toISOString(),
      }),
    ],
    newPlan: 'player_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(window.expiresAt, '2030-03-30T00:46:37.509Z')
})

test('overlapping legacy passes all contribute their remaining value', () => {
  const window = stackedPassWindow({
    activePasses: [
      pass({ id: 1, expires_at: new Date(NOW.getTime() + 10 * DAY_MS).toISOString() }),
      pass({ id: 2, external_ref: 'tx_two', expires_at: new Date(NOW.getTime() + 20 * DAY_MS).toISOString() }),
    ],
    newPlan: 'player_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(window.expiresAt, '2030-03-02T00:00:00.000Z')
  assert.deepEqual(window.expireIds, [1, 2])
})

test('a fresh player pass starts from now and ignores the trial', () => {
  const window = stackedPassWindow({
    activePasses: [pass({ kind: 'player_monthly', external_ref: 'trial:111111111111111111' })],
    newPlan: 'player_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(window.expiresAt, '2030-01-31T00:00:00.000Z')
  assert.deepEqual(window.expireIds, [])
})

test('only active, paid, known passes count as stackable rows', () => {
  assert.equal(isPaidPassRow(pass({})), true)
  assert.equal(isPaidPassRow(pass({ status: 'expired' })), false)
  assert.equal(isPaidPassRow(pass({ external_ref: 'trial:111111111111111111' })), false)
  assert.equal(isPaidPassRow(pass({ kind: 'mystery' })), false)
})

test('guild webhook write stack stays idempotent through last_order_id', async () => {
  const tables: Record<string, Row[]> = {
    guilds: [
      {
        guild_id: '42',
        premium_status: 'premium',
        premium_ends_at: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
        plan: 'starter_monthly',
        max_teams: 1,
        last_order_id: 'old_order',
      },
    ],
  }
  const client = new FakeClient(tables) as unknown as SupabaseClient
  const update = await applyGuildSubscription(client, '42', {
    planId: 'starter_monthly',
    orderId: 'new_order',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(update?.premium_ends_at, '2030-02-10T00:00:00.000Z')
  assert.equal(update?.last_order_id, 'new_order')
  assert.equal(tables.guilds[0].premium_ends_at, '2030-02-10T00:00:00.000Z')
  assert.equal(tables.guilds[0].last_order_id, 'new_order')
})

test('guild stack retries when a concurrent webhook won the write', async () => {
  const tables: Record<string, Row[]> = {
    guilds: [
      {
        guild_id: '42',
        premium_status: 'premium',
        premium_ends_at: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
        plan: 'starter_monthly',
        max_teams: 1,
        last_order_id: 'old_order',
      },
    ],
  }
  const client = new FakeClient(tables)
  let raced = false
  client.beforeUpdate = () => {
    if (raced) return
    raced = true
    // Simulate another paid webhook landing between our read and our write.
    const row = tables.guilds[0]
    row.premium_ends_at = new Date(NOW.getTime() + 40 * DAY_MS).toISOString()
    row.last_order_id = 'concurrent_order'
  }
  const update = await applyGuildSubscription(client as unknown as SupabaseClient, '42', {
    planId: 'starter_monthly',
    orderId: 'new_order',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(update?.premium_ends_at, '2030-03-12T00:00:00.000Z')
  assert.equal(tables.guilds[0].last_order_id, 'new_order')
})

test('player pass grant expires the old pass and inserts the stacked period', async () => {
  const tables: Record<string, Row[]> = {
    player_passes: [pass({})],
  }
  const client = new FakeClient(tables)
  const window = await grantStackedPass(client as unknown as SupabaseClient, {
    discordId: '111111111111111111',
    planKey: 'player_yearly',
    source: 'paddle',
    externalRef: 'tx_new',
    currency: 'USD',
    now: NOW,
  })
  assert.equal(window?.expiresAt, '2031-01-17T03:38:42.348Z')
  const active = tables.player_passes.filter((row) => row.status === 'active')
  assert.equal(active.length, 1)
  assert.equal(active[0].external_ref, 'tx_new')
  assert.equal(tables.player_passes[0].status, 'expired')
})

test('a replayed player pass delivery does not insert a second pass', async () => {
  const tables: Record<string, Row[]> = {
    player_passes: [pass({ source: 'paddle', external_ref: 'tx_same' })],
  }
  const client = new FakeClient(tables)
  await grantStackedPass(client as unknown as SupabaseClient, {
    discordId: '111111111111111111',
    planKey: 'player_monthly',
    source: 'paddle',
    externalRef: 'tx_same',
    currency: 'USD',
    now: NOW,
  })
  assert.equal(tables.player_passes.length, 1)
})

test('refunding an earlier stacked order removes exactly its value', async () => {
  const active = pass({
    id: 10,
    source: 'paddle',
    external_ref: 'ORDER_B',
    expires_at: new Date(NOW.getTime() + 60 * DAY_MS).toISOString(),
    paid_amount: 198,
    paid_currency: 'INR',
    ledger: [
      { provider: 'paddle', ref: 'ORDER_A', kind: 'player_monthly', value: 99, currency: 'INR' },
      { provider: 'paddle', ref: 'ORDER_B', kind: 'player_monthly', value: 99, currency: 'INR' },
    ],
  })
  const refunded = pass({
    id: 9,
    source: 'paddle',
    external_ref: 'ORDER_A',
    status: 'expired',
    expires_at: new Date(NOW.getTime() + 30 * DAY_MS).toISOString(),
  })
  const tables: Record<string, Row[]> = { player_passes: [refunded, active] }
  const client = new FakeClient(tables)
  const matched = await revokePlayerPassValue(
    client as unknown as SupabaseClient,
    'paddle',
    'ORDER_A',
    NOW,
  )
  assert.equal(matched, true)
  assert.equal(tables.player_passes[0].status, 'revoked')
  assert.equal(tables.player_passes[1].status, 'active')
  assert.equal(
    tables.player_passes[1].expires_at,
    new Date(NOW.getTime() + 30 * DAY_MS).toISOString(),
    'refund removes 30 of the stacked 60 days',
  )
  assert.deepEqual(
    (tables.player_passes[1].ledger as Array<{ ref: string }>).map((entry) => entry.ref),
    ['ORDER_B'],
  )
})

test('refunding the newest stacked order leaves the older paid value', async () => {
  const active = pass({
    id: 11,
    source: 'paddle',
    external_ref: 'ORDER_C',
    expires_at: new Date(NOW.getTime() + 60 * DAY_MS).toISOString(),
    paid_amount: 198,
    paid_currency: 'INR',
    ledger: [
      { provider: 'paddle', ref: 'ORDER_X', kind: 'player_monthly', value: 99, currency: 'INR' },
      { provider: 'paddle', ref: 'ORDER_C', kind: 'player_monthly', value: 99, currency: 'INR' },
    ],
  })
  const tables: Record<string, Row[]> = { player_passes: [active] }
  const client = new FakeClient(tables)
  await revokePlayerPassValue(client as unknown as SupabaseClient, 'paddle', 'ORDER_C', NOW)
  assert.equal(tables.player_passes[0].status, 'active', 'still has the older purchase')
  assert.equal(
    tables.player_passes[0].expires_at,
    new Date(NOW.getTime() + 30 * DAY_MS).toISOString(),
  )
})

test('the SQL ledger function is used when installed and stacks two purchases', async () => {
  const tables: Record<string, Row[]> = { player_passes: [] }
  const client = new FakeClient(tables)
  client.ledgerRpc = true
  const first = await grantStackedPass(client as unknown as SupabaseClient, {
    discordId: '111111111111111111',
    planKey: 'player_monthly',
    source: 'paddle',
    externalRef: 'tx_one',
    currency: 'USD',
    now: NOW,
  })
  assert.equal(first?.expiresAt, '2030-01-31T00:00:00.000Z')
  const second = await grantStackedPass(client as unknown as SupabaseClient, {
    discordId: '111111111111111111',
    planKey: 'player_monthly',
    source: 'paddle',
    externalRef: 'tx_two',
    currency: 'USD',
    now: NOW,
  })
  assert.equal(second?.expiresAt, '2030-03-02T00:00:00.000Z', 'two months stack')
  const active = (tables.player_passes ?? []).filter((row) => row.status === 'active')
  assert.equal(active.length, 1)
  assert.equal((active[0].ledger as unknown[]).length, 2)
})

test('a stale ledger write is retried against the new state', async () => {
  const tables: Record<string, Row[]> = {
    player_passes: [
      pass({
        id: 20,
        source: 'paddle',
        external_ref: 'tx_a',
        expires_at: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
        ledger: [
          { provider: 'paddle', ref: 'tx_a', kind: 'player_monthly', value: 6, currency: 'USD' },
        ],
      }),
    ],
  }
  const client = new FakeClient(tables)
  client.ledgerRpc = true
  let calls = 0
  const realRpc = client.rpc.bind(client)
  client.rpc = (name: string, args: Record<string, unknown>) => {
    calls += 1
    // First write reports the row set changed (another webhook won); caller
    // must re-read and stack on top of the winner instead of overwriting it.
    if (calls === 1) return Promise.resolve({ data: { stale: true, id: 0 }, error: null })
    return realRpc(name, args)
  }
  const result = await grantStackedPass(client as unknown as SupabaseClient, {
    discordId: '111111111111111111',
    planKey: 'player_monthly',
    source: 'paddle',
    externalRef: 'tx_b',
    currency: 'USD',
    now: NOW,
  })
  assert.ok(result)
  assert.equal(calls, 2)
  const active = (tables.player_passes ?? []).filter((row) => row.status === 'active')
  assert.equal(active.length, 1)
})

test('Team Yearly switched to Alliance Monthly converts value at the new daily rate', () => {
  const input = {
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() + 365 * DAY_MS).toISOString(),
    plan: 'team_yearly',
    maxTeams: 1,
    newPlan: 'alliance_monthly' as const,
    currency: 'INR' as const,
    now: NOW,
  }
  const term = stackedGuildTerm(input)
  assert.equal(term.plan, 'alliance_monthly')
  assert.equal(term.maxTeams, UNLIMITED_TEAMS)
  const days = (Date.parse(term.premiumEndsAt!) - NOW.getTime()) / DAY_MS
  assert.ok(Math.abs(days - (2499 + 449) / (449 / 30)) < 0.001)

  const preview = previewGuildPlanChange(input)
  assert.equal(preview.active, true)
  assert.equal(preview.changesPlan, true)
  assert.equal(preview.changesCapacity, true)
  assert.equal(preview.endsEarlier, true)
  assert.equal(preview.noChange, false)
  assert.equal(planChangeGuard(preview, false)?.code, PLAN_CHANGE_CONFIRMATION_CODE)
  assert.equal(planChangeGuard(preview, true), null)
})

test('Alliance Yearly switched to Team Monthly downgrades immediately and extends days', () => {
  const input = {
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() + 365 * DAY_MS).toISOString(),
    plan: 'alliance_yearly',
    maxTeams: UNLIMITED_TEAMS,
    newPlan: 'team_monthly' as const,
    currency: 'INR' as const,
    now: NOW,
  }
  const term = stackedGuildTerm(input)
  assert.equal(term.plan, 'team_monthly')
  assert.equal(term.maxTeams, 1)
  const days = (Date.parse(term.premiumEndsAt!) - NOW.getTime()) / DAY_MS
  assert.ok(Math.abs(days - (3499 + 299) / (299 / 30)) < 0.001)

  const preview = previewGuildPlanChange(input)
  assert.equal(preview.changesPlan, true)
  assert.equal(preview.changesCapacity, true)
  assert.equal(preview.endsEarlier, false)
  assert.equal(planChangeGuard(preview, false)?.code, PLAN_CHANGE_CONFIRMATION_CODE)
})

test('renewing the current plan adds the full period without a change confirmation', () => {
  const input = {
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() + 10 * DAY_MS).toISOString(),
    plan: 'team_yearly' as const,
    maxTeams: 1,
    newPlan: 'team_yearly' as const,
    currency: 'INR' as const,
    now: NOW,
  }
  const term = stackedGuildTerm(input)
  assert.equal(term.premiumEndsAt, new Date(NOW.getTime() + 375 * DAY_MS).toISOString())
  const preview = previewGuildPlanChange(input)
  assert.equal(preview.changesPlan, false)
  assert.equal(preview.changesCapacity, false)
  assert.equal(preview.endsEarlier, false)
  assert.equal(planChangeGuard(preview, false), null)
})

test('a lifetime grant that already covers the chosen plan is never charged', () => {
  const preview = previewGuildPlanChange({
    premiumStatus: 'premium',
    premiumEndsAt: null,
    plan: 'elite_yearly',
    maxTeams: UNLIMITED_TEAMS,
    newPlan: 'team_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(preview.term.lifetime, true)
  assert.equal(preview.noChange, true)
  assert.equal(planChangeGuard(preview, true)?.status, 409)
})

test('an expired term starts fresh with no change confirmation', () => {
  const preview = previewGuildPlanChange({
    premiumStatus: 'premium',
    premiumEndsAt: new Date(NOW.getTime() - DAY_MS).toISOString(),
    plan: 'alliance_yearly',
    maxTeams: UNLIMITED_TEAMS,
    newPlan: 'team_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(preview.active, false)
  assert.equal(planChangeGuard(preview, false), null)
})

test('Yearly Player Pass switched to Monthly shortens the pass and needs confirmation', () => {
  const input = {
    activePasses: [
      pass({ id: 1, kind: 'player_yearly', expires_at: new Date(NOW.getTime() + 365 * DAY_MS).toISOString() }),
    ],
    newPlan: 'player_monthly' as const,
    currency: 'INR' as const,
    now: NOW,
  }
  const preview = previewPassPurchase(input)
  const days = (Date.parse(preview.window.expiresAt!) - NOW.getTime()) / DAY_MS
  assert.ok(Math.abs(days - (699 + 99) / (99 / 30)) < 0.001)
  assert.equal(preview.active, true)
  assert.equal(preview.changesPlan, true)
  assert.equal(preview.endsEarlier, true)
  assert.equal(passChangeGuard(preview, false)?.code, PLAN_CHANGE_CONFIRMATION_CODE)
  assert.equal(passChangeGuard(preview, true), null)
})

test('Monthly Player Pass switched to Yearly needs confirmation but ends later', () => {
  const preview = previewPassPurchase({
    activePasses: [
      pass({ id: 1, kind: 'player_monthly', expires_at: new Date(NOW.getTime() + 30 * DAY_MS).toISOString() }),
    ],
    newPlan: 'player_yearly',
    currency: 'INR',
    now: NOW,
  })
  const days = (Date.parse(preview.window.expiresAt!) - NOW.getTime()) / DAY_MS
  assert.ok(Math.abs(days - (99 + 699) / (699 / 365)) < 0.001)
  assert.equal(preview.changesPlan, true)
  assert.equal(preview.endsEarlier, false)
  assert.equal(passChangeGuard(preview, false)?.code, PLAN_CHANGE_CONFIRMATION_CODE)
})

test('renewing the same Player Pass adds the period without a confirmation', () => {
  const preview = previewPassPurchase({
    activePasses: [
      pass({ id: 1, kind: 'player_yearly', expires_at: new Date(NOW.getTime() + 10 * DAY_MS).toISOString() }),
    ],
    newPlan: 'player_yearly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(preview.changesPlan, false)
  assert.equal(preview.endsEarlier, false)
  assert.equal(passChangeGuard(preview, false), null)
})

test('a lifetime Player Pass purchase is blocked before payment', () => {
  const preview = previewPassPurchase({
    activePasses: [pass({ id: 1, kind: 'player_yearly', expires_at: null })],
    newPlan: 'player_monthly',
    currency: 'INR',
    now: NOW,
  })
  assert.equal(preview.noChange, true)
  assert.equal(passChangeGuard(preview, true)?.status, 409)
})
