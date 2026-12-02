#!/usr/bin/env node
/**
 * Sync the public APInex model catalog into src/data/models.generated.json.
 *
 * Source: PUBLIC endpoint only (no keys). Override: src/data/models.override.json,
 * keyed by model id, merged on top of the API data for corrections.
 *
 * The build must not silently lose models: if the endpoint answers with nothing
 * usable and no previous snapshot exists, the script exits non-zero.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(root, 'src/data/models.generated.json')
const OVERRIDE = join(root, 'src/data/models.override.json')
const SOURCE = process.env.MODELS_API || 'https://apinex.bond/api/public/models'
const EXTERNAL = join(root, 'src/data/catalog.external.json')
const TIMEOUT_MS = Number(process.env.MODELS_TIMEOUT_MS || 15000)
// Last-resort fallback is a third-party catalog, so cap it: a 400-model page
// explosion is worse than a visibly incomplete catalog.
const FALLBACK_LIMIT = Number(process.env.MODELS_FALLBACK_LIMIT || 60)

const slugify = (id) =>
  id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const contextTokens = (value) => {
  if (!value) return null
  const match = String(value).trim().match(/^([\d.]+)\s*([km])?$/i)
  if (!match) return null
  const n = Number(match[1])
  if (!Number.isFinite(n)) return null
  const unit = (match[2] || '').toLowerCase()
  // Token windows are decimal: 128K means 128_000 tokens, not 128 kibi-tokens.
  if (unit === 'm') return Math.round(n * 1_000_000)
  if (unit === 'k') return Math.round(n * 1000)
  return Math.round(n)
}

const status = (health) => {
  switch (String(health || '').toLowerCase()) {
    case 'live':
    case 'healthy':
    case 'ok':
      return 'active'
    case 'partial':
    case 'degraded':
      return 'degraded'
    case 'unavailable':
    case 'offline':
    case 'down':
      return 'offline'
    default:
      return 'unknown'
  }
}

const money = (value) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Slugs become URL paths (/models/[slug]) and Map keys, so two different ids
 * that slugify identically (e.g. "~anthropic/x" and "anthropic/x") would
 * silently overwrite each other's page. Keep the first slug, suffix later
 * collisions with -2, -3, … instead of dropping models.
 */
function dedupeSlugs(models) {
  const used = new Set()
  for (const model of models) {
    if (!used.has(model.slug)) {
      used.add(model.slug)
      continue
    }
    const base = model.slug
    let n = 2
    while (used.has(`${base}-${n}`)) n++
    model.slug = `${base}-${n}`
    used.add(model.slug)
    console.warn(`[models] duplicate slug "${base}" for id "${model.id}" — using "${model.slug}"`)
  }
  return models
}

function normalise(raw) {
  const id = String(raw.id || '').trim()
  if (!id) return null
  const tags = Array.isArray(raw.tags) ? raw.tags.map(String) : []
  const caps = []
  if (raw.supportsTools || tags.includes('tools')) caps.push('tools')
  if (raw.supportsVision || tags.includes('vision')) caps.push('vision')
  if (tags.includes('decision')) caps.push('decision')
  if (tags.includes('fast')) caps.push('fast')

  const group = id.startsWith('free/') ? 'free' : 'paid'
  const input = money(raw.dollarsPer1M)
  const output = money(raw.outputDollarsPer1M)
  const discountInput = money(raw.discountDollarsPer1M)
  const discountOutput = money(raw.discountOutputDollarsPer1M)

  return {
    id,
    slug: slugify(id),
    name: String(raw.name || id).trim(),
    provider: String(raw.provider || 'Other').trim(),
    group,
    contextWindow: raw.contextWindow ? String(raw.contextWindow) : null,
    contextTokens: contextTokens(raw.contextWindow),
    inputPer1M: input,
    outputPer1M: output,
    discountInputPer1M: discountInput,
    discountOutputPer1M: discountOutput,
    weight: Number.isFinite(Number(raw.weight)) ? Number(raw.weight) : null,
    allowFree: Boolean(raw.allowFree),
    capabilities: caps,
    tags,
    status: status(raw.health),
    health: raw.health ? String(raw.health) : null,
  }
}

async function fetchCatalog() {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(SOURCE, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'apinex-website-sync' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${SOURCE}`)
    return res.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Versioned fallback (src/data/catalog.external.json, refreshed by
 * `npm run sync:sources`). No health data and no free-group inference: the UI
 * must not present third-party prices as gateway status.
 */
async function loadExternalFallback() {
  if (!existsSync(EXTERNAL)) return { source: null, models: [] }
  const data = JSON.parse(await readFile(EXTERNAL, 'utf8'))
  const rows = Array.isArray(data.models) ? data.models : []
  const models = rows
    .slice(0, FALLBACK_LIMIT)
    .map((raw) => {
      const id = String(raw.id || '').trim()
      if (!id) return null
      return {
        id,
        slug: slugify(id),
        name: String(raw.name || id).trim(),
        provider: String(raw.provider || 'Other').trim(),
        group: 'paid',
        contextWindow: raw.context_window ? `${Math.round(raw.context_window / 1000)}K` : null,
        contextTokens: raw.context_window ?? null,
        inputPer1M: money(raw.input_per_1m),
        outputPer1M: money(raw.output_per_1m),
        discountInputPer1M: null,
        discountOutputPer1M: null,
        weight: null,
        allowFree: false,
        capabilities: (Array.isArray(raw.capabilities) ? raw.capabilities : []).filter((cap) =>
          ['tools', 'vision', 'decision', 'fast'].includes(cap),
        ),
        tags: [],
        status: 'unknown',
        health: null,
      }
    })
    .filter(Boolean);
  dedupeSlugs(models);
  models.sort((a, b) => a.name.localeCompare(b.name));
  const origin = Array.isArray(data.sources)
    ? data.sources.filter((s) => s.ok).map((s) => s.name).join('+')
    : 'external'
  return { source: `fallback:${origin}`, models }
}

async function main() {
  const previous = existsSync(OUT) ? JSON.parse(await readFile(OUT, 'utf8')) : null
  let payload = null
  try {
    payload = await fetchCatalog()
  } catch (error) {
    console.warn(`[models] sync failed: ${error.message}`)
  }

  const rawModels = Array.isArray(payload?.models) ? payload.models : []
  const seen = new Set()
  let models = dedupeSlugs(
    rawModels
      .map(normalise)
      .filter(Boolean)
      .filter((model) => {
        if (seen.has(model.id)) return false
        seen.add(model.id)
        return true
      }),
  ).sort((a, b) => a.name.localeCompare(b.name))

  let usedFallback = null

  if (models.length === 0) {
    if (previous?.models?.length) {
      console.warn(`[models] keeping previous snapshot with ${previous.models.length} models`)
      return
    }
    const fallback = await loadExternalFallback()
    if (fallback.models.length) {
      models = fallback.models
      usedFallback = fallback.source
      console.warn(
        `[models] primary source unavailable — using versioned fallback (${usedFallback}) ` +
          `with ${models.length} models and unknown health`,
      )
    } else {
      console.error('[models] catalog is empty and no snapshot exists — refusing to build')
      process.exit(1)
    }
  }

  if (existsSync(OVERRIDE)) {
    const overrides = JSON.parse(await readFile(OVERRIDE, 'utf8'))
    models = models.map((model) => (overrides[model.id] ? { ...model, ...overrides[model.id] } : model))
    console.log(`[models] applied ${Object.keys(overrides).length} override(s)`)
  }

  // Rebuilding with an unchanged catalog must produce a byte-identical dist/
  // (the timestamp is embedded in /models and /status). Only advance it when the
  // catalog content actually changed.
  const catalogChanged =
    !previous?.models || JSON.stringify(previous.models) !== JSON.stringify(models)
  const generatedAt = catalogChanged ? new Date().toISOString() : previous.generatedAt

  const snapshot = {
    generatedAt,
    source: usedFallback || SOURCE,
    fallback: usedFallback,
    sourceHealthCheckedAt: usedFallback ? null : payload?.healthCheckedAt || null,
    fromDollarsPer1M: money(payload?.fromDollarsPer1M),
    count: models.length,
    models,
  }

  await mkdir(dirname(OUT), { recursive: true })
  await writeFile(OUT, JSON.stringify(snapshot, null, 2) + '\n')
  const free = models.filter((m) => m.group === 'free').length
  console.log(`[models] wrote ${models.length} models (${free} free) to src/data/models.generated.json`)
}

await main()
