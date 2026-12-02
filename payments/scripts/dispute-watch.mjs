#!/usr/bin/env node
// Dispute-Wächter für Cron und Mail: ein Stripe-Chargeback hat eine
// Antwortfrist — wer sie verpasst, verliert automatisch. Zwei Modi für
// zwei Cron-Zeilen (kein eigener Heartbeat, die Zeilen melden sich selbst
// per Mail wie die anderen Jobs in deploy/cron/apinex-payments):
//
//   node scripts/dispute-watch.mjs --new-only [--since-minutes N]
//     nur frische Abbuchungen (alle 15 Minuten, sofort-Mail bei neuem Dispute)
//   node scripts/dispute-watch.mjs [--urgent-days N]
//     zusätzlich Tagesblick auf offene Disputes mit Frist (einmal täglich)
//
// Exit codes: 0 = sauber, 1 = Befunde (neue oder offene Disputes),
// 2 = nicht ausführbar (Env/DB). Nur lesend in der DB; schreibt nichts.
//
// „Offen" heißt lokal: Abbuchung ohne Gegenbuchung (funds_reinstated) und
// ohne Abschluss (dispute.closed). Verlorene Disputes stehen nur zur Info
// drin und lösen keinen Alarm aus. NOWPayments kennt keine Chargebacks —
// die Abfragen treffen nur Stripe-Zeilen, weil nur dort welche entstehen.
//
//   node scripts/dispute-watch.mjs [--json] [--new-only] [--since-minutes N]
//                                  [--urgent-days N]

import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

import { loadConfig } from '../src/config.mjs'
import { createOpsAlerter } from '../src/opsAlerts.mjs'

const EXIT_OK = 0
const EXIT_FINDINGS = 1
const EXIT_ERROR = 2

const QUERIES = {
  // Frische Abbuchungen: reason 'chargeback' mit negativem Delta sind die
  // Abzüge (created + withdrawn buchen nur einmal, reinstated bucht positiv
  // und fällt hier raus). Fenster etwas weiter als die 15-Minuten-Cadence,
  // damit ein verspäteter Lauf nichts verpasst und nichts doppelt meldet —
  // doppelt mailen ist besser als still verlieren.
  newChargebacks: `
    select l.id,
           l.created_at,
           o.id                                                        as order_id,
           o.provider,
           u.email,
           (-l.delta_cents)::bigint                                    as amount_cents
      from credit_ledger l
      join orders o on o.id = l.order_id
      join users u on u.id = l.user_id
     where l.reason = 'chargeback'
       and l.delta_cents < 0
       and l.created_at > now() - ($1 * interval '1 minute')
     order by l.created_at`,
  // Offene Disputes je Order: abgebucht, aber weder zurückgebucht noch vom
  // Provider geschlossen. Der Abschluss (dispute.closed) trägt kein Geld und
  // landet nur als Event — ohne ihn stünde ein verlorener Dispute ewig offen.
  // Gematcht wird über die Payment-Intent-ID im Payload, nicht über
  // payment_events.order_id: Events ohne Order-Bezug (order_id null) dürfen
  // einen offenen Dispute nie unsichtbar machen.
  openDisputes: `
    select o.id                                                        as order_id,
           o.provider,
           u.email,
           o.amount_cents::bigint                                       as amount_cents,
           (-sum(case when l.delta_cents < 0 then l.delta_cents else 0 end))::bigint as withdrawn_cents,
           (coalesce(sum(case when l.delta_cents > 0 then l.delta_cents else 0 end), 0))::bigint as reinstated_cents,
           max(opening.received_at)                                     as opened_at,
           max(opening.due_by)                                          as due_by_epoch
      from orders o
      join users u on u.id = o.user_id
      join credit_ledger l on l.order_id = o.id and l.reason = 'chargeback'
      left join lateral (
        select pe.received_at,
               (pe.payload -> 'data' -> 'object' -> 'evidence_details' ->> 'due_by')::bigint as due_by
          from payment_events pe
         where pe.event_type in ('charge.dispute.created', 'charge.dispute.funds_withdrawn')
           and pe.payload -> 'data' -> 'object' ->> 'payment_intent' = o.provider_payment_id
      ) opening on true
     where o.provider = 'stripe'
       and o.provider_payment_id is not null
       and not exists (
         select 1 from payment_events pe2
          where pe2.event_type = 'charge.dispute.funds_reinstated'
            and (pe2.order_id = o.id
              or pe2.payload -> 'data' -> 'object' ->> 'payment_intent' = o.provider_payment_id)
       )
       and not exists (
         select 1 from payment_events pe3
          where pe3.event_type = 'charge.dispute.closed'
            and pe3.payload -> 'data' -> 'object' ->> 'payment_intent' = o.provider_payment_id
       )
     group by o.id, o.provider, u.email, o.amount_cents
    having (-sum(case when l.delta_cents < 0 then l.delta_cents else 0 end))
         > coalesce(sum(case when l.delta_cents > 0 then l.delta_cents else 0 end), 0)
     order by max(opening.received_at)`,
  // Verloren, aber abgeschlossen: Abbuchung steht, Gegenbuchung fehlt, der
  // Provider hat geschlossen. Nur zur Info — kein Alarm, keine Frist mehr.
  lostDisputes: `
    select o.id                                                        as order_id,
           u.email,
           (-sum(case when l.delta_cents < 0 then l.delta_cents else 0 end)
            - coalesce(sum(case when l.delta_cents > 0 then l.delta_cents else 0 end), 0))::bigint as lost_cents
      from orders o
      join users u on u.id = o.user_id
      join credit_ledger l on l.order_id = o.id and l.reason = 'chargeback'
     where o.provider = 'stripe'
       and o.provider_payment_id is not null
       and exists (
         select 1 from payment_events pe
          where pe.event_type = 'charge.dispute.closed'
            and pe.payload -> 'data' -> 'object' ->> 'payment_intent' = o.provider_payment_id
       )
     group by o.id, u.email
    having (-sum(case when l.delta_cents < 0 then l.delta_cents else 0 end))
         > coalesce(sum(case when l.delta_cents > 0 then l.delta_cents else 0 end), 0)`,
}

function parseArgs(argv) {
  const options = { json: false, newOnly: false, sinceMinutes: 20, urgentDays: 3, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--new-only') options.newOnly = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--since-minutes') {
      options.sinceMinutes = Number(argv[i + 1])
      if (!Number.isInteger(options.sinceMinutes) || options.sinceMinutes < 1) {
        throw new Error('--since-minutes needs a positive integer')
      }
      i += 1
    } else if (arg === '--urgent-days') {
      options.urgentDays = Number(argv[i + 1])
      if (!Number.isInteger(options.urgentDays) || options.urgentDays < 0) {
        throw new Error('--urgent-days needs an integer >= 0')
      }
      i += 1
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function eur(cents) {
  return `${(Number(cents) / 100).toFixed(2)} €`
}

function daysLeft(dueByEpoch, now = Date.now()) {
  if (dueByEpoch === null || dueByEpoch === undefined) return null
  return Math.ceil((Number(dueByEpoch) * 1000 - now) / (24 * 60 * 60 * 1000))
}

export async function checkDisputes(pool, { sinceMinutes = 20, newOnly = false } = {}) {
  const client = await pool.connect()
  try {
    await client.query('begin transaction isolation level repeatable read read only')
    const fresh = (await client.query(QUERIES.newChargebacks, [sinceMinutes])).rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      orderId: row.order_id,
      provider: row.provider,
      email: row.email,
      amountCents: Number(row.amount_cents),
    }))
    let open = []
    let lost = []
    if (!newOnly) {
      open = (await client.query(QUERIES.openDisputes)).rows.map((row) => ({
      orderId: row.order_id,
      provider: row.provider,
      email: row.email,
      amountCents: Number(row.amount_cents),
      withdrawnCents: Number(row.withdrawn_cents),
      reinstatedCents: Number(row.reinstated_cents),
      openedAt: row.opened_at,
      dueByEpoch: row.due_by_epoch === null ? null : Number(row.due_by_epoch),
    }))
      lost = (await client.query(QUERIES.lostDisputes)).rows.map((row) => ({
        orderId: row.order_id,
        email: row.email,
        lostCents: Number(row.lost_cents),
      }))
    }
    await client.query('commit')
    return { fresh, open, lost, newOnly }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    if (client.release) client.release()
  }
}

export function formatDisputeReport({ checkedAt, sinceMinutes, urgentDays, fresh, open, lost, newOnly }) {
  const lines = []
  lines.push(`Dispute-Wächter ${checkedAt} (Frist läuft ab Buchung — verpasst heißt verloren)`)
  lines.push('')
  lines.push(`Neue Chargebacks (letzte ${sinceMinutes} Minuten, ${fresh.length}):`)
  for (const row of fresh) {
    lines.push(`  [NEU] ${row.provider} Order ${row.orderId} — ${row.email} — ${eur(row.amountCents)} — ${row.createdAt}`)
  }
  if (!fresh.length) lines.push('  keine.')
  if (!newOnly) {
    lines.push('')
    lines.push(`Offene Disputes (${open.length}, Antwort einreichen, Frist beachten):`)
    for (const row of open) {
      const left = daysLeft(row.dueByEpoch)
      const due = row.dueByEpoch === null ? 'Frist unbekannt' : `Frist ${new Date(row.dueByEpoch * 1000).toISOString().slice(0, 10)} (noch ${left} Tag${left === 1 ? '' : 'e'})`
      const urgent = left !== null && left <= urgentDays ? ' — DRINGEND' : ''
      lines.push(`  [OFFEN${urgent}] ${row.provider} Order ${row.orderId} — ${row.email} — ${eur(row.withdrawnCents)}${due ? ` — ${due}` : ''}`)
    }
    if (!open.length) lines.push('  keine.')
    if (lost.length) {
      lines.push('')
      lines.push(`Verloren/abgeschlossen (${lost.length}, kein Alarm):`)
      for (const row of lost) {
        lines.push(`  Order ${row.orderId} — ${row.email} — ${eur(row.lostCents)}`)
      }
    }
  }
  const failed = fresh.length > 0 || open.length > 0
  lines.push('')
  lines.push(
    failed
      ? `Ergebnis: ${fresh.length} neu, ${open.length} offen -> Exit ${EXIT_FINDINGS} (sofort ins Dashboard: Beweise einreichen, siehe PAYMENTS.md Fall 5)`
      : 'Ergebnis: sauber -> Exit 0',
  )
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
      'usage: node scripts/dispute-watch.mjs [--json] [--new-only] [--since-minutes N] [--urgent-days N]',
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

  const pool = new Pool({ connectionString: config.databaseUrl, max: 1, application_name: 'dispute-watch' })
  try {
    const result = await checkDisputes(pool, { sinceMinutes: options.sinceMinutes, newOnly: options.newOnly })
    const report = {
      checkedAt: new Date().toISOString(),
      sinceMinutes: options.sinceMinutes,
      urgentDays: options.urgentDays,
      ...result,
    }
    const failed = result.fresh.length > 0 || result.open.length > 0
    if (failed) {
      // Internal ops ping only: never changes the exit code.
      const opsAlerts = createOpsAlerter({ config })
      const urgent = result.open.filter((r) => {
        const left = r.dueByEpoch === null ? null : Math.ceil((Number(r.dueByEpoch) * 1000 - Date.now()) / 86400000)
        return left !== null && left <= options.urgentDays
      }).length
      await opsAlerts.notify(`Dispute-Wächter: ${result.fresh.length} neu, ${result.open.length} offen (${urgent} dringend) — Details in Cron-Mail / PAYMENTS.md Fall 5`, { event: 'dispute_watch_findings' }).catch(() => {})
    }
    if (options.json) {
      console.log(JSON.stringify({ ...report, failed, exitCode: failed ? EXIT_FINDINGS : EXIT_OK }, null, 2))
    } else {
      process.stdout.write(`${formatDisputeReport(report)}\n`)
    }
    return failed ? EXIT_FINDINGS : EXIT_OK
  } catch (error) {
    console.error(`dispute watch failed: ${error.message}`)
    return EXIT_ERROR
  } finally {
    await pool.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
