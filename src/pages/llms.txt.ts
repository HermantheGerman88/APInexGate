import type { APIRoute } from 'astro'
import {
  capabilityLabels,
  catalogMeta,
  effectiveInput,
  effectiveOutput,
  formatPrice,
  models,
  statusLabels,
} from '@/data/catalog'
import { site } from '@/data/site'

// Machine-readable catalog for AI assistants (https://llmstxt.org/ convention):
// short index + key links + one compact line per model. Static, rebuilt with
// the catalog at build time — same snapshot the /models pages render.
function modelLine(
  m: (typeof models)[number],
  base: string,
): string {
  const price = (v: number | null) =>
    v === null ? 'n/a' : v === 0 ? 'free' : `${formatPrice(v)}/1M`
  const context = m.contextWindow
    ? `${m.contextWindow} tokens`
    : m.contextTokens
      ? `${Math.round(m.contextTokens / 1000)}K tokens`
      : 'n/a'
  const caps = m.capabilities.map((c) => capabilityLabels[c]).join(', ') || 'none'
  return (
    `- ${m.name} (${m.id}) — ${m.provider}, ${m.group}; ` +
    `in ${price(effectiveInput(m))}, out ${price(effectiveOutput(m))}; ` +
    `context ${context}; capabilities: ${caps}; status: ${statusLabels[m.status]}; ` +
    `${base}/models/${m.slug}`
  )
}

export const GET: APIRoute = () => {
  const base = site.url
  const body = `# ${site.name}
> ${site.description}

- Site: ${base}
- Docs: ${base}/docs
- Models: ${base}/models
- Pricing: ${base}/pricing
- API reference: ${base}/docs/api-reference
- Quickstart: ${base}/docs/quickstart
- Rate limits: ${base}/docs/rate-limits
- API base (OpenAI-compatible): ${site.apiBaseUrl}
- Live catalog JSON: ${site.catalogSource}
- Locales: English (no prefix), Deutsch (/de), 中文 (/zh)

## Models
<!-- snapshot ${catalogMeta.generatedAt ?? 'unknown'} · source ${catalogMeta.source ?? 'unknown'} · ${catalogMeta.count} models (${catalogMeta.freeCount} free, ${catalogMeta.paidCount} paid) -->

${models.map((m) => modelLine(m, base)).join('\n')}
`

  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}
