/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_SITE_URL?: string
  readonly PUBLIC_APP_URL?: string
  readonly PUBLIC_API_BASE_URL?: string
  readonly PUBLIC_STATUS_URL?: string
  readonly PUBLIC_CONTACT_ENDPOINT?: string
  readonly PUBLIC_ANALYTICS_PROVIDER?: string
  readonly PUBLIC_ANALYTICS_SCRIPT_URL?: string
  readonly PUBLIC_ANALYTICS_SITE_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
