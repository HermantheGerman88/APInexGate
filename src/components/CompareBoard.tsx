import { useEffect, useMemo, useState } from 'react'
import type { Model } from '@/data/catalog'
import { effectiveInput, effectiveOutput, formatContext, formatPrice } from '@/data/catalog'
import type { Strings } from '@/i18n/en'
import { en } from '@/i18n/en'

type CompareStrings = Strings['compare']

interface Props {
  models: Model[]
  strings?: CompareStrings
  /** Link prefix for model detail pages, e.g. /de/models. */
  basePath?: string
}

const emptySlots = ['', '', '', '']

export default function CompareBoard({ models, strings = en.compare, basePath = '/models' }: Props) {
  const s = strings
  const [slots, setSlots] = useState<string[]>(emptySlots)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const requested = (params.get('m') || '').split(',').filter(Boolean).slice(0, 4)
    const valid = requested.filter((slug) => models.some((model) => model.slug === slug))
    if (valid.length > 0) setSlots([...valid, ...emptySlots].slice(0, 4))
    setMounted(true)
  }, [models])

  useEffect(() => {
    if (!mounted) return
    const chosen = slots.filter(Boolean)
    const search = chosen.length > 0 ? `?m=${chosen.join(',')}` : ''
    window.history.replaceState(null, '', `${window.location.pathname}${search}`)
  }, [slots, mounted])

  const selected = useMemo(
    () => slots.map((slug) => models.find((model) => model.slug === slug)).filter((model): model is Model => Boolean(model)),
    [slots, models],
  )

  const update = (index: number, slug: string) => {
    setSlots((current) => current.map((value, i) => (i === index ? slug : value)))
  }

  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {slots.map((slug, index) => (
          <div key={index}>
            <label htmlFor={`compare-${index}`} className="mb-1.5 block text-[0.72rem] uppercase tracking-[0.14em] text-faint">
              {s.modelName(index)}
            </label>
            <select
              id={`compare-${index}`}
              value={slug}
              onChange={(event) => update(index, event.target.value)}
              className="input"
            >
              <option value="">{s.select}</option>
              {models.map((model) => (
                <option key={model.id} value={model.slug}>
                  {model.name} · {model.group === 'free' ? s.free.toLowerCase() : model.provider}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      {selected.length === 0 ? (
        <p className="mt-6 rounded-card border border-dashed border-line-strong p-8 text-center text-[0.88rem] text-muted">
          {s.empty}
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto scrollbar-thin">
          <table className="w-full border-collapse text-left text-[0.85rem]">
            <caption className="sr-only">{s.caption}</caption>
            <thead>
              <tr>
                <th scope="col" className="w-40 px-3 py-3 text-[0.68rem] uppercase tracking-[0.12em] text-faint">{s.attribute}</th>
                {selected.map((model) => (
                  <th key={model.id} scope="col" className="min-w-[180px] border-l border-line px-3 py-3 align-bottom">
                    <a href={`${basePath}/${model.slug}`} className="font-medium text-fg hover:text-brand-text">
                      {model.name}
                    </a>
                    <code className="mt-0.5 block font-mono text-[0.68rem] font-normal text-faint">{model.id}</code>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted">{s.input}</th>
                {selected.map((model) => (
                  <td key={model.id} className="money border-l border-line px-3 py-3 text-fg">
                    {effectiveInput(model) === 0 ? <span className="text-brand-text">{s.free}</span> : formatPrice(effectiveInput(model))}
                  </td>
                ))}
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted">{s.output}</th>
                {selected.map((model) => (
                  <td key={model.id} className="money border-l border-line px-3 py-3 text-fg">
                    {effectiveOutput(model) === 0 ? <span className="text-brand-text">{s.free}</span> : formatPrice(effectiveOutput(model))}
                  </td>
                ))}
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted">{s.context}</th>
                {selected.map((model) => (
                  <td key={model.id} className="border-l border-line px-3 py-3 text-muted">{formatContext(model)}</td>
                ))}
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted">{s.capabilities}</th>
                {selected.map((model) => (
                  <td key={model.id} className="border-l border-line px-3 py-3 text-muted">
                    {model.capabilities.length ? model.capabilities.join(', ') : '—'}
                  </td>
                ))}
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted">{s.status}</th>
                {selected.map((model) => (
                  <td key={model.id} className="border-l border-line px-3 py-3 text-muted">{model.status}</td>
                ))}
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted">{s.group}</th>
                {selected.map((model) => (
                  <td key={model.id} className="border-l border-line px-3 py-3 text-muted">
                    {model.group === 'free' ? s.free : s.paid}
                  </td>
                ))}
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="px-3 py-3 font-normal text-muted"> </th>
                {selected.map((model) => (
                  <td key={model.id} className="border-l border-line px-3 py-3">
                    <a href={`${basePath}/${model.slug}`} className="btn btn-secondary btn-sm">{s.details}</a>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
