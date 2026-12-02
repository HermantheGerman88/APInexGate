// Ledger consistency check: each of the four detections against a real schema,
// plus the state-file logic for "new" negative balances.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { checkLedger, classifyFindings, formatReport } from '../scripts/ledger-check.mjs'

let db
let pool

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

before(async () => {
  db = new PGlite()
  for (const file of [
    '001_schema.sql',
    '002_payments.sql',
    '003_payments_refunds.sql',
    '004_payments_refund_audit.sql',
    '005_usage.sql',
    '006_checkout_idempotency.sql',
    '007_deferred_refunds.sql',
  ]) {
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

async function createOrder(userId, { amountCents, creditedCents = 0, refundedCents = 0, status = 'paid' }) {
  const result = await db.query(
    `insert into orders (user_id, provider, amount_cents, currency, status, credited_cents, refunded_cents, paid_at)
     values ($1, 'stripe', $2, 'EUR', $3::order_status, $4, $5, case when $3::text = 'paid' then now() end)
     returning id`,
    [userId, amountCents, status, creditedCents, refundedCents],
  )
  return result.rows[0].id
}

async function topup(userId, orderId, cents) {
  await db.query(
    `insert into credit_ledger (user_id, order_id, delta_cents, reason) values ($1, $2, $3, 'topup')`,
    [userId, orderId, cents],
  )
}

test('a consistent ledger produces no findings', async () => {
  const userId = await createUser('clean@example.com')
  const orderId = await createOrder(userId, { amountCents: 1000, creditedCents: 1000 })
  await topup(userId, orderId, 1000)

  const report = await checkLedger(pool)
  assert.equal(report.balanceMismatch.filter((row) => row.email === 'clean@example.com').length, 0)
  assert.equal(report.orderCreditMismatch.filter((row) => row.orderId === orderId).length, 0)
  assert.equal(report.refundOverCredit.length, 0)

  const verdict = classifyFindings({ report, previousNegativeIds: new Set() })
  assert.equal(verdict.failed, false)
  assert.equal(verdict.exitCode, 0)
})

test('a balance that does not match the bookings is reported', async () => {
  const userId = await createUser('drift@example.com')
  const orderId = await createOrder(userId, { amountCents: 500, creditedCents: 500 })
  await topup(userId, orderId, 500)
  // Simulates a manual edit (Adminer) that bypassed the ledger.
  await db.query('update users set balance_cents = 1200 where id = $1', [userId])

  const report = await checkLedger(pool)
  const row = report.balanceMismatch.find((entry) => entry.email === 'drift@example.com')
  assert.ok(row)
  assert.equal(row.balanceCents, 1200)
  assert.equal(row.ledgerCents, 500)
  assert.equal(row.differenceCents, 700)
  assert.equal(classifyFindings({ report, previousNegativeIds: new Set() }).exitCode, 1)
})

test('a paid order without its topup row is reported', async () => {
  const userId = await createUser('notopup@example.com')
  const orderId = await createOrder(userId, { amountCents: 700, creditedCents: 700 })

  const report = await checkLedger(pool)
  const row = report.orderCreditMismatch.find((entry) => entry.orderId === orderId)
  assert.ok(row)
  assert.equal(row.creditedCents, 700)
  assert.equal(row.topupCents, 0)
})

test('a refund above the credited amount is reported', async () => {
  const userId = await createUser('overrefund@example.com')
  // The schema prevents this; drop the guard only for this fixture.
  await db.exec('alter table orders drop constraint orders_refunded_within_credited')
  const orderId = await createOrder(userId, { amountCents: 300, creditedCents: 100, refundedCents: 300 })

  const report = await checkLedger(pool)
  const row = report.refundOverCredit.find((entry) => entry.orderId === orderId)
  assert.ok(row)
  assert.equal(row.creditedCents, 100)
  assert.equal(row.refundedCents, 300)

  await db.query('delete from orders where id = $1', [orderId])
  await db.exec(
    'alter table orders add constraint orders_refunded_within_credited check (refunded_cents <= credited_cents)',
  )
})

test('negative balances are new once, then known', async () => {
  const userId = await createUser('debt@example.com')
  await db.query(
    `insert into credit_ledger (user_id, delta_cents, reason) values ($1, -400, 'refund')`,
    [userId],
  )

  const report = await checkLedger(pool)
  const row = report.negativeBalances.find((entry) => entry.email === 'debt@example.com')
  assert.ok(row)
  assert.equal(row.balanceCents, -400)

  // Earlier fixtures deliberately left a balance mismatch in the database;
  // this test is only about the negative-balance state machine.
  const negativesOnly = { balanceMismatch: [], orderCreditMismatch: [], refundOverCredit: [], negativeBalances: report.negativeBalances }

  const previous = new Set(report.negativeBalances.map((entry) => entry.id))
  assert.equal(classifyFindings({ report: negativesOnly, previousNegativeIds: previous }).failed, false)

  const withoutNew = new Set([...previous].filter((id) => id !== userId))
  const verdict = classifyFindings({ report: negativesOnly, previousNegativeIds: withoutNew })
  assert.equal(verdict.failed, true)
  assert.equal(verdict.newNegatives.length, 1)
  assert.equal(verdict.newNegatives[0].id, userId)

  // --fail-on-negative alarms on known debts as well.
  assert.equal(
    classifyFindings({ report: negativesOnly, previousNegativeIds: previous, failOnNegative: true }).failed,
    true,
  )

  const text = formatReport(report, { newNegatives: verdict.newNegatives })
  assert.match(text, /\[NEU\] debt@example.com: -4\.00 €/)
})

test('open deferred refunds are visible, stale ones fail the run', async () => {
  await db.query(
    `insert into deferred_refunds
       (provider, event_id, event_type, kind, provider_payment_id, refund_total_cents, created_at)
     values ('stripe', 'evt_deferred_old', 'charge.refunded', 'refund', 'pi_deferred_old', 500, now() - interval '4 days'),
            ('stripe', 'evt_deferred_new', 'charge.refunded', 'refund', 'pi_deferred_new', 300, now() - interval '2 hours')`,
  )

  const report = await checkLedger(pool, { deferredDays: 3 })
  assert.equal(report.deferredRefunds.length, 2)
  assert.equal(report.staleDeferredRefunds.length, 1)
  assert.equal(report.staleDeferredRefunds[0].providerPaymentId, 'pi_deferred_old')
  assert.ok(report.staleDeferredRefunds[0].ageHours >= 96)

  // Earlier fixtures leave real findings behind; isolate this check.
  const isolated = {
    balanceMismatch: [],
    orderCreditMismatch: [],
    refundOverCredit: [],
    negativeBalances: [],
    deferredRefunds: report.deferredRefunds,
    staleDeferredRefunds: report.staleDeferredRefunds,
    deferredDays: report.deferredDays,
  }
  assert.equal(classifyFindings({ report: isolated, previousNegativeIds: new Set() }).failed, true)

  const text = formatReport(report, { newNegatives: [] })
  assert.match(text, /Erstattungen ohne Zahlung/)
  assert.match(text, /pi_deferred_old/)
  assert.doesNotMatch(text, /pi_deferred_new/)

  // The same rows are fine once the threshold is above their age.
  const relaxed = await checkLedger(pool, { deferredDays: 10 })
  assert.equal(relaxed.staleDeferredRefunds.length, 0)
})

async function bookUsage(userId, requestId, cents) {
  const ledger = await db.query(
    `insert into credit_ledger (user_id, delta_cents, reason) values ($1, $2, 'usage') returning id`,
    [userId, -cents],
  )
  await db.query(
    `insert into usage_events (gateway, request_id, user_id, amount_cents, billed_cents, unbilled_cents, ledger_id)
     values ('test-gate', $1, $2, $3, $3, 0, $4)`,
    [requestId, userId, cents, ledger.rows[0].id],
  )
}

function isolateUsage(report) {
  // Earlier fixtures leave real findings behind; isolate this check.
  return {
    balanceMismatch: [],
    orderCreditMismatch: [],
    refundOverCredit: [],
    negativeBalances: [],
    usageBookingMismatch: report.usageBookingMismatch,
    usageLedgerOrphans: report.usageLedgerOrphans,
  }
}

test('a booked usage event with its ledger row is consistent', async () => {
  const userId = await createUser('usage-clean@example.com')
  await topup(userId, await createOrder(userId, { amountCents: 1000, creditedCents: 1000 }), 1000)
  await bookUsage(userId, 'req_usage_clean', 200)

  const report = await checkLedger(pool)
  assert.equal(
    report.usageBookingMismatch.filter((entry) => entry.requestId === 'req_usage_clean').length,
    0,
  )
  assert.equal(report.usageLedgerOrphans.length, 0)
  assert.equal(classifyFindings({ report: isolateUsage(report), previousNegativeIds: new Set() }).failed, false)

  const text = formatReport(report, { newNegatives: [] })
  assert.match(text, /Verbrauch ohne Buchung/)
})

test('a billed event without its ledger row fails the run', async () => {
  const userId = await createUser('usage-nobooking@example.com')
  // Billed, but the booking never happened: no ledger row, no link.
  await db.query(
    `insert into usage_events (gateway, request_id, user_id, amount_cents, billed_cents, unbilled_cents)
     values ('test-gate', 'req_usage_nobooking', $1, 300, 300, 0)`,
    [userId],
  )

  const report = await checkLedger(pool)
  const row = report.usageBookingMismatch.find((entry) => entry.requestId === 'req_usage_nobooking')
  assert.ok(row)
  assert.equal(row.billedCents, 300)
  assert.equal(row.ledgerId, null)
  assert.equal(classifyFindings({ report: isolateUsage(report), previousNegativeIds: new Set() }).failed, true)

  const text = formatReport(report, { newNegatives: [] })
  assert.match(text, /req_usage_nobooking/)
  assert.match(text, /keine Ledger-Zeile/)
})

test('a usage ledger row without its event fails the run', async () => {
  const userId = await createUser('usage-orphan@example.com')
  await topup(userId, await createOrder(userId, { amountCents: 1000, creditedCents: 1000 }), 1000)
  // Proof without consumption: booked money nobody can explain.
  await db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, -150, 'usage')`, [userId])

  const report = await checkLedger(pool)
  const row = report.usageLedgerOrphans.find((entry) => entry.email === 'usage-orphan@example.com')
  assert.ok(row)
  assert.equal(row.bookedCents, 150)
  assert.equal(classifyFindings({ report: isolateUsage(report), previousNegativeIds: new Set() }).failed, true)

  const text = formatReport(report, { newNegatives: [] })
  assert.match(text, /ohne Verbrauchs-Event/)
})

test('open unbilled usage is visible, stale accounts fail the run', async () => {
  const oldUser = await createUser('unbilled-old@example.com')
  const newUser = await createUser('unbilled-new@example.com')
  await db.query(
    `insert into usage_events (gateway, request_id, user_id, amount_cents, billed_cents, unbilled_cents, created_at)
     values ('test-gate', 'req_unbilled_old', $1, 500, 0, 500, now() - interval '4 days'),
            ('test-gate', 'req_unbilled_new', $2, 300, 0, 300, now() - interval '2 hours')`,
    [oldUser, newUser],
  )

  const report = await checkLedger(pool, { unbilledDays: 3 })
  assert.equal(report.unbilledUsage.length, 2)
  assert.equal(report.staleUnbilledUsage.length, 1)
  assert.equal(report.staleUnbilledUsage[0].email, 'unbilled-old@example.com')
  assert.equal(report.staleUnbilledUsage[0].unbilledCents, 500)
  assert.ok(report.staleUnbilledUsage[0].oldestAgeHours >= 96)

  // Earlier fixtures leave real findings behind; isolate this check.
  const isolated = {
    balanceMismatch: [],
    orderCreditMismatch: [],
    refundOverCredit: [],
    negativeBalances: [],
    unbilledUsage: report.unbilledUsage,
    staleUnbilledUsage: report.staleUnbilledUsage,
    unbilledDays: report.unbilledDays,
  }
  assert.equal(classifyFindings({ report: isolated, previousNegativeIds: new Set() }).failed, true)

  const text = formatReport(report, { newNegatives: [] })
  assert.match(text, /Unbilled-Verbrauch offen/)
  assert.match(text, /unbilled-old@example.com/)
  assert.doesNotMatch(text, /unbilled-new@example\.com/)

  // The same rows are fine once the threshold is above their age.
  const relaxed = await checkLedger(pool, { unbilledDays: 10 })
  assert.equal(relaxed.staleUnbilledUsage.length, 0)
})
