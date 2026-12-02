# 3. Server / Cloud (APInexGate)

Stand: 29.11.2026. Infra-Angaben aus deiner Tabelle; Verfügbarkeit lokal
gemessen (curl, 29.11.).

## Maschinen

| Rolle | Adresse | Status |
| --- | --- | --- |
| Oracle Cloud ARM VPS | `130.61.241.203` | **APInex-Container healthy auf `127.0.0.1:8080`** (Image `f9f976c` (danach nur Doku/Tests), Smoke 43/43); Port 8080 extern zu; Caddy `:80` proxyt weiter die Assistant-App. `apinex.bond` läuft über Cloudflare, nicht über diesen Container. |
| SSH-Tunnel | `127.0.0.1:8089` | Direkt-SSH funktioniert: `ubuntu@130.61.241.203` mit `~/.ssh/oracle_key` (verifiziert 02.12.2026). Der alte FRITZ!Box-Tunnel `:8089` ist down und nicht nötig. |
| Hetzner IPs | `78.47.108.29`, `176.9.139.141`, `146.196.2` | Zweck offen — `olli.txt` liegt in diesem Repo nicht vor. TODO: beim Halter der Datei klären, dann hier eintragen |

## Lokale Prozesse (dieser Rechner, 29.11. gemessen)

| Port | Befund |
| --- | --- |
| `8787` | **200, aber Next.js-App (`/_next/static/`)** — Fremdprozess, nicht das Gateway. Gateway kann dort aktuell **nicht** binden. Vor jedem Serverstart prüfen, nichts Fremdes beenden |
| `5173` (Vite-Dashboard) | down |
| `3000` (Astro-Site) | schwankend (zuletzt 200, dann leer) |
| `8089` (Tunnel) | down |

## Startreihenfolge lokal

```sh
npm run dev:server   # Gateway (tsx, PORT aus .env; lokal 8788 — :8787 ist Shim-belegt)
npm run dev:gate     # Dashboard-SPA (Vite, :5173, proxy auf :8787)
npm run dev:site     # Marketing-Site (Astro, :3000)
npm run dev:full     # Server + Dashboard zusammen (concurrently)
```

Builds: `npm run build:site` = Website in `dist/` (Dockerfile/`deploy.sh` erwarten genau das),
`npm run build` = Gate-Bundle (Dashboard + Server), `npm run build:gate` =
Dashboard-SPA in `dist-gate/`, `npm run build:server` = `dist-server/`,
`npm start` = `node dist-server/index.js`.

## VPS-Ablauf (deine Seite / opencode)

`deploy.sh` + `Dockerfile` + `docker-compose.yml` betreffen die **Website**.
Das Gateway (Fastify + SQLite) braucht einen eigenen VPS-Schritt
(Dienst + `DB_PATH` + `.env`), der noch nicht in `deploy.sh` steht — TODO
für den VPS-Block.
