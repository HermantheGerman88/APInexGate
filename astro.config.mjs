import { defineConfig } from 'astro/config'
import react from '@astrojs/react'
import sitemap from '@astrojs/sitemap'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

const site = process.env.PUBLIC_SITE_URL || 'https://apinex.bond'
const previewHost = process.env.PREVIEW_HOST

export default defineConfig({
  site,
  output: 'static',
  trailingSlash: 'ignore',
  integrations: [
    react(),
    sitemap({
      filter: (page) => !page.includes('/404') && !page.includes('/429'),
    }),
  ],
  vite: {
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    plugins: [tailwindcss()],
    server: {
      host: '0.0.0.0',
      // The cloud preview proxy is the only extra host we trust; set PREVIEW_HOST
      // to the exact hostname instead of allow-listing a whole domain.
      allowedHosts: previewHost ? [previewHost] : [],
    },
  },
})
