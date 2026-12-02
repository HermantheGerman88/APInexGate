// Internal ops alerts (Discord). Customers keep Svix unchanged — this is
// only a best-effort ping for failures a human must see: dispute-watch
// findings and svix_send_failed. Empty webhook URL = disabled, never throws.
//
// A Discord that cannot be reached is itself an ops problem: `onFailure` gets
// a fixed reason label so the caller can feed /metrics, and the log line says
// whether a retry happened. Otherwise the only trace of a dead alert path
// would be a log nobody scrapes.
const DISCORD_LIMIT = 2000
const FETCH_TIMEOUT_MS = 5000
// A 429 is a rate limit, not a broken alert: one retry after Discord's
// retry_after is worth it. Nothing else is retried — a 5xx, a timeout or an
// unreachable host fails on the first attempt, because a second try only
// doubles the load and delays the failure. The wait is capped so a missed
// ping never blocks its caller for long.
const MAX_RETRY_WAIT_MS = 2000
const FALLBACK_RETRY_WAIT_MS = 500

// These strings become a Prometheus label, so they are a closed set: no error
// text, no status codes that would blow up cardinality.
export const OPS_ALERT_FAILURE_REASONS = ['rate_limited', 'http_error', 'network', 'timeout']

function truncate(text) {
  const body = String(text || '').trim()
  if (body.length <= DISCORD_LIMIT) return body
  return `${body.slice(0, DISCORD_LIMIT - 15)}\n… (gekürzt)`
}

// Discord documents retry_after in the 429 body (seconds, may be fractional)
// and repeats it as a Retry-After header. Body first, header as fallback.
async function retryAfterMs(response) {
  if (typeof response?.json === 'function') {
    try {
      const body = await response.json()
      const seconds = Number(body?.retry_after)
      if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
    } catch {
      // Body is not the documented JSON — the header still carries the value.
    }
  }
  const header = Number(response?.headers?.get?.('retry-after'))
  if (Number.isFinite(header) && header >= 0) return Math.round(header * 1000)
  return FALLBACK_RETRY_WAIT_MS
}

function failureReason(error) {
  if (error?.status === 429) return 'rate_limited'
  if (error?.status) return 'http_error'
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout'
  return 'network'
}

export function createOpsAlerter({
  config,
  logger,
  fetchImpl,
  onFailure,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
  const webhookUrl = String(config?.discord?.webhookUrl || '').trim()
  const enabled = Boolean(webhookUrl)
  const fetchFn = fetchImpl || globalThis.fetch?.bind(globalThis) || null

  async function notify(text, { event } = {}) {
    if (!enabled || !fetchFn) return { sent: false, reason: 'disabled' }
    const content = truncate(text)
    if (!content) return { sent: false, reason: 'empty' }

    const post = () =>
      fetchFn(webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })

    let retried = false
    try {
      let response = await post()
      if (response?.status === 429) {
        retried = true
        await sleep(Math.min(await retryAfterMs(response), MAX_RETRY_WAIT_MS))
        response = await post()
      }
      if (!response?.ok) {
        throw Object.assign(new Error(`discord responded ${response?.status ?? '?'}`), {
          status: response?.status,
        })
      }
      return { sent: true }
    } catch (error) {
      const reason = failureReason(error)
      // Counting must never turn a failed alert into a thrown error.
      if (typeof onFailure === 'function') {
        try {
          const pending = onFailure(reason)
          // A rejected promise from an async counter is just as unhelpful as
          // a throw: swallow it instead of crashing the process.
          if (typeof pending?.catch === 'function') pending.catch(() => {})
        } catch {
          // ignore: the alert already failed, the caller stays untouched
        }
      }
      if (typeof logger?.error === 'function') {
        logger.error({
          event: 'discord_ops_failed',
          trigger: event || null,
          retried,
          reason,
          error: error?.message || String(error),
        })
      }
      return { sent: false, reason: 'send_failed' }
    }
  }

  return { enabled, notify }
}
