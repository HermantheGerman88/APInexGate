#!/usr/bin/env node
// Applies deploy/db migrations in order, each exactly once.
//
// State lives in schema_migrations (version, checksum, applied_at):
// a file already recorded is skipped, a recorded file whose content changed
// since is reported as drift and nothing is applied (fail closed — never
// pile new migrations onto a silently changed baseline).
//
//   npm run migrate                 # apply pending migrations
//   npm run migrate -- --dry-run   # show pending without applying
//   npm run migrate -- --json      # machine-readable report
//   npm run migrate -- --dir PATH  # migration directory (default: deploy/db)
//
// Exit codes: 0 migrated (or nothing pending), 1 drift detected,
// 2 could not run (arguments, DATABASE_URL, DB error, SQL error).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { MIGRATIONS_DIR, listMigrationFiles, migrationVersion, sha256Hex } from '../src/migrations.mjs'

const EXIT_OK = 0
const EXIT_DRIFT = 1
const EXIT_ERROR = 2

const BOOTSTRAP = `create table if not exists schema_migrations (
  version     text primary key,
  checksum    text not null check (checksum ~ '^[0-9a-f]{64}$'),
  applied_at  timestamptz not null default now()
)`

// Reads the migration directory: every NNN_*.sql file in filename order,
// with its checksum. Anything else (README, backups) is ignored.
export function collectMigrations(dir) {
  const files = listMigrationFiles(dir)
  if (!files.length) throw new Error(`no migrations found in ${dir}`)
  return files.map((name) => {
    const sql = readFileSync(join(dir, name), 'utf8')
    if (!sql.trim()) throw new Error(`${name} is empty`)
    return { version: migrationVersion(name), file: name, sql, checksum: sha256Hex(sql) }
  })
}

export async function readApplied(pool) {
  // Self-initializing so the very first run works before 011 itself is
  // recorded; duplicates 011's DDL on purpose, do not "deduplicate".
  await pool.query(BOOTSTRAP)
  const result = await pool.query('select version, checksum from schema_migrations')
  return new Map(result.rows.map((row) => [row.version, row.checksum]))
}

// Compares files against the tracker without touching the database content.
// Returns pending (in order) and drifted entries.
export function planMigrations(migrations, applied) {
  const pending = []
  const drifted = []
  for (const migration of migrations) {
    if (!applied.has(migration.version)) {
      pending.push(migration)
      continue
    }
    if (applied.get(migration.version) !== migration.checksum) {
      drifted.push({
        version: migration.version,
        file: migration.file,
        expected: applied.get(migration.version),
        found: migration.checksum,
      })
    }
  }
  return { pending, drifted }
}

async function applyMigration(pool, migration) {
  const client = await pool.connect()
  try {
    // Files carry their own begin/commit. The tracker row is written last,
    // so a crash between the two replays the file on the next run instead
    // of skipping it — files must stay replay-safe (IF NOT EXISTS & co).
    await client.query(migration.sql)
    await client.query('insert into schema_migrations (version, checksum) values ($1, $2)', [
      migration.version,
      migration.checksum,
    ])
  } finally {
    client.release?.()
  }
}

// Runs the plan: drift aborts before anything is applied.
export async function migrate({ pool, dir, dryRun = false }) {
  const migrations = collectMigrations(dir)
  const applied = await readApplied(pool)
  const { pending, drifted } = planMigrations(migrations, applied)
  if (drifted.length) {
    return { checked: migrations.length, applied: [], skipped: migrations.length - pending.length, drifted, dryRun }
  }
  if (!dryRun) {
    for (const migration of pending) {
      await applyMigration(pool, migration)
    }
  }
  return {
    checked: migrations.length,
    applied: pending.map((m) => m.version),
    skipped: migrations.length - pending.length,
    drifted,
    dryRun,
  }
}

function parseArgs(argv) {
  const options = { json: false, dryRun: false, dir: null, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--dir') {
      options.dir = argv[i + 1]
      if (!options.dir) throw new Error('--dir needs a path')
      i += 1
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

export function formatReport({ checked, applied, skipped, drifted, dryRun }) {
  const lines = []
  if (drifted.length) {
    lines.push(`Abweichung: ${drifted.length} eingespielte Datei(en) wurden seither geändert — nichts angewendet.`)
    for (const entry of drifted) {
      lines.push(`  ${entry.file}: erwartet ${entry.expected.slice(0, 12)}…, gefunden ${entry.found.slice(0, 12)}…`)
    }
    lines.push('Datei auf den eingespielten Stand zurücksetzen oder bewusst neu einspielen, dann erneut laufen lassen.')
    return lines.join('\n')
  }
  if (dryRun) {
    lines.push(applied.length ? `Offen (${applied.length} von ${checked}): ${applied.join(', ')}` : `Nichts offen (${checked} geprüft).`)
    return lines.join('\n')
  }
  lines.push(
    applied.length
      ? `Eingespielt (${applied.length}): ${applied.join(', ')} — ${skipped} übersprungen, ${checked} geprüft.`
      : `Nichts zu tun (${checked} geprüft, ${skipped} übersprungen).`,
  )
  return lines.join('\n')
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(error.message)
    return EXIT_ERROR
  }
  if (options.help) {
    console.log('usage: node scripts/migrate.mjs [--dry-run] [--json] [--dir PATH]')
    return EXIT_OK
  }

  const connectionString = (env.DATABASE_URL || '').trim()
  if (!connectionString) {
    console.error('DATABASE_URL is not set')
    return EXIT_ERROR
  }

  const pool = new Pool({ connectionString, max: 1, application_name: 'migrate' })
  try {
    const report = await migrate({ pool, dir: options.dir ?? MIGRATIONS_DIR, dryRun: options.dryRun })
    const failed = report.drifted.length > 0
    if (options.json) {
      console.log(JSON.stringify({ ...report, failed, exitCode: failed ? EXIT_DRIFT : EXIT_OK }, null, 2))
    } else {
      process.stdout.write(`${formatReport(report)}\n`)
    }
    return failed ? EXIT_DRIFT : EXIT_OK
  } catch (error) {
    console.error(`migrate failed: ${error.message}`)
    return EXIT_ERROR
  } finally {
    await pool.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
