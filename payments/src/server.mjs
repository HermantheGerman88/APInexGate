// HTTP surface of the payments service. Plain node:http, no framework:
//
//   GET  /api/payments/health              liveness + provider status
//   POST /api/payments/checkout            Bearer PAYMENTS_API_TOKEN
//   GET  /api/payments/orders/:id          Bearer PAYMENTS_API_TOKEN
//   POST /api/payments/internal/usage      Bearer GATEWAY_API_TOKEN, idempotent
//   GET  /api/payments/internal/balance    Bearer GATEWAY_API_TOKEN, spend gate
//   POST /api/payments/public/checkout     public purchase page, rate limited
//   GET  /api/payments/public/orders/:id   narrow status for the buyer
//   POST /api/payments/webhooks/stripe     Stripe-Signature
//   POST /api/payments/webhooks/nowpayments x-nowpayments-sig

import { createServer } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Pool } from 'pg'

import { loadConfig } from './config.mjs'
import { createRepository } from './db.mjs'
import { ValidationError, canonicalEmail } from './money.mjs'
import { createPaymentsService } from './service.mjs'
import { createRateLimiter } from './rate-limit.mjs'
import { createMetrics } from './metrics.mjs'
import { createStripeProvider } from './providers/stripe.mjs'
import { createNowPaymentsProvider } from './providers/nowpayments.mjs'
import { createWebhookDispatcher } from './webhooks.mjs'
import { createOpsAlerter } from './opsAlerts.mjs'
import { SchemaOutdatedError, assertSchemaHead } from './bootCheck.mjs'

const JSON_LIMIT_BYTES = 32 * 1024
const WEBHOOK_LIMIT_BYTES = 256 * 1024
const USAGE_LIMIT_BYTES = 1024 * 1024
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const defaultLogger = {
  info: (fields) => console.log(JSON.stringify({ level: 'info', ...fields })),
  error: (fields) => console.error(JSON.stringify({ level: 'error', ...fields })),
}

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(payload))
  res.end(payload)
}

function fail(res, status, code, message) {
  send(res, status, { error: { code, message } })
}

function authorized(req, expectedToken) {
  const header = req.headers.authorization || ''
  const match = /^Bearer (.+)$/.exec(header)
  if (!match) return false
  const provided = Buffer.from(match[1])
  const expected = Buffer.from(expectedToken)
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

// Behind the reverse proxy the trustworthy entry is the last one: a client can
// send its own X-Forwarded-For, and the proxy appends the address it saw. Taking
// the first entry would let anyone reset the rate-limit key per request.
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const hops = forwarded.split(',')
    return hops[hops.length - 1].trim()
  }
  return req.socket.remoteAddress || 'unknown'
}

async function readBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const error = new Error('request body too large')
      error.status = 413
      error.code = 'body_too_large'
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function parseJson(rawBody) {
  try {
    return JSON.parse(rawBody.toString('utf8'))
  } catch {
    throw new ValidationError('body must be valid JSON', 'invalid_json')
  }
}

export function createRequestHandler({ config, service, providers, db, logger = defaultLogger, metrics = createMetrics() }) {
  const checkoutLimiter = createRateLimiter({ max: config.publicCheckoutPerMinute ?? 6 })
  // A second bucket on the address: rotating IPs must not create a flood of
  // pending orders for one account. Lower than the IP limit on purpose.
  const checkoutEmailLimiter = createRateLimiter({ max: config.publicCheckoutPerEmailPerMinute ?? 3 })
  const statusLimiter = createRateLimiter({ max: config.publicStatusPerMinute ?? 120 })
  // Counts one checkout attempt without changing the error path: the outer
  // catch still formats the response.
  async function countedCheckout(start, body) {
    try {
      const result = await start(body)
      metrics.countCheckout(result.provider, result.reused ? 'reused' : 'created')
      return result
    } catch (error) {
      metrics.countCheckout(typeof body?.provider === 'string' ? body.provider : 'unknown', 'failed')
      throw error
    }
  }

  // Same for webhooks: the outer catch still formats the response.
  async function countedWebhook(providerId, input) {
    try {
      const outcome = await service.handleWebhook(providerId, input)
      metrics.countWebhook(providerId, outcome.result)
      return outcome
    } catch (error) {
      metrics.countWebhook(providerId, 'rejected')
      throw error
    }
  }

  // Same for usage: count the batches where clamping engaged, without
  // touching the gateway contract — the response body is unchanged.
  async function countedUsage(body) {
    const result = await service.ingestUsage(body)
    if (result.unbilledCents > 0) metrics.countUsageClamped(config.gatewayName || 'apinexgate')
    return result
  }

  return async function handle(req, res) {
    const startedAt = Date.now()
    const requestId = randomUUID()
    let status = 500
    const url = new URL(req.url || '/', 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/'

    res.setHeader('x-request-id', requestId)
    res.setHeader('cache-control', 'no-store')

    // Single shape for every 429: header for honest clients, status for logs.
    function limited(message) {
      res.setHeader('retry-after', '60')
      status = 429
      return fail(res, 429, 'rate_limited', message)
    }

    try {
      if (req.method === 'GET' && path === '/api/payments/health') {
        let database = 'down'
        try {
          await db.query('select 1')
          database = 'up'
        } catch {
          database = 'down'
        }
        status = database === 'up' ? 200 : 503
        return send(res, status, {
          status: database === 'up' ? 'ok' : 'degraded',
          database,
          providers: Object.keys(providers),
        })
      }

      // Unauthenticated like /health, aggregates only (no emails, no order
      // details). Prometheus scrapes this; Caddy already forwards the path.
      if (req.method === 'GET' && path === '/api/payments/metrics') {
        try {
          const text = await metrics.render(db)
          res.statusCode = 200
          res.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8')
          res.setHeader('content-length', Buffer.byteLength(text))
          status = 200
          return res.end(text)
        } catch (error) {
          logger.error({ event: 'metrics_failed', requestId, error: error.message })
          status = 503
          return fail(res, 503, 'metrics_unavailable', 'could not collect metrics')
        }
      }

      if (path === '/api/payments/internal/usage') {
        if (!config.gatewayApiToken) {
          status = 503
          return fail(res, 503, 'usage_disabled', 'set GATEWAY_API_TOKEN to enable usage billing')
        }
        if (req.method !== 'POST') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use POST')
        }
        if (!authorized(req, config.gatewayApiToken)) {
          status = 401
          return fail(res, 401, 'unauthorized', 'missing or wrong gateway token')
        }
        const body = parseJson(await readBody(req, USAGE_LIMIT_BYTES))
        const result = await countedUsage(body)
        status = 200
        return send(res, 200, result)
      }

      if (path === '/api/payments/internal/balance') {
        if (!config.gatewayApiToken) {
          status = 503
          return fail(res, 503, 'usage_disabled', 'set GATEWAY_API_TOKEN to enable the balance gate')
        }
        if (req.method !== 'GET') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use GET')
        }
        if (!authorized(req, config.gatewayApiToken)) {
          status = 401
          return fail(res, 401, 'unauthorized', 'missing or wrong gateway token')
        }
        // Unknown accounts come back as a zero, blocked balance — never as 404,
        // so a gateway cannot treat "not registered" as "no limits".
        const balance = await service.getBalance({
          email: url.searchParams.get('email'),
          userId: url.searchParams.get('userId'),
        })
        status = 200
        return send(res, 200, balance)
      }

      if (path === '/api/payments/public/checkout') {
        if (req.method !== 'POST') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use POST')
        }
        if (!checkoutLimiter(`checkout:${clientIp(req)}`)) {
          return limited('too many checkout attempts, try again in a minute')
        }
        const body = parseJson(await readBody(req, JSON_LIMIT_BYTES))
        const emailKey = canonicalEmail(body.email)
        if (emailKey && !checkoutEmailLimiter(`checkout-email:${emailKey}`)) {
          return limited('too many checkout attempts for this address, try again in a minute')
        }
        const result = await countedCheckout((input) => service.startPublicCheckout(input), body)
        status = 201
        return send(res, 201, result)
      }

      if (path.startsWith('/api/payments/public/orders/')) {
        if (req.method !== 'GET') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use GET')
        }
        if (!statusLimiter(`status:${clientIp(req)}`)) {
          return limited('too many status requests, try again in a minute')
        }
        const orderId = path.slice('/api/payments/public/orders/'.length)
        if (!UUID_PATTERN.test(orderId)) {
          status = 400
          return fail(res, 400, 'invalid_order_id', 'order id must be a UUID')
        }
        const order = await service.getPublicOrder(orderId)
        if (!order) {
          status = 404
          return fail(res, 404, 'order_not_found', 'no such order')
        }
        status = 200
        return send(res, 200, order)
      }

      if (path === '/api/payments/checkout') {
        if (req.method !== 'POST') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use POST')
        }
        if (!authorized(req, config.apiToken)) {
          status = 401
          return fail(res, 401, 'unauthorized', 'missing or wrong bearer token')
        }
        const body = parseJson(await readBody(req, JSON_LIMIT_BYTES))
        const result = await countedCheckout((input) => service.startCheckout(input), body)
        status = 201
        return send(res, 201, result)
      }

      if (path.startsWith('/api/payments/orders/')) {
        if (req.method !== 'GET') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use GET')
        }
        if (!authorized(req, config.apiToken)) {
          status = 401
          return fail(res, 401, 'unauthorized', 'missing or wrong bearer token')
        }
        const orderId = path.slice('/api/payments/orders/'.length)
        if (!UUID_PATTERN.test(orderId)) {
          status = 400
          return fail(res, 400, 'invalid_order_id', 'order id must be a UUID')
        }
        const order = await service.getOrder(orderId)
        if (!order) {
          status = 404
          return fail(res, 404, 'order_not_found', 'no such order')
        }
        status = 200
        return send(res, 200, order)
      }

      if (path.startsWith('/api/payments/webhooks/')) {
        if (req.method !== 'POST') {
          status = 405
          return fail(res, 405, 'method_not_allowed', 'use POST')
        }
        const providerId = path.slice('/api/payments/webhooks/'.length)
        if (!providers[providerId]) {
          status = 404
          return fail(res, 404, 'unknown_provider', `no webhook endpoint for '${providerId}'`)
        }
        const rawBody = await readBody(req, WEBHOOK_LIMIT_BYTES)
        const payload = parseJson(rawBody)
        const outcome = await countedWebhook(providerId, { rawBody, payload, headers: req.headers })
        status = 200
        return send(res, 200, { received: true, ...outcome })
      }

      status = 404
      return fail(res, 404, 'not_found', 'unknown route')
    } catch (error) {
      status = error.status || 500
      if (status >= 500) {
        logger.error({ event: 'request_failed', requestId, method: req.method, path, error: error.message })
        return fail(res, status, error.code || 'internal_error', 'request failed')
      }
      return fail(res, status, error.code || 'bad_request', error.message)
    } finally {
      logger.info({
        event: 'request',
        requestId,
        method: req.method,
        path,
        status,
        durationMs: Date.now() - startedAt,
      })
    }
  }
}

export function createAppServer(deps) {
  const handler = createRequestHandler(deps)
  return createServer((req, res) => {
    handler(req, res).catch((error) => {
      deps.logger?.error?.({ event: 'unhandled', error: error.message })
      if (!res.headersSent) fail(res, 500, 'internal_error', 'request failed')
      else res.end()
    })
  })
}

export async function start() {
  const config = loadConfig()
  const pool = new Pool({ connectionString: config.databaseUrl, max: 5 })
  // Fail fast instead of failing inside a payment: a forgotten migration would
  // otherwise surface as a 500 on the first dispute, hours later.
  try {
    const schema = await assertSchemaHead({ db: pool })
    defaultLogger.info({ event: 'schema_ok', head: schema.head })
  } catch (error) {
    if (!(error instanceof SchemaOutdatedError)) throw error
    defaultLogger.error({
      event: 'schema_outdated',
      head: error.head,
      appliedMax: error.appliedMax,
      missingTable: error.missingTable,
    })
    console.error(error.message)
    await pool.end().catch(() => {})
    process.exit(1)
  }
  const repo = createRepository(pool)
  const providers = {
    stripe: createStripeProvider({
      secretKey: config.stripe.secretKey,
      webhookSecret: config.stripe.webhookSecret,
      apiBase: config.stripe.apiBase,
    }),
    nowpayments: createNowPaymentsProvider({
      apiKey: config.nowpayments.apiKey,
      ipnSecret: config.nowpayments.ipnSecret,
      apiBase: config.nowpayments.apiBase,
      payCurrency: config.nowpayments.payCurrency,
      email: config.nowpayments.email,
      password: config.nowpayments.password,
    }),
  }
  // Process-local counters (like the rate limiters): a restart resets them.
  // Shared by the request handler and the ops alerter, so a Discord ping that
  // fails lands on /metrics instead of only in the log.
  const metrics = createMetrics()
  // Outbound customer webhooks: empty SVIX_API_KEY disables them without
  // blocking payments (SVIX_APP_ID pairs with the key).
  const webhooks = createWebhookDispatcher({ config, logger: defaultLogger })
  const opsAlerts = createOpsAlerter({
    config,
    logger: defaultLogger,
    onFailure: (reason) => metrics.countOpsAlertFailure(reason),
  })
  const service = createPaymentsService({ config, repo, providers, logger: defaultLogger, webhooks, opsAlerts })
  const server = createAppServer({ config, service, providers, db: pool, logger: defaultLogger, metrics })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, '0.0.0.0', resolve)
  })
  defaultLogger.info({
    event: 'started',
    port: config.port,
    providers: Object.keys(providers),
    outboundWebhooks: webhooks.enabled ? 'svix' : 'disabled',
  })

  const shutdown = async (signal) => {
    defaultLogger.info({ event: 'shutdown', signal })
    server.close()
    await pool.end().catch(() => {})
    process.exit(0)
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invokedDirectly) {
  start().catch((error) => {
    defaultLogger.error({ event: 'startup_failed', error: error.message })
    process.exit(1)
  })
}
