# DEPLOY-READY — APInex-Website (Stand: 02.12.2026, 23:45 UTC)

**Staging-Container auf dem VPS gebaut und gestartet** — nicht nur vorbereitet:

| Punkt | Wert |
| --- | --- |
| Host | `130.61.241.203` (Oracle Cloud, Ubuntu 24.04) |
| Login | `ubuntu` + `~/.ssh/oracle_key` |
| Repo | `/home/ubuntu/apinex`, Branch `main` — Image aus **`f9f976c`**, danach nur Doku/Tests |
| Image | `apinex-site:latest`, **102 MB** (node:22 Build → nginx 1.27 Alpine) |
| Container | `apinex-site-1`, `Up (healthy)`, Restart `unless-stopped` |
| Bindung | `127.0.0.1:8080` (Port in der Oracle-Security-List **nicht** offen) |
| Smoke | **43/43** gegen `http://127.0.0.1:8080` |
| Routen | `/`, `/models?group=free`, `/pricing`, `/compare`, `/contact`, `/status`, `/de`, `/zh`, `/docs/quickstart`, `/docs/rate-limits`, `/credit`, `/robots.txt`, `/sitemap-index.xml` → **200**; unbekannt → **404** |
| Log | JSON-Zeile pro Request (`json_analytics`), `limit_req: PASSED` im Normalbetrieb |
| RAM | ~3 MiB im Leerlauf |

**Öffentlich bleibt `apinex.bond` vorerst bei Cloudflare** (HTTP 200, nicht von
diesem Container). Auf dem VPS hört Caddy auf `:80` und proxyt ausschließlich
auf `127.0.0.1:3390` (bestehende Assistant-App). Die Cutover-Vorlage
`deploy/caddy/Caddyfile.cutover.example` (Ziel `127.0.0.1:8080`) wurde **nicht**
aktiviert, um die bestehende App nicht zu verdrängen; die Domain zeigt nicht
auf diese IP. `deploy/caddy/Caddyfile.apinex.bond` ist nur noch der
Payments-Handle als Einfüge-Snippet. Für eine öffentliche VPS-Auslieferung: DNS/Cloudflare-Origin auf
den VPS zeigen, Port 80/443 in der Oracle-Security-List öffnen und den
Caddy-Site-Block aktivieren.

## Build-Fehler, die erst der echte Container zeigte

1. **`npm ci` starb in `node-gyp`** (`gyp ERR! find Python`): Der Build-Stage
   installiert `better-sqlite3`, `node:22-bookworm-slim` hat aber keinen
   Compiler. `build:site` importiert kein natives Modul → `npm ci
   --ignore-scripts`. Frühere „Dockerfile-Lint“-Prüfungen sahen das nicht.
2. **nginx-Restart-Loop** (`unknown log format "json_analytics"`):
   `conf.d/*.conf` wird alphabetisch geladen; `default.conf` nutzt Format und
   Rate-Limit-Zonen, die in `l…`/`r…`-Dateien erst danach definiert wurden.
   Fix: `00-log-format-json.conf` und `01-ratelimit-zones.conf`; Contract-Test
   in `tests/deployContract.test.ts`.

Beide Fixes sind im VPS-Image `f9f976c` enthalten und dort verifiziert.

## Lokal verifiziert (02.12.2026)

- `npm run ci`: **Exit 0**, oxlint **0 Warnungen**, Astro **231 Seiten**,
  **0** `Unsupported file type`, native **272/274** (2 skipped),
  Payments **203/203**.
- `npm run typecheck` + `npm run build:server`: 0 Fehler.
- `tests/userSession.test.ts`: **6/6** (einzeln; parallel kollidieren zwei
  Testserver auf demselben Port).
- `dist/` (Site) und `dist-gate/` (Gate) sind getrennt; `dist-gate` ist
  ignoriert und vom Docker-Build ausgeschlossen.

## Overlays / Secrets

- **Site:** keine Secrets nötig; Build-Args (`PUBLIC_*`) sind öffentlich und
  stehen in `docker-compose.yml`.
- **Payments:** `deploy/.env.payments` (Stripe/NOWPayments) fehlt weiterhin;
  das Overlay ist daher **nicht** gestartet/getestet. Svix-Werte liegen lokal
  in `deploy/.env.svix` (gitignored, vom Provisioning-Skript geschrieben) und
  müssen für einen Payments-Deploy auf den VPS kopiert werden.
- **DB:** `deploy/.env.db` fehlt; `docker-compose.db.yml` validiert dank
  `required: false`, startet aber ohne Passwort nicht.

## Update / Rollback auf dem VPS

```sh
cd /home/ubuntu/apinex
git pull --ff-only
PORT=8080 docker compose up -d --build
docker compose ps                                  # running (healthy)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/
```

Rollback: `git checkout <vorheriger-commit> && PORT=8080 docker compose up -d --build`.
Der Tar-/`artifacts`-Transport bleibt stillgelegt; deployt wird ausschließlich
per `docker compose up -d --build` aus dem Repo.
