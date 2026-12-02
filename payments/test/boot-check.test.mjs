// Boot guard: the service starts only when the newest migration file on disk
// is recorded in schema_migrations. The expected version is read from a real
// fixture directory (the image ships deploy/db), the database is faked.

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SchemaOutdatedError, assertSchemaHead } from '../src/bootCheck.mjs'
import { MIGRATIONS_DIR, listMigrationFiles, migrationVersion } from '../src/migrations.mjs'

const REPO_DB = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'deploy', 'db')

const HEAD = '013_dispute_fee'

function fixture(files = ['011_schema_migrations.sql', '012_usage_processed.sql', `${HEAD}.sql`]) {
  const dir = mkdtempSync(join(tmpdir(), 'boot-check-'))
  for (const name of files) writeFileSync(join(dir, name), '-- fixture\n')
  return dir
}

function fakeDb(rows, { failWith } = {}) {
  return {
    async query() {
      if (failWith) throw failWith
      return { rows }
    },
  }
}

test('erwartete Migration eingespielt: Start erlaubt', async () => {
  const db = fakeDb([{ version: '011_schema_migrations' }, { version: HEAD }, { version: '002_orders' }])
  const report = await assertSchemaHead({ db, dir: fixture() })
  assert.equal(report.head, HEAD)
  assert.equal(report.appliedMax, HEAD)
})

test('höherer Eintrag aus einem späteren Image ist kein Grund zu blocken', async () => {
  const dir = fixture(['011_schema_migrations.sql', `${HEAD}.sql`])
  const report = await assertSchemaHead({ db: fakeDb([{ version: HEAD }, { version: '014_later' }]), dir })
  assert.equal(report.head, HEAD)
  assert.equal(report.appliedMax, '014_later')
})

test('Schema veraltet: Abbruch nennt erwartete und eingespielte Version', async () => {
  const db = fakeDb([{ version: '012_usage_processed' }, { version: '002_orders' }])
  await assert.rejects(
    () => assertSchemaHead({ db, dir: fixture() }),
    (error) => {
      assert.ok(error instanceof SchemaOutdatedError)
      assert.equal(error.appliedMax, '012_usage_processed')
      assert.equal(error.head, HEAD)
      assert.match(error.message, /Schema veraltet/)
      assert.match(error.message, /npm run migrate/)
      assert.match(error.message, new RegExp(HEAD))
      assert.match(error.message, /012_usage_processed/)
      return true
    },
  )
})

test('leere Tabelle: Abbruch nennt "nichts" eingespielt', async () => {
  await assert.rejects(() => assertSchemaHead({ db: fakeDb([]), dir: fixture() }), (error) => {
    assert.ok(error instanceof SchemaOutdatedError)
    assert.equal(error.appliedMax, null)
    assert.match(error.message, /eingespielt ist nichts/)
    return true
  })
})

// Der einzige Default, den der Container benutzt: ohne `dir` muss der Boot-Guard
// genau deploy/db lesen. Eine veränderte `../../`-Tiefe würde hier laut
// scheitern, statt erst beim Start jedes Containers.
test('der Default liest genau deploy/db (gleiche Dateien, gleiche Reihenfolge)', async () => {
  const fromDefault = listMigrationFiles(MIGRATIONS_DIR)
  assert.deepEqual(fromDefault, listMigrationFiles(REPO_DB))
  assert.ok(fromDefault.length > 0)

  const db = fakeDb(fromDefault.map((name) => ({ version: migrationVersion(name) })))
  const report = await assertSchemaHead({ db })
  assert.equal(report.head, migrationVersion(fromDefault.at(-1)))
  assert.equal(report.appliedMax, migrationVersion(fromDefault.at(-1)))
})

test('fehlende Tracker-Tabelle wird als "migrate" gemeldet', async () => {
  const missing = Object.assign(new Error('relation "schema_migrations" does not exist'), { code: '42P01' })
  await assert.rejects(
    () => assertSchemaHead({ db: fakeDb([], { failWith: missing }), dir: fixture() }),
    (error) => {
      assert.ok(error instanceof SchemaOutdatedError)
      assert.equal(error.missingTable, true)
      assert.match(error.message, /schema_migrations fehlt/)
      assert.match(error.message, /npm run migrate/)
      return true
    },
  )
})

test('fehlendes Migrationsverzeichnis nennt das Image, nicht die DB', async () => {
  const gone = join(tmpdir(), 'boot-check-does-not-exist', 'deploy', 'db')
  await assert.rejects(() => assertSchemaHead({ db: fakeDb([]), dir: gone }), (error) => {
    assert.ok(!(error instanceof SchemaOutdatedError))
    assert.match(error.message, /Migrationsverzeichnis/)
    assert.match(error.message, /ENOENT/)
    assert.match(error.message, /Image ohne deploy\/db/)
    return true
  })
})

test('andere DB-Fehler werden nicht als Schema-Problem umgedeutet', async () => {
  const down = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' })
  await assert.rejects(
    () => assertSchemaHead({ db: fakeDb([], { failWith: down }), dir: fixture() }),
    (error) => {
      assert.ok(!(error instanceof SchemaOutdatedError))
      assert.equal(error.code, 'ECONNREFUSED')
      return true
    },
  )
})
