#!/bin/sh
# Einzel-Container ohne Compose. DB muss erreichbar sein: entweder im selben
# Containernetz oder DATABASE_URL in der Env-Datei zeigt auf eine gemanagte DB.
# Runtime waehlen: CONTAINER_BIN=podman (Default: docker). Rootless-Hinweis
# fuer Podman: Host-Loopback ist nicht 127.0.0.1 — dann host.containers.internal
# oder gemanagte DATABASE_URL nutzen. Keine Secrets hier — nur Env-Datei.
set -eu
cd "$(dirname "$0")/../.."

BIN="${CONTAINER_BIN:-docker}"

# Build-Context ist das Repo-Root, damit deploy/db mit ins Image kann.
"$BIN" build -t apinex-payments -f payments/Dockerfile .

"$BIN" rm -f payments 2>/dev/null || true
"$BIN" run -d --name payments --restart unless-stopped \
  --env-file deploy/.env.payments \
  -p 127.0.0.1:8090:8090 \
  apinex-payments

# Der Start hängt an der DB-Verbindung: lieber bis ~30 s pollen als blind
# schlafen und bei langsamer DB fälschlich "kaputt" zu melden. `-m 1` ist
# Pflicht: ohne Timeout hängt ein Dienst, der die Verbindung annimmt und nie
# antwortet, für immer.
n=0
until curl -fsS -m 1 -o /dev/null http://127.0.0.1:8090/api/payments/health 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -ge 15 ]; then
    echo "payments antwortet nicht auf 127.0.0.1:8090 — letzte Logzeilen:" >&2
    "$BIN" logs --tail 30 payments >&2 || true
    exit 1
  fi
  sleep 1
done
echo "payments up"
