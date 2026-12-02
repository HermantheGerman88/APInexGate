// Signature verification for provider webhooks. Both verifiers return
// { ok, reason } instead of throwing, so the caller can log the reason without
// leaking it to the provider.

import { createHmac, timingSafeEqual } from 'node:crypto'

export function hmacHex(algorithm, secret, payload) {
  return createHmac(algorithm, secret).update(payload, 'utf8').digest('hex')
}

function safeEqualHex(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false
  const a = Buffer.from(expected, 'hex')
  const b = Buffer.from(received.trim(), 'hex')
  if (a.length === 0 || a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// --- Stripe ---------------------------------------------------------------
// Header: "t=1492774577,v1=<hex>[,v1=<hex>][,v0=...]"
// Signed payload: `${t}.${rawBody}`, HMAC-SHA256 with the endpoint secret.
// Docs: https://docs.stripe.com/webhooks (5 minute default tolerance).

export function parseStripeSignatureHeader(header) {
  const parsed = { t: null, v1: [] }
  for (const entry of String(header || '').split(',')) {
    const separator = entry.indexOf('=')
    if (separator < 0) continue
    const key = entry.slice(0, separator).trim()
    const value = entry.slice(separator + 1).trim()
    if (key === 't' && parsed.t === null) parsed.t = value
    // Only v1 authenticates; v0 is a sandbox debugging scheme and must be ignored.
    else if (key === 'v1') parsed.v1.push(value)
  }
  return parsed
}

export function verifyStripeSignature({
  rawBody,
  header,
  secret,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  if (!secret) return { ok: false, reason: 'no_secret' }
  const { t, v1 } = parseStripeSignatureHeader(header)
  if (t === null || v1.length === 0) return { ok: false, reason: 'malformed_header' }

  const timestamp = Number(t)
  if (!Number.isInteger(timestamp)) return { ok: false, reason: 'bad_timestamp' }
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return { ok: false, reason: 'timestamp_out_of_tolerance' }
  }

  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')
  const expected = hmacHex('sha256', secret, `${t}.${body}`)
  return v1.some((signature) => safeEqualHex(expected, signature))
    ? { ok: true }
    : { ok: false, reason: 'signature_mismatch' }
}

// --- NOWPayments ----------------------------------------------------------
// Header: x-nowpayments-sig
// Signature: HMAC-SHA512 (hex) over JSON.stringify(deep-key-sorted payload),
// keyed with the IPN secret. The body must be parsed first; re-serialising it
// sorted is what the provider signs.

export function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value && typeof value === 'object') {
    const sorted = {}
    for (const key of Object.keys(value).sort()) sorted[key] = sortDeep(value[key])
    return sorted
  }
  return value
}

export function nowPaymentsSignature(payload, secret) {
  return hmacHex('sha512', String(secret).trim(), JSON.stringify(sortDeep(payload)))
}

export function verifyNowPaymentsSignature({ payload, header, secret }) {
  if (!secret) return { ok: false, reason: 'no_secret' }
  if (!header) return { ok: false, reason: 'missing_signature' }
  const expected = nowPaymentsSignature(payload, secret)
  return safeEqualHex(expected, String(header))
    ? { ok: true }
    : { ok: false, reason: 'signature_mismatch' }
}
