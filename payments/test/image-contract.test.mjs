// The build contract that already broke once: with `-f docker-compose.yml
// -f deploy/...` Compose resolves relative paths against the FIRST file (the
// repo root), so `context: ..` pointed at the parent of the repository and the
// build found no payments/Dockerfile. Nobody noticed until the image was built
// by hand — these checks pin the contract without needing a Docker daemon.
//
// The second half pins the image layout itself: `MIGRATIONS_DIR` is a plain
// `../../deploy/db` relative to `src/migrations.mjs`. That only works while the
// image mirrors the repo (src next to a sibling deploy/db), which is exactly
// what a moved COPY destination or WORKDIR would silently break.

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8')

// COPY [--flag…] source… destination — destinations are resolved against
// WORKDIR when they are relative.
function copyLines(dockerfile) {
  return dockerfile
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('COPY '))
    .map((line) => {
      const tokens = line.split(/\s+/).slice(1).filter((token) => !token.startsWith('--'))
      return { sources: tokens.slice(0, -1), destination: tokens.at(-1) }
    })
}

function placedInImage(dockerfile, workdir) {
  const placed = new Map()
  for (const { sources, destination } of copyLines(dockerfile)) {
    const target = destination.startsWith('/') ? destination : posix.join(workdir, destination)
    for (const source of sources) placed.set(source, target)
  }
  return placed
}

test('compose builds from the repo root and finds its Dockerfile there', () => {
  const compose = read('deploy', 'docker-compose.payments.yml')
  const context = compose.match(/^\s*context:\s*(\S+)\s*$/m)?.[1]
  const dockerfile = compose.match(/^\s*dockerfile:\s*(\S+)\s*$/m)?.[1]

  assert.equal(context, '.', 'context ist relativ zur ERSTEN -f-Datei, also der Repo-Root')
  assert.ok(dockerfile, 'build.dockerfile fehlt in der Compose-Datei')
  assert.ok(existsSync(join(ROOT, dockerfile)), `${dockerfile} fehlt im Repo-Root`)
})

test('every COPY source of the payments image exists in the build context', () => {
  const copies = copyLines(read('payments', 'Dockerfile'))
  assert.ok(copies.length > 0, 'Dockerfile ohne COPY-Zeilen?')

  for (const { sources } of copies) {
    for (const source of sources) {
      assert.ok(existsSync(join(ROOT, source)), `COPY-Quelle ${source} fehlt im Repo-Root`)
    }
  }
})

test('the image layout keeps the ../../deploy/db path math working', () => {
  const dockerfile = read('payments', 'Dockerfile')
  const workdir = dockerfile.match(/^WORKDIR\s+(\S+)$/m)?.[1]
  assert.equal(workdir, '/app/payments')

  const placed = placedInImage(dockerfile, workdir)
  assert.equal(placed.get('payments/src'), '/app/payments/src', 'Code muss nach <WORKDIR>/src')
  assert.equal(placed.get('deploy/db'), '/app/deploy/db', 'Migrationen müssen als Geschwister von payments/ liegen')

  const migrations = read('payments', 'src', 'migrations.mjs')
  const relative = migrations.match(/new URL\('([^']+)', import\.meta\.url\)/)?.[1]
  assert.ok(relative, 'migrations.mjs hat keine URL(...)-Konstante mehr')

  const moduleDir = posix.dirname(posix.join(placed.get('payments/src'), 'migrations.mjs'))
  assert.equal(posix.normalize(posix.join(moduleDir, relative)), placed.get('deploy/db'))
})

test('the documented compose commands put the root file before the overlay', () => {
  // Compose resolves build.context and env_file against the FIRST -f file's
  // directory. If a doc ever lists the payments overlay first, `context: .`
  // silently means deploy/ and the build fails — the same failure this file
  // was written for, only reintroduced through documentation.
  for (const parts of [
    ['README.md'],
    ['BETRIEBSHANDBUCH.md'],
    ['DATABASE.md'],
    ['PAYMENTS.md'],
    ['VPS-ABNAHME.md'],
    ['VPS-ERGEBNIS.md'],
    ['deploy', 'hosting', 'README.md'],
  ]) {
    const text = read(...parts).replace(/\\\r?\n\s+/g, ' ')
    const commands = text
      .split('\n')
      .filter((line) => line.includes('docker compose') && line.includes('deploy/docker-compose.payments.yml'))
    assert.ok(commands.length > 0, `${parts.join('/')} nennt keinen Compose-Aufruf mit dem Payments-Overlay`)

    for (const command of commands) {
      const files = [...command.matchAll(/-f\s+(\S+)/g)].map((match) => match[1].replace(/^["'`]+|["'`]+$/g, ''))
      const root = files.indexOf('docker-compose.yml')
      const overlay = files.indexOf('deploy/docker-compose.payments.yml')
      assert.notEqual(overlay, -1, `${parts.join('/')}: -f-Pfad des Overlays nicht erkannt`)
      assert.ok(
        root !== -1 && root < overlay,
        `${parts.join('/')}: die Root-Datei muss vor dem Overlay stehen — ${command.trim().slice(0, 120)}`,
      )
    }
  }
})

test('the single-container script builds the same image from the repo root', () => {
  const script = read('deploy', 'hosting', 'container-run.sh')
  assert.match(script, /build -t apinex-payments -f payments\/Dockerfile \./)
})
