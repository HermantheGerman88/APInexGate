import { useEffect, useMemo, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import type { Locale } from '@/i18n/config'

// Public purchase island. It talks only to /api/payments/public/* on the same
// origin — the admin token stays in the payments service and never ships here.

type Provider = 'stripe' | 'nowpayments'

const PRESETS = [500, 1000, 2500, 5000]
const MIN_CENTS = 500
const MAX_CENTS = 50000
const TERMINAL = new Set(['paid', 'failed', 'expired', 'refunded'])

const dict = {
  en: {
    amount: 'Amount',
    custom: 'Custom amount in EUR',
    email: 'Email',
    emailHint: 'Credit is booked to the APInex account with this address. Use the email you signed up with.',
    provider: 'Payment method',
    stripe: 'Card',
    stripeNote: 'Stripe Checkout, 3-D Secure',
    crypto: 'Crypto',
    cryptoNote: 'NOWPayments invoice, BTC / ETH / USDT',
    submit: 'Continue to payment',
    submitting: 'Opening payment…',
    errorAmount: 'Choose an amount between 5 and 500 EUR.',
    errorRate: 'Too many attempts. Wait a minute and try again.',
    errorGeneric: 'Checkout could not be started. Please try again.',
    secure:
      'Card details are entered at Stripe and crypto at NOWPayments. We never see or store them.',
    pending: 'Waiting for the provider to confirm the payment…',
    paid: 'Payment confirmed. The credit is on its way to the account.',
    failed: 'The payment was not completed.',
    expired: 'The payment window expired.',
    refunded: 'This payment was refunded.',
    cancelled: 'Payment cancelled. You can start a new one.',
    orderRef: 'Order',
    newPurchase: 'Buy more credit',
  },
  de: {
    amount: 'Betrag',
    custom: 'Eigener Betrag in EUR',
    email: 'E-Mail',
    emailHint: 'Das Guthaben wird dem APInex-Konto mit dieser Adresse gutgeschrieben. Nutze die E-Mail, mit der du dich registriert hast.',
    provider: 'Zahlungsart',
    stripe: 'Karte',
    stripeNote: 'Stripe Checkout, 3-D Secure',
    crypto: 'Krypto',
    cryptoNote: 'NOWPayments-Rechnung, BTC / ETH / USDT',
    submit: 'Weiter zur Zahlung',
    submitting: 'Zahlung wird geöffnet…',
    errorAmount: 'Wähle einen Betrag zwischen 5 und 500 EUR.',
    errorRate: 'Zu viele Versuche. Warte eine Minute und versuche es erneut.',
    errorGeneric: 'Der Checkout konnte nicht gestartet werden. Bitte erneut versuchen.',
    secure:
      'Kartendaten gibst du bei Stripe ein, Krypto bei NOWPayments. Wir sehen und speichern sie nicht.',
    pending: 'Warten auf die Bestätigung des Zahlungsanbieters…',
    paid: 'Zahlung bestätigt. Das Guthaben wird dem Konto gutgeschrieben.',
    failed: 'Die Zahlung wurde nicht abgeschlossen.',
    expired: 'Das Zahlungsfenster ist abgelaufen.',
    refunded: 'Diese Zahlung wurde erstattet.',
    cancelled: 'Zahlung abgebrochen. Du kannst eine neue starten.',
    orderRef: 'Bestellung',
    newPurchase: 'Weiteres Guthaben kaufen',
  },
  zh: {
    amount: '金额',
    custom: '自定义金额（欧元）',
    email: '邮箱',
    emailHint: '余额将计入使用该邮箱的 APInex 账户，请填写注册时的邮箱。',
    provider: '支付方式',
    stripe: '银行卡',
    stripeNote: 'Stripe Checkout，支持 3-D Secure',
    crypto: '加密货币',
    cryptoNote: 'NOWPayments 账单，BTC / ETH / USDT',
    submit: '前往支付',
    submitting: '正在打开支付…',
    errorAmount: '请选择 5 到 500 欧元之间的金额。',
    errorRate: '尝试次数过多，请一分钟后再试。',
    errorGeneric: '无法发起支付，请重试。',
    secure: '银行卡信息在 Stripe 输入，加密货币在 NOWPayments 支付，我们不会看到或保存这些信息。',
    pending: '正在等待支付服务商确认…',
    paid: '支付已确认，余额即将入账。',
    failed: '支付未完成。',
    expired: '支付窗口已过期。',
    refunded: '该笔支付已退款。',
    cancelled: '支付已取消，你可以重新发起。',
    orderRef: '订单',
    newPurchase: '继续充值',
  },
} as const

const formatEur = (cents: number) => `${(cents / 100).toFixed(2)} €`
const presetLabel = (cents: number) => (cents % 100 === 0 ? `${cents / 100} €` : formatEur(cents))

interface Props {
  locale?: Locale
}

export default function BuyCreditForm({ locale = 'en' }: Props) {
  const t = dict[locale]
  const basePath = locale === 'en' ? '/credit' : `/${locale}/credit`

  const [amountCents, setAmountCents] = useState(2500)
  const [custom, setCustom] = useState('')
  const [email, setEmail] = useState('')
  const [provider, setProvider] = useState<Provider>('stripe')
  const [phase, setPhase] = useState<'idle' | 'submitting' | 'error'>('idle')
  const [message, setMessage] = useState('')

  const [orderId, setOrderId] = useState<string | null>(null)
  const [orderStatus, setOrderStatus] = useState<string | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const timer = useRef<number | null>(null)
  // One key per purchase attempt (method + amount + email). The server turns
  // the key into exactly one order, so a double click cannot buy twice.
  const attemptKey = useRef<{ signature: string; key: string } | null>(null)

  const effectiveCents = useMemo(() => {
    const trimmed = custom.trim().replace(',', '.')
    if (!trimmed) return amountCents
    const value = Number(trimmed)
    return Number.isFinite(value) ? Math.round(value * 100) : NaN
  }, [amountCents, custom])

  // The provider sends the buyer back with ?order=<uuid>&status=…; poll the
  // narrow public status endpoint until the payment reaches a final state.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const id = params.get('order')
    setCancelled(params.get('status') === 'cancelled')
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return

    setOrderId(id)
    let stopped = false
    let attempts = 0

    const poll = async () => {
      if (stopped) return
      try {
        const response = await fetch(`/api/payments/public/orders/${id}`, {
          headers: { accept: 'application/json' },
        })
        if (response.ok) {
          const data = (await response.json()) as { status?: string }
          if (stopped) return
          if (data.status) setOrderStatus(data.status)
          if (data.status && TERMINAL.has(data.status)) return
        }
      } catch {
        /* transient network error: keep polling */
      }
      attempts += 1
      if (attempts < 20 && !stopped) timer.current = window.setTimeout(poll, 3000)
    }

    void poll()
    return () => {
      stopped = true
      if (timer.current !== null) window.clearTimeout(timer.current)
    }
  }, [])

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')

    if (!Number.isFinite(effectiveCents) || effectiveCents < MIN_CENTS || effectiveCents > MAX_CENTS) {
      setPhase('error')
      setMessage(t.errorAmount)
      return
    }

    setPhase('submitting')

    const signature = `${provider}:${effectiveCents}:${email.trim().toLowerCase()}`
    if (!attemptKey.current || attemptKey.current.signature !== signature) {
      const key =
        globalThis.crypto?.randomUUID?.() ??
        `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
      attemptKey.current = { signature, key }
    }

    try {
      const response = await fetch('/api/payments/public/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ provider, email: email.trim(), amountCents: effectiveCents, clientKey: attemptKey.current.key }),
      })
      const data = (await response.json().catch(() => null)) as
        | { checkoutUrl?: string; error?: { code?: string } }
        | null

      if (response.ok && data?.checkoutUrl) {
        window.location.assign(data.checkoutUrl)
        return
      }

      setPhase('error')
      setMessage(
        data?.error?.code === 'amount_out_of_range'
          ? t.errorAmount
          : data?.error?.code === 'rate_limited'
            ? t.errorRate
            : t.errorGeneric,
      )
    } catch {
      setPhase('error')
      setMessage(t.errorGeneric)
    }
  }

  if (orderId) {
    const statusText =
      orderStatus === 'paid'
        ? t.paid
        : orderStatus === 'failed'
          ? t.failed
          : orderStatus === 'expired'
            ? t.expired
            : orderStatus === 'refunded'
              ? t.refunded
              : cancelled
                ? t.cancelled
                : t.pending

    return (
      <div className="card depth p-6 sm:p-7" aria-live="polite">
        <p className="text-[0.7rem] uppercase tracking-[0.14em] text-faint">
          {t.orderRef} <code className="font-mono text-[0.7rem]">{orderId.slice(0, 8)}</code>
        </p>
        <p className="mt-3 text-[1rem] leading-relaxed text-fg">{statusText}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <a href={basePath} className="btn btn-primary">
            {t.newPurchase}
          </a>
        </div>
      </div>
    )
  }

  return (
    <form className="card depth p-6 sm:p-7" onSubmit={onSubmit}>
      <fieldset>
        <legend className="text-[0.78rem] text-muted">{t.amount}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {PRESETS.map((cents) => {
            const active = !custom.trim() && effectiveCents === cents
            return (
              <button
                key={cents}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setAmountCents(cents)
                  setCustom('')
                }}
                className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
              >
                {presetLabel(cents)}
              </button>
            )
          })}
        </div>
        <label htmlFor="credit-custom-amount" className="mt-3 block text-[0.78rem] text-muted">
          {t.custom}
        </label>
        <input
          id="credit-custom-amount"
          className="input mt-1.5"
          inputMode="decimal"
          autoComplete="off"
          placeholder="25"
          value={custom}
          onChange={(event) => setCustom(event.target.value)}
        />
      </fieldset>

      <div className="mt-5">
        <label htmlFor="credit-email" className="mb-1.5 block text-[0.78rem] text-muted">
          {t.email}
        </label>
        <input
          id="credit-email"
          className="input"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <p className="mt-1.5 text-[0.74rem] leading-relaxed text-faint">{t.emailHint}</p>
      </div>

      <fieldset className="mt-5">
        <legend className="text-[0.78rem] text-muted">{t.provider}</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {(
            [
              { id: 'stripe', title: t.stripe, note: t.stripeNote },
              { id: 'nowpayments', title: t.crypto, note: t.cryptoNote },
            ] as const
          ).map((option) => (
            <label
              key={option.id}
              className={`card-soft flex cursor-pointer gap-3 p-3 ${
                provider === option.id ? 'ring-1 ring-brand/40' : ''
              }`}
            >
              <input
                type="radio"
                name="provider"
                value={option.id}
                checked={provider === option.id}
                onChange={() => setProvider(option.id)}
                className="mt-1"
              />
              <span>
                <span className="block text-[0.88rem] text-fg">{option.title}</span>
                <span className="block text-[0.74rem] text-faint">{option.note}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={phase === 'submitting'}>
          {phase === 'submitting'
            ? t.submitting
            : `${t.submit} · ${formatEur(Number.isFinite(effectiveCents) ? effectiveCents : amountCents)}`}
        </button>
        <p role="alert" aria-live="polite" className="text-[0.82rem] text-danger">
          {message}
        </p>
      </div>

      <p className="mt-4 text-[0.74rem] leading-relaxed text-faint">{t.secure}</p>
    </form>
  )
}
