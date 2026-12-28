# Deployment — APInex-Website auf den VPS (Docker)

Stand: 02.12.2026. Der Standard-Deploy der statischen Site auf den VPS.
Voraussetzung: `VPS-CHECK.md` ist grün (einmalig: `VPS-SETUP.md`). Störungen:
`TROUBLESHOOTING.md`. Hosting-Alternativen ohne VPS: `DEPLOY-GUIDE.md` §3.
Bereitschafts-Übersicht: `DEPLOY-READY.md`. Welcher Host was ausliefert:
`DEPLOYMENT-MAP.md`.

## 1. Normaler Deploy (Basis-Site)

Auf dem VPS, im Repo-Verzeichnis:

```sh
git pull
docker compose up -d --build
docker compose ps                      # erwartet: site running (healthy)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8080/models?group=free"
curl -s -o /dev/null -w "%{http_code}\n" https://apinex.bond/   # öffentlich
```

`git pull` setzt voraus, dass die Deploy-Dateien (`Dockerfile`,
`docker-compose.yml`, `deploy.sh`, `deploy/`) im Remote committed sind. Im
aktuellen Working Tree sind sie noch untracked; bis zur Commit-Freigabe ist
dieser Schritt nicht reproduzierbar.

`--build` ist Pflicht: Der Katalog (`scripts/sync-models.mjs`) wird zur
Build-Zeit gezogen; ohne Rebuild steht der alte Modellstand live
(Details: `TROUBLESHOOTING.md`, Abschnitt „Falsche Preise“).

## 2. Deploy mit Overlays

```sh
# Monitoring (Prometheus + Alertmanager, Configs in deploy/):
docker compose -f docker-compose.yml -f deploy/docker-compose.monitoring.yml up -d --build

# AI-Tools-Proxy / DB nur bei Bedarf, Secrets vorher anlegen:
cp deploy/.env.db.example deploy/.env.db                 # POSTGRES_* setzen
cp deploy/.env.payments.example deploy/.env.payments     # Stripe/NOWPayments/Svix setzen
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml up -d --build

# DB + Payments:
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
               -f deploy/docker-compose.payments.yml up -d --build
```

Läuft der Payments-Service mit, das Monitoring im **selben** Aufruf starten
(`-f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml` dazu) —
sonst hat `job="payments"` kein Ziel und `PaymentsDown` feuert nach zwei Minuten
(`deploy/alertmanager/README.md` §5).

Die vier Kombinationen Basis, Monitoring, ai-tools-proxy und db sind per
`docker compose config` geprüft (`DEPLOY-READY.md`). Das Payments-Overlay ist
hier ohne Docker-Daemon **nicht geprüft**. Prometheus-Target danach: `up{job="nginx"}==1`.
Der Alertmanager braucht `deploy/alertmanager/alertmanager.yml` und
`smtp-password` (`deploy/alertmanager/README.md`): ohne die Config startet er
nicht, ohne die Passwortdatei startet er, kann aber nicht mailen.

## 3. Kein Tar-Transport

Es gibt keinen `artifacts/`-Tar und kein `scripts/assemble-image-tar.mjs`
mehr. Der einzige Deploy-Weg ist `docker compose up -d --build` (§1): Der
Build zieht den Katalog zur Build-Zeit und kopiert `dist/` plus nginx-Confs
ins Image. Ein Inhaltstransport per Tar wird weder erzeugt noch dokumentiert.

## 4. Build-Args (PUBLIC_*)

Werden ins Image gebacken, stehen im HTML — **keine Secrets**:

| Arg | Default | Wofür |
| --- | --- | --- |
| `PUBLIC_SITE_URL` | `https://apinex.bond` | Canonicals, Sitemap, JSON-LD |
| `PUBLIC_APP_URL` | `https://apinex.bond` | Dashboard-Links |
| `PUBLIC_API_BASE_URL` | `https://api.apinex.bond/v1` | Code-Samples, CSP-`connect-src` |
| `PUBLIC_STATUS_URL` | (leer → `/status`) | Header/Footer-Statuslink |
| `PUBLIC_CONTACT_ENDPOINT` | (leer → deaktiviert) | Formularversand |
| `PUBLIC_ANALYTICS_*` | (leer) | Cookieless Analytics |

Änderung nur wirksam mit Rebuild. Bei API-Host-Wechsel zusätzlich die CSP
nachziehen (`deploy/security-headers.conf`, `public/_headers`, `vercel.json`).

## 5. Rollback

(`dist/` ist gitignored und lässt sich nicht auschecken — Rollback heißt:
vorherigen Stand neu bauen oder vorheriges Image starten.)

```sh
docker compose down
git checkout <voriger-commit> -- src/data/models.generated.json
# oder: git checkout <voriger-commit> (ganzer Stand)
docker compose up -d --build
# Alternative ohne Rebuild: docker images → <image-id des vorigen Builds>
# docker run -d --restart unless-stopped -p 8080:8080 <image-id>
```

DB-Overlay-Rollbacks nur mit Backup des Volumes.

## 6. Nach dem Deploy (Pflicht-Checks)

- [ ] `docker compose ps`: `running (healthy)`, `restart: unless-stopped` aktiv.
- [ ] Lokal: `/`, `/models?group=free` → 200.
- [ ] Öffentlich: `https://apinex.bond/` → 200, kein 502.
- [ ] Smoke: Filter `?group=free` zeigt nur Free-Modelle (Referenz: 23 Zeilen —
       Zahl folgt dem Katalog-Snapshot, siehe `REVIEW.md`-Protokoll), ein
       Modell-Copy (`COPIED`),
       keine Console-Fehler (Referenzwerte: `REVIEW.md`-Protokoll).
- [ ] Mit Monitoring: alle Targets `up` (`http://127.0.0.1:9090/targets`) und
      der Alertmanager ist verdrahtet:
      `curl -sS http://127.0.0.1:9090/api/v1/alertmanagers` nennt
      `http://alertmanager:9093/api/v2/alerts`. Nach dem ersten Deploy einmal
      den Testalarm schicken (`deploy/alertmanager/README.md` §3).
- [ ] Automatisiert: `node scripts/smoke.mjs` (oder `npm run smoke` mit
       `SMOKE_BASE_URL=https://apinex.bond`) — prüft alle Routen, Filter-/Suche-/
       Rechner-Daten, Redirects und `llms.txt`; Exit ≠ 0 bei Fehlern.
