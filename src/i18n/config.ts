/**
 * Locale configuration for the static site.
 * English is the default locale and keeps the existing unprefixed URLs.
 * German and Chinese live under /de and /zh with the same page structure.
 */
export const locales = ['en', 'de', 'zh'] as const
export type Locale = (typeof locales)[number]

export const defaultLocale: Locale = 'en'

export const localeLabels: Record<Locale, string> = {
  en: 'English',
  de: 'Deutsch',
  zh: '中文',
}

export const htmlLang: Record<Locale, string> = {
  en: 'en',
  de: 'de',
  zh: 'zh-CN',
}

export const ogLocale: Record<Locale, string> = {
  en: 'en_US',
  de: 'de_DE',
  zh: 'zh_CN',
}

/** BCP 47 tag for Intl number formatting in client islands. */
export const numberLocale: Record<Locale, string> = {
  en: 'en-US',
  de: 'de-DE',
  zh: 'zh-CN',
}

/** Prefix an internal path with the locale. English keeps the bare path. */
export function localizePath(locale: Locale, path: string): string {
  if (locale === defaultLocale) return path
  if (path === '/') return `/${locale}`
  return `/${locale}${path}`
}

/** Detect the locale from a request path. Unknown prefixes fall back to English. */
export function getLocaleFromPath(pathname: string): Locale {
  const first = pathname.split('/').filter(Boolean)[0]
  return first === 'de' || first === 'zh' ? first : 'en'
}

export interface LocaleTarget {
  locale: Locale
  href: string
}

/**
 * Translated routes per locale. Exact paths plus whole subtrees (a prefix also
 * covers its children, e.g. /models covers every /models/[slug] page).
 * Links to anything not listed here fall back to the English URL, so the
 * header, footer and pages never point at a locale path that does not exist.
 */
const translatedExact: Record<Locale, Set<string>> = {
  en: new Set(),
  de: new Set(['/', '/pricing', '/credit', '/compare', '/contact', '/docs', '/404', '/about', '/changelog', '/enterprise', '/security', '/status']),
  zh: new Set(['/', '/pricing', '/credit', '/compare', '/contact', '/docs', '/404', '/about', '/changelog', '/enterprise', '/security', '/status']),
  // NOTE: '/docs/...' article and '/legal/...' page links are covered by
  // translatedPrefixes below, so localized slugs resolve once the article
  // translations exist.
}

const translatedPrefixes: Record<Locale, string[]> = {
  en: [],
  de: ['/models', '/docs', '/legal'],
  zh: ['/models', '/docs', '/legal'],
}

function isTranslatedPath(locale: Locale, path: string): boolean {
  if (locale === defaultLocale) return true
  if (translatedExact[locale].has(path)) return true
  return translatedPrefixes[locale].some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * Localize an internal link, preserving query strings. Falls back to the
 * English URL when the target page has no translation yet.
 */
export function localizeLink(locale: Locale, href: string): string {
  if (locale === defaultLocale) return href
  const hashIndex = href.indexOf('#')
  const queryIndex = href.indexOf('?')
  const cut = [hashIndex, queryIndex].filter((i) => i >= 0)
  const end = cut.length > 0 ? Math.min(...cut) : href.length
  const path = href.slice(0, end)
  const suffix = href.slice(end)
  if (!isTranslatedPath(locale, path)) return href
  if (path === '/') return `/${locale}${suffix}`
  return `/${locale}${path}${suffix}`
}
