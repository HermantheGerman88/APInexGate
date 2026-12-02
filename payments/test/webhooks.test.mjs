// Outbound webhooks: Svix owns signing, retries and the delivery log, so the
// service only has to hand over the right message — and must never let a
// failed notification disturb a booking.

import test from 'node:test'
import assert from 'node:assert/strict'

import { KEY_EVENT_TYPES, createWebhookDispatcher, keyEventFor } from '../src/webhooks.mjs'

const SILENT_LOGGER = { info() {}, error() {} }

function fakeSvixClient({ fail = false } = {}) {
  const calls = []
  return {
    calls,
    message: {
      async create(appId, message) {
        if (fail) throw new Error('svix unavailable')
        calls.push({ appId, message })
        return { id: `msg_${calls.length}` }
      },
    },
  }
}

test('no API key disables outbound webhooks instead of failing', async () => {
  const client = fakeSvixClient()
  const dispatcher = createWebhookDispatcher({ config: { svix: {} }, logger: SILENT_LOGGER, client })
  assert.equal(dispatcher.enabled, false)
  assert.deepEqual(await dispatcher.send(KEY_EVENT_TYPES.paid, { orderId: 'x' }), {
    sent: false,
    reason: 'disabled',
  })
  assert.equal(client.calls.length, 0)
})

test('a configured dispatcher sends one message through svix.message.create', async () => {
  const client = fakeSvixClient()
  const dispatcher = createWebhookDispatcher({
    config: { svix: { apiKey: 'dummy-svix-api-key', appId: 'test-application' } },
    logger: SILENT_LOGGER,
    client,
  })
  assert.equal(dispatcher.enabled, true)

  const result = await dispatcher.send(KEY_EVENT_TYPES.paid, { orderId: 'abc', amountCents: 1050 }, { eventId: 'stripe-evt.1' })
  assert.deepEqual(result, { sent: true, messageId: 'msg_1' })
  assert.equal(client.calls.length, 1)
  assert.equal(client.calls[0].appId, 'test-application')
  assert.equal(client.calls[0].message.eventType, 'order.paid')
  // Svix refuses ids containing '.'.
  assert.equal(client.calls[0].message.eventId, 'stripe-evt_1')
  assert.deepEqual(client.calls[0].message.payload, { orderId: 'abc', amountCents: 1050 })
})

test('a failing Svix call is reported, not thrown', async () => {
  const errors = []
  const dispatcher = createWebhookDispatcher({
    config: { svix: { apiKey: 'dummy-svix-api-key', appId: 'test-application' } },
    logger: { info() {}, error: (fields) => errors.push(fields) },
    client: fakeSvixClient({ fail: true }),
  })
  const result = await dispatcher.send(KEY_EVENT_TYPES.refund, { provider: 'stripe' })
  assert.equal(result.sent, false)
  assert.equal(result.reason, 'send_failed')
  assert.equal(errors[0].event, 'svix_send_failed')
})

test('only applied ledger outcomes become customer events', () => {
  const event = { eventId: 'evt_paid_1', eventType: 'checkout.session.completed', orderId: 'order-1' }

  const paid = keyEventFor({
    provider: 'stripe',
    event,
    outcome: { result: 'paid', balanceCents: 1050 },
    order: { amount_cents: '1050', currency: 'EUR' },
  })
  assert.equal(paid.eventType, 'order.paid')
  assert.equal(paid.payload.amountCents, 1050)
  assert.equal(paid.payload.currency, 'EUR')
  assert.equal(paid.payload.balanceCents, 1050)
  assert.equal(paid.eventId, 'stripe-evt_paid_1')
  assert.equal(paid.payload.email, undefined, 'no customer address leaves the service')

  const refund = keyEventFor({
    provider: 'stripe',
    event: { ...event, eventId: 'evt_refund_1' },
    outcome: { result: 'refund', refundedCents: 500, orderStatus: 'paid' },
  })
  assert.equal(refund.eventType, 'payment.refunded')
  assert.equal(refund.payload.refundedCents, 500)
  assert.equal(refund.payload.orderStatus, 'paid')

  assert.equal(keyEventFor({ provider: 'stripe', event, outcome: { result: 'chargeback' } }).eventType, 'payment.disputed')
  assert.equal(keyEventFor({ provider: 'stripe', event, outcome: { result: 'reinstated' } }).eventType, 'payment.reinstated')
  assert.equal(keyEventFor({ provider: 'stripe', event, outcome: { result: 'deferred' } }).eventType, 'payment.refund_pending')

  // Replays and unmatched events must not notify anyone.
  for (const result of ['duplicate', 'already_paid', 'unpaid', 'order_not_found', 'no_order', 'provider_mismatch']) {
    assert.equal(keyEventFor({ provider: 'stripe', event, outcome: { result } }), null)
  }
})
