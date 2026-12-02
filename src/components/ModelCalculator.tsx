import { useEffect, useMemo, useState } from 'react'
import type { Locale } from '@/i18n/config'
import { numberLocale } from '@/i18n/config'
import { en } from '@/i18n/en'
import { de } from '@/i18n/de'
import { zh } from '@/i18n/zh'

// NOTE: dictionaries stay inside the island. The DE/ZH pages must NOT pass
// `strings` as an island prop — Astro serialises island props to JSON and
// would drop the `noPrice`/`estimate` functions, crashing hydration.
const dictByLocale = { en: en.calculator, de: de.calculator, zh: zh.calculator }

interface Props {
  name: string
  inputPer1M: number | null
  outputPer1M: number | null
  contextTokens: number | null
  locale?: Locale
}

const formatUSD = (value: number) => {
  if (value === 0) return '$0.00'
  if (value < 0.01) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

export default function ModelCalculator({ name, inputPer1M, outputPer1M, contextTokens, locale = 'en' }: Props) {
  const s = dictByLocale[locale]
  const intl = numberLocale[locale]
  const clampRaw = (raw: string | null, min: number, max: number, fallback: number) => {
    if (raw === null || raw.trim() === '') return fallback
    const value = Number(raw)
    if (!Number.isFinite(value)) return fallback
    return Math.min(max, Math.max(min, Math.round(value)))
  }
  const [inputTokens, setInputTokens] = useState(20_000)
  const [outputTokens, setOutputTokens] = useState(4_000)
  const [requests, setRequests] = useState(1_000)
  const [copied, setCopied] = useState(false)
  const [hydrated, setHydrated] = useState(false)

  const inputPrice = inputPer1M ?? 0
  const outputPrice = outputPer1M ?? 0
  const maxTokens = contextTokens ?? 1_000_000

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setInputTokens((prev) => clampRaw(params.get('in'), 0, 200_000, prev))
    setOutputTokens((prev) => clampRaw(params.get('out'), 0, 32_000, prev))
    setRequests((prev) => clampRaw(params.get('req'), 1, 100_000, prev))
    setHydrated(true)
  }, [])

  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    params.set('in', String(inputTokens))
    params.set('out', String(outputTokens))
    params.set('req', String(requests))
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`)
  }, [hydrated, inputTokens, outputTokens, requests])

  const copyShareLink = async () => {
    try {
      const href = window.location.href
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(href)
      } else {
        const area = document.createElement('textarea')
        area.value = href
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
      }
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  const perRequest = useMemo(
    () => (inputTokens / 1_000_000) * inputPrice + (outputTokens / 1_000_000) * outputPrice,
    [inputTokens, outputTokens, inputPrice, outputPrice],
  )
  const total = perRequest * requests

  if (inputPer1M === null && outputPer1M === null) {
    return (
      <p className="text-[0.88rem] text-muted">
        {s.noPrice(name)}
      </p>
    )
  }

  return (
    <div>
      <div className="grid gap-5 sm:grid-cols-3">
        <div>
          <label htmlFor="calc-input" className="flex items-center justify-between text-[0.78rem] text-muted">
            <span>{s.inputLabel}</span>
            <span className="money text-fg">{inputTokens.toLocaleString(intl)}</span>
          </label>
          <input
            id="calc-input"
            type="range"
            min={0}
            max={200_000}
            step={1_000}
            value={inputTokens}
            onChange={(event) => setInputTokens(Number(event.target.value))}
            className="mt-3 w-full accent-[var(--color-brand)]"
          />
        </div>
        <div>
          <label htmlFor="calc-output" className="flex items-center justify-between text-[0.78rem] text-muted">
            <span>{s.outputLabel}</span>
            <span className="money text-fg">{outputTokens.toLocaleString(intl)}</span>
          </label>
          <input
            id="calc-output"
            type="range"
            min={0}
            max={32_000}
            step={500}
            value={outputTokens}
            onChange={(event) => setOutputTokens(Number(event.target.value))}
            className="mt-3 w-full accent-[var(--color-brand)]"
          />
        </div>
        <div>
          <label htmlFor="calc-requests" className="flex items-center justify-between text-[0.78rem] text-muted">
            <span>{s.requestsLabel}</span>
            <span className="money text-fg">{requests.toLocaleString(intl)}</span>
          </label>
          <input
            id="calc-requests"
            type="range"
            min={1}
            max={100_000}
            step={1}
            value={requests}
            onChange={(event) => setRequests(Number(event.target.value))}
            className="mt-3 w-full accent-[var(--color-brand)]"
          />
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-card-sm border border-line bg-bg/60 p-4">
          <p className="text-[0.7rem] uppercase tracking-[0.14em] text-faint">{s.inputCost}</p>
          <p className="money mt-1 text-lg text-fg">{formatUSD((inputTokens / 1_000_000) * inputPrice * requests)}</p>
        </div>
        <div className="rounded-card-sm border border-line bg-bg/60 p-4">
          <p className="text-[0.7rem] uppercase tracking-[0.14em] text-faint">{s.outputCost}</p>
          <p className="money mt-1 text-lg text-fg">{formatUSD((outputTokens / 1_000_000) * outputPrice * requests)}</p>
        </div>
        <div className="rounded-card-sm border border-brand/30 bg-brand/[0.06] p-4">
          <p className="text-[0.7rem] uppercase tracking-[0.14em] text-brand-text">{s.total}</p>
          <p data-calc-total className="money mt-1 text-lg font-medium text-fg">{formatUSD(total)}</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={copyShareLink}
          className="rounded-md border border-line-strong px-3 py-1.5 text-[0.78rem] text-muted transition-colors hover:text-fg"
        >
          {copied ? s.copied : s.shareLink}
        </button>
        <p className="text-[0.75rem] text-faint">{s.shareHint}</p>
      </div>

      <p className="mt-3 text-[0.75rem] leading-relaxed text-faint">
        {s.estimate(formatUSD(perRequest), maxTokens.toLocaleString(intl))}
      </p>
    </div>
  )
}
