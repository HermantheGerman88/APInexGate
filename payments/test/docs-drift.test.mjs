// Guards the two doc-drift mistakes we actually shipped:
//   1. a stale test count ("154 Tests" while the suite had 156)
//   2. a wrong datei:zeile reference (".env.payments.example:77" while the
//      key sits on line 83)
//
// The count is read statically: spawning `node --test` from inside a test would
// recurse. That only works while every test is a flat top-level `test(...)`, so
// the same check refuses everything that would make `node --test` report a
// different number than this file counts: describe(), its alias it(), any
// test.<variant>(), and indented or loop-generated calls.
//
// References must use the compact `pfad/datei.ext:123` form — that is the only
// form this file can see.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const TESTS_DIR = join(ROOT, 'payments', 'test')
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.astro', '.vercel'])
// Dieser Kopfkommentar nennt die Muster unten wörtlich — nicht gegen sich selbst prüfen.
const SELF = 'docs-drift.test.mjs'

// `pfad/datei.ext:12` and `pfad/datei.ext:12-20`. The lookbehind keeps URLs and
// host:port pairs out: `https://…` has no dot before the colon, `127.0.0.1:8090`
// has a digit (not a letter) after its last dot.
const REF = /(?<![\w./-])([\w./-]+\.[A-Za-z][\w.-]*):(\d+)(?:-(\d+))?/g

// Only the "<N> Tests" form (any case). Other phrasings are invisible to this
// check, so docs state the count exactly like this.
const DECLARED_COUNT = /\b(\d+)\s+[Tt]ests?\b/g

// A doc reference to one of these files must land on the line with the token —
// this is what catches "right file, wrong line". Keyed by file, not by the
// exact ref string, so moving the key down a line does not need a test edit.
const ANCHORS = [
  { target: 'deploy/.env.payments.example', contains: 'DISCORD_OPS_WEBHOOK_URL' },
  { target: 'deploy/hosting/container-run.sh', contains: '--env-file' },
]

function read(file) {
  return readFileSync(file, 'utf8').replaceAll('\r', '')
}

function lines(file) {
  return read(file).split('\n')
}

function escaped(name) {
  return name.replace(/\$/g, '\\$')
}

// Which local names are node:test's test/it — aliases included, because
// `import { test as t }` is exactly how a count goes blind.
function testBindings(body) {
  const tests = new Set()
  const namespaces = new Set()
  const groups = new Set()
  for (const match of body.matchAll(/import\s+([^'"]+?)\s+from\s*['"]node:test['"]/g)) {
    const clause = match[1].trim()
    for (const spec of clause.match(/\{([^}]*)\}/)?.[1].split(',') ?? []) {
      const [imported, local] = spec.trim().split(/\s+as\s+/)
      if (!imported) continue
      const name = (local ?? imported).trim()
      if (imported === 'test' || imported === 'it') tests.add(name)
      else if (imported === 'describe' || imported === 'suite') groups.add(name)
    }
    const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)
    if (namespace) namespaces.add(namespace[1])
    const defaultImport = clause.startsWith('{') ? null : clause.match(/^([A-Za-z_$][\w$]*)\s*(?:,|$)/)
    if (defaultImport) tests.add(defaultImport[1])
  }
  return { tests, namespaces, groups }
}

// Recursive like node --test, so a test in a subdirectory cannot slip past the
// count and then quietly "fix" the doc to a number that is too low.
function walk(dir, matches) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      // A nested checkout (e.g. the standalone cloud export) carries its own
      // docs and refs; they are not this repository's and must not be able to
      // fail this check.
      if (existsSync(join(path, '.git'))) continue
      out.push(...walk(path, matches))
    }
    else if (matches(entry.name)) out.push(path)
  }
  return out
}

function rel(file) {
  return file.slice(ROOT.length + 1).replaceAll('\\', '/')
}

// Docs use repository-relative paths; nothing is resolved against the doc's own
// directory, so a typo cannot quietly match a different file.
function resolveTarget(target) {
  const abs = resolve(ROOT, target)
  if (!abs.startsWith(ROOT)) return null
  try {
    return statSync(abs).isFile() ? abs : null
  } catch {
    return null
  }
}

const DOCS = walk(ROOT, (name) => name.endsWith('.md'))

const REFS = []
const DECLARED = []
for (const doc of DOCS) {
  lines(doc).forEach((line, index) => {
    const where = `${rel(doc)}:${index + 1}`
    for (const match of line.matchAll(REF)) {
      // `host:port:host` (curl --resolve) sieht aus wie `datei:zeile`: ein
      // zweites `:zahl` direkt danach heißt, es ist kein Dateiverweis.
      if (/^:\d/.test(line.slice(match.index + match[0].length))) continue
      REFS.push({
        where,
        target: match[1],
        from: Number(match[2]),
        to: match[3] ? Number(match[3]) : Number(match[2]),
      })
    }
    for (const match of line.matchAll(DECLARED_COUNT)) {
      DECLARED.push({ where, value: Number(match[1]) })
    }
  })
}

test('Doku: genannte Testzahl entspricht der echten Suite', () => {
  const files = walk(TESTS_DIR, (name) => name.endsWith('.test.mjs'))
  assert.ok(files.length > 0, 'keine Testdateien gefunden')

  let count = 0
  for (const file of files) {
    const where = rel(file)
    const body = read(file)
    const { tests, namespaces, groups } = testBindings(body)

    let fileCount = 0
    for (const name of tests) fileCount += body.match(new RegExp(`^${escaped(name)}\\(`, 'gm'))?.length ?? 0
    for (const namespace of namespaces) {
      fileCount += body.match(new RegExp(`^${escaped(namespace)}\\.(?:test|it)\\(`, 'gm'))?.length ?? 0
    }
    count += fileCount

    if (file.endsWith(SELF)) continue // Kopfkommentar nennt die Muster wörtlich
    assert.equal(groups.size, 0, `${where}: describe()/suite() (auch als Alias) ist nicht statisch zählbar`)
    assert.ok(
      tests.size + namespaces.size > 0,
      `${where}: kein node:test-Import gefunden — Zählung erweitern`,
    )
    for (const name of tests) {
      const bindings = escaped(name)
      assert.equal(
        body.match(new RegExp(`^[ \\t]+${bindings}\\(`, 'm')),
        null,
        `${where}: eingerückter ${name}(...) — Schleife oder Subtest, nicht statisch zählbar`,
      )
      assert.equal(
        body.match(new RegExp(`\\b${bindings}\\.(?:skip|todo|only|concurrent|each)\\(`)),
        null,
        `${where}: ${name}.<variante>() ist nicht statisch zählbar`,
      )
    }
    // Nach den Guards: eine Datei, deren Tests alle als Variante oder Schleife
    // geschrieben sind, soll deren Meldung zeigen, nicht diese hier.
    assert.ok(fileCount > 0, `${where}: Testdatei ohne zählbaren Test — Zählung prüfen`)
  }

  assert.ok(DECLARED.length > 0, 'keine Testzahl in der Doku gefunden — Check erweitern')
  for (const entry of DECLARED) {
    assert.equal(entry.value, count, `${entry.where} nennt ${entry.value} Tests, die Suite hat ${count}`)
  }
})

test('Doku: datei:zeile-Verweise existieren und liegen im Datei-Rahmen', () => {
  const problems = []
  for (const ref of REFS) {
    const abs = resolveTarget(ref.target)
    if (!abs) {
      problems.push(`${ref.where}: ${ref.target} nicht gefunden`)
      continue
    }
    const total = lines(abs).length
    if (ref.from < 1 || ref.to < ref.from || ref.to > total) {
      problems.push(`${ref.where}: ${ref.target}:${ref.from}-${ref.to} außerhalb (${total} Zeilen)`)
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'))
})

test('Doku: Verweise auf Config-Dateien zeigen auf die Key-Zeile', () => {
  for (const anchor of ANCHORS) {
    const hits = REFS.filter((ref) => ref.target === anchor.target)
    assert.ok(hits.length > 0, `keine Doku verweist auf ${anchor.target} als datei:zeile`)
    const target = lines(resolve(ROOT, anchor.target))
    const onKeyLine = hits.some((ref) => (target[ref.from - 1] ?? '').includes(anchor.contains))
    assert.ok(
      onKeyLine,
      `kein Verweis auf ${anchor.target} zeigt auf die Zeile mit "${anchor.contains}" — Zeilennummer veraltet?`,
    )
  }
})
