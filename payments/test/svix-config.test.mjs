// Outbound webhooks are optional: payments must start and book money without
// Svix, and a half-configured pair must fail at startup instead of quietly
// dropping every customer notification.

import test from 'node:test'
import assert from 'node:assert/strict'

import { loadConfig } from '../src/config.mjs'

function baseEnv(overrides = {}) {
  return {
    DATABASE_URL: 'postgres://app:secret@127.0.0.1:5432/payments',
    PAYMENTS_API_TOKEN: 'test-api-token',
    STRIPE_SECRET_KEY: 'sk_test_abcdefgh',
    STRIPE_WEBHOOK_SECRET: 'whsec_abcdefgh',
    NOWPAYMENTS_API_KEY: 'np-api-key-stub',
    NOWPAYMENTS_IPN_SECRET: 'np-ipn-secret-stub',
    NOWPAYMENTS_EMAIL: 'ops@example.com',
    NOWPAYMENTS_PASSWORD: 'example-password',
    ...overrides,
  }
}

test('outbound webhooks stay optional', () => {
  const config = loadConfig(baseEnv())
  assert.equal(config.svix.apiKey, '')
  assert.equal(config.svix.appId, '')
  // EU is the project default; the SDK's own default (US) would reject EU keys.
  assert.equal(config.svix.serverUrl, 'https://api.eu.svix.com')
})

test('a Svix key without an application id fails at startup', () => {
  assert.throws(
    () => loadConfig(baseEnv({ SVIX_API_KEY: 'dummy-svix-api-key' })),
    /SVIX_APP_ID is required when SVIX_API_KEY is set/,
  )
  const config = loadConfig(baseEnv({ SVIX_API_KEY: ' dummy-svix-api-key ', SVIX_APP_ID: 'test-application' }))
  assert.equal(config.svix.apiKey, 'dummy-svix-api-key')
  assert.equal(config.svix.appId, 'test-application')
})

test('the Svix region is configurable and malformed URLs fail at startup', () => {
  const us = loadConfig(baseEnv({ SVIX_SERVER_URL: 'https://api.us.svix.com/' }))
  assert.equal(us.svix.serverUrl, 'https://api.us.svix.com')

  assert.throws(
    () => loadConfig(baseEnv({ SVIX_SERVER_URL: 'not-a-url' })),
    /SVIX_SERVER_URL must be an absolute URL/,
  )
})
