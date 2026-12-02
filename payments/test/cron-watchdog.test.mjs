// Dead-man switch: freshness only, never content. Real files with backdated
// mtimes, fixed "now" for determinism.

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_CHECKS,
  DEFAULT_DISKS,
  checkDiskUsage,
  checkFreshness,
  formatWatchdogReport,
} from '../scripts/cron-watchdog.mjs'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

function makeLog(dir, name, ageMs, now) {
  const path = join(dir, name)
  writeFileSync(path, 'job output\n')
  const mtime = new Date(now - ageMs)
  utimesSync(path, mtime, mtime)
  return path
}

test('fresh logs pass regardless of content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
  const now = Date.now()
  const results = checkFreshness(
    [{ name: 'ledger', path: makeLog(dir, 'ledger.log', 10 * MINUTE, now), maxAgeMs: 45 * MINUTE }],
    now,
  )
  assert.deepEqual(results, [{ name: 'ledger', path: results[0].path, ok: true, ageMs: 10 * MINUTE }])
})

test('stale log fails with its age', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
  const now = Date.now()
  const [result] = checkFreshness(
    [{ name: 'deferred', path: makeLog(dir, 'deferred.log', 30 * HOUR, now), maxAgeMs: 26 * HOUR }],
    now,
  )
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'stale')
  assert.equal(result.ageMs, 30 * HOUR)
})

test('missing log fails as never-ran, not as stale', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
  const [result] = checkFreshness([{ name: 'reconcile', path: join(dir, 'nope.log'), maxAgeMs: 26 * HOUR }])
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'missing')
})

test('defaults watch one success timestamp per job', () => {
  assert.deepEqual(
    DEFAULT_CHECKS.map((check) => check.name),
    ['ledger', 'disputes', 'deferred', 'reconcile', 'watchdog', 'backup', 'offsite', 'migrate'],
  )
  for (const check of DEFAULT_CHECKS) assert.match(check.path, /\/heartbeat\//)
})

test('disk below threshold passes with its fill level', () => {
  const [result] = checkDiskUsage(
    [{ name: 'state', path: '/host-state', maxUsePercent: 85 }],
    () => ({ blocks: 1000, bavail: 300 }),
  )
  assert.equal(result.ok, true)
  assert.equal(result.usePercent, 70)
})

test('disk above threshold fails as full, not as stale', () => {
  const [result] = checkDiskUsage(
    [{ name: 'logs', path: '/var/log', maxUsePercent: 85 }],
    () => ({ blocks: 1000, bavail: 50 }),
  )
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'full')
  assert.equal(result.usePercent, 95)
})

test('unmounted disk path alarms as uncovered, never passes silently', () => {
  const throwing = () => {
    throw new Error('ENOENT')
  }
  assert.deepEqual(checkDiskUsage([{ name: 'logs', path: '/var/log', maxUsePercent: 85 }], throwing), [
    { name: 'logs', path: '/var/log', ok: false, reason: 'uncovered' },
  ])
  assert.deepEqual(checkDiskUsage([], throwing), [])
})

test('unreadable filesystem (zero blocks) counts as uncovered', () => {
  const [result] = checkDiskUsage(
    [{ name: 'state', path: '/host-state', maxUsePercent: 85 }],
    () => ({ blocks: 0, bavail: 0 }),
  )
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'uncovered')
})

test('real filesystem returns a fill level between 0 and 100', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
  const [result] = checkDiskUsage([{ name: 'tmp', path: dir, maxUsePercent: 100 }])
  assert.equal(result.ok, true)
  assert.ok(result.usePercent >= 0 && result.usePercent <= 100)
})

test('defaults watch state and logs at 85 percent', () => {
  assert.deepEqual(
    DEFAULT_DISKS.map((disk) => disk.name),
    ['state', 'logs'],
  )
  for (const disk of DEFAULT_DISKS) assert.equal(disk.maxUsePercent, 85)
})

test('report names stale and missing jobs', () => {
  const report = formatWatchdogReport([
    { name: 'ledger', path: '/host-logs/apinex-ledger.log', ok: true, ageMs: MINUTE },
    { name: 'deferred', path: '/host-logs/apinex-deferred.log', ok: false, reason: 'stale', ageMs: 30 * HOUR },
    { name: 'reconcile', path: '/host-logs/apinex-reconcile.log', ok: false, reason: 'missing' },
  ])
  assert.match(report, /deferred stale \(last output 30\.0 h ago\)/)
  assert.match(report, /reconcile never ran \(no timestamp\)/)
  assert.doesNotMatch(report, /ledger/)
})

test('report names an uncovered disk as a mount problem', () => {
  const report = formatWatchdogReport([
    { name: 'state', path: '/host-state', ok: true, usePercent: 12.5, maxUsePercent: 85 },
    { name: 'logs', path: '/var/log', ok: false, reason: 'uncovered' },
  ])
  assert.match(report, /disk logs not covered \(not mounted\?\) — \/var\/log/)
  assert.doesNotMatch(report, /state.*covered|all jobs fresh/)
})

test('report names a full disk with fill level and threshold', () => {
  const report = formatWatchdogReport([
    { name: 'ledger', path: '/host-state/heartbeat/ledger', ok: true, ageMs: MINUTE },
    { name: 'logs', path: '/var/log', ok: false, reason: 'full', usePercent: 91.25, maxUsePercent: 85 },
  ])
  assert.match(report, /disk logs 91\.3% full \(warn at 85%\)/)
  assert.doesNotMatch(report, /ledger/)
})
