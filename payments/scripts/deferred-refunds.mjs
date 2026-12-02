#!/usr/bin/env node
// Visibility and cleanup for deferred refunds.
//
//   node scripts/deferred-refunds.mjs list [--json]
//   node scripts/deferred-refunds.mjs close [--days N] [--include-unmapped] [--dry-run] [--json]
//
// `close` never deletes: abandoned rows are stamped applied with resolution =
// 'abandoned', so they stay auditable in admin_deferred_refunds (open rows
// only). Only Vormerkungen to an order that can never be paid (expired/failed)
// are closed automatically; rows without an order need --include-unmapped.
// Safe to run from cron.
//
// Exit codes: 0 ok, 2 could not run (config/DB/arguments).

import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

import { createRepository } from '../src/db.mjs'

const EXIT_OK = 0
const EXIT_ERROR = 2

function eur(cents) {
  return `${(cents / 100).toFixed(2)} €`
}

function targetOf(row) {
  if (row.order_id) {
    const account = row.email ? ` (${row.email})` : ''
    return `Order ${row.order_id} [${row.order_status ?? 'unbekannt'}]${account}`
  }
  return `keine Order, Payment-Intent ${row.provider_payment_id ?? 'unbekannt'}`
}

export function formatOpenRows(rows) {
  if (!rows.length) return 'Keine offenen Erstattungs-Vormerkungen.\n'
  return (
    `Offene Erstattungs-Vormerkungen: ${rows.length}\n` +
    rows
      .map((row) => {
        const amount = row.refund_total_cents === null ? 'volle Gutschrift' : eur(Number(row.refund_total_cents))
        return `  #${row.id} ${row.provider} ${row.event_type}: ${amount}, seit ${row.age_hours} h — ${targetOf(row)}`
      })
      .join('\n') +
    '\n'
  )
}

function parseArgs(argv) {
  const options = { command: argv[0], days: 7, includeUnmapped: false, dryRun: false, json: false, help: false }
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--include-unmapped') options.includeUnmapped = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--days') {
      options.days = Number(argv[i + 1])
      if (!Number.isInteger(options.days) || options.days < 0) throw new Error('--days needs a non-negative integer')
      i += 1
    } else throw new Error(`unknown argument: ${arg}`)
  }
  if (!['list', 'close'].includes(options.command) || options.help) {
    console.log(
      'usage: node scripts/deferred-refunds.mjs list [--json]\n' +
        '       node scripts/deferred-refunds.mjs close [--days N] [--include-unmapped] [--dry-run] [--json]',
    )
    return { ...options, command: null }
  }
  return options
}

async function tableExists(pool, name) {
  const result = await pool.query('select to_regclass($1) is not null as ok', [`public.${name}`])
  return result.rows[0].ok
}

export async function main(argv = process.argv.slice(2)) {
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(error.message)
    return EXIT_ERROR
  }
  if (!options.command) return EXIT_OK

  const connectionString = (process.env.DATABASE_URL || '').trim()
  if (!connectionString) {
    console.error('DATABASE_URL is not set')
    return EXIT_ERROR
  }

  const pool = new Pool({ connectionString, max: 1, application_name: 'deferred-refunds', statement_timeout: 30000 })
  try {
    if (!(await tableExists(pool, 'deferred_refunds'))) {
      console.error('deferred_refunds does not exist (run migration 007)')
      return EXIT_ERROR
    }
    const repo = createRepository(pool)

    if (options.command === 'list') {
      const rows = await repo.listOpenDeferredRefunds()
      if (options.json) console.log(JSON.stringify({ open: rows.length, rows }, null, 2))
      else process.stdout.write(formatOpenRows(rows))
      return EXIT_OK
    }

    if (options.dryRun) {
      const rows = await repo.listCloseableDeferredRefunds({ days: options.days, includeUnmapped: options.includeUnmapped })
      if (options.json) console.log(JSON.stringify({ wouldClose: rows.length, thresholdDays: options.days, rows }, null, 2))
      else {
        console.log(`Würde schließen (älter als ${options.days} Tage): ${rows.length}`)
        process.stdout.write(formatOpenRows(rows))
      }
      return EXIT_OK
    }

    const result = await repo.closeAbandonedDeferredRefunds({ days: options.days, includeUnmapped: options.includeUnmapped })
    if (options.json) console.log(JSON.stringify({ closed: result.closed, thresholdDays: options.days, rows: result.rows }, null, 2))
    else console.log(`Geschlossen (Resolution abandoned): ${result.closed}`)
    return EXIT_OK
  } catch (error) {
    console.error(`deferred-refunds failed: ${error.message}`)
    return EXIT_ERROR
  } finally {
    await pool.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
