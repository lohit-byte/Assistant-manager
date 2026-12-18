import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getWarWindow } from '../lib/format.ts'
import type { War } from '../lib/types.ts'

const HOUR = 3_600_000

function war(patch: Partial<War> = {}): War {
  return {
    guild_id: '1',
    channel_id: '2',
    war_start: null,
    war_end: null,
    phase: null,
    missing_list: [],
    missing_excluded: [],
    absent_list: [],
    attack_counts: {},
    is_active: true,
    status_message_id: null,
    team_role_id: null,
    name: null,
    name_war_start: null,
    ...patch,
  }
}

test('a Legendary 72h war stays in defence past 24h and switches at 48h', () => {
  const now = Date.now()
  const start = new Date(now - 30 * HOUR)
  const end = new Date(start.getTime() + 72 * HOUR)

  const window = getWarWindow(
    war({ war_start: start.toISOString(), war_end: end.toISOString() }),
  )

  assert.equal(window.phase, 'defence')
  assert.equal(window.phaseEnd?.getTime(), start.getTime() + 48 * HOUR)
  assert.equal(window.warEnd?.getTime(), end.getTime())
  assert.equal(window.active, true)
})

test('a 72h war is in attack once the last 24h start', () => {
  const now = Date.now()
  const start = new Date(now - 50 * HOUR)
  const end = new Date(start.getTime() + 72 * HOUR)

  const window = getWarWindow(
    war({ war_start: start.toISOString(), war_end: end.toISOString() }),
  )

  assert.equal(window.phase, 'attack')
  assert.equal(window.phaseEnd?.getTime(), end.getTime())
})

test('rows without war_end keep the old fixed 48h timeline', () => {
  const now = Date.now()
  const start = new Date(now - 30 * HOUR)

  const window = getWarWindow(war({ war_start: start.toISOString() }))

  assert.equal(window.phase, 'attack')
  assert.equal(window.phaseEnd?.getTime(), start.getTime() + 48 * HOUR)
  assert.equal(window.warEnd?.getTime(), start.getTime() + 48 * HOUR)
})

test('war_end overrides the 48h default for an old-looking row', () => {
  const now = Date.now()
  const start = new Date(now - 37 * HOUR)
  const end = new Date(start.getTime() + 72 * HOUR)

  const window = getWarWindow(
    war({ war_start: start.toISOString(), war_end: end.toISOString() }),
  )

  assert.equal(window.phase, 'defence')
})

test('a war is ended at its stored war_end', () => {
  const now = Date.now()
  const start = new Date(now - 73 * HOUR)
  const end = new Date(start.getTime() + 72 * HOUR)

  const window = getWarWindow(
    war({ war_start: start.toISOString(), war_end: end.toISOString() }),
  )

  assert.equal(window.phase, 'ended')
  assert.equal(window.active, false)
})
