// Boot guard: the service must not serve traffic against a schema older than
// this code expects. Migrations are a separate step (scripts/migrate.mjs); if
// that step is forgotten, the first affected request fails deep inside a
// payment — this fails at startup instead, with one actionable line.
//
// The expected version is the last file in the migrations directory, which the
// image ships (Dockerfile: COPY deploy/db) — nothing to keep in sync by hand.
import { MIGRATIONS_DIR, listMigrationFiles, migrationVersion } from './migrations.mjs'

export class SchemaOutdatedError extends Error {
  constructor({ head, appliedMax, missingTable = false }) {
    const state = missingTable
      ? 'die Tabelle schema_migrations fehlt'
      : `eingespielt ist ${appliedMax ?? 'nichts'}`
    super(
      `payments: Schema veraltet — Code erwartet ${head}, ${state}. ` +
        'Zuerst "npm run migrate" ausführen; Start abgebrochen.',
    )
    this.name = 'SchemaOutdatedError'
    this.head = head
    this.appliedMax = appliedMax
    this.missingTable = missingTable
  }
}

// A missing directory is a broken image, not a schema problem: say so instead
// of letting ENOENT look like a database error.
function headFrom(dir) {
  let files
  try {
    files = listMigrationFiles(dir)
  } catch (error) {
    throw new Error(
      `payments: Migrationsverzeichnis ${dir} nicht lesbar (${error.code}) — Image ohne deploy/db gebaut?`,
      { cause: error },
    )
  }
  if (!files.length) {
    throw new Error(`payments: keine Migrationen in ${dir} — Build oder Checkout unvollständig`)
  }
  return migrationVersion(files.at(-1))
}

// Resolves when the expected migration is recorded, throws SchemaOutdatedError
// when it is not. Other database errors propagate unchanged: a dead database
// must not be reported as "run migrate".
//
// Deliberately checks the version only, not its checksum: a recorded head with
// changed content means the schema *shape* is the one this code expects, and
// `migrate` is the place that refuses to apply on drift. Blocking the boot on
// drift would take a running service down over a changed comment.
export async function assertSchemaHead({ db, dir = MIGRATIONS_DIR } = {}) {
  const head = headFrom(dir)

  let rows
  try {
    const result = await db.query('select version from schema_migrations')
    rows = result?.rows ?? []
  } catch (error) {
    if (error?.code !== '42P01') throw error
    throw new SchemaOutdatedError({ head, appliedMax: null, missingTable: true })
  }

  const versions = rows.map((row) => String(row.version)).sort()
  const appliedMax = versions.at(-1) ?? null
  // "Applied", not "newest": a newer record from a later image is fine, a
  // missing one is not.
  if (!versions.includes(head)) throw new SchemaOutdatedError({ head, appliedMax })
  return { head, appliedMax }
}
