#!/usr/bin/env node
// Reaper for abandoned pending orders: only pending, older than --days
// (default 7), credited_cents 0 — and only after the provider positively
// confirms the session is dead (expired/failed). A provider-paid order is
// never touched: its webhook is missing, so it stays pending for the
// reconcile to claim (exit 1 flags it). No provider entry, or still
// pending at the provider, also skips: a window that is too small may only
// cause skips, never wrong reaps.
//
//   node scripts/reap-pending.mjs list [--days N] [--since-days N] [--limit N] [--json]
//   node scripts/reap-pending.mjs close [--days N] [--since-days N] [--limit N] [--dry-run] [--json]
//
// `close` marks reaped orders 'expired' via setOrderStatus, which only flips
// rows that are still pending — a second guard next to the decision rules,
// so even a paid-between-check-and-close order survives. Nothing is deleted.
// Runs by hand only (no cron wiring): each close is reviewed, never blind.
// (The daily close in deploy/cron/apinex-payments is deferred-refunds, not
// this — different tool, different age, different rows.)
//
// Exit codes: 0 ok, 1 provider-paid candidates need attention, 2 could not run.

import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

import { loadConfig } from '../src/config.mjs'
import { createRepository } from '../src/db.mjs'
import { createStripeProvider } from '../src/providers/stripe.mjs'
import { createNowPaymentsProvider } from '../src/providers/nowpayments.mjs'
import { decideReap } from '../src/reap.mjs'

const EXIT_OK = 0
const EXIT_ATTENTION = 1
const EXIT_ERROR = 2

function parseArgs(argv) {
  const options = {
    command: argv[0],
    days: 7,
    sinceDays: 30,
    limit: 100,
    dryRun: false,
    json: false,
    help: false,
  }
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--days' || arg === '--since-days' || arg === '--limit') {
      const value = Number(argv[i + 1])
      if (!Number.isInteger(value) || value < 1) throw new Error(`${arg} needs a positive integer`)
      if (arg === '--days') options.days = value
      else if (arg === '--since-days') options.sinceDays = value
      else options.limit = value
      i += 1
    } else throw new Error(`unknown argument: ${arg}`)
  }
  if (!['list', 'close'].includes(options.command) || options.help) {
    console.log(
      'usage: node scripts/reap-pending.mjs list [--days N] [--since-days N] [--limit N] [--json]\n' +
        '       node scripts/reap-pending.mjs close [--days N] [--since-days N] [--limit N] [--dry-run] [--json]',
    )
    return { ...options, command: null }
  }
  // The provider window must cover the candidates: a shorter window only
  // produces 'unconfirmed' skips, but warn loudly instead of silently.
  if (options.sinceDays < options.days) throw new Error('--since-days must cover --days')
  return options
}

function eur(cents) {
  return `${(cents / 100).toFixed(2)} €`
}

export function formatReapReport({ days, decisions }) {
  const reaped = decisions.filter((decision) => decision.verdict === 'reap')
  const skipped = decisions.filter((decision) => decision.verdict === 'skip')
  const attention = decisions.filter((decision) => decision.needsAttention)
  const lines = []
  lines.push(`Pending-Reaper (älter als ${days} Tage, credited 0): ${decisions.length} Kandidaten`)
  for (const decision of decisions) {
    const { order, remoteState, reason } = decision
    const when = order.createdAt ? `, angelegt ${String(order.createdAt).slice(0, 10)}` : ''
    const remote = remoteState ? `, Provider: ${remoteState}` : ', Provider: kein Eintrag'
    const mark = decision.verdict === 'reap' ? 'REAP' : decision.needsAttention ? 'ACHTUNG' : 'skip'
    lines.push(
      `  [${mark}] ${order.provider} Order ${order.id} — ${eur(order.amountCents)}${when}${remote} (${reason})`,
    )
  }
  lines.push(`Ergebnis: ${reaped.length} reapen, ${skipped.length} übersprungen${attention.length ? `, ${attention.length} bezahlt-gefunden (Webhook fehlt!)` : ''}`)
  return lines.join('\n')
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

  let config
  try {
    config = loadConfig()
  } catch (error) {
    console.error(error.message)
    return EXIT_ERROR
  }

  const since = new Date(Date.now() - options.sinceDays * 24 * 60 * 60 * 1000)
  const providers = {
    stripe: createStripeProvider(config.stripe),
    nowpayments: createNowPaymentsProvider(config.nowpayments),
  }

  const pool = new Pool({ connectionString: config.databaseUrl, max: 1, application_name: 'reap-pending' })
  try {
    const repo = createRepository(pool)
    const candidates = await repo.listReapablePendingOrders({ days: options.days })

    const listings = [
      ['stripe', () => providers.stripe.listPayments({ limit: options.limit, createdGte: since })],
      ['nowpayments', () => providers.nowpayments.listPayments({ limit: options.limit, dateFrom: since })],
    ]
    const remotePayments = []
    for (const [name, list] of listings) {
      try {
        remotePayments.push(...(await list()))
      } catch (error) {
        console.error(`${name} list failed: ${error.message}`)
        return EXIT_ERROR
      }
    }

    const decisions = decideReap(candidates, remotePayments)
    const needsAttention = decisions.some((decision) => decision.needsAttention)

    if (options.command === 'list' || options.dryRun) {
      if (options.json) {
        console.log(JSON.stringify({ dryRun: true, thresholdDays: options.days, decisions }, null, 2))
      } else {
        const label = options.command === 'list' ? 'Vorschau' : 'Dry-run'
        process.stdout.write(`${label} — nichts geschrieben:\n${formatReapReport({ days: options.days, decisions })}\n`)
      }
      return needsAttention ? EXIT_ATTENTION : EXIT_OK
    }

    let reaped = 0
    for (const decision of decisions) {
      if (decision.verdict === 'reap') {
        await repo.setOrderStatus(decision.order.id, 'expired')
        reaped += 1
        console.log(`reaped: Order ${decision.order.id} (${decision.order.provider}, ${decision.reason}) -> expired`)
      } else {
        const flag = decision.needsAttention ? 'ACHTUNG (Webhook fehlt, Reconcile prüft)' : 'skip'
        console.log(`${flag}: Order ${decision.order.id} (${decision.order.provider}, ${decision.reason})`)
      }
    }
    console.log(`Ergebnis: ${reaped} reaped (expired), ${decisions.length - reaped} übersprungen`)
    return needsAttention ? EXIT_ATTENTION : EXIT_OK
  } catch (error) {
    console.error(`reap-pending failed: ${error.message}`)
    return EXIT_ERROR
  } finally {
    await pool.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
