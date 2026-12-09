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

test('checkout creates a Paddle transaction without overriding the checkout URL', async () => {
  const { createPaddleCheckout } = await import('../lib/paddle.ts')
  const saved = {
    PADDLE_WEBHOOK_SECRET: process.env.PADDLE_WEBHOOK_SECRET,
    PADDLE_API_KEY: process.env.PADDLE_API_KEY,
    PADDLE_PRICE_PLAYER_MONTHLY: process.env.PADDLE_PRICE_PLAYER_MONTHLY,
    PADDLE_ENV: process.env.PADDLE_ENV,
  }
  process.env.PADDLE_WEBHOOK_SECRET = 'test_secret'
  process.env.PADDLE_API_KEY = 'test_key'
  process.env.PADDLE_PRICE_PLAYER_MONTHLY = 'pri_test_monthly'
  process.env.PADDLE_ENV = 'sandbox'

  const requests: { url: string; body: Record<string, unknown> }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return new Response(
      JSON.stringify({
        data: { id: 'txn_test', checkout: { url: 'https://checkout.example/txn_test' } },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as typeof fetch

  try {
    const result = await createPaddleCheckout({
      planKey: 'player_monthly',
      discordId: '123456789012345678',
    })

    assert.deepEqual(result, {
      transactionId: 'txn_test',
      url: 'https://checkout.example/txn_test',
    })
    assert.equal(requests.length, 1)
    assert.match(requests[0].url, /sandbox-api\.paddle\.com\/transactions$/)
    // Sending `checkout.url` makes Paddle return our return URL as the checkout
    // page, so the browser bounces back instead of opening the payment form.
    assert.equal('checkout' in requests[0].body, false)
    assert.deepEqual(requests[0].body.custom_data, {
      plan_key: 'player_monthly',
      discord_id: '123456789012345678',
    })
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('guild purchase intent refuses an unsigned or tampered custom_data', async () => {
  const { signGuildPurchase, verifyGuildPurchase } = await import('../lib/paddle.ts')
  const saved = process.env.PADDLE_WEBHOOK_SECRET
  process.env.PADDLE_WEBHOOK_SECRET = 'test_secret'
  const now = Date.UTC(2030, 0, 1)
  try {
    const buyer = '987654321098765432'
    const intent = signGuildPurchase('123456789012345678', 'pro_monthly', buyer, now)
    assert.deepEqual(verifyGuildPurchase({ ...intent }, now), {
      guildId: '123456789012345678',
      planId: 'pro_monthly',
      discordId: buyer,
    })

    // The browser can change customData, so every field is covered by the HMAC.
    assert.equal(verifyGuildPurchase({ ...intent, guildId: '999999999999999999' }, now), null)
    assert.equal(verifyGuildPurchase({ ...intent, planId: 'elite_yearly' }, now), null)
    assert.equal(verifyGuildPurchase({ ...intent, discordId: '111111111111111111' }, now), null)
    assert.equal(verifyGuildPurchase({ ...intent, ts: now - 1 }, now), null)
    assert.equal(verifyGuildPurchase({ ...intent, sig: 'AAAA' }, now), null)
    assert.equal(
      verifyGuildPurchase({ guildId: intent.guildId, planId: intent.planId, discordId: buyer }, now),
      null,
    )
    assert.equal(verifyGuildPurchase({ ...intent }, now + 25 * 60 * 60 * 1000), null)
  } finally {
    if (saved === undefined) delete process.env.PADDLE_WEBHOOK_SECRET
    else process.env.PADDLE_WEBHOOK_SECRET = saved
  }
})
