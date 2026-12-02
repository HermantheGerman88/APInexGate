#!/usr/bin/env node
/**
 * Refresh the versioned fallback catalog from two public, key-free sources:
 *
 *   1. OpenRouter Models API   https://openrouter.ai/api/v1/models
 *   2. LiteLLM cost map        BerriAI/litellm model_prices_and_context_window.json
 *
 * Output: src/data/catalog.external.json — committed to the repo so the build
 * has a fallback when the primary APInex endpoint is unreachable. This script is
 * NOT part of `npm run build:site`; run it deliberately (`npm run sync:sources`).
 *
 * The fallback is deliberately conservative: no health data, no free/paid group
 * logic, and it never overwrites an existing file when both sources fail.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(root, 'src/data/catalog.external.json')
const OPENROUTER = process.env.OPENROUTER_MODELS_URL || 'https://openrouter.ai/api/v1/models'
const LITELLM =
  process.env.LITELLM_COST_MAP_URL ||
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
const TIMEOUT_MS = Number(process.env.MODELS_TIMEOUT_MS || 20000)

const per1M = (perToken) => {
  const n = Number(perToken)
  return Number.isFinite(n) && n >= 0 ? Number((n * 1_000_000).toFixed(6)) : null
}

async function getJson(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'apinex-website-catalog-sync' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function capabilitiesOf(entry) {
  const caps = new Set()
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : []
  const inputs = Array.isArray(entry?.architecture?.input_modalities)
    ? entry.architecture.input_modalities
    : []
  if (params.includes('tools')) caps.add('tools')
  if (params.includes('response_format') || params.includes('structured_outputs')) {
    caps.add('structured_output')
  }
  if (params.includes('reasoning')) caps.add('reasoning')
  if (inputs.includes('image')) caps.add('vision')
  return [...caps]
}

function normaliseOpenRouter(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : []
  return rows
    .map((entry) => {
      const id = String(entry?.id || '').trim()
      if (!id) return null
      // OpenRouter uses "~" for alias routes ("~anthropic/..."); strip it so the
      // provider column reads like the gateway catalog.
      const vendor = (id.split('/')[0] || '').replace(/^~+/, '')
      return {
        id,
        name: String(entry.name || id).trim(),
        provider: vendor || 'Other',
        context_window: Number.isFinite(Number(entry.context_length))
          ? Number(entry.context_length)
          : null,
        input_per_1m: per1M(entry?.pricing?.prompt),
        output_per_1m: per1M(entry?.pricing?.completion),
        capabilities: capabilitiesOf(entry),
      }
    })
    .filter(Boolean)
}

function normaliseLitellm(payload) {
  const map = new Map()
  if (!payload || typeof payload !== 'object') return map
  for (const [key, value] of Object.entries(payload)) {
    if (!value || typeof value !== 'object') continue
    const input = per1M(value.input_cost_per_token)
    const output = per1M(value.output_cost_per_token)
    if (input === null && output === null && !value.max_input_tokens) continue
    map.set(key.toLowerCase(), {
      input_per_1m: input,
      output_per_1m: output,
      context_window: Number.isFinite(Number(value.max_input_tokens))
        ? Number(value.max_input_tokens)
        : null,
      supports_vision: Boolean(value.supports_vision),
      supports_tools: Boolean(value.supports_function_calling),
    })
  }
  return map
}

// Exact match only: falling back to a vendor-stripped key would risk attributing
// one vendor's price to another vendor's same-named model. A miss stays null.
function lookupLitellm(map, id) {
  return map.get(id.replace(/:.*$/, '').toLowerCase()) || null
}

async function main() {
  const previous = existsSync(OUT) ? JSON.parse(await readFile(OUT, 'utf8')) : null
  const sources = []
  let models = []
  let litellmMap = new Map()

  try {
    const payload = await getJson(OPENROUTER)
    models = normaliseOpenRouter(payload)
    sources.push({ name: 'openrouter', url: OPENROUTER, ok: true, count: models.length })
  } catch (error) {
    sources.push({ name: 'openrouter', url: OPENROUTER, ok: false, error: error.message })
  }

  try {
    const payload = await getJson(LITELLM)
    litellmMap = normaliseLitellm(payload)
    sources.push({ name: 'litellm', url: LITELLM, ok: true, count: litellmMap.size })
  } catch (error) {
    sources.push({ name: 'litellm', url: LITELLM, ok: false, error: error.message })
  }

  if (models.length === 0) {
    if (previous?.models?.length) {
      console.warn(
        `[catalog] OpenRouter unavailable — keeping existing fallback with ${previous.models.length} models`,
      )
      return
    }
    console.error('[catalog] no source reachable and no fallback file exists — nothing written')
    process.exit(1)
  }

  models = models.map((model) => {
    const litellm = lookupLitellm(litellmMap, model.id)
    const caps = new Set(model.capabilities)
    if (litellm?.supports_vision) caps.add('vision')
    if (litellm?.supports_tools) caps.add('tools')
    return {
      ...model,
      context_window: model.context_window ?? litellm?.context_window ?? null,
      // OpenRouter is the primary price source; LiteLLM fills gaps only.
      input_per_1m: model.input_per_1m ?? litellm?.input_per_1m ?? null,
      output_per_1m: model.output_per_1m ?? litellm?.output_per_1m ?? null,
      capabilities: [...caps],
    }
  })

  models.sort((a, b) => a.id.localeCompare(b.id))

  const snapshot = {
    generatedAt: new Date().toISOString(),
    note:
      'Fallback catalog only. The APInex gateway catalog (https://apinex.bond/api/public/models) ' +
      'is the source of truth; this file keeps the build alive if that endpoint is down.',
    sources,
    count: models.length,
    models,
  }

  await writeFile(OUT, JSON.stringify(snapshot, null, 2) + '\n')
  console.log(`[catalog] wrote ${models.length} fallback models to src/data/catalog.external.json`)
}

await main()
