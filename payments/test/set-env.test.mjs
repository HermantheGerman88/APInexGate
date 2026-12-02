// Tests for deploy/hosting/set-env.sh. It lives here because payments/ is the
// only directory `node --test` runs from; the script under test is outside it.
//
// The whole point of the script is that the value reaches exactly one file —
// deploy/.env.payments, never the template — so every case runs in a throwaway
// copy of that layout and checks the template byte for byte.

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SCRIPT = join(ROOT, 'deploy', 'hosting', 'set-env.sh')
const HAS_BASH = spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0
const SKIP = HAS_BASH ? false : 'bash nicht verfügbar'

const KEY = 'DISCORD_OPS_WEBHOOK_URL'
const SECRET = 'https://discord.com/api/webhooks/123456789012345678/sEcReTtOkEn'
const ENV_BODY = 'NOWPAYMENTS_PAY_CURRENCY=usdttrc20\nMIN_AMOUNT_CENTS=1000\n'
const TEMPLATE_BODY = `# Vorlage, nicht die Laufzeitdatei\n${KEY}=\nPORT=8090\n`

// A copy of deploy/ with the script in place, so the script resolves its own
// target inside the sandbox instead of the real deploy/ directory.
function sandbox({ withEnv = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'set-env-'))
  mkdirSync(join(root, 'deploy', 'hosting'), { recursive: true })
  copyFileSync(SCRIPT, join(root, 'deploy', 'hosting', 'set-env.sh'))
  writeFileSync(join(root, 'deploy', '.env.payments.example'), TEMPLATE_BODY)
  if (withEnv) writeFileSync(join(root, 'deploy', '.env.payments'), ENV_BODY)
  return root
}

function run(root, args = [KEY], input = `${SECRET}\n`) {
  return spawnSync('bash', [join(root, 'deploy', 'hosting', 'set-env.sh'), ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
  })
}

function envPath(root) {
  return join(root, 'deploy', '.env.payments')
}

test('schreibt den Wert in .env.payments und lässt die Vorlage unberührt', { skip: SKIP }, () => {
  const root = sandbox()
  const result = run(root)
  assert.equal(result.status, 0, result.stderr)

  const env = readFileSync(envPath(root), 'utf8')
  assert.equal(env.split('\n').filter((line) => line.startsWith(`${KEY}=`)).length, 1)
  assert.ok(env.includes(`${KEY}=${SECRET}`))
  assert.equal(readFileSync(join(root, 'deploy', '.env.payments.example'), 'utf8'), TEMPLATE_BODY)
})

test('schreibt auch aus einem fremden Arbeitsverzeichnis nur in deploy/.env.payments', { skip: SKIP }, () => {
  const root = sandbox()
  const result = spawnSync('bash', [join(root, 'deploy', 'hosting', 'set-env.sh'), KEY], {
    cwd: tmpdir(),
    input: `${SECRET}\n`,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(readFileSync(envPath(root), 'utf8').includes(`${KEY}=${SECRET}`))
  assert.equal(readFileSync(join(root, 'deploy', '.env.payments.example'), 'utf8'), TEMPLATE_BODY)
})

test('ersetzt einen vorhandenen Key statt ihn zu duplizieren', { skip: SKIP }, () => {
  const root = sandbox()
  assert.equal(run(root).status, 0)
  const result = run(root, [KEY], 'https://example.test/new\n')
  assert.equal(result.status, 0, result.stderr)

  const env = readFileSync(envPath(root), 'utf8')
  assert.equal(env.split('\n').filter((line) => line.startsWith(`${KEY}=`)).length, 1)
  assert.ok(env.includes(`${KEY}=https://example.test/new`))
  assert.ok(env.includes('MIN_AMOUNT_CENTS=1000'), 'andere Zeilen bleiben erhalten')
  assert.match(result.stdout, /ersetzt/)
})

test('trimmt Ränder, lässt Leerzeichen im Wert stehen', { skip: SKIP }, () => {
  const root = sandbox()

  assert.equal(run(root, [KEY], '  https://example.test/x  \n').status, 0)
  assert.ok(
    readFileSync(envPath(root), 'utf8').includes(`${KEY}=https://example.test/x\n`),
    'führende und abschließende Leerzeichen müssen weg sein',
  )

  // Innere Leerzeichen gehören zum Wert: env-Dateien erlauben sie.
  assert.equal(run(root, ['NOTE'], 'zwei  woerter\n').status, 0)
  assert.ok(readFileSync(envPath(root), 'utf8').includes('NOTE=zwei  woerter\n'))
})

test('gibt nur Länge und Status aus, nie den Wert', { skip: SKIP }, () => {
  const result = run(sandbox())
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, new RegExp(`set: ${KEY} \\(len=${SECRET.length},`))
  const output = result.stdout + result.stderr
  assert.ok(!output.includes('sEcReTtOkEn'), 'Wert darf nicht im Output stehen')
  assert.ok(!output.includes('123456789012345678'), 'auch keine Teile des Werts')
})

test('leerer Wert: Exit 1 und Datei unverändert', { skip: SKIP }, () => {
  const root = sandbox()
  const before = readFileSync(envPath(root), 'utf8')
  const result = run(root, [KEY], '\n')
  assert.equal(result.status, 1)
  assert.equal(readFileSync(envPath(root), 'utf8'), before)
})

test('Platzhalter aus der Vorlage wird abgelehnt', { skip: SKIP }, () => {
  const root = sandbox()
  const before = readFileSync(envPath(root), 'utf8')
  const result = run(root, [KEY], 'https://discord.com/api/webhooks/<id>/<token>\n')
  assert.equal(result.status, 1)
  assert.equal(readFileSync(envPath(root), 'utf8'), before)
})

test('legt .env.payments an, wenn sie noch fehlt — und nie die Vorlage', { skip: SKIP }, () => {
  const root = sandbox({ withEnv: false })
  const result = run(root)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(envPath(root), 'utf8'), `${KEY}=${SECRET}\n`)
  assert.equal(readFileSync(join(root, 'deploy', '.env.payments.example'), 'utf8'), TEMPLATE_BODY)
})
