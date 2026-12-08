import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isPlayerOrderId,
  parsePlayerOrderId,
  playerAmount,
  playerOrderId,
} from '../lib/player-cashfree.ts'

test('player order ids round-trip the plan and Discord id', () => {
  const id = playerOrderId('123456789012345678', 'player_yearly', 1_700_000_000_000)
  assert.match(id, /^p123456789012345678_py_[a-z0-9]+$/)
  assert.deepEqual(parsePlayerOrderId(id), {
    discordId: '123456789012345678',
    planKey: 'player_yearly',
  })
  assert.equal(isPlayerOrderId(id), true)

  const monthly = playerOrderId('123456789012345678', 'player_monthly')
  assert.deepEqual(parsePlayerOrderId(monthly), {
    discordId: '123456789012345678',
    planKey: 'player_monthly',
  })
})

test('server-plan and malformed order ids are not player orders', () => {
  assert.equal(parsePlayerOrderId('g100_st_abc'), null)
  assert.equal(parsePlayerOrderId('p12_py_abc'), null)
  assert.equal(parsePlayerOrderId('p123456789012345678_xx_abc'), null)
  assert.equal(parsePlayerOrderId(''), null)
  assert.equal(isPlayerOrderId('g100_st_abc'), false)
})

test('player order ids refuse an invalid Discord id', () => {
  assert.throws(() => playerOrderId('not-an-id', 'player_monthly'))
})

test('amounts come from the published catalogue', () => {
  assert.equal(playerAmount('player_monthly', 'INR'), 99)
  assert.equal(playerAmount('player_yearly', 'INR'), 699)
  assert.equal(playerAmount('player_monthly', 'USD'), 1.99)
  assert.equal(playerAmount('player_yearly', 'USD'), 14.99)
})
