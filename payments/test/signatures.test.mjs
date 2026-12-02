import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

import {
  nowPaymentsSignature,
  sortDeep,
  verifyNowPaymentsSignature,
  verifyStripeSignature,
} from '../src/signatures.mjs'
import { normalizeEmail, parseAmountToCents } from '../src/money.mjs'

const STRIPE_SECRET = 'whsec_test_secret'

function stripeHeader(body, secret, timestamp) {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${digest}`
}

test('stripe: valid signature is accepted', () => {
  const now = 1_800_000_000
  const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' })
  const result = verifyStripeSignature({
    rawBody: body,
    header: stripeHeader(body, STRIPE_SECRET, now),
    secret: STRIPE_SECRET,
    nowSeconds: now,
  })
  assert.deepEqual(result, { ok: true })
})

test('stripe: Buffer bodies verify like strings', () => {
  const now = 1_800_000_000
  const body = '{"id":"evt_1"}'
  const result = verifyStripeSignature({
    rawBody: Buffer.from(body),
    header: stripeHeader(body, STRIPE_SECRET, now),
    secret: STRIPE_SECRET,
    nowSeconds: now,
  })
  assert.equal(result.ok, true)
})

test('stripe: a modified body fails', () => {
  const now = 1_800_000_000
  const body = '{"amount":1000}'
  const header = stripeHeader(body, STRIPE_SECRET, now)
  const result = verifyStripeSignature({
    rawBody: '{"amount":999999}',
    header,
    secret: STRIPE_SECRET,
    nowSeconds: now,
  })
  assert.deepEqual(result, { ok: false, reason: 'signature_mismatch' })
})

test('stripe: a stale timestamp is rejected (replay protection)', () => {
  const signatureTime = 1_800_000_000
  const body = '{"id":"evt_old"}'
  const result = verifyStripeSignature({
    rawBody: body,
    header: stripeHeader(body, STRIPE_SECRET, signatureTime),
    secret: STRIPE_SECRET,
    nowSeconds: signatureTime + 301,
  })
  assert.deepEqual(result, { ok: false, reason: 'timestamp_out_of_tolerance' })
})

test('stripe: v0-only headers are ignored, any matching v1 wins', () => {
  const now = 1_800_000_000
  const body = '{"id":"evt_multi"}'
  const good = stripeHeader(body, STRIPE_SECRET, now)
  const goodDigest = good.split('v1=')[1]

  const onlyV0 = verifyStripeSignature({
    rawBody: body,
    header: `t=${now},v0=${goodDigest}`,
    secret: STRIPE_SECRET,
    nowSeconds: now,
  })
  assert.deepEqual(onlyV0, { ok: false, reason: 'malformed_header' })

  const multi = verifyStripeSignature({
    rawBody: body,
    header: `t=${now},v1=${'0'.repeat(64)},v1=${goodDigest}`,
    secret: STRIPE_SECRET,
    nowSeconds: now,
  })
  assert.deepEqual(multi, { ok: true })
})

test('stripe: wrong secret and missing secret are reported', () => {
  const now = 1_800_000_000
  const body = '{"id":"evt_x"}'
  assert.deepEqual(
    verifyStripeSignature({
      rawBody: body,
      header: stripeHeader(body, 'whsec_other', now),
      secret: STRIPE_SECRET,
      nowSeconds: now,
    }),
    { ok: false, reason: 'signature_mismatch' },
  )
  assert.deepEqual(
    verifyStripeSignature({ rawBody: body, header: 't=1,v1=00', secret: '', nowSeconds: now }),
    { ok: false, reason: 'no_secret' },
  )
})

test('nowpayments: canonical form is deep-sorted JSON', () => {
  // Hand-written canonical string: keys sorted on every level, compact JSON,
  // slashes not escaped — exactly what the provider signs.
  const payload = { b: 2, a: { d: 4, c: 3 }, order_id: 'ord_1' }
  assert.equal(JSON.stringify(sortDeep(payload)), '{"a":{"c":3,"d":4},"b":2,"order_id":"ord_1"}')
})

test('nowpayments: signature matches an independently computed HMAC-SHA512', () => {
  const payload = { payment_status: 'finished', order_id: 'ord_1', b: 2, a: { d: 4, c: 3 } }
  const canonical = '{"a":{"c":3,"d":4},"b":2,"order_id":"ord_1","payment_status":"finished"}'
  const expected = createHmac('sha512', 'ipn_secret').update(canonical).digest('hex')
  assert.equal(nowPaymentsSignature(payload, 'ipn_secret'), expected)
  assert.deepEqual(verifyNowPaymentsSignature({ payload, header: expected, secret: 'ipn_secret' }), { ok: true })
})

test('nowpayments: URL slashes stay unescaped in the signed string', () => {
  const payload = { cancel_url: 'https://apinex.bond/pricing?payment=cancelled' }
  assert.equal(
    nowPaymentsSignature(payload, 'ipn_secret'),
    createHmac('sha512', 'ipn_secret')
      .update('{"cancel_url":"https://apinex.bond/pricing?payment=cancelled"}')
      .digest('hex'),
  )
})

test('nowpayments: tampered payload and missing header fail', () => {
  const payload = { payment_status: 'finished', order_id: 'ord_1' }
  const signature = nowPaymentsSignature(payload, 'ipn_secret')
  assert.deepEqual(
    verifyNowPaymentsSignature({ payload: { ...payload, order_id: 'ord_2' }, header: signature, secret: 'ipn_secret' }),
    { ok: false, reason: 'signature_mismatch' },
  )
  assert.deepEqual(verifyNowPaymentsSignature({ payload, header: undefined, secret: 'ipn_secret' }), {
    ok: false,
    reason: 'missing_signature',
  })
})

test('amounts: accepts comma and dot decimals, rejects sub-cent input', () => {
  assert.equal(parseAmountToCents('10,50'), 1050)
  assert.equal(parseAmountToCents('10.5'), 1050)
  assert.equal(parseAmountToCents(10), 1000)
  assert.equal(parseAmountToCents('0,99'), 99)
  assert.throws(() => parseAmountToCents('10.005'), /must look like/)
  assert.throws(() => parseAmountToCents(10.005), /two decimals/)
  assert.throws(() => parseAmountToCents('abc'), /must look like/)
  assert.throws(() => parseAmountToCents(0), /positive/)
})

test('email is trimmed and lowercased, invalid input rejected', () => {
  assert.equal(normalizeEmail('  Buyer@Example.COM '), 'buyer@example.com')
  assert.throws(() => normalizeEmail('not-an-email'), /valid email/)
  assert.throws(() => normalizeEmail(''), /valid email/)
})
