// Post-deploy smoke test for the static APInex website.
// Usage: node scripts/smoke.mjs [baseUrl]
//   baseUrl defaults to $SMOKE_BASE_URL or http://127.0.0.1:8080
// Checks routes (status + content markers), legacy redirects, and that the
// client-side islands (filter/search/calculator) have their data embedded.
// Included: the DE/ZH docs articles, legal pages and per-locale search indexes
// (separate content collections, legal stays noindex).
// Pure Node 22, no dependencies. Exit 0 = all green, 1 = failures.
const base = (process.argv[2] || process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '')

// Hosts without a redirect layer (e.g. plain `serve` or `astro preview` — they
// ignore public/_redirects) can't answer redirect checks: skip them with
//   SMOKE_SKIP=redirects node scripts/smoke.mjs <base>
const SKIP = (process.env.SMOKE_SKIP || '').split(',').map((s) => s.trim())
const TIMEOUT_MS = 15000

import { readFileSync as _readSnapshot } from 'node:fs'
import { dirname as _dirname, join as _join } from 'node:path'
import { fileURLToPath as _f2p } from 'node:url'

// Probe slugs follow the catalog snapshot instead of hardcoding them, so the
// test survives catalog changes. Falls back to known slugs when the snapshot
// is unreachable (e.g. smoke run from outside the repo checkout).
function probeSlugs() {
  const fallback = { paid: 'claude-fable-5-2', free: 'free-claude-sonnet-4-6' }
  try {
    const snap = JSON.parse(
      _readSnapshot(_join(_dirname(_f2p(import.meta.url)), '..', 'src', 'data', 'models.generated.json'), 'utf8'),
    )
    const list = Array.isArray(snap) ? snap : snap.models
    const paid = list.find((m) => m.group === 'paid')
    const free = list.find((m) => m.group === 'free')
    return { paid: (paid && paid.slug) || fallback.paid, free: (free && free.slug) || fallback.free }
  } catch {
    return fallback
  }
}
const { paid: MODEL, free: FREE_MODEL } = probeSlugs()

let pass = 0
const failures = []

async function get(path, { follow = true } = {}) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(base + path, {
      redirect: follow ? 'follow' : 'manual',
      signal: ctrl.signal,
    })
    const text = await res.text()
    return { status: res.status, text, headers: res.headers, location: res.headers.get('location') }
  } finally {
    clearTimeout(t)
  }
}

async function check(name, path, { status = 200, markers = [], contentType = null } = {}) {
  let r
  try {
    r = await get(path)
  } catch (e) {
    failures.push(`${name}: FETCH FAILED (${e.cause?.code || e.message})`)
    console.log(`FAIL  ${name} — fetch failed (${e.cause?.code || e.message})`)
    return
  }
  const problems = []
  if (r.status !== status) problems.push(`status ${r.status}, expected ${status}`)
  if (contentType && !String(r.headers.get('content-type') || '').includes(contentType))
    problems.push(`content-type '${r.headers.get('content-type')}', expected '${contentType}'`)
  for (const m of markers) {
    if (!r.text.includes(m)) problems.push(`marker missing: '${m}'`)
  }
  if (problems.length) {
    failures.push(`${name}: ${problems.join('; ')}`)
    console.log(`FAIL  ${name} — ${problems.join('; ')}`)
  } else {
    pass++
    console.log(`ok    ${name}`)
  }
}

async function checkRedirect(name, path, expectedTo) {
  if (SKIP.includes('redirects')) {
    console.log(`skip  ${name} (SMOKE_SKIP=redirects)`)
    return
  }
  let r
  try {
    r = await get(path, { follow: false })
  } catch (e) {
    failures.push(`${name}: FETCH FAILED (${e.cause?.code || e.message})`)
    console.log(`FAIL  ${name} — fetch failed (${e.cause?.code || e.message})`)
    return
  }
  const loc = r.location || ''
  if ((r.status === 301 || r.status === 308) && loc.replace(/\/$/, '').endsWith(expectedTo)) {
    pass++
    console.log(`ok    ${name} -> ${loc}`)
  } else {
    failures.push(`${name}: status ${r.status}, location '${loc}', expected redirect to '${expectedTo}'`)
    console.log(`FAIL  ${name} — status ${r.status}, location '${loc}'`)
  }
}

await check('home EN', '/', { markers: ['<html lang="en"'] })
await check('home DE', '/de', { markers: ['<html lang="de"'] })
await check('home ZH', '/zh', { markers: ['<html lang="zh-CN"'] })
await check('models index (filter data embedded)', '/models?group=free', {
  markers: [FREE_MODEL, MODEL],
})
await check('model page (calculator embedded)', `/models/${MODEL}`, {
  markers: [MODEL, 'Calculator'],
})
await check('model page DE', `/de/models/${MODEL}`, { markers: [MODEL] })
await check('model page ZH', `/zh/models/${MODEL}`, { markers: [MODEL] })
await check('compare', '/compare', { markers: ['CompareBoard'] })
await check('pricing', '/pricing', { markers: [MODEL] })
await check('docs index', '/docs', { markers: ['docs-search'] })
await check('docs quickstart', '/docs/quickstart', { markers: ['id="docs-search"'] })
await check('docs api-reference', '/docs/api-reference', { markers: ['docs-search'] })
await check('docs rate-limits', '/docs/rate-limits', { markers: ['docs-search'] })
await check('docs search index JSON', '/docs-index.json', {
  markers: ['quickstart'],
  contentType: 'application/json',
})

// DE/ZH: articles and legal pages come from their own content collections but
// keep the EN slugs, so one slug list covers all three languages.
const DOC_SLUGS = ['quickstart', 'api-reference', 'rate-limits']
const LEGAL_SLUGS = ['privacy', 'imprint', 'terms', 'dpa']
for (const [locale, lang] of [
  ['de', 'de'],
  ['zh', 'zh-CN'],
]) {
  await check(`docs index (${locale})`, `/${locale}/docs`, { markers: ['docs-search'] })
  for (const slug of DOC_SLUGS) {
    await check(`docs ${slug} (${locale})`, `/${locale}/docs/${slug}`, {
      markers: [`<html lang="${lang}"`, 'id="docs-search"'],
    })
  }
  await check(`docs search index JSON (${locale})`, `/${locale}/docs-index.json`, {
    markers: ['"id":"quickstart"'],
    contentType: 'application/json',
  })
  for (const slug of LEGAL_SLUGS) {
    await check(`legal ${slug} (${locale})`, `/${locale}/legal/${slug}`, {
      markers: [`<html lang="${lang}"`, 'noindex, nofollow'],
    })
  }
}
await check('about', '/about', { status: 200 })
await check('status page', '/status', { status: 200 })
await check('contact', '/contact', { status: 200 })
await check('enterprise', '/enterprise', { status: 200 })
await check('security', '/security', { status: 200 })
await check('changelog', '/changelog', { status: 200 })
await check('llms.txt', '/llms.txt', {
  markers: ['## Models', MODEL],
  contentType: 'text/plain',
})
await check('robots.txt', '/robots.txt', { markers: ['sitemap-index.xml'] })
await check('sitemap', '/sitemap-index.xml', { contentType: 'xml' })
await checkRedirect('legacy redirect /demo', '/demo', '/models')
await check('unknown route is 404', '/does-not-exist-xyz', { status: 404 })

console.log(`\n${pass} passed, ${failures.length} failed (base: ${base})`)
if (failures.length) {
  console.log('Failures:')
  for (const f of failures) console.log(` - ${f}`)
  process.exit(1)
}
