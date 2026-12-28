// Dead-man switch for the cron jobs: alerts when a job stops succeeding.
//
// Silent outages (dead cron daemon, removed crontab, hanging job) send no mail
// by themselves — this check is the only thing that notices absence. Ordinary
// failures are already loud because every job's stderr goes to cron mail, so
// this script watches the last_success timestamps only, never log content.
// A job that keeps failing also turns stale here (escalation if the first
// mail was missed); a missing timestamp counts as stopped, because a job
// that never ran is exactly the outage this guards against.
//
// Each cron line writes `date +%s` to its heartbeat file on exit 0 only,
// so the timestamp means success, not just output. The file content is for
// humans; this script compares mtimes.
//
// Quiet on success (no cron mail every 30 minutes); prints the stale jobs and
// exits 1 when something stopped.
//
// Second duty: disk guard. A full disk stops Postgres (and everything else)
// without a sound — the first symptom is silence, so the watchdog checks
// fill levels too. On a standard single-disk VPS the state dir, /var/log and
// the docker volumes share one filesystem, so these checks cover all three;
// the cron line additionally mounts /var/log read-only for split setups.
// Warn at 85%: logrotate, old images and retention still fit, panic doesn't
// yet. A path that cannot be checked is an alarm, not a skip: a forgotten
// mount must never pass silently, so 'uncovered' fails the run exactly like
// a full disk. Coverage comes from the mounts in the cron line.
//
//   node scripts/cron-watchdog.mjs [--json]

import { statfsSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

// Ledger runs every 15 minutes (3 missed runs tolerate one hang); the daily
// jobs get a full day plus slack for DST and slow runs. The watchdog's own
// heartbeat is for humans and external readers — nothing can alert on it.
export const DEFAULT_CHECKS = [
  { name: 'ledger', path: '/host-state/heartbeat/ledger', maxAgeMs: 45 * MINUTE },
  { name: 'disputes', path: '/host-state/heartbeat/disputes', maxAgeMs: 45 * MINUTE },
  { name: 'deferred', path: '/host-state/heartbeat/deferred', maxAgeMs: 26 * HOUR },
  { name: 'reconcile', path: '/host-state/heartbeat/reconcile', maxAgeMs: 26 * HOUR },
  { name: 'watchdog', path: '/host-state/heartbeat/watchdog', maxAgeMs: 90 * MINUTE },
  { name: 'backup', path: '/host-state/heartbeat/backup', maxAgeMs: 26 * HOUR },
  { name: 'offsite', path: '/host-state/heartbeat/offsite', maxAgeMs: 26 * HOUR },
  { name: 'migrate', path: '/host-state/heartbeat/migrate', maxAgeMs: 26 * HOUR },
]

export const DEFAULT_DISKS = [
  { name: 'state', path: '/host-state', maxUsePercent: 85 },
  { name: 'logs', path: '/var/log', maxUsePercent: 85 },
]

export function checkDiskUsage(disks = DEFAULT_DISKS, statfsFn = statfsSync) {
  const results = []
  for (const { name, path, maxUsePercent } of disks) {
    // Not mounted here (e.g. /var/log without the ro-mount), or a blocks: 0
    // pseudo-fs: no coverage, and that itself is the alarm — silence would
    // hide the forgotten mount.
    let st = null
    try {
      st = statfsFn(path)
    } catch {
      // fall through to uncovered below
    }
    if (!st?.blocks) {
      results.push({ name, path, ok: false, reason: 'uncovered' })
      continue
    }
    const usePercent = (100 * (st.blocks - st.bavail)) / st.blocks
    results.push(
      usePercent <= maxUsePercent
        ? { name, path, ok: true, usePercent, maxUsePercent }
        : { name, path, ok: false, reason: 'full', usePercent, maxUsePercent },
    )
  }
  return results
}

export function checkFreshness(checks = DEFAULT_CHECKS, now = Date.now()) {
  return checks.map(({ name, path, maxAgeMs }) => {
    let mtimeMs
    try {
      mtimeMs = statSync(path).mtimeMs
    } catch {
      return { name, path, ok: false, reason: 'missing' }
    }
    // mtimeMs is a float in Node (sub-millisecond precision); round so ages are
    // whole milliseconds and comparisons/assertions are deterministic.
    const ageMs = Math.round(now - mtimeMs)
    return ageMs <= maxAgeMs
      ? { name, path, ok: true, ageMs }
      : { name, path, ok: false, reason: 'stale', ageMs }
  })
}

function formatAge(ageMs) {
  const minutes = Math.round(ageMs / MINUTE)
  if (minutes < 90) return `${minutes} min`
  return `${(ageMs / HOUR).toFixed(1)} h`
}

export function formatWatchdogReport(results) {
  const bad = results.filter((result) => !result.ok)
  if (bad.length === 0) return 'watchdog: all jobs fresh, disks ok'
  return bad
    .map((result) => {
      if (result.reason === 'full') {
        return `watchdog: disk ${result.name} ${result.usePercent.toFixed(1)}% full (warn at ${result.maxUsePercent}%) — ${result.path}`
      }
      if (result.reason === 'uncovered') {
        return `watchdog: disk ${result.name} not covered (not mounted?) — ${result.path}`
      }
      return result.reason === 'missing'
        ? `watchdog: ${result.name} never ran (no timestamp) — ${result.path}`
        : `watchdog: ${result.name} stale (last output ${formatAge(result.ageMs)} ago) — ${result.path}`
    })
    .join('\n')
}

export async function main(argv = process.argv.slice(2)) {
  const json = argv.includes('--json')
  if (argv.includes('--help')) {
    console.log('usage: node scripts/cron-watchdog.mjs [--json]')
    return 0
  }
  let results
  try {
    results = [...checkFreshness(), ...checkDiskUsage()]
  } catch (error) {
    console.error(`watchdog failed: ${error.message}`)
    return 2
  }
  const failed = results.some((result) => !result.ok)
  if (json || failed) {
    console.log(json ? JSON.stringify({ failed, results }, null, 2) : formatWatchdogReport(results))
  }
  return failed ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
