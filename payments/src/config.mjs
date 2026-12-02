// Configuration from the environment. Missing values fail loudly at startup:
// a silently disabled payment method costs money.

export function loadConfig(env = process.env) {
  const publicBaseUrl = stripSlash(env.PUBLIC_BASE_URL || 'https://apinex.bond')
  const webhookBaseUrl = stripSlash(env.WEBHOOK_BASE_URL || `${publicBaseUrl}/api/payments/webhooks`)

  const config = {
    port: Number(env.PAYMENTS_PORT || 8090),
    databaseUrl: (env.DATABASE_URL || '').trim(),
    apiToken: (env.PAYMENTS_API_TOKEN || '').trim(),
    // Separate token for the gateway: leaking it must not expose checkout or
    // order data. Empty disables the usage/balance endpoints.
    gatewayApiToken: (env.GATEWAY_API_TOKEN || '').trim(),
    // Idempotency namespace for usage events. Configuration, not request data:
    // a gateway that changes its self-reported name must not start a second
    // namespace and double-book every event.
    gatewayName: (env.GATEWAY_NAME || 'apinexgate').trim(),
    balanceGraceCents: Number(env.BALANCE_GRACE_CENTS || 0),
    lowBalanceCents: Number(env.LOW_BALANCE_CENTS || 500),
    usageMaxBatch: Number(env.USAGE_MAX_BATCH || 200),
    publicBaseUrl,
    webhookBaseUrl,
    successUrl: env.CHECKOUT_SUCCESS_URL || `${publicBaseUrl}/pricing?payment=success`,
    cancelUrl: env.CHECKOUT_CANCEL_URL || `${publicBaseUrl}/pricing?payment=cancelled`,
    currency: (env.CHECKOUT_CURRENCY || 'EUR').toUpperCase(),
    minAmountCents: Number(env.MIN_AMOUNT_CENTS || 500),
    maxAmountCents: Number(env.MAX_AMOUNT_CENTS || 50000),
    // Public purchase page: per-IP limits, per minute. The admin token route is
    // not limited — it is only reachable with the bearer token.
    publicCheckoutPerMinute: Number(env.PUBLIC_CHECKOUT_PER_MINUTE || 6),
    // Second bucket per email: distributed IPs must not flood one address with
    // pending orders. Deliberately lower than the per-IP limit.
    publicCheckoutPerEmailPerMinute: Number(env.PUBLIC_CHECKOUT_PER_EMAIL_PER_MINUTE || 3),
    publicStatusPerMinute: Number(env.PUBLIC_STATUS_PER_MINUTE || 120),
    // Window in which a second click reuses the open order instead of opening a
    // second provider session. Shorter than any Stripe/NOWPayments session.
    checkoutReuseSeconds: Number(env.CHECKOUT_REUSE_SECONDS || 900),
    stripe: {
      secretKey: (env.STRIPE_SECRET_KEY || '').trim(),
      webhookSecret: (env.STRIPE_WEBHOOK_SECRET || '').trim(),
      apiBase: stripSlash(env.STRIPE_API_BASE || 'https://api.stripe.com'),
      // Dispute fee Stripe bills per lost dispute (DE: 20 EUR). It never
      // arrives as a webhook, so bookRefund writes it as its own ledger row.
      // 0 disables the fee booking.
      disputeFeeCents: Number(env.STRIPE_DISPUTE_FEE_CENTS ?? 2000),
    },
    // Outbound customer webhooks. Both empty disables them; Svix signs the
    // messages and owns retries plus the delivery log (Standard Webhooks).
    svix: {
      apiKey: (env.SVIX_API_KEY || '').trim(),
      appId: (env.SVIX_APP_ID || '').trim(),
      // Region matters: a key sent to the wrong server answers 401/403. The
      // project keys are EU keys, so EU is the default (the SDK defaults to US).
      serverUrl: stripSlash((env.SVIX_SERVER_URL || 'https://api.eu.svix.com').trim()),
    },
    // Internal ops alerts (Discord webhook). Optional: empty disables them.
    discord: {
      webhookUrl: (env.DISCORD_OPS_WEBHOOK_URL || '').trim(),
    },
    nowpayments: {
      apiKey: (env.NOWPAYMENTS_API_KEY || '').trim(),
      ipnSecret: (env.NOWPAYMENTS_IPN_SECRET || '').trim(),
      email: (env.NOWPAYMENTS_EMAIL || '').trim(),
      password: (env.NOWPAYMENTS_PASSWORD || '').trim(),
      apiBase: stripSlash(env.NOWPAYMENTS_API_BASE || 'https://api.nowpayments.io'),
      payCurrency: (env.NOWPAYMENTS_PAY_CURRENCY || '').trim().toLowerCase(),
    },
  }

  const missing = []
  if (!config.databaseUrl) missing.push('DATABASE_URL')
  if (!config.apiToken) missing.push('PAYMENTS_API_TOKEN')
  if (!config.stripe.secretKey) missing.push('STRIPE_SECRET_KEY')
  if (!config.stripe.webhookSecret) missing.push('STRIPE_WEBHOOK_SECRET')
  if (!config.nowpayments.apiKey) missing.push('NOWPAYMENTS_API_KEY')
  if (!config.nowpayments.ipnSecret) missing.push('NOWPAYMENTS_IPN_SECRET')
  if (!config.nowpayments.email) missing.push('NOWPAYMENTS_EMAIL')
  if (!config.nowpayments.password) missing.push('NOWPAYMENTS_PASSWORD')
  if (missing.length) throw new Error(`missing environment variables: ${missing.join(', ')}`)

  // Wrong-but-present secrets fail silently (every webhook rejected, nothing
  // booked): `whsec_` prefix plus stub, live/test key plus stub, IPN secret
  // unlike the API key — deliberately loose (a real secret must never fail
  // here). Plausibility only.
  if (!/^sk_(live|test)_.{8,}$/.test(config.stripe.secretKey)) {
    throw new Error('STRIPE_SECRET_KEY must be a Stripe secret key (sk_live_… or sk_test_…)')
  }
  if (!/^whsec_.{8,}$/.test(config.stripe.webhookSecret)) {
    throw new Error('STRIPE_WEBHOOK_SECRET must be a Stripe endpoint secret (whsec_…)')
  }
  if (config.nowpayments.ipnSecret === config.nowpayments.apiKey) {
    throw new Error('NOWPAYMENTS_IPN_SECRET must differ from NOWPAYMENTS_API_KEY (copy-paste?)')
  }

  // Reject a malformed region at startup: the SDK's error on the first event
  // would arrive after customers are already waiting for notifications.
  try {
    new URL(config.svix.serverUrl)
  } catch {
    throw new Error('SVIX_SERVER_URL must be an absolute URL (e.g. https://api.eu.svix.com)')
  }

  // A key without an application id would fail on the first event instead of
  // at startup, after customers are already waiting for notifications.
  if (config.svix.apiKey && !config.svix.appId) {
    throw new Error('SVIX_APP_ID is required when SVIX_API_KEY is set')
  }

  if (!Number.isFinite(config.port) || config.port <= 0) throw new Error('PAYMENTS_PORT must be a port number')
  if (!(config.minAmountCents > 0) || !(config.maxAmountCents >= config.minAmountCents)) {
    throw new Error('MIN_AMOUNT_CENTS / MAX_AMOUNT_CENTS are inconsistent')
  }
  if (!/^[A-Z]{3}$/.test(config.currency)) throw new Error('CHECKOUT_CURRENCY must be a 3-letter code')
  for (const [name, value] of [
    ['PUBLIC_CHECKOUT_PER_MINUTE', config.publicCheckoutPerMinute],
    ['PUBLIC_CHECKOUT_PER_EMAIL_PER_MINUTE', config.publicCheckoutPerEmailPerMinute],
    ['PUBLIC_STATUS_PER_MINUTE', config.publicStatusPerMinute],
  ]) {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
  }
  if (!Number.isInteger(config.checkoutReuseSeconds) || config.checkoutReuseSeconds < 60 || config.checkoutReuseSeconds > 1800) {
    throw new Error('CHECKOUT_REUSE_SECONDS must be an integer between 60 and 1800')
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(config.gatewayName)) {
    throw new Error('GATEWAY_NAME must be 1-64 characters of [A-Za-z0-9._-]')
  }
  for (const [name, value] of [
    ['BALANCE_GRACE_CENTS', config.balanceGraceCents],
    ['LOW_BALANCE_CENTS', config.lowBalanceCents],
    ['USAGE_MAX_BATCH', config.usageMaxBatch],
    ['STRIPE_DISPUTE_FEE_CENTS', config.stripe.disputeFeeCents],
  ]) {
    if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`)
  }
  if (config.usageMaxBatch === 0) throw new Error('USAGE_MAX_BATCH must be at least 1')

  return config
}

function stripSlash(value) {
  return String(value).replace(/\/+$/, '')
}
