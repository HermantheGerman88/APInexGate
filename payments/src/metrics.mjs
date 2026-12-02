// Prometheus metrics for the payments service (OpenMetrics text format).
//
// Counters are process-local, like the rate limiters: a restart resets them,
// which is fine for rates and alerts but means totals are "since last start".
// Gauges are read live from the database on every scrape, so they survive
// restarts. Only aggregates leave the service — no emails, no per-order data.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MIGRATIONS_DIR, listMigrationFiles, migrationVersion, sha256Hex } from './migrations.mjs'
import { OPS_ALERT_FAILURE_REASONS } from './opsAlerts.mjs'

const PREFIX = 'apinex_payments_'

// Versions with content hashes, same convention migrate applies. The
// comparison mirrors planMigrations file by file; the gauges only count,
// migrate decides (drift aborts the run, pending is applied).
function migrationChecksums(dir) {
  const checksums = new Map()
  for (const name of listMigrationFiles(dir)) {
    checksums.set(migrationVersion(name), sha256Hex(readFileSync(join(dir, name), 'utf8')))
  }
  return checksums
}

function escapeLabel(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}

function counterLine(name, labels, value) {
  const rendered = Object.entries(labels)
    .map(([key, labelValue]) => `${key}="${escapeLabel(labelValue)}"`)
    .join(',')
  return `${PREFIX}${name}{${rendered}} ${value}`
}

export function createMetrics({ migrationDir = MIGRATIONS_DIR } = {}) {
  const checkout = new Map()
  const webhooks = new Map()
  const usageClamped = new Map()
  // Pre-seeded with zero: a scrape must show that the ops-alert path is
  // instrumented, and an alert on increase() needs a series to exist at all.
  const opsAlertFailures = new Map(OPS_ALERT_FAILURE_REASONS.map((reason) => [reason, 0]))

  function bump(map, provider, outcome) {
    const key = `${provider}\0${outcome}`
    map.set(key, (map.get(key) ?? 0) + 1)
  }

  return {
    countCheckout(provider, outcome) {
      bump(checkout, provider || 'unknown', outcome)
    },

    countWebhook(provider, result) {
      bump(webhooks, provider, result)
    },

    countUsageClamped(gateway) {
      const key = gateway || 'unknown'
      usageClamped.set(key, (usageClamped.get(key) ?? 0) + 1)
    },

    countOpsAlertFailure(reason) {
      const key = reason || 'unknown'
      opsAlertFailures.set(key, (opsAlertFailures.get(key) ?? 0) + 1)
    },

    async render(db) {
      // The money gauges come from one query, one round trip, one snapshot:
      // they always agree with each other, even while a checkout lands
      // mid-scrape. A missing app table fails the scrape loudly instead of
      // guessing. The schema gauges mirror the migrate tracker: files on
      // disk minus recorded versions (pending), recorded versions whose
      // checksum differs (drifted). A missing tracker table (pre-011
      // database) means nothing is recorded, so every file counts as
      // pending and none as drifted — exactly like `migrate` sees it.
      // Any other error fails loudly, as before.
      const gauges = (
        await db.query(
          `select
             (select count(*)::int from orders
               where status = 'pending' and created_at < now() - interval '10 minutes') as pending_old,
             (select coalesce(sum(unbilled_cents), 0)::bigint from usage_events) as unbilled_total,
             (select count(*)::int from deferred_refunds where applied_at is null) as deferred_open`,
        )
      ).rows[0]

      let recorded
      try {
        const result = await db.query('select version, checksum from schema_migrations')
        recorded = new Map(result.rows.map((row) => [row.version, row.checksum]))
      } catch (error) {
        if (error?.code !== '42P01') throw error
        recorded = new Map()
      }
      // One pass in planMigrations order: unrecorded counts as pending,
      // recorded-with-other-checksum as drifted.
      const disk = migrationChecksums(migrationDir)
      let schemaPending = 0
      let schemaDrifted = 0
      for (const [version, checksum] of disk) {
        if (!recorded.has(version)) {
          schemaPending += 1
          continue
        }
        if (recorded.get(version) !== checksum) schemaDrifted += 1
      }

      const lines = [
        '# HELP apinex_payments_checkout_total Checkout attempts by provider and outcome (created, reused, failed).',
        '# TYPE apinex_payments_checkout_total counter',
        ...[...checkout.entries()]
          .sort()
          .map(([key, value]) => {
            const [provider, outcome] = key.split('\0')
            return counterLine('checkout_total', { provider, outcome }, value)
          }),
        '# HELP apinex_payments_webhook_total Received webhooks by provider and handling result.',
        '# TYPE apinex_payments_webhook_total counter',
        ...[...webhooks.entries()]
          .sort()
          .map(([key, value]) => {
            const [provider, result] = key.split('\0')
            return counterLine('webhook_total', { provider, result }, value)
          }),
        '# HELP apinex_payments_usage_clamped_total Usage batches where the balance could not cover the amount (clamping engaged), by gateway.',
        '# TYPE apinex_payments_usage_clamped_total counter',
        ...[...usageClamped.entries()]
          .sort()
          .map(([gateway, value]) => counterLine('usage_clamped_total', { gateway }, value)),
        '# HELP apinex_payments_ops_alert_failed_total Internal ops alerts (Discord) that could not be delivered, by reason.',
        '# TYPE apinex_payments_ops_alert_failed_total counter',
        ...[...opsAlertFailures.entries()]
          .sort()
          .map(([reason, value]) => counterLine('ops_alert_failed_total', { reason }, value)),
        '# HELP apinex_payments_pending_orders_old Pending orders older than 10 minutes (webhook may be missing).',
        '# TYPE apinex_payments_pending_orders_old gauge',
        `${PREFIX}pending_orders_old ${Number(gauges.pending_old)}`,
        '# HELP apinex_payments_unbilled_cents Usage consumed but not covered by credit, in cents.',
        '# TYPE apinex_payments_unbilled_cents gauge',
        `${PREFIX}unbilled_cents ${Number(gauges.unbilled_total)}`,
        '# HELP apinex_payments_deferred_refunds_open Refund webhooks waiting for a payment that may never arrive.',
        '# TYPE apinex_payments_deferred_refunds_open gauge',
        `${PREFIX}deferred_refunds_open ${Number(gauges.deferred_open)}`,
        '# HELP apinex_payments_schema_pending_migrations Migration files on disk not yet recorded in schema_migrations (code expects them applied).',
        '# TYPE apinex_payments_schema_pending_migrations gauge',
        `${PREFIX}schema_pending_migrations ${schemaPending}`,
        '# HELP apinex_payments_schema_drifted_migrations Recorded migrations whose file changed afterwards (checksum differs — inspect before migrate applies anything).',
        '# TYPE apinex_payments_schema_drifted_migrations gauge',
        `${PREFIX}schema_drifted_migrations ${schemaDrifted}`,
      ]
      return `${lines.join('\n')}\n`
    },
  }
}
