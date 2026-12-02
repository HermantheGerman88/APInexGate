import snapshot from './models.generated.json'

export type Capability = 'tools' | 'vision' | 'decision' | 'fast'
export type ModelStatus = 'active' | 'degraded' | 'offline' | 'unknown'

export type Model = {
  id: string
  slug: string
  name: string
  provider: string
  group: 'free' | 'paid'
  contextWindow: string | null
  contextTokens: number | null
  inputPer1M: number | null
  outputPer1M: number | null
  discountInputPer1M: number | null
  discountOutputPer1M: number | null
  weight: number | null
  allowFree: boolean
  capabilities: Capability[]
  tags: string[]
  status: ModelStatus
  health: string | null
}

export const models = snapshot.models as Model[]

export const catalogMeta = {
  generatedAt: snapshot.generatedAt,
  source: snapshot.source,
  sourceHealthCheckedAt: snapshot.sourceHealthCheckedAt as string | null,
  fromDollarsPer1M: snapshot.fromDollarsPer1M as number | null,
  count: models.length,
  freeCount: models.filter((m) => m.group === 'free').length,
  paidCount: models.filter((m) => m.group === 'paid').length,
  providerCount: new Set(models.map((m) => m.provider)).size,
}

export const providers = [...new Set(models.map((m) => m.provider))].sort((a, b) => {
  if (a === 'Free') return 1
  if (b === 'Free') return -1
  return a.localeCompare(b)
})

/** Providers with a real vendor model (the free aliases all report "Free"). */
export const vendorFamilies = [
  'OpenAI',
  'Anthropic',
  'Google',
  'DeepSeek',
  'Qwen',
  'Kimi',
  'GLM',
  'Grok',
  'MiniMax',
  'Tencent',
] as const

export const capabilityLabels: Record<Capability, string> = {
  tools: 'Tool calling',
  vision: 'Vision',
  decision: 'Decision',
  fast: 'Fast',
}

export const statusLabels: Record<ModelStatus, string> = {
  active: 'Live',
  degraded: 'Degraded',
  offline: 'Offline',
  unknown: 'Unchecked',
}

export const bySlug = new Map(models.map((m) => [m.slug, m]))

export function getModel(slug: string): Model | undefined {
  return bySlug.get(slug)
}

export function effectiveInput(model: Model): number | null {
  // discount 0 means "no discount" (not "free"), so fall back to list price.
  // (?? would keep the 0 and zero out the calculator on paid models.)
  return model.discountInputPer1M || model.inputPer1M
}

export function effectiveOutput(model: Model): number | null {
  return model.discountOutputPer1M || model.outputPer1M
}

export function formatPrice(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '—'
  if (value === 0) return 'Free'
  if (value < 0.1) {
    // Sub-cent prices keep up to 5 decimals so they never collapse to "$0.00".
    const fixed = value.toFixed(5).replace(/0+$/, '').replace(/\.$/, '')
    return `$${fixed}`
  }
  return `$${value.toFixed(2)}`
}

export function formatContext(model: Model): string {
  if (model.contextWindow) return `${model.contextWindow} tokens`
  if (model.contextTokens) return `${Math.round(model.contextTokens / 1000)}K tokens`
  return '—'
}

export function similarModels(model: Model, limit = 3): Model[] {
  return models
    .filter((m) => m.id !== model.id && (m.provider === model.provider || m.group === model.group))
    .sort((a, b) => {
      const aShared = a.capabilities.filter((c) => model.capabilities.includes(c)).length
      const bShared = b.capabilities.filter((c) => model.capabilities.includes(c)).length
      return bShared - aShared
    })
    .slice(0, limit)
}

export const showcaseModels = [...models]
  .sort((a, b) => {
    const score = (m: Model) =>
      (m.group === 'free' ? 4 : 0) +
      (m.capabilities.includes('tools') ? 2 : 0) +
      (m.capabilities.includes('vision') ? 2 : 0) +
      (m.status === 'active' ? 1 : 0) +
      (m.contextTokens ?? 0) / 1_000_000
    return score(b) - score(a)
  })
  .slice(0, 6)

export const cheapestPaid = [...models]
  .filter((m) => m.group === 'paid' && (effectiveInput(m) ?? 0) > 0)
  .sort((a, b) => (effectiveInput(a) ?? 1) - (effectiveInput(b) ?? 1))
  .slice(0, 4)
