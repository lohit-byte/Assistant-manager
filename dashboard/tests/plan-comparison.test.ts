import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FREE_PLAN,
  PLAN_COMPARISON,
  SERVER_COMPARISON,
  SERVER_PLAN_IDS,
  serverPlan,
  serverPlanId,
} from '../lib/plan-comparison.ts'
import { PRICING_PLANS } from '../lib/pricing.ts'

test('free plan keeps tracking, reminders, setup, aliases and one team', () => {
  const words = FREE_PLAN.bullets.join(' ').toLowerCase()
  for (const term of ['war board', 'setup', 'aliases', '1 team', 'reminders']) {
    assert.ok(words.includes(term), `missing ${term}`)
  }
})

test('war reminders are free while live board and other automations stay paid', () => {
  const automations = SERVER_COMPARISON.find((group) => group.title === 'Automations')
  assert.ok(automations)
  const rows = new Map(automations.rows.map((row) => [row.label, row]))
  for (const label of ['War phase announcements', 'Missing-attack reminders']) {
    assert.equal(rows.get(label)?.free, true, `${label} should be free`)
  }
  for (const label of ['Live war board refreshes', 'Absence exemptions and warnings', 'Race node tracking and nudges', 'Maze discount alerts']) {
    assert.equal(rows.get(label)?.free, false, `${label} should stay paid`)
  }
  for (const row of automations.rows) {
    assert.equal(row.team, true)
    assert.equal(row.alliance, true)
  }
})

test('team is one team and alliance is unlimited', () => {
  const teams = SERVER_COMPARISON.flatMap((group) => group.rows).find(
    (row) => row.label === 'Teams tracked',
  )
  assert.equal(teams?.free, '1')
  assert.equal(teams?.team, '1')
  assert.equal(teams?.alliance, 'Unlimited')
})

test('every server plan id resolves to a catalogue plan', () => {
  for (const id of SERVER_PLAN_IDS) {
    const plan = PRICING_PLANS.find((item) => item.id === id)
    assert.ok(plan, `missing ${id}`)
  }
})

test('billing cadences map to the catalogue monthly and yearly ids', () => {
  assert.equal(serverPlanId('team', 'month'), 'team_monthly')
  assert.equal(serverPlanId('team', 'year'), 'team_yearly')
  assert.equal(serverPlanId('alliance', 'month'), 'alliance_monthly')
  assert.equal(serverPlanId('alliance', 'year'), 'alliance_yearly')
  assert.equal(
    serverPlan('alliance', 'year').price.USD,
    PRICING_PLANS.find((item) => item.id === 'alliance_yearly')?.price.USD,
  )
})

test('the all-plan matrix covers Player Pass and marks server-only rows unavailable to it', () => {
  const rows = PLAN_COMPARISON.flatMap((group) => group.rows)
  const playerRows = rows.filter((row) => row.player === true)
  assert.ok(playerRows.length >= 4)
  for (const row of playerRows) {
    assert.equal(row.free, false, `${row.label} should not be free`)
    assert.equal(row.team, false, `${row.label} should not be in Team`)
    assert.equal(row.alliance, false, `${row.label} should not be in Alliance`)
  }
  const serverRows = rows.filter((row) => row.label === 'War phase announcements')
  assert.equal(serverRows.length, 1)
  assert.equal(serverRows[0].player, false)
})
