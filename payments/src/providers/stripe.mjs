// Stripe adapter: hosted Checkout Session for a one-off prepaid top-up.
// No SDK: two small HTTP calls keep the dependency surface at zero and make
// the exact wire format reviewable.

import { verifyStripeSignature } from '../signatures.mjs'
import { ProviderError, readJsonBody } from './http.mjs'

export function createStripeProvider({ secretKey, webhookSecret, apiBase, fetchImpl = fetch }) {
  return {
    id: 'stripe',

    async createCheckout({ orderId, amountCents, currency, email, description, successUrl, cancelUrl }) {
      const form = new URLSearchParams({
        mode: 'payment',
        success_url: successUrl,
        cancel_url: cancelUrl,
        customer_email: email,
        client_reference_id: orderId,
        'metadata[order_id]': orderId,
        // Refund/dispute events carry the PaymentIntent, so the order id is
        // also attached there for the dashboard and manual lookups.
        'payment_intent_data[metadata][order_id]': orderId,
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': String(amountCents),
        'line_items[0][price_data][product_data][name]': description,
      })

      const response = await fetchImpl(`${apiBase}/v1/checkout/sessions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
          // Repeating the same order never creates a second session.
          'idempotency-key': orderId,
        },
        body: form.toString(),
      })
      const session = await readJsonBody(response, 'stripe', 'Stripe checkout')
      if (!session?.id || !session?.url) {
        throw new ProviderError('stripe', 'Stripe session without id/url')
      }
      return { providerOrderId: session.id, checkoutUrl: session.url }
    },

    verifyWebhook({ rawBody, headers }) {
      return verifyStripeSignature({
        rawBody,
        header: headers['stripe-signature'],
        secret: webhookSecret,
      })
    },

    // Recent checkout sessions for the reconcile job: who paid, who let the
    // session expire. A refunded session keeps payment_status 'paid', so the
    // session list alone can never reveal a missed refund webhook — the
    // refunds in the same window mark the affected payment intents, and any
    // refund (even a partial one) reports the entry as refunded. The key
    // needs refund read access, otherwise the job fails loudly instead of
    // going blind.
    async listPayments({ limit = 100, createdGte = null, fetchImpl = fetch } = {}) {
      const clamped = Math.min(Math.max(Number(limit) || 100, 1), 100)
      const params = new URLSearchParams({ limit: String(clamped) })
      if (createdGte) params.set('created[gte]', String(Math.floor(new Date(createdGte).getTime() / 1000)))

      const response = await fetchImpl(`${apiBase}/v1/checkout/sessions?${params}`, {
        headers: { authorization: `Bearer ${secretKey}` },
      })
      const body = await readJsonBody(response, 'stripe', 'Stripe session list')
      if (!Array.isArray(body?.data)) throw new ProviderError('stripe', 'Stripe session list without data array')

      const refundResponse = await fetchImpl(`${apiBase}/v1/refunds?${params}`, {
        headers: { authorization: `Bearer ${secretKey}` },
      })
      const refundBody = await readJsonBody(refundResponse, 'stripe', 'Stripe refund list')
      if (!Array.isArray(refundBody?.data)) throw new ProviderError('stripe', 'Stripe refund list without data array')
      const refundedIntents = new Set()
      for (const refund of refundBody.data) {
        const intent = refund?.payment_intent
        const id = typeof intent === 'string' ? intent : intent?.id
        if (id) refundedIntents.add(id)
      }

      return body.data.map((session) => {
        const providerPaymentId = typeof session?.payment_intent === 'string' ? session.payment_intent : null
        const base =
          session?.payment_status === 'paid' ? 'paid' : session?.status === 'expired' ? 'expired' : 'pending'
        return {
          provider: 'stripe',
          orderId: session?.client_reference_id || session?.metadata?.order_id || null,
          providerOrderId: typeof session?.id === 'string' ? session.id : null,
          providerPaymentId,
          state: providerPaymentId && refundedIntents.has(providerPaymentId) ? 'refunded' : base,
          amountCents: Number.isInteger(session?.amount_total) ? session.amount_total : null,
        }
      })
    },

    normalizeEvent(event) {
      const object = event?.data?.object || {}
      const base = {
        eventId: event?.id || null,
        eventType: event?.type || null,
        orderId: object.client_reference_id || object.metadata?.order_id || null,
        providerOrderId: object.id || null,
        // Present on checkout sessions, charges and disputes.
        providerPaymentId: typeof object.payment_intent === 'string' ? object.payment_intent : null,
      }

      switch (event?.type) {
        case 'checkout.session.completed':
          // Async payment methods report `unpaid` here; wait for the async event.
          return object.payment_status === 'paid'
            ? { ...base, kind: 'paid' }
            : { ...base, kind: 'pending' }
        case 'checkout.session.async_payment_succeeded':
          return { ...base, kind: 'paid' }
        case 'checkout.session.async_payment_failed':
          return { ...base, kind: 'failed' }
        case 'checkout.session.expired':
          return { ...base, kind: 'expired' }
        // Money coming back. `amount_refunded` is cumulative per charge, so a
        // second partial refund reports the new total, not the delta.
        case 'charge.refunded':
          return {
            ...base,
            kind: 'refund',
            refundTotalCents: Number(object.amount_refunded) || 0,
          }
        // A dispute withdraws the same money twice on the wire: `created`
        // when it opens, `funds_withdrawn` when it actually leaves. Both
        // carry the cumulative dispute amount, so booking both is safe —
        // the second one computes a zero delta and books nothing, in either
        // order. Mapping only `created` would miss the withdrawal whenever
        // the first delivery is lost.
        case 'charge.dispute.created':
        case 'charge.dispute.funds_withdrawn':
          return {
            ...base,
            kind: 'chargeback',
            refundTotalCents: Number(object.amount) || 0,
          }
        // A won dispute pays the withdrawal back; the cumulative guard in
        // bookRefund keeps created + withdrawn + reinstated at exactly once.
        case 'charge.dispute.funds_reinstated':
          return {
            ...base,
            kind: 'reinstated',
            refundTotalCents: Number(object.amount) || 0,
          }
        default:
          return { ...base, kind: 'ignored' }
      }
    },
  }
}
