# Payments hosten — Matrix (ein Service, drei Wege)

Empfehlung vorweg: **Ubuntu 24.04 LTS** (Support bis 2029, Docker CE läuft
out-of-the-box, Node 22 per NodeSource). Darauf **Docker Compose** mit den
bestehenden Dateien — das ist der gepflegte Pfad, alles andere unten nutzt
dasselbe Image und dieselbe Env-Datei.

Gemeinsam für alle Wege (keine Secrets hier, nur Namen):

- Image: aus `payments/Dockerfile` (`node:22-alpine`, Port `8090`).
  **Build-Context ist das Repo-Root** (`docker build -f payments/Dockerfile .`),
  weil das Image `deploy/db` enthält — Boot-Check und `/metrics` lesen das
  Verzeichnis zur Laufzeit. Im Image liegt es als `/app/deploy/db` neben
  `/app/payments/src`. Fehlt es (falscher Context), **startet der Container
  nicht**: der Boot-Check bricht mit Exit 1 ab, statt 503 auf dem Scrape zu
  liefern.
- Env: `deploy/.env.payments` (gitignored, Vorlage
  `deploy/.env.payments.example`) — muss `DATABASE_URL`, Provider-Keys,
  `SVIX_API_KEY`/`SVIX_APP_ID` (Prod) und optional `DISCORD_OPS_WEBHOOK_URL`
  enthalten.
- DB: der Service braucht Postgres (`db`-Overlay oder gemanagte DB per
  `DATABASE_URL`).
- Health: `GET http://127.0.0.1:8090/api/payments/health` muss 200 liefern.
- Reverse Proxy davor (TLS, z. B. Caddy): `https://<host>/api/payments/*`
  → `127.0.0.1:8090` im Standalone-Betrieb ohne Site-Container. Im
  Compose-Stack reicht der Site-Container (nginx) den Pfad bereits an
  `payments:8090` weiter; dann zeigt der Proxy auf die Site
  (`127.0.0.1:8080`). Port 8090 nie öffentlich exposen.

| Weg | Wann | Wie |
| --- | --- | --- |
| Compose (empfohlen) | VPS / Self-Hosted | `docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml up -d --build` (inkl. Healthcheck + `unless-stopped`; mit Podman: `podman-compose` statt `docker compose`, Datei ist kompatibel) |
| Container run | Einzel-Host ohne Compose | `deploy/hosting/container-run.sh` (baut Image, ein Container, gleiche Env-Datei; mit Podman: `CONTAINER_BIN=podman`) |
| Systemd (ohne Container) | Minimal-VPS, volle Kontrolle | `deploy/hosting/payments.service` nach `/etc/systemd/system/`, Node 22 aufs System, `systemctl enable --now payments` |

Node-Version: **22 LTS** (`payments/package.json` verlangt `>= 22`,
Dockerfile nutzt `node:22-alpine`). Für Systemd: NodeSource `setup_22.x`,
danach `node --version` prüfen.
