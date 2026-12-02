// Migration tracker: each file applied exactly once in filename order,
// changed files reported as drift (nothing applied then), dry-run writes
// nothing. Fixture directory, real PGlite — no DATABASE_URL needed.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { PGlite } from '@electric-sql/pglite'

import { collectMigrations, formatReport, migrate, planMigrations } from '../scripts/migrate.mjs'

let db
let pool

before(async () => {
  db = new PGlite()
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

function fixtureDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'migrate-test-'))
  for (const [name, sql] of Object.entries(files)) {
    writeFileSync(join(dir, name), sql)
  }
  return dir
}

async function appliedVersions() {
  const result = await db.query('select version from schema_migrations order by version')
  return result.rows.map((row) => row.version)
}

test('applies pending files once, in order, then skips everything', async () => {
  const dir = fixtureDir({
    '001_first.sql': 'create table migrate_ordered (n int primary key)',
    '002_second.sql': 'insert into migrate_ordered (n) values (1)',
    'notes.txt': 'ignored, not a migration',
  })

  const first = await migrate({ pool, dir })
  assert.deepEqual(first.applied, ['001_first', '002_second'])
  assert.equal(first.skipped, 0)
  assert.deepEqual(first.drifted, [])
  assert.deepEqual(await appliedVersions(), ['001_first', '002_second'])

  const rows = await db.query('select n from migrate_ordered')
  assert.deepEqual(rows.rows.map((row) => row.n), [1])

  const second = await migrate({ pool, dir })
  assert.deepEqual(second.applied, [])
  assert.equal(second.skipped, 2)
  assert.deepEqual(second.drifted, [])
})

test('a changed file is drift and blocks everything new', async () => {
  const dir = fixtureDir({
    '001_base.sql': 'create table migrate_drift (n int primary key)',
    '002_more.sql': 'insert into migrate_drift (n) values (1)',
  })
  await migrate({ pool, dir })

  // Same statements, different bytes (a comment): still drift — the checksum
  // covers the file, not its meaning.
  writeFileSync(join(dir, '001_base.sql'), '-- touched\ncreate table migrate_drift (n int primary key)')
  writeFileSync(join(dir, '003_new.sql'), 'insert into migrate_drift (n) values (2)')

  const report = await migrate({ pool, dir })
  assert.equal(report.applied.length, 0)
  assert.equal(report.drifted.length, 1)
  assert.equal(report.drifted[0].version, '001_base')
  assert.notEqual(report.drifted[0].expected, report.drifted[0].found)
  // The new file stays pending: fail closed, no partial migration.
  assert.ok(!(await appliedVersions()).includes('003_new'))
  const text = formatReport(report)
  assert.match(text, /001_base\.sql/)
  assert.match(text, /nichts angewendet/)
})

test('dry-run reports pending without writing', async () => {
  const dir = fixtureDir({
    '001_dry.sql': 'create table migrate_dry (n int primary key)',
  })
  const preview = await migrate({ pool, dir, dryRun: true })
  assert.deepEqual(preview.applied, ['001_dry'])
  assert.equal(preview.dryRun, true)
  assert.deepEqual(await appliedVersions().then((all) => all.filter((v) => v === '001_dry')), [])

  const real = await migrate({ pool, dir })
  assert.deepEqual(real.applied, ['001_dry'])
})

test('planMigrations separates pending from drifted', async () => {
  const migrations = [
    { version: '001_a', file: '001_a.sql', checksum: 'aaa' },
    { version: '002_b', file: '002_b.sql', checksum: 'bbb' },
    { version: '003_c', file: '003_c.sql', checksum: 'ccc' },
  ]
  const { pending, drifted } = planMigrations(migrations, new Map([['001_a', 'aaa'], ['002_b', 'changed']]))
  assert.deepEqual(pending.map((m) => m.version), ['003_c'])
  assert.deepEqual(drifted.map((d) => d.version), ['002_b'])
  assert.equal(drifted[0].expected, 'changed')
  assert.equal(drifted[0].found, 'bbb')
})

test('collectMigrations rejects empty files and empty directories', async () => {
  const dir = fixtureDir({ '001_empty.sql': '-- only a comment\n' })
  // A comment-only file has content, so it applies; a truly empty one does not.
  assert.equal(collectMigrations(dir).length, 1)
  assert.throws(() => collectMigrations(fixtureDir({})), /no migrations found/)
  assert.throws(() => collectMigrations(fixtureDir({ '001_blank.sql': '   \n' })), /is empty/)
})
