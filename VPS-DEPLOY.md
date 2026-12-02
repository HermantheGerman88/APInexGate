# VPS-Deploy (Kurzfassung)

> **Status 02.12.2026:** Der Staging-Container der Site wurde auf `130.61.241.203`
> gebaut und gestartet: Image aus `f9f976c`
> (Checkout `main`, danach nur Doku/Tests), `apinex-site-1` healthy auf
> `127.0.0.1:8080`, Smoke **43/43**. Port 8080 ist extern zu; Caddy `:80`
> proxyt weiterhin die bestehende Assistant-App, `apinex.bond` läuft über
> Cloudflare. Details: `DEPLOY-READY.md`.

Stand: 25.11.2026. Ausführlich: `DEPLOYMENT.md`; Ersteinrichtung: `VPS-SETUP.md`;
Störungen: `TROUBLESHOOTING.md`.

> **Hinweis:** Die Caddy-Abschnitte (und `deploy/caddy/`) beschreiben den
> Cloud-VPS. Der hier ausgelieferte Site-Container nutzt nginx
> (`deploy/nginx.conf`); `/api/payments/*` ist dort bereits verdrahtet.

Voraussetzung: Docker mit Compose-Plugin auf dem VPS, Repo ausgecheckt, Port 8080 frei.

## Ein Befehl: `./deploy.sh`

`deploy.sh` baut, wartet auf `healthy`, prüft die Kernrouten, fährt den
Smoke-Test und bricht bei jedem Fehler mit Exit-Code ab:

```sh
./deploy.sh                      # nur Website (entspricht docker compose up -d --build)
WITH_DB=1 ./deploy.sh            # + PostgreSQL und Adminer
WITH_PAYMENTS=1 ./deploy.sh      # + PostgreSQL/Adminer + Payments-Service
```

Mit Overlays prüft das Skript zusätzlich Adminer (`http://127.0.0.1:8081`) und
`/api/payments/health` (Datenbank `up`, Stripe **und** NOWPayments aktiv).
`WITH_PAYMENTS=1` schaltet die DB automatisch mit ein. Ohne Overlays läuft der
Deploy unverändert. Benötigte Secrets: `deploy/.env.db` (`DATABASE.md`) bzw.
`deploy/.env.payments` (`PAYMENTS.md`).

## Erst-Deploy

Auf dem VPS, im Repo-Verzeichnis:

```sh
git pull
docker compose up -d --build
docker compose ps                      # erwartet: site running (healthy)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8080/models?group=free"
```

Andere URLs/Domain: `PUBLIC_SITE_URL=... docker compose up -d --build`
(alle Knöpfe mit Defaults stehen in `docker-compose.yml`).

## Healthcheck prüfen

```sh
docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q site)"  # healthy
docker compose logs --tail 30 site
```

Öffentlich: `https://apinex.bond/` → 200, kein 502. TLS und Proxy gehören
nicht in diesen Container (Caddy/Traefik davor).

## Update einspielen

```sh
git pull
docker compose up -d --build           # --build ist Pflicht: der Katalog wird zur Build-Zeit gezogen
docker compose ps                      # running (healthy)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
```

Rollback, Monitoring-/DB-Overlays und Fallback ohne Build auf dem VPS:
`DEPLOYMENT.md` §2, §3, §5.
