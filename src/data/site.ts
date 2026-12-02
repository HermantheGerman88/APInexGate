/**
 * One place for every environment-dependent URL and product fact.
 * All values are public (they end up in the HTML) — never put secrets here.
 */
const env = import.meta.env

export const site = {
  name: 'APInex',
  legalName: 'APInex',
  tagline: 'One API for every model.',
  description:
    'One OpenAI-compatible endpoint for frontier models from OpenAI, Anthropic, Google, DeepSeek, Qwen, Kimi, GLM, Grok and more. Free tier, flat per-million pricing, subscriptions and enterprise deployments.',
  url: (env.PUBLIC_SITE_URL || 'https://apinex.bond').replace(/\/$/, ''),
  // The dashboard is served by APInexGate on the same origin (verified: /login,
  // /keys and /playground answer). Override with PUBLIC_APP_URL for a split host.
  appUrl: (env.PUBLIC_APP_URL || 'https://apinex.bond').replace(/\/$/, ''),
  apiBaseUrl: (env.PUBLIC_API_BASE_URL || 'https://api.apinex.bond/v1').replace(/\/$/, ''),
  docsUrl: (env.PUBLIC_SITE_URL || 'https://apinex.bond').replace(/\/$/, '') + '/docs',
  // Default points at the API docs (how to poll /v1/models) so the status page
  // never links to itself when no external status page is configured.
  statusPageUrl: env.PUBLIC_STATUS_URL || '/docs/api-reference',
  contactEndpoint: env.PUBLIC_CONTACT_ENDPOINT || '',
  analytics: {
    provider: env.PUBLIC_ANALYTICS_PROVIDER || '',
    scriptUrl: env.PUBLIC_ANALYTICS_SCRIPT_URL || '',
    siteId: env.PUBLIC_ANALYTICS_SITE_ID || '',
  },
  catalogSource: env.MODELS_API || 'https://apinex.bond/api/public/models',
  repos: {
    gate: 'https://github.com/Apinex-AI/APInexGate',
    newApi: 'https://github.com/QuantumNous/new-api',
  },
} as const

/** Dashboard deep links. Login and key management live in APInexGate, not here. */
export const appLinks = {
  login: `${site.appUrl}/login`,
  register: `${site.appUrl}/register`,
  dashboard: `${site.appUrl}/keys`,
  keys: `${site.appUrl}/keys`,
  playground: (modelId?: string) =>
    modelId ? `${site.appUrl}/playground?model=${encodeURIComponent(modelId)}` : `${site.appUrl}/playground`,
}

// NOTE: header/footer navigation lives in src/i18n/{en,de,zh}.ts (per-locale
// labels), not here — do not re-add a second nav source.
