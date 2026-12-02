// Outbound customer webhooks. Svix signs every message to the Standard
// Webhooks spec and owns retries plus the delivery log, so this module only
// hands over one message per key event — it never talks to a customer endpoint
// itself. SVIX_API_KEY empty = feature off: a missing key must not stop
// payments from being booked.

import { Svix } from 'svix'

// Event names customers subscribe to. Keep them stable — renaming one silently
// cuts off every endpoint that filters on the old name.
export const KEY_EVENT_TYPES = {
  paid: 'order.paid',
  refund: 'payment.refunded',
  chargeback: 'payment.disputed',
  reinstated: 'payment.reinstated',
  deferred: 'payment.refund_pending',
}

// Svix rejects event ids containing '.', and provider event ids may contain one.
function svixEventId(eventId) {
  return String(eventId).replaceAll('.', '_').slice(0, 256)
}

// Fail-open budget: the provider webhook already booked the money, so a
// stuck Svix call must not hold the response open. The SDK aborts the
// request itself after this timeout (default would be 15 s).
const SVIX_TIMEOUT_MS = 8000

export function createWebhookDispatcher({ config, logger, client } = {}) {
  const apiKey = String(config?.svix?.apiKey || '').trim()
  const appId = String(config?.svix?.appId || '').trim()
  const enabled = Boolean(apiKey && appId)
  const serverUrl = String(config?.svix?.serverUrl || 'https://api.eu.svix.com').trim()
  const svix = enabled
    ? client || new Svix(apiKey, { serverUrl, requestTimeout: SVIX_TIMEOUT_MS })
    : null

  // Never throws: a customer webhook is a notification, not part of the
  // ledger. The provider webhook already booked the money either way.
  async function send(eventType, payload, { eventId } = {}) {
    if (!enabled) return { sent: false, reason: 'disabled' }
    try {
      const message = await svix.message.create(appId, {
        eventType,
        payload,
        ...(eventId ? { eventId: svixEventId(eventId) } : {}),
      })
      return { sent: true, messageId: message?.id ?? null }
    } catch (error) {
      const sink = logger?.error
      if (typeof sink === 'function') {
        sink.call(logger, { event: 'svix_send_failed', eventType, error: error.message })
      }
      return { sent: false, reason: 'send_failed', error: error.message }
    }
  }

  return { enabled, send }
}

// Which ledger outcomes are worth telling customers about, and what the
// payload looks like. Only applied outcomes count: `duplicate`, `unpaid` or
// `order_not_found` must not produce customer-facing noise. No email address
// in the payload — destination endpoints get ids and amounts, nothing else.
export function keyEventFor({ provider, event, outcome, order }) {
  const eventType = KEY_EVENT_TYPES[outcome?.result]
  if (!eventType) return null

  const payload = {
    provider,
    orderId: event?.orderId ?? null,
    providerPaymentId: event?.providerPaymentId ?? null,
    providerEventId: event?.eventId ?? null,
    providerEventType: event?.eventType ?? null,
    result: outcome.result,
    occurredAt: new Date().toISOString(),
  }
  if (order) {
    payload.amountCents = Number(order.amount_cents)
    payload.currency = order.currency
  }
  if (outcome.orderStatus) payload.orderStatus = outcome.orderStatus
  if (Number.isFinite(outcome.refundedCents)) payload.refundedCents = outcome.refundedCents
  if (Number.isFinite(outcome.balanceCents)) payload.balanceCents = outcome.balanceCents

  // Provider-prefixed: the same event id may exist at Stripe and NOWPayments,
  // and Svix de-duplicates per application.
  return { eventType, payload, eventId: event?.eventId ? `${provider}-${event.eventId}` : undefined }
}
