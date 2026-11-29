# 4. Gateway / Netzwerk (APInexGate)

Stand: 29.11.2026, verifiziert in `server/index.ts`, `server/gateway.ts`,
`vite.config.ts`, `deploy/*.conf`.

## Gateway (Fastify)

- `server/index.ts`: Fastify mit `trustProxy: true` (letzter Commit
  `761cf82` isoliert Rate-Limits pro Client-IP), `bodyLimit` 5 MB.
- Start-Jobs (alle automatisch): Token-Reservierungs-Expiry, Ops-Monitor,
  Modellstatus-Poller, Provider-Balance-Sync, Zahlungs-Invoice-Expiry,
  Seed, Katalog-Import.
- Routen: `server/routes.ts` (gültig: `/api`, `/v1`, `/i` — der Vite-Proxy
  reicht alle drei an `127.0.0.1:8787` weiter).

## Ports & CORS

| Variable | Default | Wozu |
| --- | --- | --- |
| `HOST` / `PORT` | `0.0.0.0` / `8787` (Prod-Default; lokal `8788`, siehe unten) | Gateway-Bindung |
| `CORS_ORIGINS` | localhost `:5173` | Dashboard-Origin |
| `API_BASE_URL` / `API_ORIGIN` | `http://localhost:8787…` | Code-Samples, Cookie-/Origin-Checks |
| `ALLOW_INTERNAL_UPSTREAM` | leer (blockiert) | Upstreams aus privaten Netzen nur mit explizitem Opt-in |

## VPS-Edge (nginx, liegt in `deploy/` bereit)

`nginx.conf`, `security-headers.conf`, `ratelimit-zones.conf`,
`log-format-json.conf`, `http-hardening.conf`, `tinyproxy.conf` +
`deploy/docker-compose.*.yml` (Basis, Monitoring, AI-Tools-Proxy, DB).
Prometheus-Targets: `deploy/prometheus.yml`, Alerts: `alert-rules.yml`.

## Rate-Limits & Flood-Test

Rate-Limit pro Client-IP (trustProxy an) — Flood-Test (`ab`/`wrk` gegen `/`
und Kontakt-Endpunkte, 429er erwarten) läuft auf dem VPS, nicht hier.
Prometheus-Kontrolle: `up{job="nginx"}==1`.

## Offen

- `SKILL.md` (Tunnel-:8089-Doku) liegt in diesem Repo nicht vor — beim
  Tunnel-Aufbau Befehle hier nachtragen.
- Svix-Ingress (`api.svix.com/ingest/…`, Cloud, kein eigener DNS nötig)
  ist bekannt, aber serverseitig nicht verdrahtet (siehe `02-api-keys.md`).

## Lokale Bindung (dieser Rechner, 29.11.2026 festgelegt)

- :8787 ist belegt durch codebuff-provider-proxy (node L:/Musik/codebuff-provider-proxy/server.mjs, PID 14564, 127.0.0.1:8787). Nicht beenden.
- Gateway kuenftig lokal auf PORT=8788 (127.0.0.1:8788, in .env setzen). server/index.ts liest PORT aus .env (Default 8787 fuer VPS/Prod bleibt). vite.config.ts baut Proxy-Target aus env.PORT || process.env.PORT || 8788.
- Dashboard (:5173) proxyt /api, /v1, /i aufs Gateway — nur .env PORT=8788, kein extra Proxy-Umbau.
