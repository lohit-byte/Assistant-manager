import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectivePlanStatus } from '../lib/plans.ts'

const NOW = new Date('2026-12-24T12:00:00Z')

test('active trial and paid terms keep their own status', () => {
  assert.equal(
    effectivePlanStatus({ premium_status: 'trial', trial_ends_at: '2026-12-25T12:00:00Z' }, NOW),
    'trial',
  )
  assert.equal(
    effectivePlanStatus({ premium_status: 'premium', premium_ends_at: '2026-12-25T12:00:00Z' }, NOW),
    'premium',
  )
  assert.equal(effectivePlanStatus({ premium_status: 'premium', premium_ends_at: null }, NOW), 'premium')
})

test('an ended trial or paid term falls back to the free plan', () => {
  assert.equal(
    effectivePlanStatus({ premium_status: 'trial', trial_ends_at: '2026-12-23T12:00:00Z' }, NOW),
    'expired',
  )
  assert.equal(
    effectivePlanStatus({ premium_status: 'premium', premium_ends_at: '2026-12-23T12:00:00Z' }, NOW),
    'expired',
  )
  assert.equal(effectivePlanStatus({ premium_status: 'expired' }, NOW), 'expired')
  assert.equal(effectivePlanStatus({}, NOW), 'expired')
})
