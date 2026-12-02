// Deferred-refund cleanup: abandoned rows close with a resolution, everything
// else stays open. No HTTP layer needed — the repository is the contract.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { createRepository } from '../src/db.mjs'
import { formatOpenRows } from '../scripts/deferred-refunds.mjs'

let db
let repo

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

before(async () => {
  db = new PGlite()
  for (const file of ['001_schema.sql', '007_deferred_refunds.sql', '010_deferred_refunds_resolution.sql']) {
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

async function seedDeferred({ email = 'defer@example.com', status = null, paymentIntent = null, daysAgo = 10 }) {
  const user = await db.query('insert into users (email) values ($1) returning id', [email])
  let orderId = null
  if (status) {
    const order = await db.query(
      `insert into orders (user_id, provider, amount_cents, currency, status) values ($1, 'stripe', 2000, 'EUR', $2)
       returning id`,
      [user.rows[0].id, status],
    )
    orderId = order.rows[0].id
  }
  const eventId = `evt_defer_${Math.random().toString(36).slice(2, 10)}`
  await db.query(
    `insert into deferred_refunds (provider, event_id, event_type, kind, order_id, provider_payment_id, refund_total_cents, created_at)
     values ('stripe', $1, 'charge.refunded', 'refund', $2, $3, 2000, now() - ($4::text || ' days')::interval)`,
    [eventId, orderId, paymentIntent, String(daysAgo)],
  )
  return { eventId, orderId }
}

async function resolutionOf(eventId) {
  const result = await db.query('select applied_at, resolution from deferred_refunds where event_id = $1', [eventId])
  return result.rows[0]
}

test('expired and failed orders close, pending ones stay open', async () => {
  const expired = await seedDeferred({ email: 'defer-expired@example.com', status: 'expired', daysAgo: 10 })
  const failed = await seedDeferred({ email: 'defer-failed@example.com', status: 'failed', daysAgo: 8 })
  const pending = await seedDeferred({ email: 'defer-pending@example.com', status: 'pending', daysAgo: 30 })
  const recent = await seedDeferred({ email: 'defer-recent@example.com', status: 'expired', daysAgo: 1 })

  const result = await repo.closeAbandonedDeferredRefunds({ days: 7 })
  assert.equal(result.closed, 2)
  assert.deepEqual(
    result.rows.map((row) => row.event_id).sort(),
    [expired.eventId, failed.eventId].sort(),
  )

  assert.equal((await resolutionOf(expired.eventId)).resolution, 'abandoned')
  assert.ok((await resolutionOf(expired.eventId)).applied_at)
  assert.equal((await resolutionOf(pending.eventId)).resolution, null)
  assert.equal((await resolutionOf(recent.eventId)).resolution, null)
})

test('rows without an order only close with --include-unmapped', async () => {
  const orphan = await seedDeferred({ email: 'defer-orphan@example.com', status: null, paymentIntent: 'pi_orphan', daysAgo: 20 })

  const without = await repo.closeAbandonedDeferredRefunds({ days: 7 })
  assert.equal(without.closed, 0)
  assert.equal((await resolutionOf(orphan.eventId)).resolution, null)

  const included = await repo.closeAbandonedDeferredRefunds({ days: 7, includeUnmapped: true })
  assert.equal(included.closed, 1)
  assert.equal(included.rows[0].event_id, orphan.eventId)
  assert.equal((await resolutionOf(orphan.eventId)).resolution, 'abandoned')
})

test('applied rows and open rows list correctly', async () => {
  const open = await seedDeferred({ email: 'defer-open@example.com', status: 'pending', paymentIntent: 'pi_open', daysAgo: 9 })
  await db.query(
    `insert into deferred_refunds (provider, event_id, event_type, kind, order_id, refund_total_cents, created_at, applied_at, resolution)
     values ('stripe', 'evt_defer_applied', 'charge.refunded', 'refund', $1, 2000, now() - interval '1 day', now(), 'applied')`,
    [open.orderId],
  )

  const rows = await repo.listOpenDeferredRefunds()
  assert.ok(rows.every((row) => row.event_id !== 'evt_defer_applied'))
  const mine = rows.find((row) => row.event_id === open.eventId)
  assert.ok(mine)
  assert.ok(mine.age_hours >= 9 * 24)

  const text = formatOpenRows([mine])
  assert.match(text, /Offene Erstattungs-Vormerkungen: 1/)
  assert.match(text, /pending/)

  const unmapped = [
    {
      id: 99,
      provider: 'stripe',
      event_type: 'charge.refunded',
      order_id: null,
      provider_payment_id: 'pi_open',
      refund_total_cents: null,
      created_at: '2026-01-01T00:00:00.000Z',
      age_hours: 50,
    },
  ]
  const unmappedText = formatOpenRows(unmapped)
  assert.match(unmappedText, /volle Gutschrift/)
  assert.match(unmappedText, /pi_open/)

  const closeable = await repo.listCloseableDeferredRefunds({ days: 7, includeUnmapped: false })
  assert.ok(!closeable.some((row) => row.event_id === 'evt_defer_applied'))
})
