// Startup plausibility: wrong-but-present webhook secrets fail silently,
// so loadConfig rejects the mix-ups a format can catch.

import test from 'node:test'
import assert from 'node:assert/strict'

import { loadConfig } from '../src/config.mjs'

function baseEnv(overrides = {}) {
  return {
    DATABASE_URL: 'postgres://app:secret@127.0.0.1:5432/payments',
    PAYMENTS_API_TOKEN: 'test-api-token',
    STRIPE_SECRET_KEY: 'sk_test_lowentropy',
    STRIPE_WEBHOOK_SECRET: 'whsec_lowentropy',
    NOWPAYMENTS_API_KEY: 'np-api-key-example',
    NOWPAYMENTS_IPN_SECRET: 'np-ipn-secret-example',
    NOWPAYMENTS_EMAIL: 'ops@example.com',
    NOWPAYMENTS_PASSWORD: 'example-password',
    ...overrides,
  }
}

test('a well-formed environment loads', () => {
  const config = loadConfig(baseEnv())
  assert.equal(config.stripe.webhookSecret, 'whsec_lowentropy')
  assert.equal(config.nowpayments.ipnSecret, 'np-ipn-secret-example')
})

test('the dispute fee defaults to 2000 cents', () => {
  assert.equal(loadConfig(baseEnv()).stripe.disputeFeeCents, 2000)
})

test('the dispute fee accepts 0 to disable and rejects negatives', () => {
  assert.equal(loadConfig(baseEnv({ STRIPE_DISPUTE_FEE_CENTS: '0' })).stripe.disputeFeeCents, 0)
  assert.throws(() => loadConfig(baseEnv({ STRIPE_DISPUTE_FEE_CENTS: '-1' })), /STRIPE_DISPUTE_FEE_CENTS/)
})

test('missing secrets still fail loudly', () => {
  assert.throws(() => loadConfig(baseEnv({ STRIPE_WEBHOOK_SECRET: '' })), /missing environment variables/)
})

test('an unusually-formed but long endpoint secret still loads', () => {
  // The check must never block a real secret: charset stays open on purpose.
  const config = loadConfig(baseEnv({ STRIPE_WEBHOOK_SECRET: 'whsec_ab+cd/ef=gh' }))
  assert.equal(config.stripe.webhookSecret, 'whsec_ab+cd/ef=gh')
})

test('a webhook secret in the key field is rejected', () => {
  assert.throws(
    () => loadConfig(baseEnv({ STRIPE_SECRET_KEY: 'whsec_lowentropy' })),
    /STRIPE_SECRET_KEY must be a Stripe secret key/,
  )
})

test('a truncated secret key is rejected', () => {
  assert.throws(() => loadConfig(baseEnv({ STRIPE_SECRET_KEY: 'sk_test_' })), /STRIPE_SECRET_KEY/)
  assert.throws(() => loadConfig(baseEnv({ STRIPE_SECRET_KEY: 'sk_test_abc' })), /STRIPE_SECRET_KEY/)
})

test('an unusually-formed but long secret key still loads', () => {
  // Same rule as the webhook secret: charset stays open on purpose.
  const config = loadConfig(baseEnv({ STRIPE_SECRET_KEY: 'sk_live_abc+def/ghi=jkl12345678' }))
  assert.equal(config.stripe.secretKey, 'sk_live_abc+def/ghi=jkl12345678')
})

test('a Stripe API key in the webhook field is rejected', () => {
  assert.throws(
    () => loadConfig(baseEnv({ STRIPE_WEBHOOK_SECRET: 'sk_test_lowentropy' })),
    /STRIPE_WEBHOOK_SECRET must be a Stripe endpoint secret/,
  )
})

test('a truncated endpoint secret is rejected', () => {
  assert.throws(() => loadConfig(baseEnv({ STRIPE_WEBHOOK_SECRET: 'whsec_' })), /STRIPE_WEBHOOK_SECRET/)
  assert.throws(() => loadConfig(baseEnv({ STRIPE_WEBHOOK_SECRET: 'whsec_abc' })), /STRIPE_WEBHOOK_SECRET/)
})

test('an IPN secret identical to the API key is rejected', () => {
  assert.throws(
    () => loadConfig(baseEnv({ NOWPAYMENTS_IPN_SECRET: 'np-api-key-example' })),
    /NOWPAYMENTS_IPN_SECRET must differ from NOWPAYMENTS_API_KEY/,
  )
})
