// Discord ops alerts stay best-effort: disabled without a URL, truncated to
// the Discord limit, and never throwing — Svix customer webhooks are untouched.
// The one exception is a 429: that is a rate limit, so it gets exactly one
// retry, and every failure is reported through onFailure for /metrics.
import test from 'node:test'
import assert from 'node:assert/strict'

import { createOpsAlerter } from '../src/opsAlerts.mjs'

const SILENT = { info() {}, error() {} }
const URL = 'https://discord.example/webhook'

function alerterWith({ fetchImpl, logger = SILENT, onFailure, sleep }) {
  return createOpsAlerter({ config: { discord: { webhookUrl: URL } }, logger, fetchImpl, onFailure, sleep })
}

test('empty webhook URL disables pings without fetching', async () => {
  let called = 0
  const alerter = createOpsAlerter({ config: { discord: { webhookUrl: '' } }, logger: SILENT, fetchImpl: async () => { called += 1 } })
  assert.equal(alerter.enabled, false)
  assert.deepEqual(await alerter.notify('hello'), { sent: false, reason: 'disabled' })
  assert.equal(called, 0)
})

test('a configured alerter posts truncated content and never throws', async () => {
  const posted = []
  const errors = []
  let failures = 0
  const alerter = alerterWith({
    logger: { info() {}, error: (f) => errors.push(f) },
    onFailure: () => { failures += 1 },
    fetchImpl: async (_url, opts) => {
      posted.push(JSON.parse(opts.body))
      return { ok: true }
    },
  })
  assert.equal(alerter.enabled, true)
  const long = 'x'.repeat(2500)
  assert.deepEqual(await alerter.notify(long, { event: 'svix_send_failed' }), { sent: true })
  assert.equal(posted.length, 1)
  assert.ok(posted[0].content.length <= 2000)
  assert.equal(errors.length, 0)
  assert.equal(failures, 0)
})

test('a 429 is retried once after retry_after and then succeeds', async () => {
  let calls = 0
  const waits = []
  const failures = []
  const errors = []
  const alerter = alerterWith({
    logger: { info() {}, error: (f) => errors.push(f) },
    onFailure: (reason) => failures.push(reason),
    sleep: async (ms) => { waits.push(ms) },
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) return { ok: false, status: 429, json: async () => ({ retry_after: 0.25 }) }
      return { ok: true }
    },
  })

  assert.deepEqual(await alerter.notify('ping', { event: 'svix_send_failed' }), { sent: true })
  assert.equal(calls, 2, 'genau ein Retry')
  assert.deepEqual(waits, [250], 'wartet die von Discord genannte Zeit (retry_after im Body)')
  assert.deepEqual(failures, [])
  assert.equal(errors.length, 0)
})

test('a 429 that stays 429 counts one rate_limited failure and caps the wait', async () => {
  let calls = 0
  const waits = []
  const failures = []
  const errors = []
  const alerter = alerterWith({
    logger: { info() {}, error: (f) => errors.push(f) },
    onFailure: (reason) => failures.push(reason),
    sleep: async (ms) => { waits.push(ms) },
    fetchImpl: async () => {
      calls += 1
      // Kein JSON-Body: der Retry-After-Header trägt den Wert.
      return { ok: false, status: 429, headers: { get: (name) => (name === 'retry-after' ? '60' : null) } }
    },
  })

  assert.deepEqual(await alerter.notify('ping', { event: 'dispute_watch_findings' }), { sent: false, reason: 'send_failed' })
  assert.equal(calls, 2)
  assert.deepEqual(waits, [2000], '60 s aus dem Header wird auf das Maximum gekappt')
  assert.deepEqual(failures, ['rate_limited'])
  assert.equal(errors[0].event, 'discord_ops_failed')
  assert.equal(errors[0].reason, 'rate_limited')
  assert.equal(errors[0].retried, true)
  assert.equal(errors[0].trigger, 'dispute_watch_findings')
})

test('nothing but 429 is retried — 500, timeout and network fail on the first try', async () => {
  const failures = []
  let sleeps = 0
  const noSleep = async () => { sleeps += 1 }
  const onFailure = (reason) => failures.push(reason)

  const cases = [
    { name: '500', fetch: async () => ({ ok: false, status: 500 }), reason: 'http_error' },
    {
      name: 'timeout',
      fetch: async () => { throw Object.assign(new Error('aborted due to timeout'), { name: 'TimeoutError' }) },
      reason: 'timeout',
    },
    {
      name: 'Netzwerkfehler',
      fetch: async () => { throw Object.assign(new Error('fetch failed'), { name: 'TypeError' }) },
      reason: 'network',
    },
  ]

  for (const current of cases) {
    let calls = 0
    const alerter = alerterWith({
      onFailure,
      sleep: noSleep,
      fetchImpl: async (...args) => { calls += 1; return current.fetch(...args) },
    })
    assert.equal((await alerter.notify('ping', { event: 'svix_send_failed' })).sent, false, current.name)
    assert.equal(calls, 1, `${current.name}: kein zweiter Versuch`)
  }

  assert.equal(sleeps, 0, 'ohne 429 wird nie gewartet')
  assert.deepEqual(failures, ['http_error', 'timeout', 'network'])
})
