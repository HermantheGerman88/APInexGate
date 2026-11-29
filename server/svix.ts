import { Svix } from 'svix'

// Outbound `order.paid` via Svix. Fail-open by design: without
// SVIX_API_KEY + SVIX_APP_ID the feature is disabled and crediting
// continues. A failed Svix call is logged and never throws, so a
// customer webhook can never block or roll back a booking.

export const ORDER_PAID_EVENT = 'order.paid' as const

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
    const svix = new Svix(apiKey)
    const message = await svix.message.create(appId, {
      eventType: ORDER_PAID_EVENT,
      payload: payload as unknown as Record<string, unknown>,
      ...(opts.eventId ? { eventId: svixEventId(opts.eventId) } : {}),
    })
    return { sent: true, reason: 'sent', messageId: (message as { id?: string })?.id ?? null }
  } catch (error) {
    console.error('[svix] order.paid send failed', error)
    return { sent: false, reason: 'send_failed', error: error instanceof Error ? error.message : String(error) }
  }
}

export function emitOrderPaidFireAndForget(
  payload: OrderPaidPayload,
  opts: { eventId?: string } = {},
): void {
  void emitOrderPaid(payload, opts).catch((error) => {
    console.error('[svix] order.paid fire-and-forget failed', error)
  })
}
