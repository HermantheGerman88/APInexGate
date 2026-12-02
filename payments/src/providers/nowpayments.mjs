// NOWPayments adapter: hosted crypto invoice plus signed IPN callbacks.
// Only `finished` credits an order. `waiting`, `confirming`, `confirmed`,
// `sending` and `partially_paid` are in progress; `failed`/`expired` close it.
// `refunded` means the funds went back to the payer: there is no amount field
// in that IPN and NOWPayments refunds the payment, so it books a full reversal.

import { verifyNowPaymentsSignature } from '../signatures.mjs'
import { ProviderError, readJsonBody } from './http.mjs'

const KIND_BY_STATUS = {
  finished: 'paid',
  refunded: 'refund',
  failed: 'failed',
  expired: 'expired',
}

// Reconcile states, unlike webhook kinds: the list reports the standing of a
// payment ('refunded'), not the event that changed it ('refund').
const STATE_BY_STATUS = {
  finished: 'paid',
  refunded: 'refunded',
  failed: 'failed',
  expired: 'expired',
}

export function createNowPaymentsProvider({
  apiKey,
  ipnSecret,
  apiBase,
  payCurrency = '',
  email = '',
  password = '',
  fetchImpl = fetch,
}) {
  // Per-call fetch for the list (tests, reconcile script) falls back to this
  // when the call passes none — auth and list then share one stub.
  const defaultFetch = fetchImpl
  // JWT from POST /v1/auth, cached in memory: the list endpoint needs it as
  // Bearer next to x-api-key, and a token stays valid for days. Refreshed
  // once on 401, so a stale cache heals itself instead of failing forever.
  let jwt = null

  async function refreshToken(fetchFn) {
    if (!email || !password) throw new ProviderError('nowpayments', 'NOWPayments email/password missing for JWT auth')
    const response = await fetchFn(`${apiBase}/v1/auth`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    })
    const body = await readJsonBody(response, 'nowpayments', 'NOWPayments auth')
    if (!body?.token) throw new ProviderError('nowpayments', 'NOWPayments auth without token')
    jwt = body.token
    return jwt
  }

  // GET with both credentials. Exactly one retry after a fresh token: a
  // second 401 is real (wrong key, revoked token), not a stale cache.
  async function getWithAuth(url, fetchFn) {
    const headers = (token) => ({ 'x-api-key': apiKey, Authorization: `Bearer ${token}` })
    let response = await fetchFn(url, { headers: headers(jwt ?? (await refreshToken(fetchFn))) })
    if (response.status === 401) {
      response = await fetchFn(url, { headers: headers(await refreshToken(fetchFn)) })
    }
    return response
  }

  return {
    id: 'nowpayments',

    async createCheckout({ orderId, amountCents, currency, description, successUrl, cancelUrl, webhookUrl }) {
      const body = {
        price_amount: Number((amountCents / 100).toFixed(2)),
        price_currency: currency.toLowerCase(),
        order_id: orderId,
        order_description: description,
        ipn_callback_url: webhookUrl,
        success_url: successUrl,
        cancel_url: cancelUrl,
      }
      if (payCurrency) body.pay_currency = payCurrency

      const response = await fetchImpl(`${apiBase}/v1/invoice`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      const invoice = await readJsonBody(response, 'nowpayments', 'NOWPayments invoice')
      if (!invoice?.id || !invoice?.invoice_url) {
        throw new ProviderError('nowpayments', 'NOWPayments invoice without id/invoice_url')
      }
      return { providerOrderId: String(invoice.id), checkoutUrl: invoice.invoice_url }
    },

    verifyWebhook({ payload, headers }) {
      return verifyNowPaymentsSignature({
        payload,
        header: headers['x-nowpayments-sig'],
        secret: ipnSecret,
      })
    },

    // Recent payments for the reconcile job (GET /v1/payment/). The IPN flow
    // stores our order id in order_id and the crypto payment id in
    // provider_payment_id, so both match even when one side is missing.
    async listPayments({ limit = 100, page = 0, dateFrom = null, dateTo = null, fetchImpl = defaultFetch } = {}) {
      const clamped = Math.min(Math.max(Number(limit) || 100, 1), 500)
      const params = new URLSearchParams({
        limit: String(clamped),
        page: String(Math.max(Number(page) || 0, 0)),
        sortBy: 'created_at',
        orderBy: 'desc',
      })
      if (dateFrom) params.set('dateFrom', new Date(dateFrom).toISOString().slice(0, 10))
      if (dateTo) params.set('dateTo', new Date(dateTo).toISOString().slice(0, 10))

      const response = await getWithAuth(`${apiBase}/v1/payment/?${params}`, fetchImpl)
      const body = await readJsonBody(response, 'nowpayments', 'NOWPayments payment list')
      if (!Array.isArray(body?.data)) throw new ProviderError('nowpayments', 'NOWPayments payment list without data array')
      return body.data.map((payment) => {
        const status = String(payment?.payment_status || '').toLowerCase()
        return {
          provider: 'nowpayments',
          orderId: payment?.order_id || null,
          providerOrderId: payment?.payment_id != null ? String(payment.payment_id) : null,
          providerPaymentId: payment?.payment_id != null ? String(payment.payment_id) : null,
          state: STATE_BY_STATUS[status] || 'pending',
          amountCents: Number.isFinite(Number(payment?.price_amount))
            ? Math.round(Number(payment.price_amount) * 100)
            : null,
        }
      })
    },

    normalizeEvent(payload) {
      const status = String(payload?.payment_status || '').toLowerCase()
      const kind = KIND_BY_STATUS[status] || 'pending'
      const paymentId = payload?.payment_id ? String(payload.payment_id) : null
      return {
        // One event per payment and status: a repeated status is a duplicate,
        // a status progression is a new event.
        eventId: paymentId ? `${paymentId}:${status || 'unknown'}` : `${payload?.order_id || 'unknown'}:${status || 'unknown'}`,
        eventType: `ipn.${status || 'unknown'}`,
        orderId: payload?.order_id || null,
        providerOrderId: paymentId,
        // The crypto payment id lets refund and dispute lookups match even when
        // a payload omits order_id. Stored on the order by applyEvent.
        providerPaymentId: paymentId,
        kind,
        // No amount in the IPN: null means "reverse everything credited".
        refundTotalCents: kind === 'refund' ? null : undefined,
        crypto:
          kind === 'paid'
            ? {
                asset: payload?.pay_currency ? String(payload.pay_currency).toUpperCase() : null,
                amount: payload?.pay_amount === undefined ? null : String(payload.pay_amount),
                txid: payload?.payin_hash || payload?.purchase_id || null,
              }
            : null,
      }
    },
  }
}
