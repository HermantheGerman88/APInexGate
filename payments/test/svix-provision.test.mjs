// Provisioning must be safe to re-run: one application, five event types, no
// duplicates, no key in any report. The test message is opt-in and exactly one.

import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_ENV_FILE, keyFromText, provisionSvix, renderEnvFile } from '../scripts/svix-provision.mjs'

const KEY = 'testsk_provision_stub_eu'
const SERVER = 'https://api.eu.svix.test'

const EVENT_TYPES = [
  { name: 'order.paid', description: 'Payment booked, credits added' },
  { name: 'payment.refunded', description: 'Payment refunded' },
  { name: 'payment.disputed', description: 'Payment disputed / chargeback opened' },
  { name: 'payment.reinstated', description: 'Dispute resolved in merchant favor' },
  { name: 'payment.refund_pending', description: 'Refund pending, deferred' },
]

function fakeSvix({ apps = [], eventTypes = [], endpoints = [], rejectWith = null, raceConflict = [] } = {}) {
  const state = {
    apps: apps.map((app) => ({ ...app })),
    eventTypes: eventTypes.map((eventType) => ({ ...eventType })),
    endpoints: endpoints.map((endpoint) => ({ ...endpoint })),
    messages: [],
    writes: [],
  }
  const json = (status, body) => new Response(JSON.stringify(body), { status })

  async function fetchImpl(url, init = {}) {
    const { pathname, searchParams } = new URL(url)
    const method = init.method || 'GET'
    if (rejectWith) return json(rejectWith, { detail: 'authentication failed', code: 'authentication_failed' })

    if (method !== 'GET') state.writes.push(`${method} ${pathname}`)

    // Apps
    if (pathname === '/api/v1/app/' && method === 'GET') {
      return json(200, { data: state.apps, done: true, iterator: null })
    }
    if (pathname === '/api/v1/app/' && method === 'POST') {
      const body = JSON.parse(init.body)
      const app = { id: `app_${state.apps.length + 1}`, name: body.name }
      state.apps.push(app)
      return json(201, app)
    }
    const appMatch = pathname.match(/^\/api\/v1\/app\/([^/]+)$/)
    if (appMatch && method === 'GET') {
      const app = state.apps.find((candidate) => candidate.id === appMatch[1])
      return app ? json(200, app) : json(404, { detail: 'Application not found' })
    }

    // Event types
    if (pathname === '/api/v1/event-type/' && method === 'GET') {
      return json(200, { data: state.eventTypes, done: true, iterator: null })
    }
    if (pathname === '/api/v1/event-type' && method === 'POST') {
      const body = JSON.parse(init.body)
      if (state.eventTypes.some((eventType) => eventType.name === body.name) || raceConflict.includes(body.name)) {
        return json(409, { detail: 'already exists' })
      }
      state.eventTypes.push(body)
      return json(201, body)
    }

    // Endpoints
    const endpointList = pathname.match(/^\/api\/v1\/app\/([^/]+)\/endpoint\/$/)
    if (endpointList && method === 'GET') {
      return json(200, { data: state.endpoints, done: true, iterator: null })
    }
    if (endpointList && method === 'POST') {
      const body = JSON.parse(init.body)
      const endpoint = { id: `ep_${state.endpoints.length + 1}`, url: body.url }
      state.endpoints.push(endpoint)
      return json(201, endpoint)
    }

    // Messages
    const msg = pathname.match(/^\/api\/v1\/app\/([^/]+)\/msg\/$/)
    if (msg && method === 'POST') {
      const body = JSON.parse(init.body)
      state.messages.push(body)
      return json(202, { id: `msg_${state.messages.length}` })
    }

    return json(404, { detail: `unexpected ${method} ${pathname}${searchParams.size ? '?' : ''}` })
  }

  return { state, fetchImpl }
}

test('a read-only plan writes nothing and reports what is missing', async () => {
  const fake = fakeSvix()
  const summary = await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    fetchImpl: fake.fetchImpl,
  })
  assert.equal(summary.apply, false)
  assert.equal(summary.app.planned, true)
  assert.deepEqual(summary.eventTypes.planned, EVENT_TYPES.map((eventType) => eventType.name))
  assert.equal(fake.state.writes.length, 0)
  assert.equal(fake.state.messages.length, 0)
})

test('--apply creates one app and five event types, and a second run keeps them', async () => {
  const fake = fakeSvix()
  const first = await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    apply: true,
    fetchImpl: fake.fetchImpl,
  })
  assert.equal(first.app.created, true)
  assert.equal(first.app.id, 'app_1')
  assert.equal(first.eventTypes.created.length, 5)
  assert.equal(fake.state.apps.length, 1)

  const second = await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    apply: true,
    fetchImpl: fake.fetchImpl,
  })
  assert.equal(second.app.exists, true)
  assert.equal(second.app.created, false)
  assert.equal(second.app.id, first.app.id)
  assert.equal(second.eventTypes.created.length, 0)
  assert.equal(second.eventTypes.kept.length, 5)
  assert.equal(fake.state.apps.length, 1)
  assert.equal(fake.state.eventTypes.length, 5)
})

test('an existing event type answered with 409 counts as kept, not failed', async () => {
  // Listed as missing, but the POST loses a race and answers 409: still kept.
  const fake = fakeSvix({ raceConflict: ['payment.refunded'] })
  const summary = await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    apply: true,
    fetchImpl: fake.fetchImpl,
  })
  assert.ok(summary.eventTypes.kept.includes('payment.refunded'))
  assert.equal(summary.eventTypes.created.length, 4)
})

test('a wrong region/key fails with guidance and never echoes the key', async () => {
  const fake = fakeSvix({ rejectWith: 401 })
  await assert.rejects(
    provisionSvix({
      apiKey: KEY,
      serverUrl: SERVER,
      appName: 'APInexGate',
      eventTypes: EVENT_TYPES,
      fetchImpl: fake.fetchImpl,
    }),
    (error) => {
      assert.match(error.message, /HTTP 401/)
      assert.match(error.message, /region/)
      assert.equal(error.message.includes(KEY), false)
      return true
    },
  )
})

test('a key echoed inside a JSON error detail is redacted too', async () => {
  const echo = async () =>
    new Response(JSON.stringify({ detail: `invalid key ${KEY}` }), { status: 401 })
  await assert.rejects(
    provisionSvix({
      apiKey: KEY,
      serverUrl: SERVER,
      appName: 'APInexGate',
      eventTypes: EVENT_TYPES,
      fetchImpl: echo,
    }),
    (error) => {
      assert.equal(error.message.includes(KEY), false)
      assert.match(error.message, /\[redacted\]/)
      return true
    },
  )
})

test('the key file accepts development, production and Key: labels', () => {
  assert.equal(keyFromText('SVIX_API_KEY=testsk_dev'), 'testsk_dev')
  assert.equal(keyFromText('SVIX_PROD_API_KEY=sk_live'), 'sk_live')
  assert.equal(keyFromText('Key: sk_label'), 'sk_label')
  assert.equal(keyFromText('no key here'), '')
})

test('the default env file is anchored at the repository root', () => {
  assert.equal(DEFAULT_ENV_FILE.replaceAll('\\', '/').endsWith('deploy/.env.svix'), true)
  assert.equal(DEFAULT_ENV_FILE.startsWith('/') || /^[A-Za-z]:[\\/]/.test(DEFAULT_ENV_FILE), true)
})

test('one explicit test message: synthetic payload, provider id, no customer email', async () => {
  const fake = fakeSvix({ apps: [{ id: 'app_1', name: 'APInexGate' }] })
  await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    apply: true,
    sendTest: false,
    fetchImpl: fake.fetchImpl,
  })
  assert.equal(fake.state.messages.length, 0)

  const tested = await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    apply: true,
    sendTest: true,
    fetchImpl: fake.fetchImpl,
  })
  assert.equal(fake.state.messages.length, 1)
  const message = fake.state.messages[0]
  assert.equal(message.eventType, 'order.paid')
  assert.match(message.eventId, /^e2e-\d+$/)
  assert.equal(message.payload.test, true)
  assert.equal(JSON.stringify(message.payload).includes('@'), false)
  assert.equal(tested.testMessage.id, 'msg_1')
})

test('the generated env file carries key, app id and region, but the report never carries the key', async () => {
  const env = renderEnvFile({ apiKey: KEY, appId: 'app_1', serverUrl: SERVER })
  assert.match(env, /^SVIX_API_KEY=testsk_provision_stub_eu$/m)
  assert.match(env, /^SVIX_APP_ID=app_1$/m)
  assert.match(env, /^SVIX_SERVER_URL=https:\/\/api\.eu\.svix\.test$/m)

  const fake = fakeSvix()
  const summary = await provisionSvix({
    apiKey: KEY,
    serverUrl: SERVER,
    appName: 'APInexGate',
    eventTypes: EVENT_TYPES,
    apply: true,
    fetchImpl: fake.fetchImpl,
  })
  assert.equal(JSON.stringify(summary).includes(KEY), false)
})

test('--send-test without --apply is refused before any request', async () => {
  const fake = fakeSvix()
  await assert.rejects(
    provisionSvix({
      apiKey: KEY,
      serverUrl: SERVER,
      appName: 'APInexGate',
      eventTypes: EVENT_TYPES,
      sendTest: true,
      fetchImpl: fake.fetchImpl,
    }),
    /needs --apply/,
  )
  assert.equal(fake.state.writes.length, 0)
})
