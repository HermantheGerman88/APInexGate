// Tests for deploy/hosting/health-check.sh. It lives here for the same reason
// as set-env.test.mjs: payments/ is the directory `node --test` runs from,
// while the script under test sits outside it.
//
// The script's job is not "did curl return 0" but the verdict a human reads:
// a JSON body of the service beats a status code, so 503/degraded must be
// reported as "service reachable, DB is the problem" and not as "proxy cannot
// reach the service". Each case therefore runs against a local stub that
// replies with exactly one shape, and asserts the exit code plus the sentence.

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SCRIPT = resolve(ROOT, 'deploy', 'hosting', 'health-check.sh')

const has = (bin) => spawnSync(bin, ['--version'], { encoding: 'utf8' }).status === 0
const SKIP = has('bash') && has('curl') ? false : 'bash/curl nicht verfügbar'

const GREEN = { status: 'ok', database: 'up', providers: ['stripe', 'nowpayments'] }
const HTML_404 = '<!doctype html>\n<html><head><title>404 Not Found</title></head><body>fremder Dienst</body></html>\n'

// Starts one stub on loopback: /local and /public answer with the given
// [status, body, contentType] and nothing else. The child runs asynchronously,
// otherwise it would block the event loop the stub needs to answer.
async function runCheck({ local, public: pub }) {
  const routes = { local, public: pub }
  const server = createServer((req, res) => {
    const route = req.url === '/public' ? 'public' : 'local'
    const [status, body, type = 'application/json'] = routes[route]
    res.writeHead(status, { 'content-type': type })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  const env = {
    ...process.env,
    LOCAL_URL: `${base}/local`,
    PUBLIC_URL: `${base}/public`,
    TIMEOUT: '5',
  }

  try {
    const { stdout, stderr } = await exec('bash', [SCRIPT], { env, encoding: 'utf8' })
    return { status: 0, stdout, stderr }
  } catch (error) {
    // Non-zero exits are the normal case here, not a test failure.
    return { status: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  } finally {
    await new Promise((done) => server.close(done))
  }
}

test('grün: 200, status=ok, database=up, alle Provider → Exit 0', { skip: SKIP }, async () => {
  const result = await runCheck({ local: [200, GREEN], public: [200, GREEN] })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /OK: beide Aufrufe grün/)
  assert.doesNotMatch(result.stdout, /FAIL/)
})

test('HTML-404 lokal: als fehlende Route gemeldet, nicht als fremde App → Exit 1', { skip: SKIP }, async () => {
  const result = await runCheck({ local: [404, HTML_404, 'text/html'], public: [200, GREEN] })
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout, /FAIL: local .*404 — Pfad nicht geroutet/)
  // Der Unterschied, der die Diagnose ausmacht: HTML ist keine fremde API.
  assert.doesNotMatch(result.stdout, /andere App/)
  assert.match(result.stdout, /lauscht auf 8090 etwas anderes/)
  assert.doesNotMatch(result.stdout, /FAIL: public/, 'public war grün')
})

test('503/degraded lokal: Service erreichbar, DB schuld (nicht der Proxy) → Exit 1', { skip: SKIP }, async () => {
  const degraded = { status: 'degraded', database: 'down', providers: ['stripe', 'nowpayments'] }
  const result = await runCheck({ local: [503, degraded], public: [200, GREEN] })
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout, /503, status=degraded, database=down — Service erreichbar/)
  // Genau die Verwechslung, die das Skript verhindern soll.
  assert.doesNotMatch(result.stdout, /Proxy erreicht den Service nicht/)
  assert.match(result.stdout, /Service\/DB: Container läuft\?/)
})

test('fehlender Provider lokal: 200 mit unvollständiger Liste → Exit 1', { skip: SKIP }, async () => {
  const partial = { status: 'ok', database: 'up', providers: ['stripe'] }
  const result = await runCheck({ local: [200, partial], public: [200, GREEN] })
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout, /Provider fehlt: nowpayments/)
  assert.match(result.stdout, /deploy\/\.env\.payments prüfen/)
})
