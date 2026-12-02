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
  // Dedicated proxy target. Do not derive this from ambient PORT: some runners
  // export PORT=0, and a non-zero ambient value can point at an unrelated
  // service. GATE_PORT must match the API's PORT; default 8787 matches
  // server/index.ts and .env.example. On this host 8787 is occupied, so local
  // runs set GATE_PORT=8788 and PORT=8788.
  const gatePort = env.GATE_PORT || '8787'
  const gateTarget = `http://127.0.0.1:${gatePort}`
  const apiProxy = {
    '/api': gateTarget,
    '/v1': gateTarget,
    '/i': gateTarget,
  }
  return {
  plugins: [react(), brandHtml(env)],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    // dist/ belongs to the Astro site build; keep the gate bundle separate.
    outDir: 'dist-gate',
  },
  server: {
    proxy: apiProxy,
  },
  preview: {
    // The built gate needs the API for catalog/status data. Mirror the dev
    // proxy so `npm run preview:gate` is a usable local production preview.
    proxy: apiProxy,
  },
  }
})
