// Single source for the migration-file convention and its checksums.
// migrate.mjs applies the files, metrics.mjs counts drifted vs. pending —
// both must hash the same bytes in the same order. Scripts import from src,
// never the reverse.

import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const MIGRATION_FILE_PATTERN = /^\d+_.*\.sql$/

// The one directory for every consumer: migrate, the boot guard and /metrics.
// The image keeps the repo layout (/app/payments/src + /app/deploy/db), so this
// module-relative path points at the same place on disk and in the container —
// independent of the working directory. No environment override on purpose: a
// stray value would point guard and scrape at a foreign directory silently.
// Callers that need another directory pass one in (tests, `migrate --dir`).
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../deploy/db', import.meta.url))

export function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex')
}

export function migrationVersion(filename) {
  return filename.replace(/\.sql$/, '')
}

// Every NNN_*.sql file in filename order. Anything else is ignored.
export function listMigrationFiles(dir) {
  return readdirSync(dir).filter((name) => MIGRATION_FILE_PATTERN.test(name)).sort()
}
