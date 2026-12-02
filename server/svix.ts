import { Svix } from 'svix'

// Outbound `order.paid` via Svix. Fail-open by design: without
// SVIX_API_KEY + SVIX_APP_ID the feature is disabled and crediting
// continues. A failed Svix call is logged and never throws, so a
// customer webhook can never block or roll back a booking.

export const ORDER_PAID_EVENT = 'order.paid' as const

// Short timeout so invalid/dummy keys fail fast instead of hanging
// the request. Gutschrift bleibt unbeeinflusst (fail-open).
const SVIX_TIMEOUT_MS = 8000

// Region matters: a key sent to the wrong server answers 401/403. The project
// keys are EU keys, so EU is the default (the SDK defaults to US).
function svixServerUrl(): string {
  return String(process.env.SVIX_SERVER_URL || 'https://api.eu.svix.com').trim()
}

export type OrderPaidPayload = {
  provider: string
  kind: 'topup' | 'subscription' | 'rpm'
  orderId: string
  userId: string
  amountCents: number
  currency?: string | null
  providerPaymentId?: string | null
  occurredAt: string
}

function svixConfig() {
  const apiKey = String(process.env.SVIX_API_KEY || '').trim()
  const appId = String(process.env.SVIX_APP_ID || '').trim()
  return { apiKey, appId, enabled: Boolean(apiKey && appId) }
}

export function isSvixEnabled(): boolean {
  return svixConfig().enabled
}

// Svix rejects event ids containing '.', provider refs may contain one.
function svixEventId(eventId: string): string {
  return String(eventId).replaceAll('.', '_').slice(0, 256)
}

export async function emitOrderPaid(
  payload: OrderPaidPayload,
  opts: { eventId?: string } = {},
): Promise<{ sent: boolean; reason: string; messageId?: string | null; error?: string }> {
  const { apiKey, appId, enabled } = svixConfig()
  if (!enabled) return { sent: false, reason: 'disabled' }
  try {
    const svix = new Svix(apiKey, { serverUrl: svixServerUrl(), requestTimeout: SVIX_TIMEOUT_MS })
    const send = svix.message.create(appId, {
      eventType: ORDER_PAID_EVENT,
      payload: payload as unknown as Record<string, unknown>,
      ...(opts.eventId ? { eventId: svixEventId(opts.eventId) } : {}),
    })
    const timeout = new Promise<never>((_, reject) => {
      const timer: ReturnType<typeof globalThis.setTimeout> = globalThis.setTimeout(
        () => reject(new Error('svix timeout after ' + String(SVIX_TIMEOUT_MS) + 'ms')),
        SVIX_TIMEOUT_MS,
      )
      const unref = (timer as unknown as { unref?: unknown }).unref
      if (typeof unref === 'function') (unref as () => void).call(timer)
    })
    const message = (await Promise.race([send, timeout])) as { id?: string }
    return { sent: true, reason: 'sent', messageId: message?.id ?? null }
  } catch (error) {
    console.error('[svix] order.paid send failed', error)
    return { sent: false, reason: 'send_failed', error: error instanceof Error ? error.message : String(error) }
  }
}

export function emitOrderPaidFireAndForget(
  payload: OrderPaidPayload,
  opts: { eventId?: string } = {},
): void {
  // emitOrderPaid never throws (it catches internally), so no .catch needed.
  void emitOrderPaid(payload, opts)
}
