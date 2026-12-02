// End-to-end: real HTTP server + real Postgres (PGlite) + fake provider APIs.
// Covers checkout creation, signed webhooks, replay protection and the ledger.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { createRepository } from '../src/db.mjs'
import { createPaymentsService } from '../src/service.mjs'
import { createAppServer } from '../src/server.mjs'
import { createMetrics } from '../src/metrics.mjs'
import { createOpsAlerter } from '../src/opsAlerts.mjs'
import { createStripeProvider } from '../src/providers/stripe.mjs'
import { createNowPaymentsProvider } from '../src/providers/nowpayments.mjs'
import { nowPaymentsSignature } from '../src/signatures.mjs'

const SILENT_LOGGER = { info() {}, error() {} }
const API_TOKEN = 'test-api-token'
const STRIPE_WEBHOOK_SECRET = 'whsec_flow_test'
const NOWPAYMENTS_IPN_SECRET = 'ipn_flow_test'

let db
let app
let fakeProviders
let baseUrl
let providerCalls = []
let config
let repo
let providers
// Captures the outbound Svix messages the service hands over.
let dispatched = []
// Provider ids must be unique across the whole run, like real ones.
let providerSeq = 0

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

function pgPoolAdapter(client) {
  return {
    async connect() {
      return { query: (text, params) => client.query(text, params), release() {} }
    },
    query: (text, params) => client.query(text, params),
  }
}

function startFakeProviders() {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    providerCalls.push({ url: req.url, headers: req.headers, body })

    if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
      const id = `cs_test_${++providerSeq}`
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ id, url: `https://checkout.stripe.test/${id}` }))
    }
    if (req.method === 'POST' && req.url === '/v1/invoice') {
      const id = 4700 + ++providerSeq
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ id, invoice_url: `https://nowpayments.test/invoice/${id}` }))
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not found' }))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function stripeSign(body, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac('sha256', STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${digest}`
}

async function request(path, { method = 'GET', body, headers = {}, auth = true } = {}) {
  const finalHeaders = { ...headers }
  if (auth) finalHeaders.authorization = `Bearer ${API_TOKEN}`
  if (body !== undefined && !finalHeaders['content-type']) finalHeaders['content-type'] = 'application/json'
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, json: text ? JSON.parse(text) : null }
}

async function stripeWebhook(event) {
  const body = JSON.stringify(event)
  return request('/api/payments/webhooks/stripe', {
    method: 'POST',
    body,
    auth: false,
    headers: { 'stripe-signature': stripeSign(body) },
  })
}

async function nowPaymentsWebhook(payload) {
  const signature = nowPaymentsSignature(payload, NOWPAYMENTS_IPN_SECRET)
  return request('/api/payments/webhooks/nowpayments', {
    method: 'POST',
    body: JSON.stringify(payload),
    auth: false,
    headers: { 'x-nowpayments-sig': signature },
  })
}

async function orderOf(orderId) {
  const { status, json } = await request(`/api/payments/orders/${orderId}`)
  assert.equal(status, 200)
  return json
}

// The invariant the ledger exists for: every cent in a balance is backed by a
// ledger row, globally and per account.
async function assertLedgerInvariant() {
  const result = await db.query(`
    select (select coalesce(sum(delta_cents), 0) from credit_ledger)::bigint as ledger,
           (select coalesce(sum(balance_cents), 0) from users)::bigint           as balances,
           (select count(*) from users u
             where u.balance_cents <> coalesce((
               select sum(l.delta_cents) from credit_ledger l where l.user_id = u.id
             ), 0))::int                                                          as drifted`,
  )
  assert.equal(Number(result.rows[0].ledger), Number(result.rows[0].balances))
  assert.equal(result.rows[0].drifted, 0)
}

before(async () => {
  db = new PGlite()
  await db.exec(readSchema('001_schema.sql'))
  await db.exec(readSchema('002_payments.sql'))
  await db.exec(readSchema('003_payments_refunds.sql'))
  await db.exec(readSchema('004_payments_refund_audit.sql'))
  await db.exec(readSchema('005_usage.sql'))
  await db.exec(readSchema('006_checkout_idempotency.sql'))
  await db.exec(readSchema('007_deferred_refunds.sql'))
  await db.exec(readSchema('008_usage_request_id_global.sql'))
  await db.exec(readSchema('009_admin_deferred_refunds.sql'))
  await db.exec(readSchema('010_deferred_refunds_resolution.sql'))
  await db.exec(readSchema('011_schema_migrations.sql'))
  await db.exec(readSchema('012_usage_processed.sql'))
  await db.exec(readSchema('013_dispute_fee.sql'))

  fakeProviders = await startFakeProviders()
  const providerPort = fakeProviders.address().port
  const providerBase = `http://127.0.0.1:${providerPort}`

  config = {
    port: 0,
    databaseUrl: 'unused-in-tests',
    apiToken: API_TOKEN,
    gatewayApiToken: 'test-gateway-token',
    gatewayName: 'test-gateway',
    balanceGraceCents: 0,
    lowBalanceCents: 500,
    usageMaxBatch: 200,
    publicBaseUrl: 'https://apinex.test',
    webhookBaseUrl: 'https://apinex.test/api/payments/webhooks',
    // `{order_id}` is the placeholder the public purchase page relies on.
    successUrl: 'https://apinex.test/credit?status=success&order={order_id}',
    cancelUrl: 'https://apinex.test/credit?status=cancelled&order={order_id}',
    currency: 'EUR',
    minAmountCents: 500,
    maxAmountCents: 50000,
    publicCheckoutPerMinute: 6,
    publicCheckoutPerEmailPerMinute: 3,
    publicStatusPerMinute: 120,
    checkoutReuseSeconds: 900,
    stripe: { secretKey: 'sk_test_flow', webhookSecret: STRIPE_WEBHOOK_SECRET, apiBase: providerBase, disputeFeeCents: 2000 },
    nowpayments: {
      apiKey: 'np_test_key',
      ipnSecret: NOWPAYMENTS_IPN_SECRET,
      apiBase: providerBase,
      payCurrency: '',
    },
  }

  repo = createRepository(pgPoolAdapter(db))
  providers = {
    stripe: createStripeProvider(config.stripe),
    nowpayments: createNowPaymentsProvider(config.nowpayments),
  }
  // Stand-in for the Svix dispatcher: the real client would call the Svix API.
  const webhooks = {
    enabled: true,
    async send(eventType, payload, options) {
      dispatched.push({ eventType, payload, options })
      return { sent: true, messageId: `msg_${dispatched.length}` }
    },
  }
  const service = createPaymentsService({ config, repo, providers, logger: SILENT_LOGGER, webhooks })

  app = createAppServer({ config, service, providers, db: pgPoolAdapter(db), logger: SILENT_LOGGER })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${app.address().port}`
})

after(async () => {
  await new Promise((resolve) => app.close(resolve))
  await new Promise((resolve) => fakeProviders.close(resolve))
  await db.close()
})

test('health reports database and providers', async () => {
  const { status, json } = await request('/api/payments/health', { auth: false })
  assert.equal(status, 200)
  assert.equal(json.database, 'up')
  assert.deepEqual(json.providers.sort(), ['nowpayments', 'stripe'])
})

test('checkout requires the bearer token', async () => {
  const missing = await request('/api/payments/checkout', {
    method: 'POST',
    auth: false,
    body: { provider: 'stripe', email: 'a@b.co', amount: '10' },
  })
  assert.equal(missing.status, 401)

  const wrong = await request('/api/payments/checkout', {
    method: 'POST',
    headers: { authorization: 'Bearer nope' },
    auth: false,
    body: { provider: 'stripe', email: 'a@b.co', amount: '10' },
  })
  assert.equal(wrong.status, 401)
})

test('stripe checkout creates a pending order and a hosted session', async () => {
  providerCalls = []
  const { status, json } = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'Buyer@Example.com', amount: '10,50', source: 'dashboard' },
  })
  assert.equal(status, 201)
  assert.equal(json.provider, 'stripe')
  assert.equal(json.amountCents, 1050)
  assert.match(json.checkoutUrl, /^https:\/\/checkout\.stripe\.test\/cs_test_/)

  const call = providerCalls.at(-1)
  const form = new URLSearchParams(call.body)
  assert.equal(form.get('mode'), 'payment')
  assert.equal(form.get('client_reference_id'), json.orderId)
  assert.equal(form.get('metadata[order_id]'), json.orderId)
  assert.equal(form.get('line_items[0][price_data][unit_amount]'), '1050')
  assert.equal(form.get('line_items[0][price_data][currency]'), 'eur')
  assert.equal(call.headers['idempotency-key'], json.orderId)

  const order = await orderOf(json.orderId)
  assert.equal(order.status, 'pending')
  assert.equal(order.email, 'buyer@example.com')
  assert.equal(Number(order.balance_cents), 0)

  // Keep the order id for the following webhook tests.
  globalThis.stripeOrderId = json.orderId
  globalThis.stripeCheckoutId = json.checkoutUrl.split('/').pop()
})

test('signed stripe webhook credits the ledger exactly once', async () => {
  const orderId = globalThis.stripeOrderId
  const event = {
    id: 'evt_paid_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: globalThis.stripeCheckoutId,
        client_reference_id: orderId,
        payment_status: 'paid',
        payment_intent: 'pi_flow_1',
      },
    },
  }

  const first = await stripeWebhook(event)
  assert.equal(first.status, 200)
  assert.equal(first.json.result, 'paid')

  const order = await orderOf(orderId)
  assert.equal(order.status, 'paid')
  assert.equal(Number(order.credited_cents), 1050)
  assert.equal(Number(order.balance_cents), 1050)
  assert.ok(order.paid_at)

  const replay = await stripeWebhook(event)
  assert.equal(replay.status, 200)
  assert.equal(replay.json.result, 'duplicate')

  const secondEvent = await stripeWebhook({ ...event, id: 'evt_paid_1_again' })
  assert.equal(secondEvent.json.result, 'already_paid')

  const storedIntent = await db.query('select provider_payment_id from orders where id = $1', [orderId])
  assert.equal(storedIntent.rows[0].provider_payment_id, 'pi_flow_1', 'payment intent stored for refund matching')

  const ledger = await db.query('select delta_cents from credit_ledger where order_id = $1', [orderId])
  assert.equal(ledger.rows.length, 1)
  assert.equal(Number(ledger.rows[0].delta_cents), 1050)
  assert.equal(Number((await orderOf(orderId)).balance_cents), 1050)
})

test('a booked payment dispatches one order.paid message to Svix', async () => {
  const orderId = globalThis.stripeOrderId
  const paid = dispatched.filter((entry) => entry.eventType === 'order.paid' && entry.payload.orderId === orderId)
  // The earlier tests replay the same paid event: only the first application
  // is a key event, replays must not notify the customer again.
  assert.equal(paid.length, 1)
  assert.equal(paid[0].payload.provider, 'stripe')
  assert.equal(paid[0].payload.amountCents, 1050)
  assert.equal(paid[0].payload.currency, 'EUR')
  assert.equal(paid[0].options.eventId, 'stripe-evt_paid_1')
  assert.equal(paid[0].payload.email, undefined, 'no address in the webhook payload')
})

test('a tampered webhook body is rejected and changes nothing', async () => {
  const orderId = globalThis.stripeOrderId
  const original = JSON.stringify({
    id: 'evt_tampered',
    type: 'checkout.session.completed',
    data: { object: { id: globalThis.stripeCheckoutId, client_reference_id: orderId, payment_status: 'paid' } },
  })
  const signature = stripeSign(original)
  const tampered = original.replace('"evt_tampered"', '"evt_tampered_x"')

  const result = await request('/api/payments/webhooks/stripe', {
    method: 'POST',
    body: tampered,
    auth: false,
    headers: { 'stripe-signature': signature },
  })
  assert.equal(result.status, 400)
  assert.equal(result.json.error.code, 'invalid_signature')
  assert.equal(Number((await orderOf(orderId)).balance_cents), 1050)
})

test('an expired stripe session closes the order without credit', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'late@example.com', amount: '5' },
  })
  assert.equal(checkout.status, 201)
  const sessionId = checkout.json.checkoutUrl.split('/').pop()

  const result = await stripeWebhook({
    id: 'evt_expired_1',
    type: 'checkout.session.expired',
    data: { object: { id: sessionId, client_reference_id: checkout.json.orderId } },
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.result, 'expired')

  const order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'expired')
  assert.equal(Number(order.balance_cents), 0)
})

test('crypto checkout + signed IPN credits the prepaid balance', async () => {
  providerCalls = []
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'nowpayments', email: 'buyer@example.com', amount: 20 },
  })
  assert.equal(checkout.status, 201)
  assert.equal(checkout.json.amountCents, 2000)

  const invoiceCall = providerCalls.at(-1)
  const invoiceBody = JSON.parse(invoiceCall.body)
  assert.equal(invoiceBody.price_amount, 20)
  assert.equal(invoiceBody.price_currency, 'eur')
  assert.equal(invoiceBody.order_id, checkout.json.orderId)
  assert.equal(invoiceBody.ipn_callback_url, 'https://apinex.test/api/payments/webhooks/nowpayments')
  assert.equal(invoiceCall.headers['x-api-key'], 'np_test_key')

  const ipn = await nowPaymentsWebhook({
    payment_id: 891,
    payment_status: 'finished',
    order_id: checkout.json.orderId,
    price_amount: 20,
    price_currency: 'eur',
    pay_amount: '0.00031',
    pay_currency: 'btc',
    payin_hash: 'tx-hash-891',
  })
  assert.equal(ipn.status, 200)
  assert.equal(ipn.json.result, 'paid')

  const order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'paid')
  assert.equal(order.crypto_asset, 'BTC')
  assert.equal(Number(order.crypto_amount), 0.00031)
  assert.equal(Number(order.balance_cents), 3050)

  const badSig = await request('/api/payments/webhooks/nowpayments', {
    method: 'POST',
    body: JSON.stringify({ payment_status: 'finished', order_id: checkout.json.orderId }),
    auth: false,
    headers: { 'x-nowpayments-sig': 'f'.repeat(128) },
  })
  assert.equal(badSig.status, 400)
  assert.equal(Number((await orderOf(checkout.json.orderId)).balance_cents), 3050)
})

test('amount outside the configured range is rejected before any provider call', async () => {
  providerCalls = []
  const tooSmall = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'a@b.co', amount: '1' },
  })
  assert.equal(tooSmall.status, 400)
  assert.equal(tooSmall.json.error.code, 'amount_out_of_range')

  const tooLarge = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'a@b.co', amount: 5000 },
  })
  assert.equal(tooLarge.status, 400)
  assert.equal(providerCalls.length, 0)
})

test('invalid JSON is rejected', async () => {
  const result = await request('/api/payments/checkout', { method: 'POST', body: '{"provider":' })
  assert.equal(result.status, 400)
  assert.equal(result.json.error.code, 'invalid_json')
})

test('a signed event with an unknown order id is ignored, not fatal', async () => {
  const result = await stripeWebhook({
    id: 'evt_unknown_order',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_unknown', client_reference_id: 'not-a-uuid', payment_status: 'paid' } },
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.result, 'no_order')
})

test('unknown provider and unknown routes are reported', async () => {
  const provider = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'paypal', email: 'a@b.co', amount: '10' },
  })
  assert.equal(provider.status, 400)
  assert.equal(provider.json.error.code, 'unknown_provider')

  const route = await request('/api/payments/nope', { auth: false })
  assert.equal(route.status, 404)
})

test('stripe refund books a negative ledger entry and closes the order', async () => {
  const orderId = globalThis.stripeOrderId
  const before = Number((await orderOf(orderId)).balance_cents)
  assert.equal(before, 3050, 'balance from the first topup plus the crypto topup')

  const refund = {
    id: 'evt_refund_flow_1',
    type: 'charge.refunded',
    data: {
      object: {
        id: 'ch_flow_1',
        payment_intent: 'pi_flow_1',
        amount: 1050,
        amount_refunded: 1050,
        refunded: true,
      },
    },
  }

  const first = await stripeWebhook(refund)
  assert.equal(first.status, 200)
  assert.equal(first.json.result, 'refund')
  assert.equal(first.json.refundedCents, 1050)

  const order = await orderOf(orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(Number(order.refunded_cents), 1050)
  assert.equal(Number(order.balance_cents), before - 1050)

  const refundEntry = await db.query(
    `select delta_cents, reason from credit_ledger where order_id = $1 and reason = 'refund' order by id desc limit 1`,
    [orderId],
  )
  assert.equal(Number(refundEntry.rows[0].delta_cents), -1050)

  const replay = await stripeWebhook(refund)
  assert.equal(replay.json.result, 'duplicate')

  const sameAmountNewEvent = await stripeWebhook({ ...refund, id: 'evt_refund_flow_1b' })
  assert.equal(sameAmountNewEvent.json.result, 'no_new_refund')
  assert.equal(Number((await orderOf(orderId)).balance_cents), before - 1050)
})

test('partial refunds book only the delta', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'partial@example.com', amount: 20 },
  })
  assert.equal(checkout.status, 201)
  const sessionId = checkout.json.checkoutUrl.split('/').pop()

  await stripeWebhook({
    id: 'evt_partial_paid',
    type: 'checkout.session.completed',
    data: { object: { id: sessionId, client_reference_id: checkout.json.orderId, payment_status: 'paid', payment_intent: 'pi_partial_1' } },
  })
  const paidBalance = Number((await orderOf(checkout.json.orderId)).balance_cents)

  const partial = await stripeWebhook({
    id: 'evt_partial_refund_1',
    type: 'charge.refunded',
    data: { object: { id: 'ch_partial', payment_intent: 'pi_partial_1', amount: 2000, amount_refunded: 800 } },
  })
  assert.equal(partial.json.result, 'refund')
  assert.equal(partial.json.refundedCents, 800)

  let order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'paid', 'partial refund keeps the order paid')
  assert.equal(Number(order.refunded_cents), 800)
  assert.equal(Number(order.balance_cents), paidBalance - 800)

  const rest = await stripeWebhook({
    id: 'evt_partial_refund_2',
    type: 'charge.refunded',
    data: { object: { id: 'ch_partial', payment_intent: 'pi_partial_1', amount: 2000, amount_refunded: 2000 } },
  })
  assert.equal(rest.json.refundedCents, 1200, 'second event books only the remaining 12.00 EUR')

  order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(Number(order.refunded_cents), 2000)
  assert.equal(Number(order.balance_cents), paidBalance - 2000)
})

test('chargeback books the disputed amount and may leave a debt', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'chargeback@example.com', amount: 10 },
  })
  assert.equal(checkout.status, 201)
  const sessionId = checkout.json.checkoutUrl.split('/').pop()

  await stripeWebhook({
    id: 'evt_cb_paid',
    type: 'checkout.session.completed',
    data: { object: { id: sessionId, client_reference_id: checkout.json.orderId, payment_status: 'paid', payment_intent: 'pi_cb_1' } },
  })
  const userId = (await db.query('select user_id from orders where id = $1', [checkout.json.orderId])).rows[0].user_id

  // Spend the credit, then lose the dispute: the balance must go negative.
  await db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, -1000, 'usage')`, [userId])
  assert.equal(Number((await orderOf(checkout.json.orderId)).balance_cents), 0)

  const dispute = await stripeWebhook({
    id: 'evt_cb_1',
    type: 'charge.dispute.created',
    data: { object: { id: 'dp_1', payment_intent: 'pi_cb_1', amount: 1000, status: 'needs_response' } },
  })
  assert.equal(dispute.status, 200)
  assert.equal(dispute.json.result, 'chargeback')
  // 10,00 EUR reversal plus the 20,00 EUR Stripe dispute fee: the ledger
  // shows the full damage, not just the reversed credit.
  assert.equal(dispute.json.balanceCents, -3000)

  const fee = await db.query(
    `select delta_cents, reason from credit_ledger where user_id = $1 and reason = 'manual_adjustment'`,
    [userId],
  )
  assert.equal(fee.rows.length, 1)
  assert.equal(Number(fee.rows[0].delta_cents), -2000)

  const order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(Number(order.refunded_cents), 1000)
  assert.equal(Number(order.balance_cents), -3000)

  // Usage may not dig a deeper hole, even with a negative balance.
  await assert.rejects(
    db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, -100, 'usage')`, [userId]),
    /insufficient credit/,
  )
})

test('dispute funds_withdrawn books the reversal even without dispute.created', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'withdrawn@example.com', amount: 10 },
  })
  assert.equal(checkout.status, 201)
  const sessionId = checkout.json.checkoutUrl.split('/').pop()

  await stripeWebhook({
    id: 'evt_wd_paid',
    type: 'checkout.session.completed',
    data: { object: { id: sessionId, client_reference_id: checkout.json.orderId, payment_status: 'paid', payment_intent: 'pi_wd_1' } },
  })
  const userId = (await db.query('select user_id from orders where id = $1', [checkout.json.orderId])).rows[0].user_id
  await db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, -1000, 'usage')`, [userId])

  // `created` never arrived (lost delivery): the withdrawal alone must lock
  // the money, or the user keeps spendable credit for funds that left.
  const withdrawn = await stripeWebhook({
    id: 'evt_wd_1',
    type: 'charge.dispute.funds_withdrawn',
    data: { object: { id: 'dp_wd_1', payment_intent: 'pi_wd_1', amount: 1000, status: 'needs_response' } },
  })
  assert.equal(withdrawn.status, 200)
  assert.equal(withdrawn.json.result, 'chargeback')
  // Reversal plus the single dispute-fee row, even though created never arrived.
  assert.equal(withdrawn.json.balanceCents, -3000)

  const order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(Number(order.refunded_cents), 1000)
  assert.equal(Number(order.balance_cents), -3000)
})

test('dispute created plus funds_withdrawn books exactly once', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'withdrawn-once@example.com', amount: 10 },
  })
  assert.equal(checkout.status, 201)
  const sessionId = checkout.json.checkoutUrl.split('/').pop()

  await stripeWebhook({
    id: 'evt_wd2_paid',
    type: 'checkout.session.completed',
    data: { object: { id: sessionId, client_reference_id: checkout.json.orderId, payment_status: 'paid', payment_intent: 'pi_wd_2' } },
  })
  const userId = (await db.query('select user_id from orders where id = $1', [checkout.json.orderId])).rows[0].user_id

  const created = await stripeWebhook({
    id: 'evt_wd2_created',
    type: 'charge.dispute.created',
    data: { object: { id: 'dp_wd_2', payment_intent: 'pi_wd_2', amount: 1000, status: 'needs_response' } },
  })
  assert.equal(created.json.result, 'chargeback')
  const rows = () =>
    db.query(`select count(*) as n from credit_ledger where user_id = $1 and reason = 'chargeback'`, [userId])
  const feeRows = () =>
    db.query(`select count(*) as n from credit_ledger where user_id = $1 and reason = 'manual_adjustment'`, [userId])
  const before = Number((await rows()).rows[0].n)

  // Same money leaving for real: cumulative total, zero delta, no second row.
  const withdrawn = await stripeWebhook({
    id: 'evt_wd2_withdrawn',
    type: 'charge.dispute.funds_withdrawn',
    data: { object: { id: 'dp_wd_2', payment_intent: 'pi_wd_2', amount: 1000, status: 'needs_response' } },
  })
  assert.equal(withdrawn.status, 200)
  assert.equal(withdrawn.json.result, 'no_new_refund')
  assert.equal(Number((await rows()).rows[0].n), before)
  // The fee was already booked with created and is not booked twice.
  assert.equal(Number((await feeRows()).rows[0].n), 1)
  assert.equal(Number((await orderOf(checkout.json.orderId)).refunded_cents), 1000)
})

test('won dispute reinstates the withdrawn money exactly once', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'reinstated@example.com', amount: 10 },
  })
  assert.equal(checkout.status, 201)
  const sessionId = checkout.json.checkoutUrl.split('/').pop()

  await stripeWebhook({
    id: 'evt_rs_paid',
    type: 'checkout.session.completed',
    data: { object: { id: sessionId, client_reference_id: checkout.json.orderId, payment_status: 'paid', payment_intent: 'pi_rs_1' } },
  })

  const created = await stripeWebhook({
    id: 'evt_rs_created',
    type: 'charge.dispute.created',
    data: { object: { id: 'dp_rs_1', payment_intent: 'pi_rs_1', amount: 1000, status: 'needs_response' } },
  })
  assert.equal(created.json.result, 'chargeback')
  // Reversal plus fee on untouched credit: the fee digs the hole.
  assert.equal(created.json.balanceCents, -2000)

  const withdrawn = await stripeWebhook({
    id: 'evt_rs_withdrawn',
    type: 'charge.dispute.funds_withdrawn',
    data: { object: { id: 'dp_rs_1', payment_intent: 'pi_rs_1', amount: 1000, status: 'needs_response' } },
  })
  assert.equal(withdrawn.json.result, 'no_new_refund')

  // Won: the withdrawal comes back in full.
  const reinstated = await stripeWebhook({
    id: 'evt_rs_reinstated',
    type: 'charge.dispute.funds_reinstated',
    data: { object: { id: 'dp_rs_1', payment_intent: 'pi_rs_1', amount: 1000, status: 'won' } },
  })
  assert.equal(reinstated.status, 200)
  assert.equal(reinstated.json.result, 'reinstated')
  // Won: the 10,00 EUR credit comes back, the 20,00 EUR fee stays — Stripe
  // does not pay the fee back.
  assert.equal(reinstated.json.balanceCents, -1000)

  // Created + withdrawn + reinstated: exactly one charge, one fee row, exactly one credit.
  const deltas = await db.query(
    `select delta_cents from credit_ledger
       where user_id = (select user_id from orders where id = $1)
       order by id`,
    [checkout.json.orderId],
  )
  assert.deepEqual(
    deltas.rows.map((row) => Number(row.delta_cents)),
    [1000, -1000, -2000, 1000],
  )

  const order = await orderOf(checkout.json.orderId)
  assert.equal(order.status, 'paid')
  assert.equal(Number(order.refunded_cents), 0)

  // Same event again: duplicate, no second credit.
  const replay = await stripeWebhook({
    id: 'evt_rs_reinstated',
    type: 'charge.dispute.funds_reinstated',
    data: { object: { id: 'dp_rs_1', payment_intent: 'pi_rs_1', amount: 1000, status: 'won' } },
  })
  assert.equal(replay.json.result, 'duplicate')
  const again = await db.query(
    `select coalesce(sum(delta_cents), 0) as total from credit_ledger
       where user_id = (select user_id from orders where id = $1)`,
    [checkout.json.orderId],
  )
  assert.equal(Number(again.rows[0].total), -1000)
})

test('reinstated before paid answers unpaid and defers nothing', async () => {
  // Practically impossible (disputes take days, paid takes seconds), but a
  // replayed or misordered delivery must not crash on the deferred kind check.
  const early = await stripeWebhook({
    id: 'evt_rs_early',
    type: 'charge.dispute.funds_reinstated',
    data: { object: { id: 'dp_rs_early', payment_intent: 'pi_rs_nonexistent', amount: 1000, status: 'won' } },
  })
  assert.equal(early.status, 200)
  assert.equal(early.json.result, 'unpaid')
  const deferred = await db.query(`select count(*)::int as n from deferred_refunds where event_id = 'evt_rs_early'`)
  assert.equal(Number(deferred.rows[0].n), 0)
})

test('public checkout creates an order without the bearer token', async () => {
  providerCalls = []
  const { status, json } = await request('/api/payments/public/checkout', {
    method: 'POST',
    auth: false,
    headers: { 'x-forwarded-for': '198.51.100.10' },
    body: { provider: 'stripe', email: 'Public@Example.com', amountCents: 2500 },
  })
  assert.equal(status, 201)
  assert.equal(json.provider, 'stripe')
  assert.equal(json.amountCents, 2500)
  assert.equal(json.currency, 'EUR')
  assert.equal('userId' in json, false)
  assert.match(json.checkoutUrl, /^https:\/\/checkout\.stripe\.test\//)

  const form = new URLSearchParams(providerCalls.at(-1).body)
  assert.equal(form.get('client_reference_id'), json.orderId)
  assert.equal(form.get('customer_email'), 'public@example.com')
  assert.equal(form.get('success_url'), `https://apinex.test/credit?status=success&order=${json.orderId}`)
  assert.equal(form.get('cancel_url'), `https://apinex.test/credit?status=cancelled&order=${json.orderId}`)
})

test('public order status shows payment state but no account data', async () => {
  const created = await request('/api/payments/public/checkout', {
    method: 'POST',
    auth: false,
    headers: { 'x-forwarded-for': '198.51.100.11' },
    body: { provider: 'stripe', email: 'status@example.com', amountCents: 500 },
  })
  const orderId = created.json.orderId

  const paid = await stripeWebhook({
    id: `evt_public_${orderId.slice(0, 8)}`,
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_public_1', client_reference_id: orderId, payment_status: 'paid' } },
  })
  assert.equal(paid.status, 200)
  assert.equal(paid.json.result, 'paid')

  const { status, json } = await request(`/api/payments/public/orders/${orderId}`, {
    auth: false,
    headers: { 'x-forwarded-for': '198.51.100.11' },
  })
  assert.equal(status, 200)
  assert.equal(json.status, 'paid')
  assert.equal(json.amountCents, 500)
  assert.deepEqual(Object.keys(json).sort(), ['amountCents', 'currency', 'orderId', 'paidAt', 'provider', 'status'])
})

test('public checkout rejects bad input and rate limits per ip', async () => {
  const ip = '198.51.100.20'
  const call = (body) =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body,
    })

  const tooSmall = await call({ provider: 'stripe', email: 'rate-small@example.com', amountCents: 100 })
  assert.equal(tooSmall.status, 400)
  assert.equal(tooSmall.json.error.code, 'amount_out_of_range')

  const unknownProvider = await call({ provider: 'paypal', email: 'rate-provider@example.com', amountCents: 500 })
  assert.equal(unknownProvider.status, 400)
  assert.equal(unknownProvider.json.error.code, 'unknown_provider')

  // 6 allowed per window; the two rejected attempts above already count.
  let allowed = 0
  for (let i = 0; i < 8; i++) {
    const result = await call({ provider: 'stripe', email: `rate-${i}@example.com`, amountCents: 500 })
    if (result.status === 201) allowed += 1
    else {
      assert.equal(result.status, 429)
      assert.equal(result.json.error.code, 'rate_limited')
      break
    }
  }
  assert.equal(allowed, 4)
})

test('public checkout is idempotent per client key', async () => {
  providerCalls = []
  const ip = '198.51.100.30'
  const body = { provider: 'stripe', email: 'idem@example.com', amountCents: 1500, clientKey: 'attempt-idem-0001' }
  const call = () =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body,
    })

  const first = await call()
  assert.equal(first.status, 201)
  assert.equal(first.json.reused, false)

  const second = await call()
  assert.equal(second.status, 201)
  assert.equal(second.json.reused, true)
  assert.equal(second.json.orderId, first.json.orderId)
  assert.equal(second.json.checkoutUrl, first.json.checkoutUrl)

  // Exactly one provider session: the second click must not open a new invoice.
  assert.equal(providerCalls.filter((call) => call.url === '/v1/checkout/sessions').length, 1)
})

test('a client key is bound to its amount and email', async () => {
  providerCalls = []
  const ip = '198.51.100.31'
  const body = { provider: 'stripe', email: 'bound@example.com', amountCents: 1500, clientKey: 'attempt-bound-0001' }
  const call = (patch) =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body: { ...body, ...patch },
    })

  assert.equal((await call()).status, 201)
  const otherAmount = await call({ amountCents: 2500 })
  assert.equal(otherAmount.status, 400)
  assert.equal(otherAmount.json.error.code, 'client_key_conflict')

  const otherEmail = await call({ email: 'someone@example.com' })
  assert.equal(otherEmail.status, 400)
  assert.equal(otherEmail.json.error.code, 'client_key_conflict')
  assert.equal(providerCalls.filter((call) => call.url === '/v1/checkout/sessions').length, 1)
})

test('an open pending order is reused when no key is sent', async () => {
  providerCalls = []
  const ip = '198.51.100.32'
  const body = { provider: 'nowpayments', email: 'reuse@example.com', amountCents: 3000 }
  const call = (patch = {}) =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body: { ...body, ...patch },
    })

  const first = await call()
  assert.equal(first.status, 201)
  const second = await call()
  assert.equal(second.status, 201)
  assert.equal(second.json.orderId, first.json.orderId)
  assert.equal(second.json.reused, true)
  assert.equal(providerCalls.filter((call) => call.url === '/v1/invoice').length, 1)

  // A different amount is a different purchase and gets its own order.
  const other = await call({ amountCents: 4000 })
  assert.equal(other.status, 201)
  assert.notEqual(other.json.orderId, first.json.orderId)
})

test('an open pending order older than 15 minutes is not reused', async () => {
  const ip = '198.51.100.33'
  const body = { provider: 'nowpayments', email: 'stale@example.com', amountCents: 900 }
  const call = () =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body,
    })

  const first = await call()
  assert.equal(first.status, 201)
  await db.query(`update orders set created_at = now() - interval '16 minutes' where id = $1`, [
    first.json.orderId,
  ])

  const second = await call()
  assert.equal(second.status, 201)
  assert.equal(second.json.reused, false)
  assert.notEqual(second.json.orderId, first.json.orderId)
})

test('a stale client key is released so the buyer can retry', async () => {
  const ip = '198.51.100.34'
  const body = {
    provider: 'stripe',
    email: 'stale-key@example.com',
    amountCents: 1200,
    clientKey: 'attempt-stale-0001',
  }
  const call = () =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body,
    })

  const first = await call()
  assert.equal(first.status, 201)
  await db.query(`update orders set created_at = now() - interval '16 minutes' where id = $1`, [
    first.json.orderId,
  ])

  const second = await call()
  assert.equal(second.status, 201)
  assert.equal(second.json.reused, false)
  assert.notEqual(second.json.orderId, first.json.orderId)
})

test('the storage layer returns the winner of a client-key race', async () => {
  const repo = createRepository(pgPoolAdapter(db))
  const order = { email: 'race@example.com', provider: 'stripe', amountCents: 500, currency: 'EUR', metadata: {} }
  const first = await repo.createOrder({ ...order, clientKey: 'race-key-0001' })
  const second = await repo.createOrder({ ...order, clientKey: 'race-key-0001' })
  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(second.id, first.id)
})

test('gateway endpoints answer 503 when GATEWAY_API_TOKEN is not set', async () => {
  const noGateway = { ...config, gatewayApiToken: '' }
  const service = createPaymentsService({ config: noGateway, repo, providers, logger: SILENT_LOGGER })
  const offline = createAppServer({ config: noGateway, service, providers, db: pgPoolAdapter(db), logger: SILENT_LOGGER })
  await new Promise((resolve) => offline.listen(0, '127.0.0.1', resolve))
  const offlineUrl = `http://127.0.0.1:${offline.address().port}`
  try {
    const usage = await fetch(`${offlineUrl}/api/payments/internal/usage`, {
      method: 'POST',
      headers: { authorization: 'Bearer anything', 'content-type': 'application/json' },
      body: JSON.stringify({ events: [] }),
    })
    assert.equal(usage.status, 503)
    assert.equal((await usage.json()).error.code, 'usage_disabled')

    const balance = await fetch(`${offlineUrl}/api/payments/internal/balance?email=x@example.com`, {
      headers: { authorization: 'Bearer anything' },
    })
    assert.equal(balance.status, 503)
    assert.equal((await balance.json()).error.code, 'usage_disabled')
  } finally {
    await new Promise((resolve) => offline.close(resolve))
  }
})

test('the gateway name comes from the config, not the request body', async () => {
  const body = { events: [{ requestId: 'req_gateway_name', email: 'name@example.com', amountCents: 10 }] }

  const first = await request('/api/payments/internal/usage', {
    method: 'POST',
    auth: false,
    headers: GATEWAY,
    body: { ...body, gateway: 'renamed-gate' },
  })
  assert.equal(first.status, 200)
  assert.equal(first.json.accepted, 1)

  // Same request id, different body gateway name: still a duplicate, so the
  // namespace cannot be split by a typo and billed twice.
  const replay = await request('/api/payments/internal/usage', {
    method: 'POST',
    auth: false,
    headers: GATEWAY,
    body: { ...body, gateway: 'apinexgate' },
  })
  assert.equal(replay.status, 200)
  assert.equal(replay.json.duplicates, 1)
  assert.equal(replay.json.accepted, 0)

  const stored = await db.query(`select gateway from usage_events where request_id = 'req_gateway_name'`)
  assert.equal(stored.rows[0].gateway, 'test-gateway')
})

test('the gate answers a zero, blocked balance for an unknown email', async () => {
  const gate = await balanceOf('email=never-seen@example.com')
  assert.equal(gate.status, 200)
  assert.equal(gate.json.balanceCents, 0)
  assert.equal(gate.json.blocked, true)
  assert.equal(gate.json.known, false)
  assert.equal(gate.json.userId, null)
  assert.equal(gate.json.topUpUrl, 'https://apinex.test/credit')
})

test('a forged X-Forwarded-For prefix does not reset the rate limit', async () => {
  const realIp = '198.51.100.88'
  const call = (prefix) =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': `${prefix}, ${realIp}` },
      body: { provider: 'stripe', email: `xff-${prefix.replaceAll('.', '-')}@example.com`, amountCents: 500 },
    })

  // Two different forged prefixes, same real address: one bucket, both count.
  assert.equal((await call('10.0.0.1')).status, 201)
  assert.equal((await call('10.0.0.2')).status, 201)

  let allowed = 2
  for (let i = 0; i < 7; i += 1) {
    const result = await call(`172.16.0.${i}`)
    if (result.status === 201) {
      allowed += 1
      continue
    }
    assert.equal(result.status, 429)
    assert.equal(result.json.error.code, 'rate_limited')
    break
  }
  assert.equal(allowed, 6)
})

test('public checkout limits a single email across many ip addresses', async () => {
  const call = (ip, email = 'flood@example.com') =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body: { provider: 'stripe', email, amountCents: 500 },
    })

  // Each request comes from a different address, but they all hit one bucket.
  assert.equal((await call('198.51.100.91')).status, 201)
  assert.equal((await call('198.51.100.92', 'Flood@Example.com')).status, 201)
  assert.equal((await call('198.51.100.93')).status, 201)

  const blocked = await call('198.51.100.94')
  assert.equal(blocked.status, 429)
  assert.equal(blocked.json.error.code, 'rate_limited')
  assert.match(blocked.json.error.message, /this address/)
})

test('requests without an email never touch the email bucket', async () => {
  const call = (ip) =>
    request('/api/payments/public/checkout', {
      method: 'POST',
      auth: false,
      headers: { 'x-forwarded-for': ip },
      body: { provider: 'stripe', amountCents: 500 },
    })

  // No address, no bucket: more attempts than the email limit allows, each
  // from its own address so the ip bucket stays out of it. Every attempt
  // must fail validation — none may be throttled by a shared empty bucket.
  for (let i = 0; i < 5; i += 1) {
    const result = await call(`198.51.100.${101 + i}`)
    assert.equal(result.status, 400)
  }
})

test('nowpayments refunded reverses the full credit and sets refunded_at', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'nowpayments', email: 'np-refund@example.com', amount: '12' },
  })
  const orderId = checkout.json.orderId
  const paymentId = 'np_pay_refund_1'

  const paid = await nowPaymentsWebhook({
    payment_id: paymentId,
    payment_status: 'finished',
    order_id: orderId,
    price_amount: 12,
    pay_currency: 'btc',
    pay_amount: '0.0002',
    payin_hash: 'hash_refund_1',
  })
  assert.equal(paid.status, 200)
  assert.equal(paid.json.result, 'paid')

  const refund = await nowPaymentsWebhook({ payment_id: paymentId, payment_status: 'refunded', order_id: orderId })
  assert.equal(refund.status, 200)
  assert.equal(refund.json.result, 'refund')
  assert.equal(refund.json.balanceCents, 0)

  // The same status again is a replay, not a second reversal.
  const replay = await nowPaymentsWebhook({ payment_id: paymentId, payment_status: 'refunded', order_id: orderId })
  assert.equal(replay.json.result, 'duplicate')

  const order = await orderOf(orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(Number(order.refunded_cents), 1200)
  assert.ok(order.refunded_at, 'refunded_at is set')

  const ledger = await db.query('select delta_cents, reason from credit_ledger where order_id=$1 order by id', [orderId])
  assert.deepEqual(
    ledger.rows.map((row) => [Number(row.delta_cents), row.reason]),
    [
      [1200, 'topup'],
      [-1200, 'refund'],
    ],
  )
})

test('nowpayments refund of already spent credit leaves a recorded debt', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'nowpayments', email: 'np-debt@example.com', amount: '10' },
  })
  const orderId = checkout.json.orderId
  const paymentId = 'np_pay_debt_1'

  await nowPaymentsWebhook({
    payment_id: paymentId,
    payment_status: 'finished',
    order_id: orderId,
    price_amount: 10,
    pay_currency: 'eth',
    pay_amount: '0.01',
  })

  const { rows } = await db.query('select user_id from orders where id=$1', [orderId])
  const userId = rows[0].user_id
  await db.query("insert into credit_ledger (user_id, delta_cents, reason) values ($1, -1000, 'usage')", [userId])

  const refund = await nowPaymentsWebhook({ payment_id: paymentId, payment_status: 'refunded', order_id: orderId })
  assert.equal(refund.json.result, 'refund')
  assert.equal(refund.json.balanceCents, -1000)

  const order = await orderOf(orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(Number(order.balance_cents), -1000)

  // The debt is visible, but usage still cannot dig deeper.
  await assert.rejects(
    db.query("insert into credit_ledger (user_id, delta_cents, reason) values ($1, -100, 'usage')", [userId]),
    /insufficient credit/,
  )
})

test('the schema refuses to reverse more than was credited', async () => {
  const { rows } = await db.query('select id from orders limit 1')
  await assert.rejects(
    db.query('update orders set refunded_cents = credited_cents + 1 where id = $1', [rows[0].id]),
    /orders_refunded_within_credited/,
  )
})

const GATEWAY = { authorization: 'Bearer test-gateway-token' }

async function ingest(events, extra = {}) {
  return request('/api/payments/internal/usage', {
    method: 'POST',
    auth: false,
    headers: GATEWAY,
    body: { gateway: 'apinexgate', events, ...extra },
  })
}

async function balanceOf(query) {
  return request(`/api/payments/internal/balance?${query}`, { auth: false, headers: GATEWAY })
}

test('usage is booked once per request and never overdraws', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'usage@example.com', amount: '10' },
  })
  const orderId = checkout.json.orderId
  await stripeWebhook({
    id: `evt_usage_topup_${orderId.slice(0, 8)}`,
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_usage_1', client_reference_id: orderId, payment_status: 'paid' } },
  })

  const first = await ingest([
    { requestId: 'req_1', email: 'usage@example.com', model: 'gpt-test', amountCents: 700, inputTokens: 1000, outputTokens: 200 },
  ])
  assert.equal(first.status, 200)
  assert.equal(first.json.accepted, 1)
  assert.equal(first.json.billedCents, 700)
  assert.equal(first.json.unbilledCents, 0)

  // A retried batch must not charge twice.
  const replay = await ingest([{ requestId: 'req_1', email: 'usage@example.com', amountCents: 700 }])
  assert.equal(replay.json.duplicates, 1)
  assert.equal(replay.json.billedCents, 0)

  // 1000 cents against a remaining balance of 300: book 300, expose 700.
  const overdraw = await ingest([{ requestId: 'req_2', email: 'usage@example.com', amountCents: 1000 }])
  assert.equal(overdraw.json.billedCents, 300)
  assert.equal(overdraw.json.unbilledCents, 700)

  const gate = await balanceOf('email=usage@example.com')
  assert.equal(gate.status, 200)
  assert.equal(gate.json.balanceCents, 0)
  assert.equal(gate.json.blocked, true)
  assert.equal(gate.json.currency, 'EUR')
  assert.match(gate.json.topUpUrl, /\/credit$/)

  const ledger = await db.query(
    "select delta_cents from credit_ledger where reason = 'usage' and user_id = (select id from users where email = 'usage@example.com') order by id",
  )
  assert.deepEqual(
    ledger.rows.map((row) => Number(row.delta_cents)),
    [-700, -300],
  )

  const unbilled = await db.query(
    "select amount_cents, billed_cents, unbilled_cents from usage_events where request_id = 'req_2'",
  )
  assert.equal(Number(unbilled.rows[0].amount_cents), 1000)
  assert.equal(Number(unbilled.rows[0].billed_cents), 300)
  assert.equal(Number(unbilled.rows[0].unbilled_cents), 700)
})

test('usage creates the account on demand and is unbilled without credit', async () => {
  const result = await ingest([{ requestId: 'req_new_user', email: 'fresh@example.com', amountCents: 250 }])
  assert.equal(result.json.accepted, 1)
  assert.equal(result.json.billedCents, 0)
  assert.equal(result.json.unbilledCents, 250)

  const gate = await balanceOf('email=fresh@example.com')
  assert.equal(gate.status, 200)
  assert.equal(gate.json.balanceCents, 0)
  assert.equal(gate.json.blocked, true)
})

test('an interleaved batch books each account against its own balance', async () => {
  const seeded = await db.query(
    `insert into users (email) values ('batch-a@example.com'), ('batch-b@example.com') returning id, email`,
  )
  const idA = seeded.rows.find((row) => row.email === 'batch-a@example.com').id
  await db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, 500, 'topup')`, [idA])

  const result = await ingest([
    { requestId: 'req_batch_a1', email: 'batch-a@example.com', amountCents: 300 },
    { requestId: 'req_batch_b1', email: 'batch-b@example.com', amountCents: 250 },
    { requestId: 'req_batch_a2', email: 'batch-a@example.com', amountCents: 400 },
  ])
  assert.equal(result.status, 200)
  assert.equal(result.json.accepted, 3)
  // A: 300 + 200 billed, 200 unbilled. B has no credit: fully unbilled.
  assert.equal(result.json.billedCents, 500)
  assert.equal(result.json.unbilledCents, 450)

  const events = await db.query(
    `select request_id, billed_cents, unbilled_cents, api_key_id from usage_events
      where request_id in ('req_batch_a1', 'req_batch_b1', 'req_batch_a2') order by request_id`,
  )
  assert.deepEqual(
    events.rows.map((row) => [row.request_id, Number(row.billed_cents), Number(row.unbilled_cents)]),
    [
      ['req_batch_a1', 300, 0],
      ['req_batch_a2', 200, 200],
      ['req_batch_b1', 0, 250],
    ],
  )
  assert.ok(events.rows.every((row) => row.api_key_id === null))

  const balances = await db.query(
    `select email, balance_cents from users where email like 'batch-%' order by email`,
  )
  assert.deepEqual(
    balances.rows.map((row) => [row.email, Number(row.balance_cents)]),
    [
      ['batch-a@example.com', 0],
      ['batch-b@example.com', 0],
    ],
  )
})

test('gateway endpoints need their own token and validate input', async () => {
  const noToken = await request('/api/payments/internal/balance?email=usage@example.com', { auth: false })
  assert.equal(noToken.status, 401)

  const wrongToken = await request('/api/payments/internal/usage', {
    method: 'POST',
    auth: false,
    headers: { authorization: 'Bearer nope' },
    body: { events: [] },
  })
  assert.equal(wrongToken.status, 401)

  const empty = await ingest([])
  assert.equal(empty.status, 400)
  assert.equal(empty.json.error.code, 'invalid_usage_batch')

  const badAmount = await ingest([{ requestId: 'req_bad', email: 'a@b.co', amountCents: -5 }])
  assert.equal(badAmount.status, 400)
  assert.equal(badAmount.json.error.code, 'invalid_usage_event')

  const badEmail = await ingest([{ requestId: 'req_bad_email', email: 'nope', amountCents: 10 }])
  assert.equal(badEmail.status, 400)

  // Unknown accounts are blocked, not 404: a gateway must never treat "no such
  // account" as "no limits".
  const ghost = await balanceOf('email=ghost@example.com')
  assert.equal(ghost.status, 200)
  assert.equal(ghost.json.balanceCents, 0)
  assert.equal(ghost.json.blocked, true)
  assert.equal(ghost.json.known, false)
  assert.equal(ghost.json.userId, null)
})

test('a retried paid event after a refund changes neither status nor credit', async () => {
  const checkout = await request('/api/payments/checkout', {
    method: 'POST',
    body: { provider: 'stripe', email: 'replay-paid@example.com', amountCents: 1200 },
  })
  const orderId = checkout.json.orderId
  const paidEvent = (id) =>
    stripeWebhook({
      id,
      type: 'checkout.session.completed',
      data: {
        object: { id: 'cs_replay', client_reference_id: orderId, payment_status: 'paid', payment_intent: 'pi_replay' },
      },
    })

  assert.equal((await paidEvent('evt_replay_paid_1')).json.result, 'paid')
  const refund = await stripeWebhook({
    id: 'evt_replay_refund',
    type: 'charge.refunded',
    data: { object: { id: 'ch_replay', payment_intent: 'pi_replay', amount: 1200, amount_refunded: 1200 } },
  })
  assert.equal(refund.json.result, 'refund')

  const replay = await paidEvent('evt_replay_paid_2')
  assert.equal(replay.status, 200)
  assert.equal(replay.json.result, 'already_credited')

  const order = await orderOf(orderId)
  assert.equal(order.status, 'refunded')
  assert.equal(order.refunded_cents, 1200)
  assert.equal(order.balance_cents, 0)
  const topups = await db.query(
    `select count(*)::int as n from credit_ledger where order_id = $1 and reason = 'topup'`,
    [orderId],
  )
  assert.equal(topups.rows[0].n, 1)
  await assertLedgerInvariant()
})

test('a refund that arrives before the paid event is applied when the payment lands', async () => {
  const createOrder = async (email, amountCents) => {
    const checkout = await request('/api/payments/checkout', {
      method: 'POST',
      body: { provider: 'stripe', email, amountCents },
    })
    assert.equal(checkout.status, 201)
    return checkout.json.orderId
  }
  const paidEvent = (id, orderId, paymentIntent) =>
    stripeWebhook({
      id,
      type: 'checkout.session.completed',
      data: {
        object: { id: `cs_${id}`, client_reference_id: orderId, payment_status: 'paid', payment_intent: paymentIntent },
      },
    })

  // Full refund first: the order is still pending and has no payment id yet.
  const fullOrderId = await createOrder('early-full@example.com', 2000)
  const early = await stripeWebhook({
    id: 'evt_early_refund',
    type: 'charge.refunded',
    data: { object: { id: 'ch_early', payment_intent: 'pi_early', amount: 2000, amount_refunded: 2000 } },
  })
  assert.equal(early.status, 200)
  assert.equal(early.json.result, 'deferred')
  assert.equal((await orderOf(fullOrderId)).status, 'pending')
  await assertLedgerInvariant()

  const paid = await paidEvent('evt_early_paid', fullOrderId, 'pi_early')
  assert.equal(paid.json.result, 'paid')
  assert.equal(paid.json.deferredRefunds, 1)

  const fullOrder = await orderOf(fullOrderId)
  assert.equal(fullOrder.status, 'refunded')
  assert.equal(fullOrder.refunded_cents, 2000)
  assert.equal(fullOrder.balance_cents, 0)
  await assertLedgerInvariant()

  // Partial refund first: the credit stays, only the refunded part is reversed.
  const partialOrderId = await createOrder('early-partial@example.com', 2000)
  const partial = await stripeWebhook({
    id: 'evt_early_partial',
    type: 'charge.refunded',
    data: { object: { id: 'ch_early_partial', payment_intent: 'pi_early_partial', amount: 2000, amount_refunded: 500 } },
  })
  assert.equal(partial.json.result, 'deferred')
  const partialPaid = await paidEvent('evt_early_partial_paid', partialOrderId, 'pi_early_partial')
  assert.equal(partialPaid.json.result, 'paid')

  const partialOrder = await orderOf(partialOrderId)
  assert.equal(partialOrder.status, 'paid')
  assert.equal(partialOrder.refunded_cents, 500)
  assert.equal(partialOrder.balance_cents, 1500)
  await assertLedgerInvariant()
})

test('a refund for an unknown payment intent waits instead of being lost', async () => {
  const totalBefore = (await db.query('select count(*)::int as n from credit_ledger')).rows[0].n
  const result = await stripeWebhook({
    id: 'evt_refund_unknown',
    type: 'charge.refunded',
    data: { object: { id: 'ch_unknown', payment_intent: 'pi_does_not_exist', amount: 500, amount_refunded: 500 } },
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.result, 'deferred')
  const totalAfter = (await db.query('select count(*)::int as n from credit_ledger')).rows[0].n
  assert.equal(totalAfter, totalBefore)

  const deferred = await db.query(
    `select count(*)::int as n from deferred_refunds where event_id = 'evt_refund_unknown' and applied_at is null`,
  )
  assert.equal(deferred.rows[0].n, 1)
})

// The blind spot this closes: a customer webhook that never left Svix is only
// visible if the ops ping reporting it also reaches /metrics. This walks the
// production path — service → notify → alerter → counter → scrape — with a
// real signed webhook, not a stub call.
test('a failed Svix send pings Discord and lands on /metrics as http_error', async () => {
  const metrics = createMetrics()
  const failures = []
  const alerter = createOpsAlerter({
    config: { discord: { webhookUrl: 'https://discord.example/webhook' } },
    logger: SILENT_LOGGER,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    onFailure: (reason) => {
      failures.push(reason)
      metrics.countOpsAlertFailure(reason)
    },
  })
  const webhooks = { enabled: true, send: async () => ({ sent: false, reason: 'send_failed' }) }
  const service = createPaymentsService({ config, repo, providers, logger: SILENT_LOGGER, webhooks, opsAlerts: alerter })
  const own = createAppServer({ config, service, providers, db: pgPoolAdapter(db), logger: SILENT_LOGGER, metrics })
  await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve))
  const ownUrl = `http://127.0.0.1:${own.address().port}`

  try {
    const checkout = await fetch(`${ownUrl}/api/payments/checkout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${API_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stripe', email: 'ops-alert@example.com', amount: '10.50' }),
    })
    assert.equal(checkout.status, 201)
    const { orderId, checkoutUrl } = await checkout.json()

    const event = JSON.stringify({
      id: 'evt_ops_alert_1',
      type: 'checkout.session.completed',
      data: {
        object: { id: checkoutUrl.split('/').pop(), client_reference_id: orderId, payment_status: 'paid' },
      },
    })
    const hook = await fetch(`${ownUrl}/api/payments/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeSign(event) },
      body: event,
    })
    assert.equal(hook.status, 200)

    // notify() is fire-and-forget: poll instead of assuming the tick ran.
    let text = ''
    for (let attempt = 0; attempt < 50; attempt += 1) {
      text = await (await fetch(`${ownUrl}/api/payments/metrics`)).text()
      if (text.includes('ops_alert_failed_total{reason="http_error"} 1')) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.deepEqual(failures, ['http_error'], 'genau ein Ops-Ping, gezählt als http_error')
    assert.match(text, /^apinex_payments_ops_alert_failed_total\{reason="http_error"\} 1$/m)
    assert.match(text, /^# TYPE apinex_payments_ops_alert_failed_total counter$/m)
  } finally {
    await new Promise((resolve) => own.close(resolve))
  }
})
