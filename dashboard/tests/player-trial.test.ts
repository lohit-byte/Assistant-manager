import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TRIAL_DAYS,
  buildTrialPass,
  isPassActive,
  isTrialPass,
  trialDaysLeft,
  trialExternalRef,
} from '../lib/player-trial.ts'

test('trial external ref is namespaced per Discord id', () => {
  assert.equal(trialExternalRef('123456789012345678'), 'trial:123456789012345678')
  // Discord ids arrive as strings from the session; formatting strays are stripped.
  assert.equal(trialExternalRef(' 123456789012345678 '), 'trial:123456789012345678')
})

test('trial pass row is a 14-day manual player_monthly pass', () => {
  const start = new Date('2030-01-01T00:00:00Z')
  assert.equal(TRIAL_DAYS, 14)
  assert.deepEqual(buildTrialPass('123456789012345678', start), {
    discord_id: '123456789012345678',
    kind: 'player_monthly',
    status: 'active',
    source: 'manual',
    external_ref: 'trial:123456789012345678',
    starts_at: '2030-01-01T00:00:00.000Z',
    expires_at: '2030-01-15T00:00:00.000Z',
  })
})

test('isTrialPass recognises only manual trial rows', () => {
  assert.equal(isTrialPass({ source: 'manual', external_ref: 'trial:123' }), true)
  assert.equal(isTrialPass({ source: 'paddle', external_ref: 'trial:123' }), false)
  assert.equal(isTrialPass({ source: 'cashfree', external_ref: 'trial:123' }), false)
  assert.equal(isTrialPass({ source: 'manual', external_ref: 'order:123' }), false)
  assert.equal(isTrialPass({ source: 'manual', external_ref: null }), false)
})

test('isPassActive respects status, expiry and unreadable dates', () => {
  const now = new Date('2030-01-04T00:00:00Z')
  const pass = (status: string, expires_at: string | null) =>
    ({ kind: 'player_monthly', source: 'manual', external_ref: null, status, starts_at: '', expires_at }) as {
      kind: 'player_monthly'
      source: 'manual'
      external_ref: null
      status: 'active' | 'expired' | 'revoked'
      starts_at: string
      expires_at: string | null
    }

  assert.equal(isPassActive(pass('active', null), now), true)
  assert.equal(isPassActive(pass('active', '2030-01-05T00:00:00Z'), now), true)
  assert.equal(isPassActive(pass('active', '2030-01-03T00:00:00Z'), now), false)
  assert.equal(isPassActive(pass('revoked', '2030-01-05T00:00:00Z'), now), false)
  assert.equal(isPassActive(pass('expired', null), now), false)
  assert.equal(isPassActive(pass('active', 'not-a-date'), now), false)
})

test('trialDaysLeft counts whole days left and clamps at zero', () => {
  const now = new Date('2030-01-01T12:00:00Z')
  assert.equal(trialDaysLeft('2030-01-15T12:00:00Z', now), 14)
  assert.equal(trialDaysLeft('2030-01-15T00:00:00Z', now), 14)
  assert.equal(trialDaysLeft('2030-01-02T00:00:00Z', now), 1)
  assert.equal(trialDaysLeft('2030-01-01T13:00:00Z', now), 1)
  assert.equal(trialDaysLeft('2030-01-01T11:00:00Z', now), 0)
  assert.equal(trialDaysLeft('2029-12-01T00:00:00Z', now), 0)
  assert.equal(trialDaysLeft(null, now), null)
  assert.equal(trialDaysLeft(undefined, now), null)
  assert.equal(trialDaysLeft('not-a-date', now), null)
})
