// Business logic: create a pending order + provider checkout, and apply
// verified webhook events to the order and the prepaid credit ledger.

import { ValidationError, formatAmount, normalizeEmail, parseAmountToCents } from './money.mjs'
import { keyEventFor } from './webhooks.mjs'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CLIENT_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/
// No single request should ever cost four figures of euros; a higher number is
// a gateway bug and must fail loudly instead of emptying a wallet.
const MAX_USAGE_AMOUNT_CENTS = 1_000_000

function log(logger, level, fields) {
  const sink = logger?.[level]
  if (typeof sink === 'function') sink.call(logger, fields)
}

// Stripe and NOWPayments only echo their own ids, so the order id has to be
// part of the return URL we hand them. `{order_id}` in CHECKOUT_SUCCESS_URL /
// CHECKOUT_CANCEL_URL is replaced once the order exists; URLs without the
// placeholder behave exactly as before.
function withOrderId(url, orderId) {
  return String(url).replaceAll('{order_id}', orderId)
}

export function createPaymentsService({ config, repo, providers, logger, webhooks, opsAlerts }) {
  function providerFor(id) {
    const provider = providers[id]
    if (!provider) throw new ValidationError(`unknown provider '${id}'`, 'unknown_provider')
    return provider
  }

  function normalizeClientKey(value) {
    if (value === undefined || value === null || value === '') return null
    if (typeof value !== 'string' || !CLIENT_KEY_PATTERN.test(value)) {
      throw new ValidationError('clientKey must be 8-128 characters of [A-Za-z0-9._:-]', 'invalid_client_key')
    }
    return value
  }

  function clientKeyConflict(message) {
    return new ValidationError(message, 'client_key_conflict')
  }

  function checkoutResult(order, providerId, reused) {
    return {
      orderId: order.id,
      userId: order.user_id ?? order.userId,
      provider: providerId,
      amountCents: Number(order.amount_cents),
      currency: order.currency,
      checkoutUrl: order.checkout_url ?? null,
      reused,
    }
  }

  // Reuse means "return the order that exists", never "open a second provider
  // session". If the first request is still talking to the provider, wait for
  // its checkout URL instead of creating a second invoice.
  async function reuseOrder(order, providerId, { email, amountCents }) {
    if (order.email && order.email.toLowerCase() !== email) {
      throw clientKeyConflict('clientKey belongs to another email address')
    }
    if (Number(order.amount_cents) !== amountCents) {
      throw clientKeyConflict('clientKey was already used for a different amount')
    }
    let checkoutUrl = order.checkout_url ?? null
    for (let attempt = 0; !checkoutUrl && order.status === 'pending' && attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const state = await repo.getCheckoutState(order.id)
      if (!state) break
      order.status = state.status
      checkoutUrl = state.checkout_url ?? null
    }
    return checkoutResult({ ...order, checkout_url: checkoutUrl }, providerId, true)
  }

  async function startCheckout(input = {}) {
    const provider = providerFor(input.provider)

    const amountCents = Number.isInteger(input.amountCents)
      ? input.amountCents
      : parseAmountToCents(input.amount)
    if (amountCents < config.minAmountCents || amountCents > config.maxAmountCents) {
      throw new ValidationError(
        `amount must be between ${formatAmount(config.minAmountCents, config.currency)} and ${formatAmount(config.maxAmountCents, config.currency)}`,
        'amount_out_of_range',
      )
    }

    const email = normalizeEmail(input.email)
    const clientKey = normalizeClientKey(input.clientKey)
    const reuseWindowMs = config.checkoutReuseSeconds * 1000

    let existing = clientKey
      ? await repo.getOrderByClientKey(clientKey)
      : await repo.findReusableOrder({
          email,
          provider: provider.id,
          amountCents,
          maxAgeSeconds: config.checkoutReuseSeconds,
        })

    // A dead attempt (provider error, expired session, or an order older than
    // the window) must not block its key forever; the buyer may try again.
    if (existing) {
      const ageMs = Date.now() - new Date(existing.created_at).getTime()
      const stale = Number.isFinite(ageMs) && ageMs > reuseWindowMs
      if (existing.status === 'failed' || existing.status === 'expired' || (stale && existing.status === 'pending')) {
        await repo.releaseClientKey(existing.id)
        existing = null
      }
    }
    if (existing) return reuseOrder(existing, provider.id, { email, amountCents })

    const order = await repo.createOrder({
      email,
      provider: provider.id,
      amountCents,
      currency: config.currency,
      metadata: { source: typeof input.source === 'string' ? input.source.slice(0, 64) : 'api' },
      clientKey,
    })
    // Another request with the same key won the insert race.
    if (order.reused) return reuseOrder(order, provider.id, { email, amountCents })

    const description = `APInex credit ${formatAmount(amountCents, config.currency)}`
    try {
      const checkout = await provider.createCheckout({
        orderId: order.id,
        amountCents,
        currency: config.currency,
        email,
        description,
        successUrl: withOrderId(config.successUrl, order.id),
        cancelUrl: withOrderId(config.cancelUrl, order.id),
        webhookUrl: `${config.webhookBaseUrl}/${provider.id}`,
      })
      await repo.attachCheckout(order.id, checkout.providerOrderId, checkout.checkoutUrl)
      return {
        orderId: order.id,
        userId: order.userId,
        provider: provider.id,
        amountCents,
        currency: config.currency,
        checkoutUrl: checkout.checkoutUrl,
        reused: false,
      }
    } catch (error) {
      // Keep the failed attempt visible in the admin mask instead of leaving
      // a zombie "pending" order when the provider rejects the request.
      await repo.setOrderStatus(order.id, 'failed').catch(() => {})
      log(logger, 'error', {
        event: 'checkout_failed',
        provider: provider.id,
        orderId: order.id,
        error: error.message,
      })
      throw error
    }
  }

  // Browser-facing variant of startCheckout: no token, no internal ids. The
  // caller is the public purchase page, so `source` is fixed instead of
  // accepted from the request.
  async function startPublicCheckout(input = {}) {
    const result = await startCheckout({
      provider: input.provider,
      email: input.email,
      amountCents: input.amountCents,
      amount: input.amount,
      clientKey: input.clientKey,
      source: 'web',
    })
    const { userId: _userId, ...publicResult } = result
    return publicResult
  }

  function normalizeUsageEvent(input, index) {
    const where = `usage event ${index}`
    if (!input || typeof input !== 'object') {
      throw new ValidationError(`${where} must be an object`, 'invalid_usage_event')
    }
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : ''
    if (!requestId || requestId.length > 200) {
      throw new ValidationError(`${where}: requestId is required (max 200 chars)`, 'invalid_usage_event')
    }
    if (!Number.isInteger(input.amountCents) || input.amountCents < 0 || input.amountCents > MAX_USAGE_AMOUNT_CENTS) {
      throw new ValidationError(
        `${where}: amountCents must be an integer between 0 and ${MAX_USAGE_AMOUNT_CENTS}`,
        'invalid_usage_event',
      )
    }
    const optionalCount = (name) => {
      const value = input[name]
      if (value === undefined || value === null) return null
      if (!Number.isInteger(value) || value < 0) {
        throw new ValidationError(`${where}: ${name} must be a non-negative integer`, 'invalid_usage_event')
      }
      return value
    }
    return {
      requestId,
      email: normalizeEmail(input.email),
      amountCents: input.amountCents,
      model: typeof input.model === 'string' ? input.model.slice(0, 128) : null,
      inputTokens: optionalCount('inputTokens'),
      outputTokens: optionalCount('outputTokens'),
    }
  }

  // Gateway-facing: batch of billable requests. Idempotent per request id, so
  // the gateway may retry a batch after a timeout without double-charging.
  async function ingestUsage(input = {}) {
    const events = Array.isArray(input.events) ? input.events : null
    if (!events || events.length === 0) {
      throw new ValidationError('events must be a non-empty array', 'invalid_usage_batch')
    }
    if (events.length > config.usageMaxBatch) {
      throw new ValidationError(`at most ${config.usageMaxBatch} events per batch`, 'usage_batch_too_large')
    }
    const normalized = events.map(normalizeUsageEvent)
    // The namespace is configuration, not request data: a typo in the body must
    // not open a second idempotency namespace and bill every event twice.
    return repo.ingestUsage({ gateway: config.gatewayName || 'apinexgate', events: normalized })
  }

  // The gate the gateway asks before a request. `blocked` is the only field it
  // has to honour; the rest is for headers, UI hints and logs.
  async function getBalance({ email, userId } = {}) {
    let normalizedEmail = null
    let normalizedUserId = null
    if (userId !== undefined && userId !== null) {
      if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) {
        throw new ValidationError('userId must be a UUID', 'invalid_user_id')
      }
      normalizedUserId = userId
    } else if (email !== undefined && email !== null) {
      normalizedEmail = normalizeEmail(email)
    } else {
      throw new ValidationError('email or userId is required', 'invalid_balance_query')
    }

    const topUpUrl = `${config.publicBaseUrl}/credit`
    const account = await repo.getBalance({ email: normalizedEmail, userId: normalizedUserId })
    // An unknown account must not be a free pass. Answer like a zero balance so
    // a gateway that does not special-case 404 still blocks.
    if (!account) {
      return {
        userId: null,
        balanceCents: 0,
        currency: config.currency,
        blocked: true,
        lowBalance: false,
        known: false,
        topUpUrl,
      }
    }

    const blocked = account.balanceCents <= -config.balanceGraceCents
    return {
      userId: account.userId,
      balanceCents: account.balanceCents,
      currency: config.currency,
      blocked,
      lowBalance: !blocked && account.balanceCents < config.lowBalanceCents,
      known: true,
      topUpUrl,
    }
  }

  async function handleWebhook(providerId, { rawBody, payload, headers }) {
    const provider = providerFor(providerId)
    const verification = provider.verifyWebhook({ rawBody, payload, headers })
    if (!verification.ok) {
      const error = new Error(`webhook signature rejected (${verification.reason})`)
      error.status = 400
      error.code = 'invalid_signature'
      throw error
    }

    const event = provider.normalizeEvent(payload)
    if (!event.eventId) {
      throw new ValidationError('webhook without a usable event id', 'invalid_event')
    }

    // The Stripe dispute fee (booked by bookRefund for chargebacks) is an
    // internal cost: the customer webhook keeps reporting the reversed
    // credit, never the fee.
    const common = {
      provider: provider.id,
      eventId: event.eventId,
      eventType: event.eventType || 'unknown',
      orderId: event.orderId,
      providerPaymentId: event.providerPaymentId,
      payload,
      disputeFeeCents: Number(config.stripe.disputeFeeCents ?? 0) || 0,
    }
    const outcome = ['refund', 'chargeback', 'reinstated'].includes(event.kind)
      ? await repo.applyRefund({
          ...common,
          kind: event.kind,
          refundTotalCents: event.refundTotalCents,
        })
      : await repo.applyEvent({
          ...common,
          kind: event.kind,
          crypto: event.crypto,
        })

    log(logger, 'info', {
      event: 'webhook_applied',
      provider: provider.id,
      type: event.eventType,
      orderId: event.orderId,
      result: outcome.result,
    })

    // Best-effort notification: Svix owns retries and the delivery log, and a
    // failed send never rolls back the booking above.
    if (webhooks?.enabled) {
      // The paid outcome carries no amount; read the order once so the customer
      // webhook says what was credited.
      const order = outcome.result === 'paid' && event.orderId
        ? await repo.getOrder(event.orderId).catch(() => null)
        : null
      const keyEvent = keyEventFor({ provider: provider.id, event, outcome, order })
      if (keyEvent) {
        const sent = await webhooks.send(keyEvent.eventType, keyEvent.payload, { eventId: keyEvent.eventId })
        // Internal ops ping only: customers keep Svix, Discord never blocks.
        if (!sent.sent && sent.reason === 'send_failed' && opsAlerts?.enabled) {
          void opsAlerts.notify(`Svix send failed: ${keyEvent.eventType} order ${event.orderId ?? '?'} provider ${provider.id}`, { event: 'svix_send_failed' }).catch(() => {})
        }
        log(logger, 'info', {
          event: 'webhook_dispatched',
          provider: provider.id,
          eventType: keyEvent.eventType,
          orderId: event.orderId,
          delivered: sent.sent,
          messageId: sent.messageId,
          reason: sent.reason,
        })
      }
    }
    return outcome
  }

  return {
    startCheckout,
    startPublicCheckout,
    ingestUsage,
    getBalance,
    handleWebhook,
    getOrder: (orderId) => repo.getOrder(orderId),
    getPublicOrder: (orderId) => repo.getPublicOrder(orderId),
  }
}
