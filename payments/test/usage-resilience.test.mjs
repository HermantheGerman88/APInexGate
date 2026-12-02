// usage_events against duplicate and delayed gateway messages: harmless
// retries stay duplicates, same-id-different-money is reported as a conflict,
// and an existing row is never re-booked — first write wins, even without
// a completion stamp. Real PGlite, no HTTP layer.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

import { createRepository } from '../src/db.mjs'

let db
let repo

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

before(async () => {
  db = new PGlite()
  for (const file of ['001_schema.sql', '005_usage.sql', '008_usage_request_id_global.sql', '012_usage_processed.sql']) {
    await db.exec(readSchema(file))
  }
  const pool = {
    async connect() {
      return { query: (text, params) => db.query(text, params), release() {} }
    },
    query: (text, params) => db.query(text, params),
  }
  repo = createRepository(pool)
})

after(async () => {
  await db.close()
})

function event(requestId, email, amountCents) {
  return { requestId, email, amountCents }
}

async function topup(email, cents) {
  await db.query('insert into users (email) values ($1) on conflict do nothing', [email])
  const user = await db.query('select id from users where email = $1', [email])
  await db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, $2, 'topup')`, [
    user.rows[0].id,
    cents,
  ])
}

async function usageRow(requestId) {
  const result = await db.query(
    'select amount_cents, billed_cents, unbilled_cents, ledger_id, processed_at from usage_events where request_id = $1',
    [requestId],
  )
  return result.rows[0]
}

async function ledgerDeltas(email) {
  const result = await db.query(
    `select delta_cents from credit_ledger where user_id = (select id from users where email = $1) order by id`,
    [email],
  )
  return result.rows.map((row) => Number(row.delta_cents))
}

test('identische Wiederholung ist ein Duplikat ohne zweite Buchung', async () => {
  await topup('dup@example.com', 1000)
  const first = await repo.ingestUsage({ gateway: 'test-gate', events: [event('req_dup', 'dup@example.com', 700)] })
  assert.deepEqual([first.accepted, first.duplicates, first.conflicts, first.healed], [1, 0, 0, 0])
  assert.equal(first.billedCents, 700)

  const replay = await repo.ingestUsage({ gateway: 'test-gate', events: [event('req_dup', 'dup@example.com', 700)] })
  assert.deepEqual([replay.accepted, replay.duplicates, replay.conflicts, replay.healed], [0, 1, 0, 0])
  assert.equal(replay.billedCents, 0)
  assert.deepEqual(await ledgerDeltas('dup@example.com'), [1000, -700])
})

test('gleiche ID mit anderem Betrag ist ein Konflikt, kein Duplikat', async () => {
  await topup('conflict@example.com', 1000)
  const first = await repo.ingestUsage({ gateway: 'test-gate', events: [event('req_conflict', 'conflict@example.com', 500)] })
  assert.equal(first.accepted, 1)
  assert.equal(first.billedCents, 500)

  // Verspätete Korrektur mit neuem Betrag: erste Buchung bleibt, nichts extra.
  const retry = await repo.ingestUsage({
    gateway: 'test-gate',
    events: [event('req_conflict', 'conflict@example.com', 800)],
  })
  assert.deepEqual([retry.accepted, retry.duplicates, retry.conflicts, retry.healed], [0, 0, 1, 0])
  assert.equal(retry.billedCents, 0)
  assert.deepEqual(await ledgerDeltas('conflict@example.com'), [1000, -500])
  assert.equal(Number((await usageRow('req_conflict')).amount_cents), 500)
})

test('Zeile ohne Abschluss-Vermerk wird nicht nachgebucht (first-wins)', async () => {
  // Wie von altem Code während eines Version-Skews geschrieben: vollständig
  // gebucht (Ledger-Zeile da), aber ohne processed_at. Ein Retry darf das
  // nicht als Auftrag zum Nachbuchen lesen — das wäre eine Doppelbuchung.
  await topup('skew@example.com', 1000)
  const user = await db.query(`select id from users where email = 'skew@example.com'`)
  await db.query(`insert into credit_ledger (user_id, delta_cents, reason) values ($1, -400, 'usage')`, [
    user.rows[0].id,
  ])
  await db.query(
    `insert into usage_events (gateway, request_id, user_id, amount_cents, billed_cents, unbilled_cents)
     values ('test-gate', 'req_skew', $1, 400, 400, 0)`,
    [user.rows[0].id],
  )

  const retry = await repo.ingestUsage({ gateway: 'test-gate', events: [event('req_skew', 'skew@example.com', 400)] })
  assert.deepEqual([retry.accepted, retry.duplicates, retry.conflicts, retry.healed], [0, 1, 0, 0])
  assert.equal(retry.billedCents, 0)
  assert.deepEqual(await ledgerDeltas('skew@example.com'), [1000, -400])
})

test('fertige Null-Buchung wird auch nach Aufladung nicht nachbelastet', async () => {
  const first = await repo.ingestUsage({ gateway: 'test-gate', events: [event('req_poor', 'poor@example.com', 300)] })
  assert.equal(first.accepted, 1)
  assert.equal(first.billedCents, 0)
  assert.equal(first.unbilledCents, 300)

  await topup('poor@example.com', 1000)

  // Verspätetes Duplikat nach Aufladung: bleibt Duplikat, kein Zugriff auf
  // das neue Guthaben — unbilled ist endgültig, nicht gestundet.
  const retry = await repo.ingestUsage({ gateway: 'test-gate', events: [event('req_poor', 'poor@example.com', 300)] })
  assert.deepEqual([retry.accepted, retry.duplicates, retry.conflicts, retry.healed], [0, 1, 0, 0])
  assert.equal(retry.billedCents, 0)
  const row = await usageRow('req_poor')
  assert.equal(Number(row.billed_cents), 0)
  assert.equal(Number(row.unbilled_cents), 300)
  assert.deepEqual(await ledgerDeltas('poor@example.com'), [1000])
})
