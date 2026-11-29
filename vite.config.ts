import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

function brandHtml(env: Record<string, string>): Plugin {
  const name = env.SITE_NAME || 'Gateway'
  const site = (env.SITE_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
  return {
    name: 'brand-html',
    transformIndexHtml(html) {
      return html.replaceAll('%SITE_NAME%', name).replaceAll('%SITE_URL%', site)
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // Gateway-Port: lokal 8788 (8787 ist auf diesem Rechner durch
  // L:\Musik\codebuff-provider-proxy\server.mjs belegt, PID 14564).
  // server/index.ts liest PORT ebenfalls aus .env (Default 8787 für VPS/Prod).
  const gatePort = env.PORT || process.env.PORT || '8788'
  const gateTarget = `http://127.0.0.1:${gatePort}`
  return {
  plugins: [react(), brandHtml(env)],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    proxy: {
      '/api': gateTarget,
      '/v1': gateTarget,
      '/i': gateTarget,
    },
  },
  }
})
