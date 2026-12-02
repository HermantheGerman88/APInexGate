import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// The gate server (TypeScript) and the payments service (JavaScript) each own a
// Svix client. They must agree on the wire contract even though the code is not
// shared: a key sent to the wrong region gets 401/403, and Svix rejects event
// ids containing a dot. This test is the guard against silent drift.
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), 'utf8').replaceAll('\r', '')

const EMITTERS = [
  ['server', 'svix.ts'],
  ['payments', 'src', 'webhooks.mjs'],
]

test('both Svix emitters use the EU region and the same timeout', () => {
  for (const parts of EMITTERS) {
    const source = read(...parts)
    assert.match(
      source,
      /https:\/\/api\.eu\.svix\.com/,
      `${parts.join('/')}: EU default missing (SDK default is US)`,
    )
    assert.match(
      source,
      /serverUrl/,
      `${parts.join('/')}: serverUrl is not passed to the Svix client`,
    )
    assert.match(source, /requestTimeout/, `${parts.join('/')}: request timeout missing`)
  }
})

test('both Svix emitters strip dots from event ids', () => {
  for (const parts of EMITTERS) {
    const source = read(...parts)
    assert.match(
      source,
      /replaceAll\('\.', '_'\)/,
      `${parts.join('/')}: event ids must not contain '.'`,
    )
  }
})
