#!/usr/bin/env node
/**
 * Provision Svix for APInexGate's outbound customer webhooks.
 *
 * Creates (idempotently):
 *   1. the Svix application (default name "APInexGate"),
 *   2. the five event types from svix-event-types.setup.json,
 *   3. optionally one endpoint (--endpoint URL),
 *   4. optionally one test message (--send-test) — that one is billable and
 *      may reach real endpoints, so it needs an explicit flag.
 *
 * The API key is read from SVIX_API_KEY or a private key file (--key-file).
 * It is never printed, never written to the repo, and never part of a report.
 *
 * Region: Svix API keys belong to one region. The default here is the EU
 * server (https://api.eu.svix.com) because APInexGate's keys are EU keys.
 * Override with SVIX_SERVER_URL / --server-url for a US, CA or AU account —
 * a key sent to the wrong region answers 401/403.
 *
 * Usage (repo root):
 *   node payments/scripts/svix-provision.mjs                 # plan, read-only
 *   node payments/scripts/svix-provision.mjs --apply         # create what is missing
 *   node payments/scripts/svix-provision.mjs --apply --send-test
 *   node payments/scripts/svix-provision.mjs --apply --endpoint https://example.com/hooks
 *
 * Key file: any text file containing `SVIX_API_KEY=...` or a line `Key: ...`.
 * The real key file lives outside the repository.
 */

import { readFile, writeFile, chmod } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_SERVER_URL = 'https://api.eu.svix.com'
export const DEFAULT_APP_NAME = 'APInexGate'
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
// Resolve the default env file from the repository root, not the process cwd:
// the wrapper is documented to run from payments/ and used to fail there.
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
export const EVENT_TYPES_FILE = join(SCRIPT_DIR, 'svix-event-types.setup.json')
export const DEFAULT_ENV_FILE = join(REPO_ROOT, 'deploy', '.env.svix')
const REQUEST_TIMEOUT_MS = 15_000

export class ProvisionError extends Error {
  constructor(message, { status = null, hint = '' } = {}) {
    super(hint ? `${message} — ${hint}` : message)
    this.name = 'ProvisionError'
    this.status = status
    this.hint = hint
  }
}

function safeDetail(text, apiKey) {
  // Redact before and after JSON extraction: an API error can echo the key in
  // `detail`, and that string is what reaches the terminal/log.
  const redact = (value) => String(value || '').replaceAll(apiKey, '[redacted]')
  let detail = redact(text).slice(0, 300)
  try {
    const parsed = JSON.parse(text)
    detail = redact(parsed.detail || parsed.message || parsed.code || detail).slice(0, 300)
  } catch {
    // keep the truncated raw text
  }
  return detail
}

async function api(ctx, method, path, body) {
  const url = `${ctx.serverUrl.replace(/\/+$/, '')}${path}`
  const res = await ctx.fetchImpl(url, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.apiKey}`,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await res.text()
  let json = null
  if (text) {
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
  }
  return { status: res.status, json, text }
}

async function listAll(ctx, path) {
  const items = []
  let iterator = null
  for (let page = 0; page < 20; page += 1) {
    const query = iterator ? `?limit=100&iterator=${encodeURIComponent(iterator)}` : '?limit=100'
    const res = await api(ctx, 'GET', `${path}${query}`)
    if (res.status !== 200) {
      throw new ProvisionError(
        `Svix list ${path} failed with HTTP ${res.status}: ${safeDetail(res.text, ctx.apiKey)}`,
        { status: res.status, hint: 'check the API key and SVIX_SERVER_URL region' },
      )
    }
    items.push(...(Array.isArray(res.json?.data) ? res.json.data : []))
    if (res.json?.done !== false || !res.json?.iterator) break
    iterator = res.json.iterator
  }
  return items
}

async function createApp(ctx, name) {
  const res = await api(ctx, 'POST', '/api/v1/app/', { name })
  if (res.status === 201 || res.status === 200) return res.json
  if (res.status === 409) {
    // Another writer created it between list and create; adopt it by name.
    const apps = await listAll(ctx, '/api/v1/app/')
    const found = apps.find((app) => app.name === name)
    if (found) return found
  }
  throw new ProvisionError(
    `Svix app create failed with HTTP ${res.status}: ${safeDetail(res.text, ctx.apiKey)}`,
    { status: res.status },
  )
}

/**
 * @param {{
 *   apiKey: string,
 *   serverUrl?: string,
 *   appName?: string,
 *   appId?: string,
 *   eventTypes: Array<{name: string, description?: string}>,
 *   endpointUrl?: string,
 *   endpointDescription?: string,
 *   apply?: boolean,
 *   sendTest?: boolean,
 *   testPayload?: Record<string, unknown>,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function provisionSvix(options) {
  const {
    apiKey,
    serverUrl = DEFAULT_SERVER_URL,
    appName = DEFAULT_APP_NAME,
    appId = '',
    eventTypes = [],
    endpointUrl = '',
    endpointDescription = '',
    apply = false,
    sendTest = false,
    testPayload,
    fetchImpl = fetch,
  } = options || {}

  if (!apiKey) throw new ProvisionError('SVIX_API_KEY is missing', { hint: 'set it or pass --key-file' })
  if (!eventTypes.length) throw new ProvisionError('no event types to provision')
  if (sendTest && !apply) {
    throw new ProvisionError('--send-test needs --apply (it writes a real Svix message)')
  }

  const ctx = { apiKey, serverUrl, fetchImpl }
  const summary = {
    serverUrl,
    apply,
    app: { id: null, name: appName, exists: false, created: false, planned: false },
    eventTypes: { created: [], kept: [], planned: [] },
    endpoints: { created: [], kept: [], planned: [] },
    testMessage: null,
  }

  // 1. Application
  if (appId) {
    const res = await api(ctx, 'GET', `/api/v1/app/${encodeURIComponent(appId)}`)
    if (res.status === 200 && res.json?.id) {
      summary.app = { id: res.json.id, name: res.json.name || appName, exists: true, created: false, planned: false }
    } else if (res.status === 404) {
      throw new ProvisionError(`Svix application ${appId} not found`, {
        status: 404,
        hint: 'drop --app-id to find or create it by --app-name, or use the id from the same region/environment',
      })
    } else {
      throw new ProvisionError(
        `Svix app read failed with HTTP ${res.status}: ${safeDetail(res.text, apiKey)}`,
        { status: res.status, hint: 'check the API key and SVIX_SERVER_URL region' },
      )
    }
  } else {
    const apps = await listAll(ctx, '/api/v1/app/')
    const existing = apps.find((app) => app.name === appName)
    if (existing) {
      summary.app = { id: existing.id, name: existing.name, exists: true, created: false, planned: false }
    } else if (!apply) {
      summary.app.planned = true
    } else {
      const created = await createApp(ctx, appName)
      summary.app = { id: created.id, name: created.name || appName, exists: true, created: true, planned: false }
    }
  }

  // 2. Event types (global per environment, not per app)
  const current = await listAll(ctx, '/api/v1/event-type/')
  const present = new Set(current.map((eventType) => eventType.name))
  for (const eventType of eventTypes) {
    if (present.has(eventType.name)) {
      summary.eventTypes.kept.push(eventType.name)
      continue
    }
    if (!apply) {
      summary.eventTypes.planned.push(eventType.name)
      continue
    }
    const res = await api(ctx, 'POST', '/api/v1/event-type', {
      name: eventType.name,
      description: eventType.description || '',
    })
    if (res.status === 201 || res.status === 200) {
      summary.eventTypes.created.push(eventType.name)
    } else if (res.status === 409) {
      // Idempotent: a concurrent run won the race.
      summary.eventTypes.kept.push(eventType.name)
    } else {
      throw new ProvisionError(
        `Svix event type ${eventType.name} failed with HTTP ${res.status}: ${safeDetail(res.text, apiKey)}`,
        { status: res.status },
      )
    }
  }

  // 3. Optional endpoint. Endpoints belong to customers; only create one when
  // explicitly asked (--endpoint), never as a side effect.
  if (endpointUrl && summary.app.id) {
    const endpoints = await listAll(ctx, `/api/v1/app/${encodeURIComponent(summary.app.id)}/endpoint/`)
    const existing = endpoints.find((endpoint) => endpoint.url === endpointUrl)
    if (existing) {
      summary.endpoints.kept.push({ id: existing.id, url: existing.url })
    } else if (!apply) {
      summary.endpoints.planned.push({ url: endpointUrl })
    } else {
      const res = await api(ctx, 'POST', `/api/v1/app/${encodeURIComponent(summary.app.id)}/endpoint/`, {
        url: endpointUrl,
        ...(endpointDescription ? { description: endpointDescription } : {}),
        version: 1,
      })
      if (res.status === 201 || res.status === 200) {
        summary.endpoints.created.push({ id: res.json?.id || null, url: endpointUrl })
      } else {
        throw new ProvisionError(
          `Svix endpoint create failed with HTTP ${res.status}: ${safeDetail(res.text, apiKey)}`,
          { status: res.status },
        )
      }
    }
  }

  // 4. Exactly one test message, only on explicit request.
  if (sendTest && summary.app.id) {
    const occurredAt = new Date().toISOString()
    const message = {
      eventType: 'order.paid',
      eventId: `e2e-${Date.now()}`,
      payload: testPayload || {
        provider: 'svix-provision',
        kind: 'topup',
        orderId: 'e2e-check',
        userId: 'e2e',
        amountCents: 0,
        currency: 'EUR',
        occurredAt,
        test: true,
      },
    }
    const res = await api(ctx, 'POST', `/api/v1/app/${encodeURIComponent(summary.app.id)}/msg/`, message)
    if (res.status !== 202 && res.status !== 200 && res.status !== 201) {
      throw new ProvisionError(
        `Svix test message failed with HTTP ${res.status}: ${safeDetail(res.text, apiKey)}`,
        { status: res.status },
      )
    }
    summary.testMessage = { id: res.json?.id || null, eventId: message.eventId }
  }

  return summary
}

export function renderEnvFile({ apiKey, appId, serverUrl }) {
  if (!apiKey || !appId) throw new ProvisionError('cannot render an env file without key and app id')
  return [
    '# Svix outbound webhooks — generated by payments/scripts/svix-provision.mjs.',
    '# This file is gitignored. It is loaded by deploy/docker-compose.payments.yml',
    '# in addition to deploy/.env.payments.',
    `SVIX_API_KEY=${apiKey}`,
    `SVIX_APP_ID=${appId}`,
    `SVIX_SERVER_URL=${serverUrl}`,
    '',
  ].join('\n')
}

export async function writeEnvFile(path, values) {
  const target = resolve(path)
  await writeFile(target, renderEnvFile(values), { encoding: 'utf8', mode: 0o600 })
  try {
    await chmod(target, 0o600)
  } catch {
    // Windows/Podman bind mounts may not support chmod; the gitignore still applies.
  }
  return target
}

export function readEventTypes(jsonText) {
  const parsed = JSON.parse(jsonText)
  if (!Array.isArray(parsed)) throw new ProvisionError('event type file must contain an array')
  return parsed.map((entry) => ({
    name: String(entry.name || '').trim(),
    description: String(entry.description || '').trim(),
  })).filter((entry) => entry.name)
}

export function keyFromText(text) {
  const patterns = [
    /^\s*SVIX_(?:PROD_)?API_KEY\s*=\s*["']?([^\s"']+)/m,
    /^\s*Key:\s*["']?([^\s"']+)/m,
  ]
  for (const pattern of patterns) {
    const match = String(text || '').match(pattern)
    if (match) return match[1].trim()
  }
  return ''
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    apply: false,
    sendTest: false,
    json: false,
    appName: process.env.SVIX_APP_NAME || DEFAULT_APP_NAME,
    appId: process.env.SVIX_APP_ID || '',
    serverUrl: process.env.SVIX_SERVER_URL || process.env.SVIX_BASE_URL || DEFAULT_SERVER_URL,
    endpointUrl: process.env.SVIX_ENDPOINT_URL || '',
    endpointDescription: '',
    keyFile: process.env.SVIX_KEY_FILE || '',
    envFile: process.env.SVIX_ENV_FILE || DEFAULT_ENV_FILE,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) throw new ProvisionError(`${arg} needs a value`)
      i += 1
      return value
    }
    switch (arg) {
      case '--apply': args.apply = true; break
      case '--send-test': args.sendTest = true; break
      case '--json': args.json = true; break
      case '--help': case '-h': args.help = true; break
      case '--app-name': args.appName = next(); break
      case '--app-id': args.appId = next(); break
      case '--server-url': args.serverUrl = next(); break
      case '--endpoint': args.endpointUrl = next(); break
      case '--endpoint-description': args.endpointDescription = next(); break
      case '--key-file': args.keyFile = next(); break
      case '--env-file': args.envFile = next(); break
      case '--no-env-file': args.envFile = ''; break
      default: throw new ProvisionError(`unknown argument: ${arg}`)
    }
  }
  return args
}

const HELP = `
Provision the Svix application and event types for APInexGate.

  node payments/scripts/svix-provision.mjs [options]

Read-only plan (default):
  --app-name NAME        Application to find/create (default: APInexGate; env SVIX_APP_NAME)
  --app-id ID            Use this application instead of searching by name
  --server-url URL       Svix region (default: https://api.eu.svix.com; env SVIX_SERVER_URL)
  --key-file PATH        Read SVIX_API_KEY / "Key: ..." from a private file
  --json                 Machine-readable summary

Writes (explicit):
  --apply                Create missing application and event types
  --endpoint URL         Also create this endpoint on the application
  --send-test            Send exactly one synthetic order.paid message (billable, may reach endpoints)
  --env-file PATH        Write key/app/region to PATH (default: deploy/.env.svix, 0600)
  --no-env-file          Do not write an env file

The API key is never printed. Give --apply only after checking the plan.
`.trim()

async function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[svix] ${error.message}`)
    console.error(HELP)
    process.exit(2)
  }
  if (args.help) {
    console.log(HELP)
    return
  }

  let apiKey = String(process.env.SVIX_API_KEY || '').trim()
  if (!apiKey && args.keyFile) {
    apiKey = keyFromText(await readFile(resolve(args.keyFile), 'utf8'))
  }
  if (!apiKey) {
    console.error('[svix] SVIX_API_KEY is missing. Set it in the environment or pass --key-file.')
    process.exit(2)
  }

  const eventTypes = readEventTypes(await readFile(EVENT_TYPES_FILE, 'utf8'))
  const summary = await provisionSvix({
    apiKey,
    serverUrl: args.serverUrl,
    appName: args.appName,
    appId: args.appId,
    eventTypes,
    endpointUrl: args.endpointUrl,
    endpointDescription: args.endpointDescription,
    apply: args.apply,
    sendTest: args.sendTest,
  })

  if (args.apply && args.envFile && summary.app.id) {
    const target = await writeEnvFile(args.envFile, {
      apiKey,
      appId: summary.app.id,
      serverUrl: args.serverUrl,
    })
    summary.envFile = target
  }

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const mode = args.apply ? 'applied' : 'plan (read-only, use --apply to write)'
    console.log(`[svix] ${mode} — ${summary.serverUrl}`)
    console.log(`[svix] app: ${summary.app.name}${summary.app.id ? ` (${summary.app.id})` : ''}${summary.app.created ? ' created' : summary.app.exists ? ' exists' : ' would be created'}`)
    for (const [label, list] of [
      ['created', summary.eventTypes.created],
      ['kept', summary.eventTypes.kept],
      ['planned', summary.eventTypes.planned],
    ]) {
      if (list.length) console.log(`[svix] event types ${label}: ${list.join(', ')}`)
    }
    if (summary.endpoints.created.length) console.log(`[svix] endpoint created: ${summary.endpoints.created.map((e) => e.url).join(', ')}`)
    if (summary.endpoints.kept.length) console.log(`[svix] endpoint kept: ${summary.endpoints.kept.map((e) => e.url).join(', ')}`)
    if (summary.testMessage) console.log(`[svix] test message: ${summary.testMessage.id} (${summary.testMessage.eventId})`)
    if (summary.envFile) console.log(`[svix] env file written: ${summary.envFile}`)
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirectRun) {
  main().catch((error) => {
    console.error(`[svix] ${error.message}`)
    process.exit(1)
  })
}
