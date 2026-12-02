// Pending reaper: only provider-confirmed dead orders reap, paid is never
// touched. Pure decisions with stub remotes; the SQL pre-filter and the
// pending-only update guard run against PGlite.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { createRepository } from '../src/db.mjs'
import { decideReap } from '../src/reap.mjs'
import { formatReapReport } from '../scripts/reap-pending.mjs'

function localOrder(overrides = {}) {
  return {
    id: 'order-1',
    provider: 'stripe',
    status: 'pending',
    amountCents: 2000,
    creditedCents: 0,
    providerOrderId: 'cs_test_1',
    providerPaymentId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function remote(state, overrides = {}) {
  return {
    provider: 'stripe',
    orderId: 'order-1',
    providerOrderId: 'cs_test_1',
    providerPaymentId: null,
    state,
    amountCents: 2000,
    ...overrides,
  }
}

test('provider-expired and provider-failed reap', () => {
  for (const state of ['expired', 'failed']) {
    const [decision] = decideReap([localOrder()], [remote(state)])
    assert.equal(decision.verdict, 'reap')
    assert.equal(decision.reason, `provider-${state}`)
  }
})

test('provider-paid and provider-refunded skip with attention, never reap', () => {
  for (const state of ['paid', 'refunded']) {
    const [decision] = decideReap([localOrder()], [remote(state)])
    assert.equal(decision.verdict, 'skip')
    assert.equal(decision.reason, 'provider-paid')
    assert.equal(decision.needsAttention, true)
  }
})

test('provider-pending and missing entries skip quietly', () => {
  const [stillPending] = decideReap([localOrder()], [remote('pending')])
  assert.equal(stillPending.verdict, 'skip')
  assert.equal(stillPending.reason, 'provider-pending')
  assert.equal(stillPending.needsAttention, false)

  const [unconfirmed] = decideReap([localOrder()], [remote('paid', { orderId: 'other', providerOrderId: 'cs_other' })])
  assert.equal(unconfirmed.verdict, 'skip')
  assert.equal(unconfirmed.reason, 'unconfirmed')

  const [noRemote] = decideReap([localOrder()], [])
  assert.equal(noRemote.reason, 'unconfirmed')
})

test('credited or non-pending orders are not eligible even with a dead provider', () => {
  const [credited] = decideReap([localOrder({ creditedCents: 2000 })], [remote('expired')])
  assert.equal(credited.reason, 'not-eligible')
  const [paid] = decideReap([localOrder({ status: 'paid', creditedCents: 2000 })], [remote('expired')])
  assert.equal(paid.reason, 'not-eligible')
})

test('report marks reap, attention and skip lines', () => {
  const report = formatReapReport({
    days: 7,
    decisions: [
      { order: localOrder({ id: 'a' }), verdict: 'reap', reason: 'provider-expired', remoteState: 'expired', needsAttention: false },
      { order: localOrder({ id: 'b' }), verdict: 'skip', reason: 'provider-paid', remoteState: 'paid', needsAttention: true },
      { order: localOrder({ id: 'c' }), verdict: 'skip', reason: 'unconfirmed', remoteState: null, needsAttention: false },
    ],
  })
  assert.match(report, /\[REAP\] stripe Order a/)
  assert.match(report, /\[ACHTUNG\] stripe Order b/)
  assert.match(report, /\[skip\] stripe Order c/)
  assert.match(report, /1 reapen, 2 übersprungen, 1 bezahlt-gefunden/)
})

let db
let repo

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

before(async () => {
  db = new PGlite()
  // Chain like production: provider_payment_id arrives with 003.
  for (const file of ['001_schema.sql', '002_payments.sql', '003_payments_refunds.sql']) {
    await db.exec(readSchema(file))
  }
  const adapter = {
    async connect() {
      return { query: (text, params) => db.query(text, params), release() {} }
    },
    query: (text, params) => db.query(text, params),
  }
  repo = createRepository(adapter)
})

after(async () => {
  await db.close()
})

async function seedOrder({ email, provider = 'stripe', status = 'pending', creditedCents = 0, daysAgo = 10 }) {
  const user = await db.query('insert into users (email) values ($1) returning id', [email])
  const order = await db.query(
    `insert into orders (user_id, provider, amount_cents, currency, status, credited_cents, created_at)
     values ($1, $2, 2000, 'EUR', $3, $4, now() - ($5::text || ' days')::interval)
     returning id`,
    [user.rows[0].id, provider, status, creditedCents, String(daysAgo)],
  )
  return order.rows[0].id
}

test('pre-filter lists only old pending uncredited orders', async () => {
  const old = await seedOrder({ email: 'reap-old@example.com', daysAgo: 10 })
  await seedOrder({ email: 'reap-recent@example.com', daysAgo: 2 })
  await seedOrder({ email: 'reap-credited@example.com', daysAgo: 10, creditedCents: 2000 })
  await seedOrder({ email: 'reap-paid@example.com', status: 'paid', daysAgo: 10, creditedCents: 2000 })

  const rows = await repo.listReapablePendingOrders({ days: 7 })
  assert.deepEqual(
    rows.map((row) => row.id).sort(),
    [old].sort(),
  )
})

test('status update only flips rows that are still pending', async () => {
  const pendingId = await seedOrder({ email: 'reap-flip@example.com', daysAgo: 10 })
  const paidId = await seedOrder({ email: 'reap-keep@example.com', status: 'paid', daysAgo: 10, creditedCents: 2000 })

  await repo.setOrderStatus(pendingId, 'expired')
  await repo.setOrderStatus(paidId, 'expired')

  const pending = await db.query('select status from orders where id = $1', [pendingId])
  const paid = await db.query('select status from orders where id = $1', [paidId])
  assert.equal(pending.rows[0].status, 'expired')
  assert.equal(paid.rows[0].status, 'paid')
})
