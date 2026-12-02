// Replay safety of the real migrations 001-013: apply in filename order,
// then apply everything again. The second pass is the crash window the
// migrate tracker leaves open (file written, tracker row not yet) — it must
// stay silent. 001 once regressed here: CREATE OR REPLACE VIEW on a view
// that 003/004 had widened since.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { PGlite } from '@electric-sql/pglite'

const FILES = [
  '001_schema.sql',
  '002_payments.sql',
  '003_payments_refunds.sql',
  '004_payments_refund_audit.sql',
  '005_usage.sql',
  '006_checkout_idempotency.sql',
  '007_deferred_refunds.sql',
  '008_usage_request_id_global.sql',
  '009_admin_deferred_refunds.sql',
  '010_deferred_refunds_resolution.sql',
  '011_schema_migrations.sql',
  '012_usage_processed.sql',
  '013_dispute_fee.sql',
]

function readSchema(name) {
  return readFileSync(new URL(`../../deploy/db/${name}`, import.meta.url), 'utf8')
}

let db

before(async () => {
  db = new PGlite()
})

after(async () => {
  await db.close()
})

async function resolutionState() {
  const column = await db.query(
    `select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'deferred_refunds' and column_name = 'resolution'`,
  )
  const constraint = await db.query(
    `select 1 from pg_constraint where conname = 'deferred_refunds_resolution'`,
  )
  return { column: column.rows.length, constraint: constraint.rows.length }
}

test('migrations 001-013 apply in order, then replay silently', async () => {
  for (const file of FILES) await db.exec(readSchema(file))
  assert.deepEqual(await resolutionState(), { column: 1, constraint: 1 })

  for (const file of FILES) await db.exec(readSchema(file))
  assert.deepEqual(await resolutionState(), { column: 1, constraint: 1 })
})
