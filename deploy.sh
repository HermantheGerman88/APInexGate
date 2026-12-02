#!/usr/bin/env bash
# Ein-Befehl-Deploy der APInex-Website auf dem VPS.
#
#   ./deploy.sh                     # nur Website (wie bisher)
#   WITH_DB=1 ./deploy.sh           # + PostgreSQL und Adminer
#   WITH_PAYMENTS=1 ./deploy.sh     # + PostgreSQL/Adminer und Payments-Service
#
# Ablauf: 1) docker compose up -d --build (Primärweg, Katalog wird zur
# Build-Zeit gezogen); bricht der Build/Start ab, endet das Skript mit einer
# klaren Fehlermeldung (kein Tar-Fallback). 2) Warten auf
# "healthy" (site, mit Overlays auch db). 3) DB-Migrationen: ein
# Apply-Lauf (plant zuerst, bricht bei Drift ab ohne etwas anzuwenden,
# spielt sonst scharf ein; nur mit Payments-Overlay, ohne bleibt das Schema
# unangetastet); payments startet danach neu und wird healthy geprüft. 4) curl-Checks
# auf die wichtigsten Routen. 5) Vollständiger Smoke-Test
# (scripts/smoke.mjs). 6) Adminer und /api/payments/health (nur mit
# Overlays) + optionale öffentliche URL.
# Jeder Fehler bricht mit einer klaren Meldung ab (Exit-Code != 0).
#
# Umgebungsvariablen: PORT (Default 8080), TIMEOUT (Default 120s),
# WITH_DB=1, WITH_PAYMENTS=1 (impliziert WITH_DB), ADMINER_URL (Default
# http://127.0.0.1:8081), PAYMENTS_URL (Default http://127.0.0.1:8090),
# PUBLIC_SITE_URL (optional, z.B. https://apinex.bond).
#
# Der Smoke-Test läuft mit lokalem Node (>=18); fehlt Node auf dem Host,
# startet er im Container node:22-alpine mit --network host.
set -euo pipefail

PORT="${PORT:-8080}"
export PORT
TIMEOUT="${TIMEOUT:-120}"
BASE="http://127.0.0.1:${PORT}"
SERVICE="site"
WITH_DB="${WITH_DB:-0}"
WITH_PAYMENTS="${WITH_PAYMENTS:-0}"
ADMINER_URL="${ADMINER_URL:-http://127.0.0.1:8081}"
PAYMENTS_URL="${PAYMENTS_URL:-http://127.0.0.1:8090}"

log() { printf '[deploy] %s\n' "$*"; }
fail() { printf '[deploy] FEHLER: %s\n' "$*" >&2; exit 1; }

if [ "$WITH_PAYMENTS" = "1" ]; then WITH_DB=1; fi

COMPOSE=(docker compose -f docker-compose.yml)
OVERLAYS="keine"
if [ "$WITH_DB" = "1" ]; then
  COMPOSE+=(-f deploy/docker-compose.db.yml)
  OVERLAYS="db + adminer"
fi
if [ "$WITH_PAYMENTS" = "1" ]; then
  COMPOSE+=(-f deploy/docker-compose.payments.yml)
  OVERLAYS="db + adminer + payments"
fi

cd "$(dirname "$0")"
[ -f docker-compose.yml ] || fail "docker-compose.yml nicht gefunden — im Repo-Root ausführen."

# Secrets first: a missing overlay env file should fail before Docker is touched.
if [ "$WITH_DB" = "1" ]; then
  [ -f deploy/docker-compose.db.yml ] || fail "WITH_DB=1, aber deploy/docker-compose.db.yml fehlt."
  [ -f deploy/.env.db ] || fail "WITH_DB=1, aber deploy/.env.db fehlt. Anlegen: cp deploy/.env.db.example deploy/.env.db und POSTGRES_* setzen (DATABASE.md §1)."
fi
if [ "$WITH_PAYMENTS" = "1" ]; then
  [ -f deploy/docker-compose.payments.yml ] || fail "WITH_PAYMENTS=1, aber deploy/docker-compose.payments.yml fehlt."
  [ -d payments ] || fail "WITH_PAYMENTS=1, aber das Verzeichnis payments/ fehlt."
  [ -f deploy/.env.payments ] || fail "WITH_PAYMENTS=1, aber deploy/.env.payments fehlt. Anlegen: cp deploy/.env.payments.example deploy/.env.payments und die Keys eintragen (PAYMENTS.md §1)."
fi

command -v docker >/dev/null 2>&1 || fail "Docker fehlt. Siehe VPS-SETUP.md §3."
command -v curl >/dev/null 2>&1 || fail "curl fehlt (sudo apt install -y curl)."
docker info >/dev/null 2>&1 || fail "Docker-Daemon nicht erreichbar (permission denied?). User in Gruppe 'docker'?"

service_id() {
  local svc="$1" cid
  cid="$("${COMPOSE[@]}" ps -q "$svc" 2>/dev/null || true)"
  if [ -z "$cid" ]; then
    cid="$(docker ps -q -f "name=^${svc}$" || true)"
  fi
  printf '%s' "$cid"
}

wait_healthy() {
  local svc="$1" waited=0 cid status
  log "warte auf '$svc' healthy (max. ${TIMEOUT}s) ..."
  while [ "$waited" -lt "$TIMEOUT" ]; do
    cid="$(service_id "$svc")"
    if [ -n "$cid" ]; then
      status="$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo none)"
      if [ "$status" = "healthy" ]; then
        log "'$svc' ist healthy."
        return 0
      fi
    fi
    sleep 5
    waited=$((waited + 5))
  done
  cid="$(service_id "$svc")"
  if [ -n "$cid" ]; then
    log "letzte 30 Log-Zeilen von '$svc':"
    docker logs "$cid" --tail 30 2>&1 || true
  fi
  fail "Service '$svc' wurde nicht healthy. Ursachen: nginx-/DB-Config (deploy/), fehlende Secrets (deploy/.env.db, deploy/.env.payments), Port ${PORT} belegt oder Image defekt. Details: TROUBLESHOOTING.md."
}

check_route() {
  local path="$1" code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "${BASE}${path}")"
  if [ "$code" = "200" ]; then
    log "OK   ${path} -> 200"
  else
    fail "Route ${path} liefert ${code} statt 200 (erwartet: 200). Container-Logs: docker logs ${SERVICE} --tail 50"
  fi
}

# Accepts one or more allowed status codes (space separated).
check_url() {
  local url="$1" label="$2" allowed="$3" code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$url" || true)"
  case " ${allowed} " in
    *" ${code} "*) log "OK   ${label} -> ${code}" ;;
    *) fail "${label} liefert ${code} statt ${allowed} (${url}). Logs: docker logs ${SERVICE} --tail 50, docker compose ps" ;;
  esac
}

check_payments_health() {
  local url="${PAYMENTS_URL%/}/api/payments/health" code body
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$url" || true)"
  if [ "$code" != "200" ]; then
    fail "Payments-Health liefert HTTP ${code} statt 200 (${url}). Logs: docker logs payments --tail 50 — fehlende Keys stehen in deploy/.env.payments (PAYMENTS.md)."
  fi
  body="$(curl -s --max-time 15 "$url" || true)"
  if printf '%s' "$body" | grep -Eq '"database"[[:space:]]*:[[:space:]]*"up"'; then
    log "OK   Payments-Health -> Datenbank erreichbar (${body})"
  else
    fail "Payments läuft, aber die DB-Verbindung ist down: ${body}. DATABASE_URL und Passwort der Rolle apinex_app prüfen (DATABASE.md §8)."
  fi
  if printf '%s' "$body" | grep -q '"stripe"'; then
    log "OK   Provider stripe aktiv"
  else
    fail "Payments-Health meldet Stripe nicht als aktiv: ${body}. STRIPE_* in deploy/.env.payments prüfen."
  fi
  if printf '%s' "$body" | grep -q '"nowpayments"'; then
    log "OK   Provider nowpayments aktiv"
  else
    fail "Payments-Health meldet NOWPayments nicht als aktiv: ${body}. NOWPAYMENTS_* in deploy/.env.payments prüfen."
  fi
}

log "Schritt 1/7: docker compose up -d --build (Overlays: ${OVERLAYS}) ..."
if ! "${COMPOSE[@]}" up -d --build; then
  fail "Compose-Build/Start fehlgeschlagen. Prüfe 'docker compose ... build' und die Container-Logs (site/payments/db)."
fi
log "Compose-Build erfolgreich."

log "Schritt 2/7: Healthchecks (Site/Datenbank) ..."
wait_healthy "$SERVICE"
if [ "$WITH_DB" = "1" ]; then wait_healthy db; fi

if [ "$WITH_PAYMENTS" = "1" ]; then
  log "Schritt 3/7: DB-Migrationen (ein Lauf: plant, bricht bei Drift ab, spielt sonst ein) ..."
  # Kein separates --dry-run-Gate davor: migrate plant zuerst und wendet bei
  # Drift nichts an (fail closed, siehe scripts/migrate.mjs) — ein zweiter
  # Containerstart dafür wäre reine Wiederholung derselben Prüfung.
  "${COMPOSE[@]}" run --rm payments node scripts/migrate.mjs \
    || fail "Migrationen nicht aktuell (Drift oder DB-Fehler, Details oben). Erst prüfen — DATABASE.md §6b, VPS-ABNAHME.md §1 — dann ./deploy.sh erneut ausführen (Einspielen ist Replay-sicher)."
  log "OK   Migrationen aktuell."
  log "Starte payments nach der Migration neu ..."
  "${COMPOSE[@]}" restart payments \
    || fail "payments konnte nach der Migration nicht neu gestartet werden. Logs: docker logs payments --tail 50."
  wait_healthy payments
else
  log "Schritt 3/7: DB-Migrationen übersprungen (kein Payments-Overlay — Schema gehört zum Payments-Service)."
fi

log "Schritt 4/7: Routen-Checks gegen ${BASE} ..."
check_route "/"
check_route "/models?group=free"
check_route "/contact"
check_route "/status"
check_route "/de"

log "Schritt 5/7: Smoke-Test (scripts/smoke.mjs) gegen ${BASE} ..."
[ -f scripts/smoke.mjs ] || fail "scripts/smoke.mjs fehlt — Smoke-Test kann nicht laufen (Repo unvollständig?)."
if command -v node >/dev/null 2>&1; then
  node scripts/smoke.mjs "$BASE"
else
  log "node fehlt auf dem Host — Smoke-Test läuft im Container node:22-alpine (--network host)."
  docker run --rm --network host -v "$PWD:/app:ro" -w /app node:22-alpine \
    node scripts/smoke.mjs "$BASE"
fi || fail "Smoke-Test fehlgeschlagen — Deploy abgebrochen. Der Container läuft, aber mindestens eine Route ist nicht grün (Details oben). Ursache beheben und ./deploy.sh erneut ausführen."

log "Schritt 6/7: Overlay-Checks (Overlays: ${OVERLAYS}) ..."
if [ "$WITH_DB" = "1" ]; then
  check_url "${ADMINER_URL%/}/" "Adminer" "200 302 303"
  if [ "$WITH_PAYMENTS" = "1" ]; then
    check_payments_health
  fi
else
  log "keine Overlays aktiv — Adminer/Payments werden nicht geprüft."
fi

log "Schritt 7/7: öffentliche URL ..."
if [ -n "${PUBLIC_SITE_URL:-}" ]; then
  pubcode="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "${PUBLIC_SITE_URL}/")"
  if [ "$pubcode" = "200" ]; then
    log "OK   öffentlich ${PUBLIC_SITE_URL}/ -> 200"
  else
    fail "Öffentlich liefert ${PUBLIC_SITE_URL}/ den Status ${pubcode} statt 200 — Proxy prüfen (Site auf 127.0.0.1:${PORT}; /api/payments/* reicht der Site-Container an payments:8090 weiter). Details: TROUBLESHOOTING.md, Abschnitt „502“."
  fi
else
  log "Hinweis: PUBLIC_SITE_URL nicht gesetzt — öffentliche URL nicht geprüft."
fi

SUMMARY="DEPLOY ERFOLGREICH: Container healthy, alle Routen 200, Smoke-Test grün"
if [ "$WITH_DB" = "1" ]; then SUMMARY="${SUMMARY}, Adminer erreichbar"; fi
if [ "$WITH_PAYMENTS" = "1" ]; then SUMMARY="${SUMMARY}, Payments healthy"; fi
log "${SUMMARY}."
"${COMPOSE[@]}" ps 2>/dev/null || docker ps -f "name=^${SERVICE}$"
