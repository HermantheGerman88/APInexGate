// Provider-Abgleich: Vergleichsregeln, Listen-Mapping beider Provider und die
// DB-Abfrage für den Abgleich — ohne echte Provider-Keys und ohne Webhooks.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { reconcileOrders } from '../src/reconcile.mjs'
import { formatReconcileReport } from '../scripts/provider-reconcile.mjs'
import { createRepository } from '../src/db.mjs'
import { createStripeProvider } from '../src/providers/stripe.mjs'
import { createNowPaymentsProvider } from '../src/providers/nowpayments.mjs'

function local(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    provider: 'stripe',
    status: 'paid',
    amountCents: 1000,
    creditedCents: 1000,
    refundedCents: 0,
    providerOrderId: 'cs_test_1',
    providerPaymentId: 'pi_test_1',
    createdAt: new Date().toISOString(),
    paidAt: new Date().toISOString(),
    topupCents: 1000,
    reversalCents: 0,
    ...overrides,
  }
}

function remote(overrides = {}) {
  return {
    provider: 'stripe',
    orderId: '11111111-1111-4111-8111-111111111111',
    providerOrderId: 'cs_test_1',
    providerPaymentId: 'pi_test_1',
    state: 'paid',
    amountCents: 1000,
    ...overrides,
  }
}

test('gleiche Stände erzeugen keine Befunde', async () => {
  const orders = [
    local(),
    local({
      id: '22222222-2222-4222-8222-222222222222',
      status: 'refunded',
      refundedCents: 1000,
      providerOrderId: 'cs_test_2',
      providerPaymentId: 'pi_test_2',
      reversalCents: 1000,
    }),
    local({
      id: '33333333-3333-4333-8333-333333333333',
      status: 'pending',
      creditedCents: 0,
      providerOrderId: 'cs_test_3',
      providerPaymentId: null,
      topupCents: 0,
    }),
  ]
  const remotes = [
    remote(),
    // Nach einer Erstattung bleibt die Session bezahlt: kein Widerspruch.
    remote({
      orderId: '22222222-2222-4222-8222-222222222222',
      providerOrderId: 'cs_test_2',
      providerPaymentId: 'pi_test_2',
      state: 'paid',
    }),
    remote({
      orderId: '33333333-3333-4333-8333-333333333333',
      providerOrderId: 'cs_test_3',
      state: 'pending',
      providerPaymentId: null,
    }),
  ]
  const { findings, stats } = reconcileOrders(orders, remotes)
  assert.equal(findings.length, 0)
  assert.equal(stats.localOrders, 3)
  assert.equal(stats.remoteEntries, 3)
})

test('bezahlte Provider-Seite bei lokaler Pending-Order meldet fehlenden Webhook', async () => {
  const { findings } = reconcileOrders(
    [local({ status: 'pending', creditedCents: 0, topupCents: 0 })],
    [remote({ state: 'paid' })],
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'missing_webhook')
  assert.equal(findings[0].orderId, '11111111-1111-4111-8111-111111111111')
})

test('Erstattung beim Provider ohne lokale Buchung meldet fehlenden Refund-Webhook', async () => {
  const missed = reconcileOrders([local({ status: 'paid' })], [remote({ state: 'refunded' })])
  assert.equal(missed.findings.length, 1)
  assert.equal(missed.findings[0].type, 'missing_webhook')

  const done = reconcileOrders(
    [local({ status: 'refunded', refundedCents: 1000, reversalCents: 1000 })],
    [remote({ state: 'refunded' })],
  )
  assert.equal(done.findings.length, 0)
})

test('bezahlte Order ohne Topup-Zeile meldet ledger_topup_mismatch', async () => {
  const { findings } = reconcileOrders(
    // Provider und Order stimmen überein — trotzdem fehlt Geld im Ledger.
    [local({ creditedCents: 1000, topupCents: 0 })],
    [remote({ state: 'paid' })],
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'ledger_topup_mismatch')
  assert.match(findings[0].detail, /Topup-Zeilen 0/)
})

test('erstattete Order ohne Gegenbuchung meldet ledger_refund_mismatch', async () => {
  const { findings } = reconcileOrders(
    [local({ status: 'refunded', refundedCents: 1000, reversalCents: 0 })],
    [remote({ state: 'refunded' })],
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'ledger_refund_mismatch')
})

test('lokal fehlender Provider-Eintrag plus fehlender Topup meldet beides', async () => {
  const { findings } = reconcileOrders([local({ status: 'paid', topupCents: 0 })], [])
  assert.deepEqual(
    findings.map((entry) => entry.type).sort(),
    ['ledger_topup_mismatch', 'local_only'],
  )
})

test('lokal bezahlt, Provider abgelaufen: Stand weicht ab', async () => {
  const { findings } = reconcileOrders([local({ status: 'paid' })], [remote({ state: 'expired' })])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'state_diverged')
})

test('gleiche Order, anderer Betrag: Betrags-Befund', async () => {
  const { findings } = reconcileOrders([local({ amountCents: 1000 })], [remote({ amountCents: 2000 })])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'amount_mismatch')
})

test('Provider-Geld ohne lokale Order meldet provider_only, offene Sessions nicht', async () => {
  const { findings } = reconcileOrders([], [remote({ orderId: 'unbekannte-order', providerOrderId: 'cs_x', state: 'paid' })])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'provider_only')

  const quiet = reconcileOrders([], [remote({ orderId: null, providerOrderId: 'cs_open', state: 'pending' })])
  assert.equal(quiet.findings.length, 0)
})

test('lokal bezahlte Order ohne Provider-Eintrag meldet local_only, pending nicht', async () => {
  const { findings } = reconcileOrders([local({ status: 'paid' })], [])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'local_only')

  // Pending ohne Befund — die Hinweis-Details prüft der eigene Test unten.
  const quiet = reconcileOrders([local({ status: 'pending', creditedCents: 0, topupCents: 0 })], [])
  assert.equal(quiet.findings.length, 0)
})

test('pending ohne Provider-Objekt landet als Hinweis, nicht als Befund', async () => {
  const { findings, notices } = reconcileOrders(
    [local({ status: 'pending', creditedCents: 0, topupCents: 0, amountCents: 2500 })],
    [],
  )
  assert.equal(findings.length, 0)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].orderId, '11111111-1111-4111-8111-111111111111')
  assert.equal(notices[0].amountCents, 2500)

  // Mit Provider-Gegenstück und ohne: kein Hinweis, kein Befund.
  const matched = reconcileOrders(
    [local({ status: 'pending', creditedCents: 0, topupCents: 0 })],
    [remote({ state: 'pending', providerPaymentId: null, amountCents: 1000 })],
  )
  assert.equal(matched.findings.length, 0)
  assert.equal(matched.notices.length, 0)

  // Terminal ohne Gegenstück bleibt still: weder Alarm noch Hinweis.
  for (const status of ['failed', 'expired']) {
    const quiet = reconcileOrders([local({ status, creditedCents: 0, topupCents: 0 })], [])
    assert.equal(quiet.findings.length, 0)
    assert.equal(quiet.notices.length, 0)
  }
})

test('Match klappt auch ohne Order-Id über Session- und Payment-Referenz', async () => {
  // NOWPayments-Fall: kein order_id in der Liste, aber payment_id bekannt.
  const byPayment = reconcileOrders(
    [local({ provider: 'nowpayments', providerOrderId: null })],
    [
      {
        provider: 'nowpayments',
        orderId: null,
        providerOrderId: '891',
        providerPaymentId: 'pi_test_1',
        state: 'paid',
        amountCents: 1000,
      },
    ],
  )
  assert.equal(byPayment.findings.length, 0)

  // Stripe-Fall: Session-Id aus attachCheckout trifft.
  const bySession = reconcileOrders([local({ providerPaymentId: null })], [remote({ orderId: null, state: 'paid' })])
  assert.equal(bySession.findings.length, 0)
})

test('mehrere Provider-Zeilen je Order: der weiteste Stand gewinnt', async () => {
  const { findings } = reconcileOrders([local({ status: 'paid' })], [
    remote({ state: 'pending' }),
    remote({ state: 'paid' }),
  ])
  assert.equal(findings.length, 0)
})

function stubFetch(payload, { ok = true, status = 200 } = {}) {
  return async () => ({
    ok,
    status,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
    json: async () => {
      if (typeof payload === 'string') throw new SyntaxError('invalid json')
      return payload
    },
  })
}

test('der Report listet Hinweise getrennt von Befunden', async () => {
  const text = formatReconcileReport({
    checkedAt: '2026-11-26T00:00:00.000Z',
    sinceDays: 2,
    stats: { localOrders: 1, remoteEntries: 0, byType: {} },
    findings: [],
    notices: [
      {
        type: 'pending_without_provider',
        provider: 'stripe',
        orderId: '11111111-1111-4111-8111-111111111111',
        amountCents: 2500,
        createdAt: '2026-11-25T10:00:00.000Z',
        detail: 'offen, kein Provider-Eintrag im Fenster',
      },
    ],
  })
  assert.match(text, /keine Abweichung/)
  assert.match(text, /kein Alarm/)
  assert.match(text, /11111111-1111-4111-8111-111111111111/)
  assert.match(text, /25\.00 €/)
})

test('stripe listet Sessions mit Order-Id und Stand', async () => {
  const provider = createStripeProvider({ secretKey: 'sk_test', webhookSecret: 'whsec', apiBase: 'https://api.stripe.test' })
  const seen = []
  const entries = await provider.listPayments({
    limit: 50,
    createdGte: new Date('2026-11-01T00:00:00Z'),
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.authorization })
      if (String(url).includes('/v1/refunds')) return stubFetch({ data: [] })()
      return stubFetch({
        data: [
          {
            id: 'cs_1',
            client_reference_id: '11111111-1111-4111-8111-111111111111',
            payment_status: 'paid',
            status: 'complete',
            amount_total: 1000,
            payment_intent: 'pi_1',
          },
          {
            id: 'cs_2',
            metadata: { order_id: '22222222-2222-4222-8222-222222222222' },
            payment_status: 'unpaid',
            status: 'expired',
            amount_total: 500,
          },
        ],
      })()
    },
  })
  assert.match(seen[0].url, /\/v1\/checkout\/sessions\?/)
  assert.match(seen[0].url, /limit=50/)
  assert.match(seen[0].url, /created%5Bgte%5D=/)
  assert.equal(seen[0].auth, 'Bearer sk_test')
  assert.match(seen[1].url, /\/v1\/refunds\?/)
  assert.match(seen[1].url, /created%5Bgte%5D=/)
  assert.equal(seen[1].auth, 'Bearer sk_test')
  assert.deepEqual(entries, [
    {
      provider: 'stripe',
      orderId: '11111111-1111-4111-8111-111111111111',
      providerOrderId: 'cs_1',
      providerPaymentId: 'pi_1',
      state: 'paid',
      amountCents: 1000,
    },
    {
      provider: 'stripe',
      orderId: '22222222-2222-4222-8222-222222222222',
      providerOrderId: 'cs_2',
      providerPaymentId: null,
      state: 'expired',
      amountCents: 500,
    },
  ])
})

test('stripe markiert Sessions mit Refund im Fenster als refunded', async () => {
  const provider = createStripeProvider({ secretKey: 'sk_test', webhookSecret: 'whsec', apiBase: 'https://api.stripe.test' })
  const entries = await provider.listPayments({
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/refunds')) {
        return stubFetch({ data: [{ id: 're_1', payment_intent: 'pi_refunded' }] })()
      }
      return stubFetch({
        data: [
          {
            id: 'cs_paid',
            client_reference_id: 'aaaaaaaa-aaaa-4111-8111-aaaaaaaaaaaa',
            payment_status: 'paid',
            status: 'complete',
            amount_total: 1000,
            payment_intent: 'pi_refunded',
          },
          {
            id: 'cs_kept',
            client_reference_id: 'bbbbbbbb-bbbb-4111-8111-bbbbbbbbbbbb',
            payment_status: 'paid',
            status: 'complete',
            amount_total: 2000,
            payment_intent: 'pi_kept',
          },
        ],
      })()
    },
  })
  assert.deepEqual(
    entries.map((entry) => entry.state),
    ['refunded', 'paid'],
  )
})

test('verpasster Stripe-Refund wird als fehlender Webhook erkannt', async () => {
  const provider = createStripeProvider({ secretKey: 'sk_test', webhookSecret: 'whsec', apiBase: 'https://api.stripe.test' })
  const fetchImpl = async (url) => {
    if (String(url).includes('/v1/refunds')) {
      return stubFetch({ data: [{ id: 're_1', payment_intent: 'pi_test_1' }] })()
    }
    return stubFetch({
      data: [
        {
          id: 'cs_test_1',
          client_reference_id: '11111111-1111-4111-8111-111111111111',
          payment_status: 'paid',
          status: 'complete',
          amount_total: 1000,
          payment_intent: 'pi_test_1',
        },
      ],
    })()
  }
  const remotes = await provider.listPayments({ fetchImpl })
  // Lokal steht die Order auf bezahlt, der Webhook kam nie an.
  const { findings } = reconcileOrders([local()], remotes)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].type, 'missing_webhook')
  assert.equal(findings[0].remoteState, 'refunded')
})

test('stripe list wirft bei HTTP-Fehler und kaputtem JSON', async () => {
  const provider = createStripeProvider({ secretKey: 'sk_test', webhookSecret: 'whsec', apiBase: 'https://api.stripe.test' })
  await assert.rejects(provider.listPayments({ fetchImpl: stubFetch({ error: 'x' }, { ok: false, status: 401 }) }), /401/)
  await assert.rejects(provider.listPayments({ fetchImpl: stubFetch('kein json') }), /invalid JSON/)
})

test('nowpayments listet Zahlungen mit order_id und Stand', async () => {
  const provider = createNowPaymentsProvider({
    apiKey: 'np_key',
    ipnSecret: 'ipn',
    apiBase: 'https://api.nowpayments.test',
    email: 'ops@example.com',
    password: 'secret',
  })
  const seen = []
  const entries = await provider.listPayments({
    limit: 200,
    dateFrom: new Date('2026-11-20T00:00:00Z'),
    fetchImpl: async (url, init) => {
      if (String(url).includes('/v1/auth')) {
        seen.push({ auth: true, key: init.headers['x-api-key'], body: JSON.parse(init.body) })
        return stubFetch({ token: 'jwt_1' })()
      }
      seen.push({ url, key: init.headers['x-api-key'], bearer: init.headers.Authorization })
      return stubFetch({
        data: [
          {
            payment_id: 891,
            payment_status: 'finished',
            order_id: '11111111-1111-4111-8111-111111111111',
            price_amount: 10,
            price_currency: 'eur',
          },
          { payment_id: 892, payment_status: 'refunded', order_id: null, price_amount: 20 },
          { payment_id: 893, payment_status: 'waiting', order_id: 'offen', price_amount: 5 },
        ],
      })()
    },
  })
  assert.equal(seen[0].auth, true)
  assert.equal(seen[0].key, 'np_key')
  assert.deepEqual(seen[0].body, { email: 'ops@example.com', password: 'secret' })
  assert.match(seen[1].url, /\/v1\/payment\/\?/)
  assert.match(seen[1].url, /limit=200/)
  assert.match(seen[1].url, /dateFrom=2026-11-20/)
  assert.equal(seen[1].key, 'np_key')
  assert.equal(seen[1].bearer, 'Bearer jwt_1')
  assert.deepEqual(entries, [
    {
      provider: 'nowpayments',
      orderId: '11111111-1111-4111-8111-111111111111',
      providerOrderId: '891',
      providerPaymentId: '891',
      state: 'paid',
      amountCents: 1000,
    },
    {
      provider: 'nowpayments',
      orderId: null,
      providerOrderId: '892',
      providerPaymentId: '892',
      state: 'refunded',
      amountCents: 2000,
    },
    {
      provider: 'nowpayments',
      orderId: 'offen',
      providerOrderId: '893',
      providerPaymentId: '893',
      state: 'pending',
      amountCents: 500,
    },
  ])
})

test('nowpayments list wirft bei HTTP-Fehler und falscher Form', async () => {
  const provider = createNowPaymentsProvider({
    apiKey: 'np_key',
    ipnSecret: 'ipn',
    apiBase: 'https://api.nowpayments.test',
    email: 'ops@example.com',
    password: 'secret',
  })
  // Auth gelingt, die Liste scheitert: der Fehler muss aus dem Listen-Aufruf
  // kommen, nicht aus der Anmeldung.
  const authed = (list) => async (url) => {
    if (String(url).includes('/v1/auth')) return stubFetch({ token: 'jwt' })()
    return list()
  }
  await assert.rejects(provider.listPayments({ fetchImpl: authed(() => stubFetch({}, { ok: false, status: 500 })()) }), /500/)
  await assert.rejects(provider.listPayments({ fetchImpl: authed(() => stubFetch({ data: 'kein-array' })()) }), /data array/)
  // Ohne Login-Daten scheitert es schon vor dem ersten Request — mit einer
  // Meldung, die sagt, was fehlt, statt einem kryptischen 401.
  const noLogin = createNowPaymentsProvider({ apiKey: 'np_key', ipnSecret: 'ipn', apiBase: 'https://api.nowpayments.test' })
  await assert.rejects(noLogin.listPayments({ fetchImpl: authed(() => stubFetch({ data: [] })()) }), /email\/password/)
})

test('nowpayments list cached das JWT und erneuert es genau einmal nach 401', async () => {
  const provider = createNowPaymentsProvider({
    apiKey: 'np_key',
    ipnSecret: 'ipn',
    apiBase: 'https://api.nowpayments.test',
    email: 'ops@example.com',
    password: 'secret',
  })
  const calls = { auth: 0, list: 0 }
  const tokens = []
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/v1/auth')) {
      calls.auth += 1
      return stubFetch({ token: `jwt_${calls.auth}` })()
    }
    calls.list += 1
    tokens.push(init.headers.Authorization)
    // Erster Listen-Aufruf auf veraltetem Token: genau ein 401, dann Erfolg.
    if (calls.list === 1) return stubFetch({}, { ok: false, status: 401 })()
    return stubFetch({ data: [{ payment_id: 7, payment_status: 'finished', order_id: 'o', price_amount: 1 }] })()
  }
  const entries = await provider.listPayments({ fetchImpl })
  assert.equal(calls.auth, 2) // initial + eine Erneuerung
  assert.equal(calls.list, 2)
  assert.deepEqual(tokens, ['Bearer jwt_1', 'Bearer jwt_2'])
  assert.equal(entries[0].state, 'paid')
  // Cache: der nächste Aufruf braucht weder Auth noch Retry.
  await provider.listPayments({ fetchImpl })
  assert.equal(calls.auth, 2)
  assert.equal(calls.list, 3)
  // Ein zweites 401 ist echt (falscher Key, entzogenes Token), nicht veraltet:
  // es wirft, statt in einer Schleife zu hängen.
  const always401 = async (url) => {
    if (String(url).includes('/v1/auth')) return stubFetch({ token: 'jwt_x' })()
    return stubFetch({}, { ok: false, status: 401 })()
  }
  await assert.rejects(provider.listPayments({ fetchImpl: always401 }), /401/)
})

let db

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

before(async () => {
  db = new PGlite()
  for (const file of ['001_schema.sql', '002_payments.sql', '003_payments_refunds.sql']) {
    await db.exec(readSchema(file))
  }
})

after(async () => {
  await db.close()
})

test('listOrdersForReconcile filtert nach Provider und Zeitraum', async () => {
  const user = await db.query(`insert into users (email) values ('recon@example.com') returning id`)
  const userId = user.rows[0].id
  await db.query(
    `insert into orders (user_id, provider, amount_cents, currency, status, provider_order_id, provider_payment_id, created_at)
     values ($1, 'stripe', 1000, 'EUR', 'paid', 'cs_new', 'pi_new', now()),
            ($1, 'stripe', 500, 'EUR', 'paid', 'cs_old', 'pi_old', now() - interval '30 days'),
            ($1, 'nowpayments', 2000, 'EUR', 'pending', 'inv_new', null, now())`,
    [userId],
  )
  const pool = {
    async connect() {
      return { query: (text, params) => db.query(text, params), release() {} }
    },
    query: (text, params) => db.query(text, params),
  }
  const repo = createRepository(pool)

  const recent = await repo.listOrdersForReconcile({ since: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) })
  assert.equal(recent.length, 2)

  const stripeOnly = await repo.listOrdersForReconcile({
    provider: 'stripe',
    since: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
  })
  assert.equal(stripeOnly.length, 1)
  assert.equal(stripeOnly[0].providerOrderId, 'cs_new')
  assert.equal(stripeOnly[0].amountCents, 1000)
  assert.equal(stripeOnly[0].providerPaymentId, 'pi_new')
  assert.equal(stripeOnly[0].topupCents, 0)
  assert.equal(stripeOnly[0].reversalCents, 0)

  // Topup plus Teil-Erstattung: die Summen kommen pro Order mit.
  const orderId = (await db.query(`select id from orders where provider_order_id = 'cs_new'`)).rows[0].id
  await db.query(`update orders set credited_cents = 1000, refunded_cents = 200 where id = $1`, [orderId])
  await db.query(`insert into credit_ledger (user_id, order_id, delta_cents, reason) values ($1, $2, 1000, 'topup')`, [
    userId,
    orderId,
  ])
  await db.query(`insert into credit_ledger (user_id, order_id, delta_cents, reason) values ($1, $2, -200, 'refund')`, [
    userId,
    orderId,
  ])
  const withLedger = await repo.listOrdersForReconcile({ provider: 'stripe' })
  const booked = withLedger.find((row) => row.providerOrderId === 'cs_new')
  assert.equal(booked.topupCents, 1000)
  assert.equal(booked.reversalCents, 200)
})
