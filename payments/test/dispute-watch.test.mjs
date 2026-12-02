// Dispute-Wächter: neue Abbuchungen melden, offene mit Frist listen,
// zurückgebuchte und verlorene nicht. Gegen das echte Schema (PGlite).

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { checkDisputes, formatDisputeReport } from '../scripts/dispute-watch.mjs'

let db
let pool

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

before(async () => {
  db = new PGlite()
  for (const file of ['001_schema.sql', '002_payments.sql', '003_payments_refunds.sql', '004_payments_refund_audit.sql']) {
    await db.exec(readSchema(file))
  }
  pool = {
    async connect() {
      return { query: (text, params) => db.query(text, params), release() {} }
    },
    query: (text, params) => db.query(text, params),
  }
})

after(async () => {
  await db.close()
})

async function createUser(email) {
  const result = await db.query('insert into users (email) values ($1) returning id', [email])
  return result.rows[0].id
}

async function createOrder(userId, { amountCents, paymentIntent }) {
  const result = await db.query(
    `insert into orders (user_id, provider, amount_cents, currency, status, credited_cents, paid_at, provider_payment_id)
     values ($1, 'stripe', $2, 'EUR', 'paid', $2, now(), $3)
     returning id`,
    [userId, amountCents, paymentIntent],
  )
  return result.rows[0].id
}

async function bookRow(userId, orderId, cents, { at = null, reason = 'chargeback' } = {}) {
  await db.query(
    `insert into credit_ledger (user_id, order_id, delta_cents, reason, created_at)
     values ($1, $2, $3, $4, coalesce($5, now()))`,
    [userId, orderId, cents, reason, at],
  )
}

function disputePayload(paymentIntent, dueByEpoch) {
  return JSON.stringify({
    data: { object: { payment_intent: paymentIntent, evidence_details: { due_by: dueByEpoch } } },
  })
}

async function storeEvent({ eventId, eventType, orderId, paymentIntent, dueByEpoch = null }) {
  await db.query(
    `insert into payment_events (provider, event_id, event_type, order_id, payload)
     values ('stripe', $1, $2, $3, $4::jsonb)`,
    [eventId, eventType, orderId, disputePayload(paymentIntent, dueByEpoch)],
  )
}

const DUE_SOON = Math.floor(Date.now() / 1000) + 2 * 24 * 3600

test('sauberer Ledger meldet nichts', async () => {
  const userId = await createUser('clean@example.com')
  const orderId = await createOrder(userId, { amountCents: 500, paymentIntent: 'pi_clean' })
  await bookRow(userId, orderId, 500, { reason: 'topup' })
  const result = await checkDisputes(pool, { sinceMinutes: 20 })
  assert.equal(result.fresh.length, 0)
  assert.equal(result.open.length, 0)
  assert.equal(result.lost.length, 0)
})

test('frische Abbuchung ist neu und offen', async () => {
  const userId = await createUser('fresh@example.com')
  const orderId = await createOrder(userId, { amountCents: 500, paymentIntent: 'pi_fresh' })
  await bookRow(userId, orderId, 500, { reason: 'topup' })
  await bookRow(userId, orderId, -500)
  await storeEvent({
    eventId: 'evt_fresh',
    eventType: 'charge.dispute.created',
    orderId,
    paymentIntent: 'pi_fresh',
    dueByEpoch: DUE_SOON,
  })
  const full = await checkDisputes(pool, { sinceMinutes: 20 })
  assert.equal(full.fresh.filter((row) => row.orderId === orderId).length, 1)
  assert.equal(full.open.filter((row) => row.orderId === orderId).length, 1)
  const only = await checkDisputes(pool, { sinceMinutes: 20, newOnly: true })
  assert.equal(only.fresh.filter((row) => row.orderId === orderId).length, 1)
  assert.equal(only.open.length, 0)
})

test('alte Abbuchung ist offen, aber nicht mehr neu', async () => {
  const userId = await createUser('old@example.com')
  const orderId = await createOrder(userId, { amountCents: 700, paymentIntent: 'pi_old' })
  await bookRow(userId, orderId, 700, { reason: 'topup' })
  await bookRow(userId, orderId, -700, { at: new Date(Date.now() - 2 * 3600 * 1000).toISOString() })
  const full = await checkDisputes(pool, { sinceMinutes: 20 })
  assert.equal(full.fresh.filter((row) => row.orderId === orderId).length, 0)
  assert.equal(full.open.filter((row) => row.orderId === orderId).length, 1)
})

test('zurückgebuchter Dispute ist weder offen noch verloren', async () => {
  const userId = await createUser('won@example.com')
  const orderId = await createOrder(userId, { amountCents: 500, paymentIntent: 'pi_won' })
  await bookRow(userId, orderId, 500, { reason: 'topup' })
  await bookRow(userId, orderId, -500)
  await bookRow(userId, orderId, 500)
  await storeEvent({ eventId: 'evt_won_out', eventType: 'charge.dispute.funds_withdrawn', orderId, paymentIntent: 'pi_won' })
  await storeEvent({ eventId: 'evt_won_back', eventType: 'charge.dispute.funds_reinstated', orderId, paymentIntent: 'pi_won' })
  const result = await checkDisputes(pool, { sinceMinutes: 20 })
  assert.equal(result.open.filter((row) => row.orderId === orderId).length, 0)
  assert.equal(result.lost.filter((row) => row.orderId === orderId).length, 0)
})

test('geschlossener Dispute ohne Gegenbuchung ist verloren, kein Alarm', async () => {
  const userId = await createUser('lost@example.com')
  const orderId = await createOrder(userId, { amountCents: 900, paymentIntent: 'pi_lost' })
  await bookRow(userId, orderId, 900, { reason: 'topup' })
  await bookRow(userId, orderId, -900, { at: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString() })
  await storeEvent({ eventId: 'evt_lost_out', eventType: 'charge.dispute.funds_withdrawn', orderId: null, paymentIntent: 'pi_lost' })
  await storeEvent({ eventId: 'evt_lost_closed', eventType: 'charge.dispute.closed', orderId: null, paymentIntent: 'pi_lost' })
  const result = await checkDisputes(pool, { sinceMinutes: 20 })
  assert.equal(result.open.filter((row) => row.orderId === orderId).length, 0)
  assert.equal(result.lost.filter((row) => row.orderId === orderId).length, 1)
})

test('Frist wird aus dem Payload gelesen und als dringend markiert', () => {
  const report = formatDisputeReport({
    checkedAt: '2026-11-27T00:00:00.000Z',
    sinceMinutes: 20,
    urgentDays: 3,
    fresh: [],
    open: [
      {
        orderId: 'order-1',
        provider: 'stripe',
        email: 'soon@example.com',
        amountCents: 500,
        withdrawnCents: 500,
        reinstatedCents: 0,
        openedAt: '2026-11-26T00:00:00.000Z',
        dueByEpoch: DUE_SOON,
      },
    ],
    lost: [],
    newOnly: false,
  })
  assert.match(report, /\[OFFEN — DRINGEND\]/)
  assert.match(report, /Frist \d{4}-\d{2}-\d{2} \(noch \d+ Tage?\)/)
})
