import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { verifyPaddleSignature, paddlePlanFromCustomData, passExpiry } from '../lib/paddle.ts'

test('accepts a valid signature and rejects tampering/stale shape', () => {
  const body = '{"event_type":"transaction.completed"}'
  const ts = '1700000000'
  const secret = 'test_secret'
  const h1 = createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')
  assert.equal(verifyPaddleSignature(body, `ts=${ts};h1=${h1}`, secret), true)
  assert.equal(verifyPaddleSignature(body, `ts=${ts};h1=${'0'.repeat(64)}`, secret), false)
  assert.equal(verifyPaddleSignature(body, null, secret), false)
})

test('custom_data maps a plan and discord id', () => {
  assert.deepEqual(
    paddlePlanFromCustomData({ plan_key: 'player_yearly', discord_id: '123456789012345678' }),
    { planKey: 'player_yearly', discordId: '123456789012345678' },
  )
  assert.equal(paddlePlanFromCustomData({ plan_key: 'nope', discord_id: '1' }), null)
  assert.equal(paddlePlanFromCustomData({ plan_key: 'player_monthly' }), null)
})

test('pass expiry follows the plan rules', () => {
  const start = new Date('2030-01-01T00:00:00Z')
  assert.equal(passExpiry('player_monthly', start).toISOString(), '2030-01-31T00:00:00.000Z')
  assert.equal(passExpiry('player_yearly', start).toISOString(), '2031-01-01T00:00:00.000Z')
})
