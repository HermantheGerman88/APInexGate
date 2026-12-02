import { useEffect, useMemo, useRef, useState } from 'react'
import type { Capability, Model } from '@/data/catalog'
import { effectiveInput, effectiveOutput, formatContext, formatPrice } from '@/data/catalog'
import type { Strings } from '@/i18n/en'
import { en } from '@/i18n/en'

type Group = 'all' | 'free' | 'paid'
type Sort = 'name' | 'price-asc' | 'price-desc' | 'context-desc'
type ExplorerStrings = Strings['explorer']

interface Props {
  models: Model[]
  providers: string[]
  strings?: ExplorerStrings
  /** Link prefix for model detail pages, e.g. /de/models. */
  basePath?: string
}

const statusTone: Record<string, string> = {
  active: 'text-brand-text',
  degraded: 'text-amber',
  offline: 'text-danger',
  unknown: 'text-faint',
}

function tokensPerDollar(model: Model): string {
  const price = effectiveInput(model)
  if (price === null || price <= 0) return '—'
  const tokens = 1_000_000 / price
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`
  return `${Math.round(tokens)}`
}

export default function ModelsExplorer({ models, providers, strings = en.explorer, basePath = '/models' }: Props) {
  const s = strings
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<Group>('all')
  const [provider, setProvider] = useState('all')
  const [capability, setCapability] = useState<'all' | Capability>('all')
  const [sort, setSort] = useState<Sort>('price-asc')
  const ready = useRef(false)
  const [mounted, setMounted] = useState(false)

  const capabilityOptions: { value: Capability; label: string }[] = [
    { value: 'tools', label: s.capTools },
    { value: 'vision', label: s.capVision },
    { value: 'decision', label: s.capDecision },
    { value: 'fast', label: s.capFast },
  ]

  const statusLabel: Record<string, string> = {
    active: s.statusLive,
    degraded: s.statusDegraded,
    offline: s.statusOffline,
    unknown: s.statusUnchecked,
  }

  const capLabel = (cap: Capability): string =>
    cap === 'tools' ? s.capTools : cap === 'vision' ? s.capVision : cap === 'decision' ? s.capDecision : s.capFast

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const g = params.get('group')
    if (g === 'free' || g === 'paid') setGroup(g)
    const q = params.get('q')
    if (q) setQuery(q)
    const p = params.get('provider')
    if (p && providers.includes(p)) setProvider(p)
    const c = params.get('capability')
    if (c && capabilityOptions.some((option) => option.value === c)) setCapability(c as Capability)
    const srt = params.get('sort')
    if (srt === 'name' || srt === 'price-asc' || srt === 'price-desc' || srt === 'context-desc') setSort(srt)
    ready.current = true
    setMounted(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers])

  useEffect(() => {
    if (!ready.current) return
    const params = new URLSearchParams()
    if (query.trim()) params.set('q', query.trim())
    if (group !== 'all') params.set('group', group)
    if (provider !== 'all') params.set('provider', provider)
    if (capability !== 'all') params.set('capability', capability)
    if (sort !== 'price-asc') params.set('sort', sort)
    const search = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}`)
  }, [query, group, provider, capability, sort])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const rows = models.filter((model) => {
      if (group !== 'all' && model.group !== group) return false
      if (provider !== 'all' && model.provider !== provider) return false
      if (capability !== 'all' && !model.capabilities.includes(capability)) return false
      if (!needle) return true
      return (
        model.name.toLowerCase().includes(needle) ||
        model.id.toLowerCase().includes(needle) ||
        model.provider.toLowerCase().includes(needle)
      )
    })

    const price = (model: Model) => {
      const value = effectiveInput(model)
      return value === null ? Number.POSITIVE_INFINITY : value
    }

    return [...rows].sort((a, b) => {
      switch (sort) {
        case 'name':
          return a.name.localeCompare(b.name)
        case 'price-desc':
          return price(b) - price(a)
        case 'context-desc':
          return (b.contextTokens ?? 0) - (a.contextTokens ?? 0)
        default:
          return price(a) - price(b) || a.name.localeCompare(b.name)
      }
    })
  }, [models, query, group, provider, capability, sort])

  const reset = () => {
    setQuery('')
    setGroup('all')
    setProvider('all')
    setCapability('all')
    setSort('price-asc')
  }

  const hasFilters = query !== '' || group !== 'all' || provider !== 'all' || capability !== 'all'

  return (
    <div>
      <div className="card depth p-4 sm:p-5">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_auto]">
          <div className="relative">
            <label htmlFor="model-search" className="sr-only">
              {s.searchLabel}
            </label>
            <svg
              viewBox="0 0 24 24"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" strokeLinecap="round" />
            </svg>
            <input
              id="model-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={s.searchPlaceholder}
              className="input pl-9"
              autoComplete="off"
            />
          </div>

          <div>
            <label htmlFor="model-group" className="sr-only">
              {s.groupLabel}
            </label>
            <select id="model-group" value={group} onChange={(event) => setGroup(event.target.value as Group)} className="input">
              <option value="all">{s.groupAll}</option>
              <option value="free">{s.groupFree}</option>
              <option value="paid">{s.groupPaid}</option>
            </select>
          </div>

          <div>
            <label htmlFor="model-provider" className="sr-only">
              {s.providerLabel}
            </label>
            <select id="model-provider" value={provider} onChange={(event) => setProvider(event.target.value)} className="input">
              <option value="all">{s.providerAll}</option>
              {providers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="model-sort" className="sr-only">
              {s.sortLabel}
            </label>
            <select id="model-sort" value={sort} onChange={(event) => setSort(event.target.value as Sort)} className="input">
              <option value="price-asc">{s.sortPriceAsc}</option>
              <option value="price-desc">{s.sortPriceDesc}</option>
              <option value="context-desc">{s.sortContext}</option>
              <option value="name">{s.sortName}</option>
            </select>
          </div>

          <button type="button" onClick={reset} className="btn btn-secondary" disabled={!hasFilters && sort === 'price-asc'}>
            {s.reset}
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[0.7rem] uppercase tracking-[0.14em] text-faint">{s.capability}</span>
          <button
            type="button"
            onClick={() => setCapability('all')}
            aria-pressed={capability === 'all'}
            className={`rounded-full border px-2.5 py-1 text-[0.72rem] transition-colors ${
              capability === 'all' ? 'border-brand/40 bg-brand/10 text-brand-text' : 'border-line-strong text-muted hover:text-fg'
            }`}
          >
            {s.capAll}
          </button>
          {capabilityOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setCapability(option.value)}
              aria-pressed={capability === option.value}
              className={`rounded-full border px-2.5 py-1 text-[0.72rem] transition-colors ${
                capability === option.value
                  ? 'border-brand/40 bg-brand/10 text-brand-text'
                  : 'border-line-strong text-muted hover:text-fg'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between text-[0.8rem] text-muted">
        <p aria-live="polite">
          <span className="font-medium text-fg">{filtered.length}</span> {s.of} {models.length} {s.modelsWord}
        </p>
        <p className="hidden sm:block">{s.pricesNote}</p>
      </div>

      {/* Table from lg up */}
      <div className="mt-4 hidden overflow-hidden rounded-card border border-line bg-surface/60 lg:block">
        <div className="overflow-x-auto scrollbar-thin">
          <table className="w-full border-collapse text-left text-[0.84rem]">
            <caption className="sr-only">{s.caption}</caption>
            <thead>
              <tr className="border-b border-line bg-surface-2/80 text-[0.68rem] uppercase tracking-[0.12em] text-faint">
                <th scope="col" className="px-4 py-3 font-medium">{s.thModel}</th>
                <th scope="col" className="px-4 py-3 font-medium">{s.thGroup}</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">{s.thInput}</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">{s.thOutput}</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">{s.thContext}</th>
                <th scope="col" className="px-4 py-3 font-medium">{s.thFeatures}</th>
                <th scope="col" className="px-4 py-3 font-medium">{s.thStatus}</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">{s.thPerDollar}</th>
                <th scope="col" className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((model) => {
                const input = effectiveInput(model)
                const output = effectiveOutput(model)
                const discounted = model.discountInputPer1M !== null && model.discountInputPer1M !== model.inputPer1M
                return (
                  <tr key={model.id} className="border-b border-line/70 transition-colors last:border-0 hover:bg-(--hover)">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <a href={`${basePath}/${model.slug}`} className="font-medium text-fg hover:text-brand-text">
                          {model.name}
                        </a>
                        {discounted && (
                          <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[0.6rem] uppercase tracking-wide text-brand-text">{s.deal}</span>
                        )}
                      </div>
                      <code className="mt-0.5 block font-mono text-[0.72rem] text-faint">{model.id}</code>
                    </td>
                    <td className="px-4 py-3">
                      <span className={model.group === 'free' ? 'text-brand-text' : 'text-muted'}>
                        {model.group === 'free' ? s.free : model.provider}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right money text-fg">
                      {input === 0 ? (
                        <span className="text-brand-text">{s.free}{model.weight ? <span className="ml-1 text-[0.68rem] text-faint">×{model.weight}</span> : null}</span>
                      ) : (
                        formatPrice(input)
                      )}
                    </td>
                    <td className="px-4 py-3 text-right money text-fg">
                      {output === 0 ? <span className="text-brand-text">{s.free}</span> : formatPrice(output)}
                    </td>
                    <td className="px-4 py-3 text-right text-muted">{formatContext(model)}</td>
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap gap-1">
                        {model.capabilities.length === 0 && <span className="text-faint">—</span>}
                        {model.capabilities.map((cap) => (
                          <span key={cap} className="rounded border border-line-strong px-1.5 py-0.5 text-[0.65rem] text-muted">
                            {capLabel(cap)}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1.5 text-[0.75rem] ${statusTone[model.status]}`}>
                        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                        {statusLabel[model.status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-muted">{tokensPerDollar(model)}</td>
                    <td className="px-4 py-3 text-right">
                      <a href={`${basePath}/${model.slug}`} className="text-[0.78rem] text-brand-text hover:underline">
                        {s.details}
                      </a>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Cards below lg */}
      <ul className="mt-4 flex flex-col gap-3 lg:hidden">
        {filtered.map((model) => (
          <li key={model.id}>
            <a href={`${basePath}/${model.slug}`} className="card depth block p-4 transition-colors hover:bg-raised">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-fg">{model.name}</p>
                  <code className="mt-0.5 block truncate font-mono text-[0.72rem] text-faint">{model.id}</code>
                </div>
                <span className={`shrink-0 text-[0.72rem] ${statusTone[model.status]}`}>{statusLabel[model.status]}</span>
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-[0.75rem]">
                <div>
                  <dt className="text-faint">{s.cardInput}</dt>
                  <dd className="money text-fg">
                    {effectiveInput(model) === 0 ? s.free : formatPrice(effectiveInput(model))}
                  </dd>
                </div>
                <div>
                  <dt className="text-faint">{s.cardOutput}</dt>
                  <dd className="money text-fg">
                    {effectiveOutput(model) === 0 ? s.free : formatPrice(effectiveOutput(model))}
                  </dd>
                </div>
                <div>
                  <dt className="text-faint">{s.cardContext}</dt>
                  <dd className="text-fg">{formatContext(model)}</dd>
                </div>
              </dl>
              {model.capabilities.length > 0 && (
                <p className="mt-2.5 flex flex-wrap gap-1">
                  {model.capabilities.map((cap) => (
                    <span key={cap} className="rounded border border-line-strong px-1.5 py-0.5 text-[0.62rem] text-muted">
                      {capLabel(cap)}
                    </span>
                  ))}
                </p>
              )}
            </a>
          </li>
        ))}
      </ul>

      {filtered.length === 0 && (
        <div className="mt-6 rounded-card border border-line bg-surface/50 p-10 text-center">
          <p className="text-fg">{s.emptyTitle}</p>
          <p className="mt-1 text-[0.86rem] text-muted">{s.emptyBody}</p>
          <button type="button" onClick={reset} className="btn btn-secondary mt-4">
            {s.clearFilters}
          </button>
        </div>
      )}

      {!mounted && <span className="sr-only">{s.initNote}</span>}
    </div>
  )
}
