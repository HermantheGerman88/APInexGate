# DEPLOY-READY — APInex-Website (Stand: 02.12.2026)

Deploy-fertig, aber **nicht deployed**: Docker ist auf diesem Rechner nicht
installiert (die frühere Cloud-Sandbox hatte keinen nutzbaren Daemon, die
gemappte VPS-VM antwortete mit 502). Astro-/Gate-Build und Browser-Checks
wurden lokal verifiziert; die Docker-/Compose-Prüfungen unten stammen aus der
früheren Cloud-Sandbox. Ein echter Docker-Build/VPS-Deploy bleibt offen.

## Was deploy-fertig im Workspace liegt (uncommitted, kein Push)

- Astro-5-Static-Site (`src/`, `dist/` frisch gebaut 02.12.2026, **231 Seiten**,
  EN/DE/ZH), `Dockerfile` (node:22-Build → nginxinc/nginx-unprivileged:1.27,
  Port 8080), `docker-compose.yml` + 4 Overlays (`monitoring`,
  `ai-tools-proxy`, `db`, `payments`).
- Hosting-Konfigs für alle vier Static-Ziele: `wrangler.toml` + `public/_headers`
  + `public/_redirects` (Cloudflare Pages), `netlify.toml`, `vercel.json`,
  `.github/workflows/deploy-pages.yml` (GitHub Pages).
- Katalog-Fallback: `scripts/sync-catalog-sources.mjs` →
  `src/data/catalog.external.json` (472 Modelle aus OpenRouter + LiteLLM,
  key-frei). Bugs kennt die Primärquelle, der Fallback nur Preise/Kontext.
- Kein Tar-/`artifacts`-Transport: `scripts/assemble-image-tar.mjs` und
  `BUILD-INFO.txt` wurden entfernt. Deployt wird ausschließlich per
  `docker compose up -d --build` aus dem Repo.
- `REVIEW.md` (B1/M1/L1–L6 behoben, Voll-Suite mit Werten belegt).

## Lokal verifiziert (02.12.2026, ohne Docker)

- `npm run ci`: Exit 0; Gate-`tsc`+Vite, Astro **231 Seiten**, **0**
  `Unsupported file type`; native **270/272** (2 skipped), Payments **200/200**.
- Smoke gegen den Astro-Build: **43/43** ohne `SMOKE_SKIP`, inklusive
  `/demo`-Redirect.
- Browser: `?group=free` → 23 Zeilen, `?q=qwen&group=free` → 1 Treffer
  (`free/qwen-3.8-max`), keine Console-Fehler; Calculator-Deep-Link
  `?in=20000&out=4000&req=20000` → **$192,00**; DE/ZH liefern
  `lang="de"`/`lang="zh-CN"`.
- Gate: `npm run build` → `dist-gate/`; `npm run preview:gate` liefert das
  Gate-Bundle, `/pricing` rendert aus der verlegten `Pricing.tsx`.
- `dist/` (Site) und `dist-gate/` (Gate) sind getrennt; `dist-gate` ist
  ignoriert und vom Docker-Build ausgeschlossen.

## Historisch in der Cloud-Sandbox verifiziert

- `npm run typecheck`: 0 Fehler / 0 Warnungen / 0 Hinweise (62 Dateien).
- `docker compose config`: OK für die vier Kombinationen Basis, Monitoring-,
  ai-tools-proxy- und db-Overlay. Das Payments-Overlay ist ohne Docker-Daemon
  **nicht geprüft**.
- Dockerfile-Lint (statisch, ohne Daemon): alle 8 `COPY`-Quellen existieren,
  alle 5 nginx-Confs vorhanden.
- `serve dist -l 3000`: alle 13 Routen 200 (`/`, `/models`, `/de/models`,
  `/zh/models`, `/pricing`, `/compare`, `/contact`, `/docs`, `/status`, `/de`,
  `/docs-index.json`, `/robots.txt`, `/429`).

## VPS-Ablauf (auf dem VPS)

```sh
docker compose up -d --build        # einziger Deploy-Weg, kein Tar-Fallback
nginx -t                            # kein Binary in der Cloud, dort prüfen
# Flood-429-Test, docker-logs-JSON-Check, Prometheus-Targets (up{job="nginx"}==1)
# gegen REVIEW.md abhaken
```

## Fehlende VPS-Infos (bitte liefern)

1. **Host/IP** des VPS + **SSH-User/Key** (wer darf deployen?).
2. **Domain/DNS**: zeigt `apinex.bond` (und ggf. `api.`/`app.`) bereits auf den VPS?
3. **Ports/Firewall**: 80/443 offen? UFW-Regeln? TLS-Terminierung (Caddy/Traefik/nginx auf dem Host)?
4. **Build-Args** (`PUBLIC_*`): Defaults aus `.env.example` übernehmen oder
   anpassen (`PUBLIC_SITE_URL`, `PUBLIC_API_BASE_URL`, `PUBLIC_APP_URL`,
   `PUBLIC_CONTACT_ENDPOINT`, Analytics)?
5. **Secrets** (nur falls Overlays genutzt werden): `deploy/.env.db`
   (POSTGRES_*), `deploy/.env.payments` (Stripe/NOWPayments/Svix),
   `deploy/.env.offsite` (Backups); sonst nichts nötig — die Site ist statisch
   und braucht keine DB.
6. **Monitoring-Ziel**: Prometheus/Grafana/Alertmanager auf dem VPS oder extern?
