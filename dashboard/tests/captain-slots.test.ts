import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { TeamCaptain } from '../lib/types.ts'

/**
 * `lib/data.ts` and `lib/setup.ts` import their siblings without file extensions (the Next
 * bundler resolves them); Node's built-in type stripping does not. The resolver shim is
 * registered before the dynamic imports, so the real functions run instead of a fixture.
 */
type SetupModule = typeof import('../lib/setup.ts')
type DataModule = typeof import('../lib/data.ts')

let setup: SetupModule
let data: DataModule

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
          return nextResolve(specifier + '.ts', context)
        }
        throw error
      }
    },
  })
  setup = await import('../lib/setup.ts')
  data = await import('../lib/data.ts')
})

/* ------------------------------------------------------- constants and types */

test('captain slot constants match the approved model', () => {
  assert.deepEqual([...setup.CAPTAIN_SLOTS], ['lead', 'co_lead', 'helper'])
  assert.deepEqual(setup.CAPTAIN_SLOT_LABELS, {
    lead: 'Lead',
    co_lead: 'Co-lead',
    helper: 'Helper',
  })
  assert.deepEqual(setup.CAPTAIN_SLOT_LIMITS, { lead: 1, co_lead: 3, helper: 1 })
  assert.equal(setup.MAX_TEAM_CAPTAINS, 5)
  assert.equal(setup.isCaptainSlot('lead'), true)
  assert.equal(setup.isCaptainSlot('co_lead'), true)
  assert.equal(setup.isCaptainSlot('helper'), true)
  assert.equal(setup.isCaptainSlot('captain'), false)
  assert.equal(setup.isCaptainSlot(null), false)
  assert.equal(setup.isCaptainSlot(undefined), false)
})

test('TeamCaptain accepts every slot, a null slot and the pre-migration row shape', () => {
  const lead: TeamCaptain = { team_id: 1, discord_id: '111', slot: 'lead', created_at: null }
  const coLead: TeamCaptain = { team_id: 1, discord_id: '222', slot: 'co_lead', created_at: null }
  const helper: TeamCaptain = { team_id: 1, discord_id: '333', slot: 'helper', created_at: null }
  const backfilled: TeamCaptain = { team_id: 1, discord_id: '444', slot: null, created_at: null }
  const preMigration: TeamCaptain = { team_id: 1, discord_id: '555', created_at: null }

  assert.deepEqual(
    [lead.slot, coLead.slot, helper.slot, backfilled.slot, preMigration.slot],
    ['lead', 'co_lead', 'helper', null, undefined],
  )
})

/* ------------------------------------------------------------- pure helpers */

test('slotCounts counts each slot and treats a missing slot as Co-lead', () => {
  assert.deepEqual(setup.slotCounts([]), { lead: 0, co_lead: 0, helper: 0 })
  assert.deepEqual(
    setup.slotCounts([
      { discord_id: '1', slot: 'lead' },
      { discord_id: '2', slot: 'co_lead' },
      { discord_id: '3', slot: 'co_lead' },
      { discord_id: '4', slot: 'helper' },
    ]),
    { lead: 1, co_lead: 2, helper: 1 },
  )
  // A row read before the Phase 3 migration has no slot column: it counts as a Co-lead.
  assert.deepEqual(
    setup.slotCounts([
      { discord_id: '1' },
      { discord_id: '2', slot: null },
      { discord_id: '3', slot: 'not-a-slot' },
    ]),
    { lead: 0, co_lead: 3, helper: 0 },
  )
})

test('effectiveCaptainSlot never returns an unknown label', () => {
  assert.equal(setup.effectiveCaptainSlot({ slot: 'lead' }), 'lead')
  assert.equal(setup.effectiveCaptainSlot({ slot: 'helper' }), 'helper')
  assert.equal(setup.effectiveCaptainSlot({ slot: null }), 'co_lead')
  assert.equal(setup.effectiveCaptainSlot({}), 'co_lead')
  assert.equal(setup.effectiveCaptainSlot(null), 'co_lead')
})

/* ------------------------------------------------------ slot validation rules */

type Slot = 'lead' | 'co_lead' | 'helper'

const captain = (discordId: string, slot?: Slot | null) => ({
  discord_id: discordId,
  ...(slot === undefined ? {} : { slot }),
})

test('captainSlotError fills empty slots', () => {
  assert.equal(setup.captainSlotError([], 'lead'), null)
  assert.equal(setup.captainSlotError([], 'co_lead'), null)
  assert.equal(setup.captainSlotError([], 'helper'), null)
})

test('captainSlotError enforces one Lead, three Co-leads and one Helper', () => {
  const leadTaken = [captain('1', 'lead')]
  assert.match(setup.captainSlotError(leadTaken, 'lead', '2') ?? '', /Lead slot is already filled/)
  assert.match(setup.captainSlotError(leadTaken, 'lead') ?? '', /Lead slot is already filled/)
  assert.match(
    setup.captainSlotError(leadTaken, 'lead') ?? '',
    /one Lead, three Co-leads and one Helper/,
  )

  const coLeadsTaken = [captain('1', 'co_lead'), captain('2', 'co_lead'), captain('3', 'co_lead')]
  assert.match(
    setup.captainSlotError(coLeadsTaken, 'co_lead', '4') ?? '',
    /Co-lead slots are already filled/,
  )
  assert.equal(setup.captainSlotError(coLeadsTaken, 'co_lead', '2'), null) // already a Co-lead
  assert.equal(setup.captainSlotError(coLeadsTaken, 'lead', '4'), null) // the Lead slot is free

  const helperTaken = [captain('1', 'helper')]
  assert.match(
    setup.captainSlotError(helperTaken, 'helper', '2') ?? '',
    /Helper slot is already filled/,
  )
})

test('captainSlotError treats re-adding an existing captain as a no-op', () => {
  const full = [
    captain('1', 'lead'),
    captain('2', 'co_lead'),
    captain('3', 'co_lead'),
    captain('4', 'co_lead'),
    captain('5', 'helper'),
  ]
  assert.equal(setup.captainSlotError(full, 'lead', '1'), null)
  assert.equal(setup.captainSlotError(full, 'helper', '5'), null)
  assert.equal(setup.captainSlotError(full, 'co_lead', '<@3>'), null) // mention form, same person
  // Moving a Co-lead into the occupied Lead slot is refused.
  assert.match(setup.captainSlotError(full, 'lead', '2') ?? '', /Lead slot is already filled/)
  // Unknown person cannot be added while all five slots are used.
  assert.match(
    setup.captainSlotError(full, 'co_lead', '9') ?? '',
    /Co-lead slots are already filled/,
  )
  assert.match(setup.captainSlotError(full, 'helper', '9') ?? '', /Helper slot is already filled/)
  assert.match(setup.captainSlotError(full, 'lead', '9') ?? '', /Lead slot is already filled/)
})

test('captainSlotError counts a changed captain out of the old slot', () => {
  const full = [
    captain('1', 'lead'),
    captain('2', 'co_lead'),
    captain('3', 'co_lead'),
    captain('4', 'co_lead'),
    captain('5', 'helper'),
  ]
  // Moving the Lead to Helper would collide with the existing Helper.
  assert.match(setup.captainSlotError(full, 'helper', '1') ?? '', /Helper slot is already filled/)
  // Moving the Helper to Lead would collide with the existing Lead.
  assert.match(setup.captainSlotError(full, 'lead', '5') ?? '', /Lead slot is already filled/)

  const leadFree = [captain('1', 'co_lead'), captain('2', 'helper')]
  assert.equal(setup.captainSlotError(leadFree, 'lead', '1'), null)
  // That person is counted out of Co-lead, so a new Co-lead still fits (2 of 3 left).
  assert.equal(setup.captainSlotError(leadFree, 'co_lead', '3'), null)
})

test('captainSlotError caps a team at five captains in total', () => {
  // Pre-migration rows all read as Co-leads: the Lead slot looks free but the team is full.
  const fiveNullSlots = ['1', '2', '3', '4', '5'].map((id) => captain(id))
  assert.match(setup.captainSlotError(fiveNullSlots, 'helper', '6') ?? '', /up to 5 staff/)
  // Changing the slot of somebody already on the team does not hit the total cap.
  assert.equal(setup.captainSlotError(fiveNullSlots, 'lead', '1'), null)
})

test('captainSlotError rejects an unknown slot at runtime', () => {
  assert.match(
    setup.captainSlotError([], 'captain' as never) ?? '',
    /Pick a captain slot: Lead, Co-lead or Helper/,
  )
})

/* ------------------------------------------------- data-layer slot handling */

interface RecordedCall {
  table: string
  op: 'select' | 'insert' | 'upsert' | 'update' | 'delete'
  select?: string
  in?: { column: string; values: unknown[] }
  eq: Record<string, unknown>
  payload?: unknown
}

type Handler = (call: RecordedCall) => {
  data?: unknown
  error?: { code?: string; message?: string; details?: string | null } | null
}

/**
 * Minimal Supabase stub: records each builder call and answers through `handler`. Only the
 * methods the captain functions use exist, so an accidental new query fails the test loudly.
 */
function fakeClient(handler: Handler) {
  const calls: RecordedCall[] = []
  const client = {
    from(table: string) {
      const call: RecordedCall = { table, op: 'select', eq: {} }
      let recorded = false
      const finish = () => {
        if (!recorded) {
          recorded = true
          calls.push(call)
        }
        return handler(call)
      }
      const builder = {
        select(columns: string) {
          call.op = 'select'
          call.select = columns
          return builder
        },
        insert(payload: unknown) {
          call.op = 'insert'
          call.payload = payload
          return builder
        },
        upsert(payload: unknown) {
          call.op = 'upsert'
          call.payload = payload
          return builder
        },
        update(payload: unknown) {
          call.op = 'update'
          call.payload = payload
          return builder
        },
        delete() {
          call.op = 'delete'
          return builder
        },
        in(column: string, values: unknown[]) {
          call.in = { column, values }
          return builder
        },
        eq(column: string, value: unknown) {
          call.eq[column] = value
          return builder
        },
        then(resolve: (value: unknown) => unknown, reject: (reason?: unknown) => unknown) {
          return Promise.resolve(finish()).then(resolve, reject)
        },
      }
      return builder
    },
  }
  return { client: client as unknown as SupabaseClient, calls }
}

const USER = '111111111111111111'
const OTHER_USER = '222222222222222222'

test('listTeamCaptains selects slot and keeps snowflakes as text', async () => {
  const { client, calls } = fakeClient((call) => {
    if (call.table === 'team_captains' && call.op === 'select') {
      return {
        data: [{ team_id: 1, discord_id: 111, discord_id_text: USER, slot: 'lead', created_at: null }],
        error: null,
      }
    }
    return { data: null, error: null }
  })

  const captains = await data.listTeamCaptains(client, [1])
  assert.equal(captains.length, 1)
  assert.equal(captains[0].slot, 'lead')
  assert.equal(captains[0].discord_id, USER)
  assert.match(calls[0].select ?? '', /slot/)
})

test('listTeamCaptains retries without slot on 42703 and maps null (pre-migration)', async () => {
  const { client, calls } = fakeClient((call) => {
    if (call.table === 'team_captains' && call.op === 'select') {
      if (call.select?.includes('slot')) {
        return {
          data: null,
          error: { code: '42703', message: 'column team_captains.slot does not exist' },
        }
      }
      return {
        data: [{ team_id: 1, discord_id: 111, discord_id_text: USER, created_at: null }],
        error: null,
      }
    }
    return { data: null, error: null }
  })

  const captains = await data.listTeamCaptains(client, [1])
  assert.equal(captains[0].slot, null)
  assert.equal(calls.length, 2)
  assert.match(calls[0].select ?? '', /slot/)
  assert.doesNotMatch(calls[1].select ?? '', /slot/)
})

test('listTeamCaptains still surfaces non-42703 errors', async () => {
  const { client } = fakeClient(() => ({
    data: null,
    error: { code: '42501', message: 'permission denied' },
  }))
  await assert.rejects(() => data.listTeamCaptains(client, [1]), /Could not load team captains/)
})

test('addTeamCaptain inserts the chosen slot', async () => {
  const { client, calls } = fakeClient((call) => {
    if (call.table === 'team_captains' && call.op === 'select') {
      return { data: [{ discord_id: USER, slot: 'lead' }], error: null }
    }
    return { data: null, error: null }
  })

  await data.addTeamCaptain(client, 'guild', 7, OTHER_USER, 'co_lead')
  const write = calls.find((call) => call.table === 'team_captains' && call.op === 'upsert')
  assert.deepEqual(write?.payload, { team_id: 7, discord_id: OTHER_USER, slot: 'co_lead' })
})

test('addTeamCaptain defaults to Co-lead and refuses an occupied slot before writing', async () => {
  const { client, calls } = fakeClient((call) => {
    if (call.table === 'team_captains' && call.op === 'select') {
      return { data: [{ discord_id: USER, slot: 'lead' }], error: null }
    }
    return { data: null, error: null }
  })

  await assert.rejects(
    () => data.addTeamCaptain(client, 'guild', 7, OTHER_USER, 'lead'),
    /Lead slot is already filled/,
  )
  assert.equal(
    calls.some((call) => call.table === 'team_captains' && call.op === 'upsert'),
    false,
  )
  // No slot argument means Co-lead, which is free here.
  await data.addTeamCaptain(client, 'guild', 7, OTHER_USER)
  const write = calls.find((call) => call.table === 'team_captains' && call.op === 'upsert')
  assert.equal((write?.payload as { slot?: string }).slot, 'co_lead')
})

test('addTeamCaptain falls back to a slot-less insert on 42703', async () => {
  const writes: RecordedCall[] = []
  const { client } = fakeClient((call) => {
    if (call.table === 'team_captains' && call.op === 'select') {
      if (call.select?.includes('slot')) {
        return {
          data: null,
          error: { code: '42703', message: 'column team_captains.slot does not exist' },
        }
      }
      return { data: [], error: null }
    }
    if (call.table === 'team_captains' && call.op === 'upsert') {
      writes.push(call)
      if ((call.payload as { slot?: string }).slot !== undefined) {
        return {
          data: null,
          error: { code: '42703', message: 'column team_captains.slot does not exist' },
        }
      }
    }
    return { data: null, error: null }
  })

  await data.addTeamCaptain(client, 'guild', 7, OTHER_USER, 'helper')
  assert.equal(writes.length, 2)
  assert.equal((writes[0].payload as { slot?: string }).slot, 'helper')
  assert.deepEqual(writes[1].payload, { team_id: 7, discord_id: OTHER_USER })
})

test('updateTeamCaptainSlot writes by team + discord id', async () => {
  const { client, calls } = fakeClient(() => ({ data: null, error: null }))
  await data.updateTeamCaptainSlot(client, 'guild', 7, `<@${USER}>`, 'co_lead')

  const write = calls.find((call) => call.table === 'team_captains' && call.op === 'update')
  assert.deepEqual(write?.payload, { slot: 'co_lead' })
  assert.equal(write?.eq.team_id, 7)
  assert.equal(write?.eq.discord_id, USER)
})

test('updateTeamCaptainSlot explains the migration on 42703', async () => {
  const { client } = fakeClient(() => ({
    data: null,
    error: { code: '42703', message: 'column "slot" of relation "team_captains" does not exist' },
  }))
  await assert.rejects(
    () => data.updateTeamCaptainSlot(client, 'guild', 7, USER, 'lead'),
    /team-captain-slots migration/,
  )
})

test('updateTeamCaptainSlot rejects an unknown slot and a bad id before writing', async () => {
  const { client, calls } = fakeClient(() => ({ data: null, error: null }))
  await assert.rejects(
    () => data.updateTeamCaptainSlot(client, 'guild', 7, USER, 'captain' as never),
    /Pick a captain slot/,
  )
  await assert.rejects(
    () => data.updateTeamCaptainSlot(client, 'guild', 7, '123', 'lead'),
    /valid Discord user ID/,
  )
  assert.equal(calls.length, 0)
})
