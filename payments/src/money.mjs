// Amount handling. Everything in the database is minor units (cents), input
// from the dashboard may be euros as a number or a "10,50" style string.

export class ValidationError extends Error {
  constructor(message, code = 'invalid_request') {
    super(message)
    this.name = 'ValidationError'
    this.code = code
    this.status = 400
  }
}

const AMOUNT_PATTERN = /^\d{1,5}([.,]\d{1,2})?$/

export function parseAmountToCents(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) throw new ValidationError('amount must be a positive number')
    const cents = Math.round(raw * 100)
    // Reject sub-cent input instead of silently rounding 10.999 to 11.00.
    if (Math.abs(raw * 100 - cents) > 1e-6) throw new ValidationError('amount supports at most two decimals')
    return cents
  }

  if (typeof raw === 'string') {
    const normalized = raw.trim().replace(',', '.')
    if (!AMOUNT_PATTERN.test(normalized)) {
      throw new ValidationError('amount must look like 10, 10.50 or 10,50')
    }
    return Math.round(Number(normalized) * 100)
  }

  throw new ValidationError('amount is required')
}

export function formatAmount(cents, currency) {
  return `${(cents / 100).toFixed(2)} ${currency}`
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

// Bucket key for per-address limits: normalized like the account, but never
// throwing — requests without a usable address skip the bucket instead.
export function canonicalEmail(raw) {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

export function normalizeEmail(raw) {
  const email = canonicalEmail(raw)
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new ValidationError('a valid email is required')
  }
  return email
}
