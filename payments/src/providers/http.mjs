// Shared HTTP plumbing for the provider adapters: the error class plus the
// read-text/check-status/parse-JSON sequence every provider call repeats.
// One place, so all call sites fail the same way.

export class ProviderError extends Error {
  constructor(provider, message, { status = 502, details = null } = {}) {
    super(message)
    this.name = 'ProviderError'
    this.provider = provider
    this.status = status
    this.code = 'provider_error'
    this.details = details
  }
}

// Reads the body once and turns transport failures and broken JSON into
// ProviderError. `action` names the call, e.g. 'Stripe checkout', so the
// message says what failed without each call site formatting it.
export async function readJsonBody(response, provider, action) {
  const text = await response.text()
  if (!response.ok) {
    throw new ProviderError(provider, `${action} failed with HTTP ${response.status}`, { details: text })
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ProviderError(provider, `${action} returned invalid JSON`)
  }
}
