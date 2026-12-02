#!/bin/sh
# Restore mit Leitplanken (DATABASE.md §7b/§7c als ausführbare Wahrheit):
# Checksumme zuerst, Drill nur in eigenem Container/Volume, nie in die
# belebte db. Der Normalfall ist der Drill (Quartal + nach Schemawechsel);
# der Prod-Pfad (§8 Schritt 7, nur frische Volumes) braucht zwei Schlüssel.
#
# Der Dump muss OFFLINE entschlüsselt vorliegen — Ciphertext (.age) wird
# abgewiesen, nie auf dem VPS entschlüsseln (der VPS kann nur verschlüsseln).
#
#   ./deploy/offsite/restore-offsite.sh --dump FILE --checksum-file FILE
#     [--drill-name NAME] [--volume NAME] [--image IMAGE] [--keep] [--dry-run]
#   ./deploy/offsite/restore-offsite.sh --dump FILE --checksum-file FILE
#     --prod-fresh-db   (nur mit CONFIRM_PROD_RESTORE=yes im Environment)
#
# Trockener Testpfad ohne Docker: --dry-run prüft alle Eingaben lokal
# (Dateien da, Checksumme grün, Namen erlaubt) und druckt den Plan, ohne
# einen einzigen Docker-Befehl auszuführen. Dazu: sh -n (Syntax),
# --help, und die Ablehnungsfälle unten (Exit 2).
#
# Exit codes: 0 = ok (Drill bestanden bzw. Prod-Restore sauber),
# 1 = Restore/Verifikation fehlgeschlagen, 2 = Benutzung/Leitplanke
# (falsche Datei, verbotener Name, fehlende Bestätigung, Checksumme rot).
# Nur der Prod-Pfad schreibt in eine echte DB; der Drill fasst ausschließlich
# die eigenen Drill-Ressourcen an und räumt sie wieder weg.

set -eu

DUMP=""
CHECKSUM_FILE=""
CONTAINER="db-drill"
VOLUME="apinex_drill_restore"
IMAGE="postgres:17"
KEEP=0
DRY_RUN=0
PROD=0

usage() {
  sed -n '2,/^$/p' "$0" | sed 's/^# \?//'
}

say() {
  echo "restore: $1"
}

refuse() {
  echo "restore ABGELEHNT: $1" >&2
  exit 2
}

need() {
  command -v "$1" >/dev/null 2>&1 || refuse "$1 fehlt (Pfad/Install prüfen)"
}

# dc ohne Payments-Overlay: Restore braucht nur die DB (DATABASE.md §7).
dc() {
  docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml "$@"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP="${2:?--dump braucht eine Datei}"; shift 2 ;;
    --checksum-file) CHECKSUM_FILE="${2:?--checksum-file braucht eine Datei}"; shift 2 ;;
    --drill-name) CONTAINER="${2:?--drill-name braucht einen Namen}"; shift 2 ;;
    --volume) VOLUME="${2:?--volume braucht einen Namen}"; shift 2 ;;
    --image) IMAGE="${2:?--image braucht ein Image}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --prod-fresh-db) PROD=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) refuse "unbekanntes Argument: $1 (siehe --help)" ;;
  esac
done

[ -n "$DUMP" ] || refuse "--dump fehlt"
[ -n "$CHECKSUM_FILE" ] || refuse "--checksum-file fehlt"
[ -f "$DUMP" ] || refuse "Dump nicht gefunden: $DUMP"
[ -f "$CHECKSUM_FILE" ] || refuse "Checksummen-Datei nicht gefunden: $CHECKSUM_FILE"

# Ciphertext hat hier nichts zu suchen — Entschlüsselung passiert OFFLINE
# (Umschlag-Teil U1, nie auf dem VPS). Beide Tests, damit weder Endung
# noch Inhalt durchrutschen.
case "$DUMP" in
  *.age) refuse "$DUMP ist Ciphertext — OFFLINE entschlüsseln (age -d), nie auf dem VPS" ;;
esac
if head -c 32 "$DUMP" 2>/dev/null | grep -q "age-encryption.org"; then
  refuse "$DUMP sieht nach age-Ciphertext aus — OFFLINE entschlüsseln, nie auf dem VPS"
fi

# Die Prüfsumme muss genau diesen Dump meinen, nicht irgendeine Datei.
case "$(cat "$CHECKSUM_FILE")" in
  *"$(basename "$DUMP")"* | *"-"*) : ;;
  *) refuse "$CHECKSUM_FILE nennt nicht $DUMP (falsches Paar?)" ;;
esac

# Verbotene Namen zuerst — bevor irgendetwas mit Docker passiert. Der Drill
# darf Prod-Namen nicht einmal berühren, geschweige denn benutzen.
if [ "$CONTAINER" = "db" ]; then
  refuse "Container-Name 'db' ist die Produktions-DB — Drill nur als $CONTAINER-ähnlich"
fi
case "$VOLUME" in
  *pg-data*|*pg-backups*) refuse "Volume '$VOLUME' riecht nach Produktion (pg-data/pg-backups) — Drill nur auf eigenem Volume" ;;
esac

# 1. Checksumme zuerst (liest nur, beweist Integrität vor dem Restore).
say "1/5 Checksumme prüfen: $DUMP"
(cd "$(dirname "$CHECKSUM_FILE")" && sha256sum -c "$(basename "$CHECKSUM_FILE")") \
  || refuse "Checksumme rot — Dump anfassen verboten, Befund sichern"

# Zweiter Schlüssel für den Prod-Pfad — auch im Dry-Run, damit der Plan
# nie ohne beide Schlüssel gezeigt wird.
if [ "$PROD" = 1 ] && [ "${CONFIRM_PROD_RESTORE:-}" != "yes" ]; then
  refuse "Prod-Restore braucht CONFIRM_PROD_RESTORE=yes (zweiter Schlüssel neben --prod-fresh-db)"
fi

if [ "$DRY_RUN" = 1 ]; then
  say "DRY-RUN: Eingaben ok — Plan wäre:"
  if [ "$PROD" = 1 ]; then
    say "DRY-RUN: pg_restore --clean --if-exists in Compose-db < $DUMP"
    say "DRY-RUN: migrate --dry-run (erwartet clean)"
  else
    say "DRY-RUN: volume create $VOLUME"
    say "DRY-RUN: run -d --name $CONTAINER ($IMAGE) + pg_isready warten"
    say "DRY-RUN: create role apinex_app nologin"
    say "DRY-RUN: pg_restore --no-owner < $DUMP"
    say "DRY-RUN: Verifikation (Zeilen, Ledger-Invariante, schema_migrations)"
    if [ "$KEEP" = 0 ]; then say "DRY-RUN: aufräumen ($CONTAINER, $VOLUME)"; fi
  fi
  say "DRY-RUN ok (nichts ausgeführt)"
  exit 0
fi

need docker

# Bestand schützen: vorhandene Drill-Reste nicht kapern, sondern melden.
if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  refuse "Container '$CONTAINER' existiert bereits — erst alten Drill aufräumen, nichts kapern"
fi
if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  refuse "Volume '$VOLUME' existiert bereits — erst alten Drill aufräumen, nichts kapern"
fi

# Prod-Pfad (§8 Schritt 7): nur frische Volumes, nur mit zweitem Schlüssel.
# Auf belebter db ist jeder Restore verboten — dort gilt nur der Drill.
if [ "$PROD" = 1 ]; then
  say "WARNUNG: Prod-Restore in Compose-db — nur auf leeren Volumes aus Schritt 6 erlaubt"
  say "2/3 einspielen (pg_restore --clean --if-exists)"
  # shellcheck disable=SC2016
  dc exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < "$DUMP"
  say "3/3 migrate --dry-run (erwartet clean — Tracker kam mit dem Dump mit)"
  docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml \
    run --rm payments node scripts/migrate.mjs --dry-run
  say "prod restore ok"
  exit 0
fi

CREATED_CONTAINER=0
CREATED_VOLUME=0
cleanup_drill() {
  if [ "$KEEP" = 1 ]; then
    say "Aufräumen übersprungen (--keep): $CONTAINER, $VOLUME bleiben stehen"
    return 0
  fi
  # Ausschließlich Drill-Ressourcen mit exaktem Namen — nie etwas anderes.
  if [ "$CREATED_CONTAINER" = 1 ]; then docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi
  if [ "$CREATED_VOLUME" = 1 ]; then docker volume rm "$VOLUME" >/dev/null 2>&1 || true; fi
}
trap 'cleanup_drill' EXIT INT TERM

# 2. Drill-Container auf EIGENEM Volume (Prod-Namen kommen hier nicht vor).
say "2/5 Drill-Volume + Container anlegen ($VOLUME, $CONTAINER)"
docker volume create "$VOLUME" >/dev/null
CREATED_VOLUME=1
docker run -d --name "$CONTAINER" \
  -v "$VOLUME:/var/lib/postgresql/data" \
  -e POSTGRES_PASSWORD=drill-nur-lokal -e POSTGRES_DB=drill \
  "$IMAGE" >/dev/null
CREATED_CONTAINER=1
READY=0
i=0
while [ "$i" -lt 30 ]; do
  if docker exec "$CONTAINER" pg_isready -U postgres >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
  i=$((i + 1))
done
[ "$READY" = 1 ] || { echo "restore FEHLGESCHLAGEN: $CONTAINER wurde nicht bereit" >&2; exit 1; }

# 3. Einspielen. Der Dump enthält GRANTs an die App-Rolle, legt sie aber mit
# --no-owner nicht an — Rolle vorab erzeugen, sonst scheitern nur die GRANTs.
say "3/5 einspielen (pg_restore --no-owner)"
docker exec "$CONTAINER" psql -U postgres -d drill -c "create role apinex_app nologin" >/dev/null
docker exec -i "$CONTAINER" pg_restore -U postgres -d drill --no-owner < "$DUMP"

# 4. Verifikation, nur lesend: Zeilen plausibel, Ledger-Invariante ohne
# Verletzung, Migrations-Stand vollständig.
say "4/5 verifizieren (nur lesend)"
docker exec "$CONTAINER" psql -U postgres -d drill -t -A -c \
  "select 'users', count(*) from users union all \
   select 'orders', count(*) from orders union all \
   select 'usage_events', count(*) from usage_events union all \
   select 'credit_ledger', count(*) from credit_ledger;"
VIOLATIONS="$(docker exec "$CONTAINER" psql -U postgres -d drill -t -A -c \
  "select count(*) from ( \
     select user_id from credit_ledger group by user_id \
     having sum(delta_cents) != (select balance_cents from users u where u.id = user_id) \
   ) t;" | tr -d '[:space:]')"
if [ -z "$VIOLATIONS" ] || [ "$VIOLATIONS" != "0" ]; then
  echo "restore FEHLGESCHLAGEN: Ledger-Invariante verletzt (${VIOLATIONS:-unbekannt})" >&2
  exit 1
fi
docker exec "$CONTAINER" psql -U postgres -d drill -c \
  "select version from schema_migrations order by version;"

# 5. Aufräumen (Trap macht es auch bei Abbruch) + Nachweis, dass Prod steht.
say "5/5 aufräumen"
cleanup_drill
trap - EXIT INT TERM
docker volume ls | grep -E 'pg-data|pg-backups' || true
say "drill ok (pg-data und pg-backups unberührt)"
