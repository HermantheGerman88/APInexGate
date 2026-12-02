// Metrics endpoint: Prometheus text format, counters from the request path,
// gauges live from the database. No provider keys, no real webhooks.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'

import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMetrics } from '../src/metrics.mjs'
import { OPS_ALERT_FAILURE_REASONS } from '../src/opsAlerts.mjs'
import { createAppServer } from '../src/server.mjs'

// The stub files all share this content; recorded rows with its checksum
// count as unchanged, rows with any other checksum count as drifted.
const MIGRATION_CONTENT = '-- test migration\n'
const contentChecksum = createHash('sha256').update(MIGRATION_CONTENT, 'utf8').digest('hex')
const WRONG_CHECKSUM = '0'.repeat(64)

function stubDb({ pending = 0, unbilled = 0, deferredOpen = 0, applied = [], drifted = [], appliedError = null } = {}) {
  return {
    async query(text) {
      if (String(text).includes('schema_migrations')) {
        if (appliedError) throw appliedError
        return {
          rows: [
            ...applied.map((version) => ({ version, checksum: contentChecksum })),
            ...drifted.map((version) => ({ version, checksum: WRONG_CHECKSUM })),
          ],
        }
      }
      return { rows: [{ pending_old: pending, unbilled_total: String(unbilled), deferred_open: deferredOpen }] }
    },
  }
}

// Own migration directory per test: file count is the assertion, so it must
// not depend on how many real files deploy/db holds.
function migrationDir(...files) {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-migrations-'))
  for (const file of files) writeFileSync(join(dir, file), MIGRATION_CONTENT)
  return dir
}

test('render emits HELP, TYPE and every series', async () => {
  const metrics = createMetrics({ migrationDir: migrationDir('001_a.sql', '002_b.sql', '003_c.sql') })
  metrics.countCheckout('stripe', 'created')
  metrics.countCheckout('stripe', 'created')
  metrics.countCheckout('nowpayments', 'reused')
  metrics.countWebhook('stripe', 'paid')
  metrics.countWebhook('stripe', 'duplicate')
  metrics.countUsageClamped('apinexgate')
  metrics.countUsageClamped('apinexgate')

  const text = await metrics.render(stubDb({ pending: 3, unbilled: 250, deferredOpen: 1, applied: ['001_a', '002_b'] }))
  assert.match(text, /^# HELP apinex_payments_checkout_total /m)
  assert.match(text, /^# TYPE apinex_payments_checkout_total counter$/m)
  assert.match(text, /^# TYPE apinex_payments_webhook_total counter$/m)
  assert.match(text, /^# TYPE apinex_payments_usage_clamped_total counter$/m)
  assert.match(text, /^# TYPE apinex_payments_pending_orders_old gauge$/m)
  assert.match(text, /^# TYPE apinex_payments_unbilled_cents gauge$/m)
  assert.match(text, /^# TYPE apinex_payments_deferred_refunds_open gauge$/m)
  assert.match(text, /^# TYPE apinex_payments_schema_pending_migrations gauge$/m)
  assert.match(text, /^# TYPE apinex_payments_schema_drifted_migrations gauge$/m)
  assert.match(text, /^apinex_payments_checkout_total\{provider="stripe",outcome="created"\} 2$/m)
  assert.match(text, /^apinex_payments_checkout_total\{provider="nowpayments",outcome="reused"\} 1$/m)
  assert.match(text, /^apinex_payments_webhook_total\{provider="stripe",result="duplicate"\} 1$/m)
  assert.match(text, /^apinex_payments_usage_clamped_total\{gateway="apinexgate"\} 2$/m)
  assert.match(text, /^apinex_payments_pending_orders_old 3$/m)
  assert.match(text, /^apinex_payments_unbilled_cents 250$/m)
  assert.match(text, /^apinex_payments_deferred_refunds_open 1$/m)
  assert.match(text, /^apinex_payments_schema_pending_migrations 1$/m)
  assert.match(text, /^apinex_payments_schema_drifted_migrations 0$/m)
  assert.ok(text.endsWith('\n'))
})

test('drifted counts recorded files with changed checksum, like migrate', async () => {
  const metrics = createMetrics({ migrationDir: migrationDir('001_a.sql', '002_b.sql', '003_c.sql') })
  const text = await metrics.render(stubDb({ applied: ['001_a'], drifted: ['002_b'] }))
  assert.match(text, /^apinex_payments_schema_pending_migrations 1$/m)
  assert.match(text, /^apinex_payments_schema_drifted_migrations 1$/m)
})

test('missing tracker table counts every file as pending, like migrate', async () => {
  const metrics = createMetrics({ migrationDir: migrationDir('001_a.sql', '002_b.sql') })
  const missingTable = Object.assign(new Error('relation "schema_migrations" does not exist'), { code: '42P01' })
  const text = await metrics.render(stubDb({ appliedError: missingTable }))
  assert.match(text, /^apinex_payments_schema_pending_migrations 2$/m)
  assert.match(text, /^apinex_payments_schema_drifted_migrations 0$/m)
})

test('any other schema lookup error fails the scrape loudly', async () => {
  const metrics = createMetrics({ migrationDir: migrationDir('001_a.sql') })
  await assert.rejects(metrics.render(stubDb({ appliedError: new Error('connection refused') })), /connection refused/)
})

test('label values are escaped', async () => {
  const metrics = createMetrics()
  metrics.countCheckout('stripe', 'we"ird\nx')
  const text = await metrics.render(stubDb())
  assert.match(text, /outcome="we\\"ird\\nx"/)
})

let app
let baseUrl
const behavior = {
  checkout: async () => ({ provider: 'stripe', reused: false }),
  webhook: async () => ({ result: 'paid' }),
  usage: async () => ({ accepted: 1, duplicates: 0, conflicts: 0, healed: 0, billedCents: 140, unbilledCents: 0 }),
}

before(async () => {
  const config = {
    port: 0,
    apiToken: 'test-metrics-token',
    gatewayApiToken: 'test-gateway-token',
    gatewayName: 'test-gateway',
    publicCheckoutPerMinute: 6,
    publicCheckoutPerEmailPerMinute: 3,
    publicStatusPerMinute: 120,
  }
  const service = {
    startCheckout: (body) => behavior.checkout(body),
    handleWebhook: (provider, event) => behavior.webhook(provider, event),
    ingestUsage: (body) => behavior.usage(body),
  }
  app = createAppServer({
    config,
    service,
    providers: { stripe: {} },
    db: stubDb({ pending: 7, unbilled: 99, deferredOpen: 2 }),
    logger: { info() {}, error() {} },
  })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${app.address().port}`
})

after(async () => {
  await new Promise((resolve) => app.close(resolve))
})

async function getMetrics() {
  const response = await fetch(`${baseUrl}/api/payments/metrics`)
  return { status: response.status, contentType: response.headers.get('content-type'), text: await response.text() }
}

test('GET /api/payments/metrics answers in exposition format', async () => {
  const { status, contentType, text } = await getMetrics()
  assert.equal(status, 200)
  assert.match(contentType, /^text\/plain; version=0\.0\.4/)
  assert.match(text, /^apinex_payments_pending_orders_old 7$/m)
  assert.match(text, /^apinex_payments_unbilled_cents 99$/m)
  assert.match(text, /^apinex_payments_deferred_refunds_open 2$/m)
})

test('checkout and webhook traffic increments the counters', async () => {
  const checkout = await fetch(`${baseUrl}/api/payments/checkout`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-metrics-token', 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stripe' }),
  })
  assert.equal(checkout.status, 201)

  const webhook = await fetch(`${baseUrl}/api/payments/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'evt_metrics_1' }),
  })
  assert.equal(webhook.status, 200)

  const { text } = await getMetrics()
  assert.match(text, /^apinex_payments_checkout_total\{provider="stripe",outcome="created"\} 1$/m)
  assert.match(text, /^apinex_payments_webhook_total\{provider="stripe",result="paid"\} 1$/m)
})

test('usage batches with clamping count, clean ones do not', async () => {
  const usageBody = JSON.stringify({ events: [{ requestId: 'req_clamp_1', email: 'clamp@example.com', amountCents: 140 }] })
  behavior.usage = async () => ({
    accepted: 1, duplicates: 0, conflicts: 0, healed: 0, billedCents: 100, unbilledCents: 40,
  })
  const clamped = await fetch(`${baseUrl}/api/payments/internal/usage`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-gateway-token', 'content-type': 'application/json' },
    body: usageBody,
  })
  assert.equal(clamped.status, 200)
  assert.equal((await clamped.json()).unbilledCents, 40)

  behavior.usage = async () => ({
    accepted: 1, duplicates: 0, conflicts: 0, healed: 0, billedCents: 140, unbilledCents: 0,
  })
  const clean = await fetch(`${baseUrl}/api/payments/internal/usage`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-gateway-token', 'content-type': 'application/json' },
    body: usageBody,
  })
  assert.equal(clean.status, 200)

  const { text } = await getMetrics()
  assert.match(text, /^apinex_payments_usage_clamped_total\{gateway="test-gateway"\} 1$/m)
})

test('failed checkout and rejected webhook count as such', async () => {
  behavior.checkout = async () => {
    throw Object.assign(new Error('nope'), { status: 400, code: 'bad_request' })
  }
  behavior.webhook = async () => {
    throw Object.assign(new Error('bad signature'), { status: 400, code: 'invalid_signature' })
  }
  try {
    const checkout = await fetch(`${baseUrl}/api/payments/checkout`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-metrics-token', 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stripe' }),
    })
    assert.equal(checkout.status, 400)

    const webhook = await fetch(`${baseUrl}/api/payments/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'evt_metrics_2' }),
    })
    assert.equal(webhook.status, 400)
  } finally {
    behavior.checkout = async () => ({ provider: 'stripe', reused: false })
    behavior.webhook = async () => ({ result: 'paid' })
  }

  const { text } = await getMetrics()
  assert.match(text, /^apinex_payments_checkout_total\{provider="stripe",outcome="failed"\} 1$/m)
  assert.match(text, /^apinex_payments_webhook_total\{provider="stripe",result="rejected"\} 1$/m)
})

test('a missing migrations directory answers 503 metrics_unavailable, not 500', async () => {
  // Im Container fängt der Boot-Check das vor dem Start ab; zur Laufzeit (oder
  // bei einem falsch gebauten Fremd-Image) bleibt der Render-Fehler ein 503.
  const metrics = createMetrics({ migrationDir: join(tmpdir(), 'metrics-missing-dir-does-not-exist') })
  const service = {
    startCheckout: async () => ({ provider: 'stripe', reused: false }),
    handleWebhook: async () => ({ result: 'paid' }),
    ingestUsage: async () => ({ accepted: 0, duplicates: 0, conflicts: 0, healed: 0, billedCents: 0, unbilledCents: 0 }),
  }
  const own = createAppServer({ config: {}, service, providers: {}, db: stubDb(), logger: { info() {}, error() {} }, metrics })
  await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve))
  try {
    const response = await fetch(`http://127.0.0.1:${own.address().port}/api/payments/metrics`)
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error.code, 'metrics_unavailable')
  } finally {
    await new Promise((resolve) => own.close(resolve))
  }
})

test('ops alert failures are counted per reason, including the zero baseline', async () => {
  const metrics = createMetrics({ migrationDir: migrationDir('001_a.sql') })
  metrics.countOpsAlertFailure('rate_limited')
  metrics.countOpsAlertFailure('rate_limited')
  metrics.countOpsAlertFailure('network')

  const text = await metrics.render(stubDb())
  assert.match(text, /^# TYPE apinex_payments_ops_alert_failed_total counter$/m)
  assert.match(text, /^apinex_payments_ops_alert_failed_total\{reason="rate_limited"\} 2$/m)
  assert.match(text, /^apinex_payments_ops_alert_failed_total\{reason="network"\} 1$/m)
  // Jede Reason, die der Alerter kennt, hat eine Serie — auch mit 0. Sonst
  // hätte ein Alert keine Serie, auf der er feuern kann.
  for (const reason of OPS_ALERT_FAILURE_REASONS) {
    assert.match(text, new RegExp(`^apinex_payments_ops_alert_failed_total\\{reason="${reason}"\\} \\d+$`, 'm'))
  }
})

