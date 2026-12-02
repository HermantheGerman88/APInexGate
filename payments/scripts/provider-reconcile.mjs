#!/usr/bin/env node
// Provider-Abgleich für Cron und Alerting: vergleicht lokale Orders mit den
// Listen von Stripe und NOWPayments (Stände, fehlende Webhooks, Ledger-Deckung)
// und listet offene Orders ohne Provider-Eintrag als Hinweis.
//
//   node scripts/provider-reconcile.mjs [--json] [--since-days N] [--limit N]
//                                        [--provider stripe|nowpayments]
//
// Exit codes: 0 = keine Abweichung, 1 = Befunde, 2 = nicht ausführbar
// (Env/DB/Provider-API). Nur lesend in der DB; schreibt nichts.

import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

import { loadConfig } from '../src/config.mjs'
import { createRepository } from '../src/db.mjs'
import { createStripeProvider } from '../src/providers/stripe.mjs'
import { createNowPaymentsProvider } from '../src/providers/nowpayments.mjs'
import { reconcileOrders } from '../src/reconcile.mjs'

const EXIT_OK = 0
const EXIT_FINDINGS = 1
const EXIT_ERROR = 2

function parseArgs(argv) {
  const options = { json: false, sinceDays: 7, limit: 100, provider: null, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--since-days') {
      options.sinceDays = Number(argv[i + 1])
      if (!Number.isInteger(options.sinceDays) || options.sinceDays < 1) {
        throw new Error('--since-days needs a positive integer')
      }
      i += 1
    } else if (arg === '--limit') {
      options.limit = Number(argv[i + 1])
      if (!Number.isInteger(options.limit) || options.limit < 1) {
        throw new Error('--limit needs a positive integer')
      }
      i += 1
    } else if (arg === '--provider') {
      options.provider = argv[i + 1]
      if (!['stripe', 'nowpayments'].includes(options.provider)) throw new Error('--provider must be stripe or nowpayments')
      i += 1
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function eur(cents) {
  return `${(cents / 100).toFixed(2)} €`
}

export function formatReconcileReport({ checkedAt, sinceDays, stats, findings, notices = [] }) {
  const lines = []
  lines.push(`Provider-Abgleich ${checkedAt} (letzte ${sinceDays} Tage)`)
  lines.push(`Geprüft: ${stats.localOrders} lokale Orders, ${stats.remoteEntries} Provider-Einträge`)
  lines.push('')
  if (!findings.length) {
    lines.push('ok: keine Abweichung — alle Stände stimmen überein.')
  }
  const label = {
    missing_webhook: 'Fehlender Webhook',
    state_diverged: 'Abweichender Stand',
    amount_mismatch: 'Abweichender Betrag',
    provider_only: 'Nur beim Provider',
    local_only: 'Nur lokal',
    ledger_topup_mismatch: 'Ledger-Topup fehlt/falsch',
    ledger_refund_mismatch: 'Ledger-Erstattung fehlt/falsch',
  }
  for (const entry of findings) {
    const ref = entry.orderId ? `Order ${entry.orderId}` : `Referenz ${entry.remoteRef ?? 'unbekannt'}`
    lines.push(`  [${label[entry.type] ?? entry.type}] ${entry.provider} ${ref}`)
    lines.push(`    lokal: ${entry.localStatus ?? '—'}, Provider: ${entry.remoteState ?? '—'} — ${entry.detail}`)
    if (entry.type === 'amount_mismatch') {
      lines.push(`    Beträge: lokal ${eur(entry.amountCents)}, Provider ${eur(entry.remoteAmountCents)}`)
    }
  }
  if (stats.byType.local_only) {
    lines.push('')
    lines.push('Hinweis: `local_only` kann auch heißen, dass --limit/--since-days das')
    lines.push('Fenster zu klein fasst. Erst prüfen, dann als Befund werten.')
  }
  if (notices.length) {
    lines.push('')
    lines.push(`Hinweise (${notices.length}, kein Alarm): offene Orders ohne Provider-Eintrag`)
    for (const notice of notices) {
      const when = notice.createdAt ? `, angelegt ${String(notice.createdAt).slice(0, 10)}` : ''
      lines.push(`  [Pending ohne Provider-Objekt] ${notice.provider} Order ${notice.orderId} — ${eur(notice.amountCents)}${when}`)
    }
  }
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
  if (options.help) {
    console.log(
      'usage: node scripts/provider-reconcile.mjs [--json] [--since-days N] [--limit N] [--provider stripe|nowpayments]',
    )
    return EXIT_OK
  }

  let config
  try {
    config = loadConfig()
  } catch (error) {
    console.error(error.message)
    return EXIT_ERROR
  }

  const since = new Date(Date.now() - options.sinceDays * 24 * 60 * 60 * 1000)
  const wanted = options.provider ? [options.provider] : ['stripe', 'nowpayments']
  const providers = {
    stripe: createStripeProvider(config.stripe),
    nowpayments: createNowPaymentsProvider(config.nowpayments),
  }

  const pool = new Pool({ connectionString: config.databaseUrl, max: 1, application_name: 'provider-reconcile' })
  try {
    const repo = createRepository(pool)
    const localOrders = []
    for (const name of wanted) {
      localOrders.push(...(await repo.listOrdersForReconcile({ provider: name, since })))
    }

    const remotePayments = []
    for (const name of wanted) {
      try {
        if (name === 'stripe') {
          remotePayments.push(...(await providers.stripe.listPayments({ limit: options.limit, createdGte: since })))
        } else {
          remotePayments.push(...(await providers.nowpayments.listPayments({ limit: options.limit, dateFrom: since })))
        }
      } catch (error) {
        console.error(`${name} list failed: ${error.message}`)
        return EXIT_ERROR
      }
    }

    const { findings, notices, stats } = reconcileOrders(localOrders, remotePayments)
    const report = { checkedAt: new Date().toISOString(), sinceDays: options.sinceDays, stats, findings, notices }
    // Notices never fail the run: an abandoned checkout is not an alarm.
    const failed = findings.length > 0

    if (options.json) {
      console.log(JSON.stringify({ ...report, failed, exitCode: failed ? EXIT_FINDINGS : EXIT_OK }, null, 2))
    } else {
      process.stdout.write(`${formatReconcileReport(report)}\n`)
      console.log(failed ? `Ergebnis: ${findings.length} Befunde -> Exit ${EXIT_FINDINGS}` : 'Ergebnis: konsistent -> Exit 0')
    }
    return failed ? EXIT_FINDINGS : EXIT_OK
  } catch (error) {
    console.error(`provider reconcile failed: ${error.message}`)
    return EXIT_ERROR
  } finally {
    await pool.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
