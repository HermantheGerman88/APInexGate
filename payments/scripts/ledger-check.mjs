#!/usr/bin/env node
// Ledger consistency check for cron and alerting.
//
// Exit codes: 0 = consistent, 1 = findings, 2 = could not run (config/DB).
//
// Checks:
//   1. users.balance_cents equals the sum of that account's ledger rows
//   2. every order that credited money has a topup row of the same amount
//   3. refunded_cents never exceeds credited_cents
//   4. negative balances, split into new and already known ones
//   5. refunds waiting for a payment that may never arrive, split into open
//      and stale ones
//   6. unbilled usage accumulating without credit, split into open and stale
//      accounts
//   7. billed usage matched against ledger 'usage' rows in both directions:
//      a booked event without (or with a wrong) ledger row, and a ledger
//      row no event points to. Either side means money moved without proof
//      or proof without money.
//
// All seven run inside one read-only, repeatable-read transaction, so a payment
// arriving mid-check cannot produce a phantom mismatch.
//
//   node scripts/ledger-check.mjs [--json] [--state PATH] [--no-state]
//                                 [--fail-on-negative]

import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

const EXIT_OK = 0
const EXIT_FINDINGS = 1
const EXIT_ERROR = 2
const STATE_VERSION = 1
// Writable in the container as well; cron examples pass --state explicitly.
const DEFAULT_STATE = '/tmp/ledger-check.state.json'

const QUERIES = {
  totals: `
    select (select count(*) from users)::int          as users,
           (select count(*) from orders)::int         as orders,
           (select count(*) from credit_ledger)::int  as entries`,
  // A balance that is not the sum of its bookings means the trigger or a
  // manual edit bypassed the ledger: the number can no longer be trusted.
  balanceMismatch: `
    select u.id,
           u.email,
           u.balance_cents::bigint                    as balance_cents,
           coalesce(sum(l.delta_cents), 0)::bigint    as ledger_cents
      from users u
      left join credit_ledger l on l.user_id = u.id
     group by u.id, u.email, u.balance_cents
    having u.balance_cents <> coalesce(sum(l.delta_cents), 0)
     order by abs(u.balance_cents - coalesce(sum(l.delta_cents), 0)) desc`,
  // credited_cents > 0 without a topup row (or with the wrong sum) is a paid
  // order whose money never reached the ledger.
  orderCreditMismatch: `
    select o.id,
           o.provider,
           o.status,
           o.amount_cents::bigint    as amount_cents,
           o.credited_cents::bigint  as credited_cents,
           coalesce((
             select sum(l.delta_cents)
               from credit_ledger l
              where l.order_id = o.id and l.reason = 'topup'
           ), 0)::bigint             as topup_cents
      from orders o
     where o.credited_cents > 0
       and coalesce((
             select sum(l.delta_cents)
               from credit_ledger l
              where l.order_id = o.id and l.reason = 'topup'
           ), 0) <> o.credited_cents
     order by o.created_at`,
  refundOverCredit: `
    select id,
           provider,
           status,
           credited_cents::bigint  as credited_cents,
           refunded_cents::bigint  as refunded_cents,
           refunded_at
      from orders
     where refunded_cents > credited_cents
     order by refunded_cents - credited_cents desc`,
  negativeBalances: `
    select id,
           email,
           balance_cents::bigint  as balance_cents,
           updated_at
      from users
     where balance_cents < 0
     order by balance_cents`,
  // Booked consumption must have exactly one ledger row: billed_cents > 0
  // with no (or a wrong) ledger row means consumption without proof. The
  // foreign key already guarantees a referenced row exists; the rest —
  // reason, account, amount — is what this check verifies.
  usageBookingMismatch: `
    select e.id,
           e.request_id,
           u.email,
           e.billed_cents::bigint   as billed_cents,
           e.ledger_id,
           l.delta_cents::bigint    as ledger_delta_cents,
           l.reason                 as ledger_reason
      from usage_events e
      left join users u on u.id = e.user_id
      left join credit_ledger l on l.id = e.ledger_id
     where e.billed_cents > 0
       and (e.ledger_id is null
         or l.id is null
         or l.reason <> 'usage'
         or l.user_id is distinct from e.user_id
         or l.delta_cents <> -e.billed_cents)
     order by e.created_at`,
  // The mirror image: a 'usage' ledger row no event references is proof
  // without consumption — booked money nobody can explain.
  usageLedgerOrphans: `
    select l.id,
           u.email,
           (-l.delta_cents)::bigint  as booked_cents
      from credit_ledger l
      left join users u on u.id = l.user_id
     where l.reason = 'usage'
       and not exists (select 1 from usage_events e where e.ledger_id = l.id)
     order by l.id`,
  // Consumption the balance could not cover, per account. Visible like open
  // refunds; an account whose oldest open consumption is older than the
  // threshold keeps consuming without paying and fails the run.
  unbilledUsage: `
    select u.id,
           u.email,
           count(*)::int                                              as events,
           sum(e.unbilled_cents)::bigint                             as unbilled_cents,
           floor(extract(epoch from now() - min(e.created_at)) / 3600)::int as oldest_age_hours
      from usage_events e
      join users u on u.id = e.user_id
     where e.unbilled_cents > 0
     group by u.id, u.email
     order by unbilled_cents desc`,
  // Refunds waiting for a payment that may never arrive (abandoned session,
  // broken provider mapping). They move no money, but silence here means the
  // customer was refunded into the void.
  deferredRefunds: `
    select d.id,
           d.provider,
           d.event_type,
           d.order_id,
           d.provider_payment_id,
           d.refund_total_cents::bigint                                    as refund_total_cents,
           d.created_at,
           floor(extract(epoch from now() - d.created_at) / 3600)::int      as age_hours
      from deferred_refunds d
     where d.applied_at is null
     order by d.created_at`,
}

function toNumber(value) {
  return Number(value)
}

// Runs the seven checks and returns raw findings plus totals.
export async function checkLedger(pool, { deferredDays = 3, unbilledDays = 3 } = {}) {
  const client = await pool.connect()
  try {
    await client.query('begin transaction isolation level repeatable read read only')
    const totals = (await client.query(QUERIES.totals)).rows[0]
    const balanceMismatch = (await client.query(QUERIES.balanceMismatch)).rows.map((row) => ({
      id: row.id,
      email: row.email,
      balanceCents: toNumber(row.balance_cents),
      ledgerCents: toNumber(row.ledger_cents),
      differenceCents: toNumber(row.balance_cents) - toNumber(row.ledger_cents),
    }))
    const orderCreditMismatch = (await client.query(QUERIES.orderCreditMismatch)).rows.map((row) => ({
      orderId: row.id,
      provider: row.provider,
      status: row.status,
      amountCents: toNumber(row.amount_cents),
      creditedCents: toNumber(row.credited_cents),
      topupCents: toNumber(row.topup_cents),
    }))
    const refundOverCredit = (await client.query(QUERIES.refundOverCredit)).rows.map((row) => ({
      orderId: row.id,
      provider: row.provider,
      status: row.status,
      creditedCents: toNumber(row.credited_cents),
      refundedCents: toNumber(row.refunded_cents),
      refundedAt: row.refunded_at,
    }))
    const negativeBalances = (await client.query(QUERIES.negativeBalances)).rows.map((row) => ({
      id: row.id,
      email: row.email,
      balanceCents: toNumber(row.balance_cents),
      updatedAt: row.updated_at,
    }))
    // Older installations may not have 007 yet; the other checks still run.
    const hasDeferred = (
      await client.query("select to_regclass('public.deferred_refunds') is not null as ok")
    ).rows[0].ok
    const deferredRefunds = hasDeferred
      ? (await client.query(QUERIES.deferredRefunds)).rows.map((row) => ({
          id: String(row.id),
          provider: row.provider,
          eventType: row.event_type,
          orderId: row.order_id,
          providerPaymentId: row.provider_payment_id,
          refundTotalCents: row.refund_total_cents === null ? null : toNumber(row.refund_total_cents),
          createdAt: row.created_at,
          ageHours: toNumber(row.age_hours),
        }))
      : []
    const staleDeferredRefunds = deferredRefunds.filter((row) => row.ageHours >= deferredDays * 24)
    const unbilledUsage = (await client.query(QUERIES.unbilledUsage)).rows.map((row) => ({
      id: row.id,
      email: row.email,
      events: toNumber(row.events),
      unbilledCents: toNumber(row.unbilled_cents),
      oldestAgeHours: toNumber(row.oldest_age_hours),
    }))
    const staleUnbilledUsage = unbilledUsage.filter((row) => row.oldestAgeHours >= unbilledDays * 24)
    const usageBookingMismatch = (await client.query(QUERIES.usageBookingMismatch)).rows.map((row) => ({
      id: toNumber(row.id),
      requestId: row.request_id,
      email: row.email,
      billedCents: toNumber(row.billed_cents),
      ledgerId: row.ledger_id === null ? null : toNumber(row.ledger_id),
      ledgerDeltaCents: row.ledger_delta_cents === null ? null : toNumber(row.ledger_delta_cents),
      ledgerReason: row.ledger_reason,
    }))
    const usageLedgerOrphans = (await client.query(QUERIES.usageLedgerOrphans)).rows.map((row) => ({
      id: toNumber(row.id),
      email: row.email,
      bookedCents: toNumber(row.booked_cents),
    }))
    await client.query('commit')
    return {
      checkedAt: new Date().toISOString(),
      totals: {
        users: toNumber(totals.users),
        orders: toNumber(totals.orders),
        ledgerEntries: toNumber(totals.entries),
      },
      balanceMismatch,
      orderCreditMismatch,
      refundOverCredit,
      negativeBalances,
      deferredRefunds,
      staleDeferredRefunds,
      deferredDays,
      unbilledUsage,
      staleUnbilledUsage,
      unbilledDays,
      usageBookingMismatch,
      usageLedgerOrphans,
    }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release?.()
  }
}

// Decides what counts as a finding. Known negatives (already in the state
// file) are reported but do not fail the run unless --fail-on-negative is set;
// a mismatch or a refund above the credit always fails.
export function classifyFindings({ report, previousNegativeIds = new Set(), failOnNegative = false }) {
  const newNegatives = report.negativeBalances.filter((row) => !previousNegativeIds.has(row.id))
  const hardFindings =
    report.balanceMismatch.length +
    report.orderCreditMismatch.length +
    report.refundOverCredit.length +
    (report.staleDeferredRefunds?.length ?? 0) +
    (report.staleUnbilledUsage?.length ?? 0) +
    (report.usageBookingMismatch?.length ?? 0) +
    (report.usageLedgerOrphans?.length ?? 0)
  const failed = hardFindings > 0 || newNegatives.length > 0 || (failOnNegative && report.negativeBalances.length > 0)
  return {
    newNegatives,
    hardFindings,
    failed,
    exitCode: failed ? EXIT_FINDINGS : EXIT_OK,
  }
}

function readState(path) {
  if (!path) return null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (!Array.isArray(parsed.negatives)) return null
    return new Set(parsed.negatives.filter((id) => typeof id === 'string'))
  } catch {
    return null
  }
}

function writeState(path, report) {
  if (!path) return
  const state = { version: STATE_VERSION, checkedAt: report.checkedAt, negatives: report.negativeBalances.map((row) => row.id) }
  const tmp = `${path}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, path)
  } catch (error) {
    // A missing state file only means the next run sees all negatives as new.
    console.error(`warning: could not write state file ${path}: ${error.message}`)
  }
}

function eur(cents) {
  return `${(cents / 100).toFixed(2)} €`
}

export function formatReport(report, { newNegatives = [] } = {}) {
  const newIds = new Set(newNegatives.map((row) => row.id))
  const lines = []
  lines.push(`Ledger-Check ${report.checkedAt}`)
  lines.push(
    `Geprüft: ${report.totals.users} Konten, ${report.totals.orders} Orders, ${report.totals.ledgerEntries} Buchungen`,
  )
  lines.push('')

  const mark = (count) => (count === 0 ? 'ok' : `${count} Befund${count === 1 ? '' : 'e'}`)
  const row = (label, value) => `  ${label.padEnd(28)} ${value}`
  lines.push(row('Saldo == Summe Buchungen', mark(report.balanceMismatch.length)))
  for (const row of report.balanceMismatch) {
    lines.push(
      `    ${row.email}: Saldo ${eur(row.balanceCents)}, Ledger ${eur(row.ledgerCents)}, Differenz ${eur(row.differenceCents)}`,
    )
  }
  lines.push(row('Orders ohne passenden Topup', mark(report.orderCreditMismatch.length)))
  for (const row of report.orderCreditMismatch) {
    lines.push(
      `    ${row.orderId} (${row.provider}, ${row.status}): gutgeschrieben ${eur(row.creditedCents)}, Topup ${eur(row.topupCents)}`,
    )
  }
  lines.push(row('Refunds über credited_cents', mark(report.refundOverCredit.length)))
  for (const row of report.refundOverCredit) {
    lines.push(
      `    ${row.orderId} (${row.status}): gutgeschrieben ${eur(row.creditedCents)}, erstattet ${eur(row.refundedCents)}`,
    )
  }
  lines.push(
    row('Negative Salden', report.negativeBalances.length === 0 ? 'ok' : `${report.negativeBalances.length} (neu: ${newNegatives.length})`),
  )
  for (const row of report.negativeBalances) {
    const tag = newIds.has(row.id) ? 'NEU' : 'bekannt'
    lines.push(`    [${tag}] ${row.email}: ${eur(row.balanceCents)}`)
  }

  const staleCount = report.staleDeferredRefunds?.length ?? 0
  lines.push(
    row(
      'Erstattungen ohne Zahlung',
      report.deferredRefunds.length === 0
        ? 'ok'
        : `${report.deferredRefunds.length} (über ${report.deferredDays ?? 3} Tagen: ${staleCount})`,
    ),
  )
  for (const entry of report.staleDeferredRefunds ?? []) {
    const amount = entry.refundTotalCents === null ? 'volle Gutschrift' : eur(entry.refundTotalCents)
    const payment = entry.providerPaymentId ? `, ${entry.providerPaymentId}` : ''
    lines.push(`    ${entry.provider} ${entry.eventType}: ${amount}, seit ${entry.ageHours} h offen${payment}`)
  }

  // Consumption without credit, as visible as open refunds: every open
  // account counts, only stale ones list in detail.
  const openUnbilled = report.unbilledUsage ?? []
  const staleUnbilled = report.staleUnbilledUsage ?? []
  const unbilledTotal = openUnbilled.reduce((sum, entry) => sum + entry.unbilledCents, 0)
  lines.push(
    row(
      'Unbilled-Verbrauch offen',
      openUnbilled.length === 0
        ? 'ok'
        : `${openUnbilled.length} ${openUnbilled.length === 1 ? 'Konto' : 'Konten'}, ${eur(unbilledTotal)} (über ${report.unbilledDays ?? 3} Tagen: ${staleUnbilled.length})`,
    ),
  )
  for (const entry of staleUnbilled) {
    lines.push(
      `    ${entry.email}: ${eur(entry.unbilledCents)} aus ${entry.events} Events, ältestes seit ${entry.oldestAgeHours} h offen`,
    )
  }

  // Booked consumption without proof, and proof without consumption.
  const bookingMismatch = report.usageBookingMismatch ?? []
  const ledgerOrphans = report.usageLedgerOrphans ?? []
  const bookingTotal = bookingMismatch.length + ledgerOrphans.length
  lines.push(row('Verbrauch ohne Buchung', bookingTotal === 0 ? 'ok' : `${bookingTotal} Befunde`))
  for (const entry of bookingMismatch) {
    const ledger =
      entry.ledgerId === null
        ? 'keine Ledger-Zeile'
        : `Ledger ${entry.ledgerId} (${entry.ledgerReason ?? '—'}, ${entry.ledgerDeltaCents === null ? '—' : eur(entry.ledgerDeltaCents)})`
    lines.push(
      `    ${entry.requestId} (${entry.email ?? 'gelöschtes Konto'}): verbucht ${eur(entry.billedCents)}, ${ledger}`,
    )
  }
  for (const entry of ledgerOrphans) {
    lines.push(
      `    Ledger ${entry.id} (${entry.email ?? 'gelöschtes Konto'}): ${eur(entry.bookedCents)} ohne Verbrauchs-Event`,
    )
  }
  lines.push('')
  return lines.join('\n')
}

function parseArgs(argv) {
  const options = {
    json: false,
    statePath: DEFAULT_STATE,
    failOnNegative: false,
    deferredDays: 3,
    unbilledDays: 3,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--no-state') options.statePath = null
    else if (arg === '--fail-on-negative') options.failOnNegative = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--deferred-days') {
      options.deferredDays = Number(argv[i + 1])
      if (!Number.isInteger(options.deferredDays) || options.deferredDays < 1) {
        throw new Error('--deferred-days needs a positive integer')
      }
      i += 1
    } else if (arg === '--unbilled-days') {
      options.unbilledDays = Number(argv[i + 1])
      if (!Number.isInteger(options.unbilledDays) || options.unbilledDays < 1) {
        throw new Error('--unbilled-days needs a positive integer')
      }
      i += 1
    } else if (arg === '--state') {
      options.statePath = argv[i + 1]
      if (!options.statePath) throw new Error('--state needs a path')
      i += 1
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return options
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
      'usage: node scripts/ledger-check.mjs [--json] [--state PATH] [--no-state] [--fail-on-negative] [--deferred-days N] [--unbilled-days N]',
    )
    return EXIT_OK
  }

  const connectionString = (process.env.DATABASE_URL || '').trim()
  if (!connectionString) {
    console.error('DATABASE_URL is not set')
    return EXIT_ERROR
  }

  const pool = new Pool({ connectionString, max: 1, application_name: 'ledger-check', statement_timeout: 30000 })
  try {
    const report = await checkLedger(pool, { deferredDays: options.deferredDays, unbilledDays: options.unbilledDays })
    const previousNegativeIds = options.statePath ? readState(options.statePath) : null
    const verdict = classifyFindings({
      report,
      previousNegativeIds: previousNegativeIds ?? new Set(),
      failOnNegative: options.failOnNegative,
    })
    if (options.statePath) writeState(options.statePath, report)

    if (options.json) {
      console.log(
        JSON.stringify(
          { ...report, newNegativeBalances: verdict.newNegatives, failed: verdict.failed, exitCode: verdict.exitCode },
          null,
          2,
        ),
      )
    } else {
      process.stdout.write(formatReport(report, { newNegatives: verdict.newNegatives }))
      console.log(verdict.failed ? `Ergebnis: Befunde -> Exit ${verdict.exitCode}` : 'Ergebnis: konsistent -> Exit 0')
    }
    return verdict.exitCode
  } catch (error) {
    console.error(`ledger check failed: ${error.message}`)
    return EXIT_ERROR
  } finally {
    await pool.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
