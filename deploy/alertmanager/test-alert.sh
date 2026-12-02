#!/bin/sh
# Feuert einen synthetischen Alarm direkt in den laufenden Alertmanager und
# prüft, dass er dort ankam: Route, Mail-Template, SMTP-Relay und die
# Prometheus-Verdrahtung werden dabei getestet, ohne auf einen echten Ausfall
# zu warten.
#
#   sh deploy/alertmanager/test-alert.sh             # Name: TestAlarm
#   sh deploy/alertmanager/test-alert.sh TestAlarm2  # zweiter Lauf
#
# Alertmanager entdoppelt nach Labels: ein zweiter Lauf mit demselben Namen
# wird nicht erneut gemailt, solange der erste Alarm aktiv oder noch nicht
# aufgelöst ist. Für einen frischen Test also einen anderen Namen nehmen.
set -eu

NAME=${1:-TestAlarm}
BASE=${ALERTMANAGER_URL:-http://127.0.0.1:9093}

case "$NAME" in
  '' | *[!A-Za-z0-9_]*)
    echo "Name darf nur [A-Za-z0-9_] enthalten: $NAME" >&2
    exit 2
    ;;
esac

# endsAt in 10 Minuten: der Alarm löst sich selbst auf und schickt (wegen
# send_resolved) die Entwarnung hinterher.
ENDS=$(date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null \
  || date -u -v+10M +%Y-%m-%dT%H:%M:%SZ)

payload=$(cat <<EOF
[{"labels":{"alertname":"$NAME","severity":"warning","job":"alert-test"},
  "annotations":{"summary":"Testalarm aus deploy/alertmanager/test-alert.sh — bitte ignorieren",
                 "description":"Prüft Route, Mail-Template und SMTP-Relay. Entwarnung kommt gegen $ENDS."},
  "endsAt":"$ENDS"}]
EOF
)

code=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v2/alerts" \
  -H 'Content-Type: application/json' --data "$payload") || code=000

if [ "$code" != "200" ]; then
  echo "POST $BASE/api/v2/alerts -> HTTP $code (läuft der Container? Config gültig?)" >&2
  exit 1
fi

# Der POST ist nur angenommen — der Alarm muss mit genau diesem endsAt
# gespeichert sein. Ein alter Alarm gleichen Namens darf den Test nicht bestehen
# lassen, sonst „beweist“ ein zweiter Lauf den ersten.
stored=$(curl -sS --get "$BASE/api/v2/alerts" \
  --data 'active=true' --data-urlencode "filter=alertname=\"$NAME\"") || stored=''
if ! printf '%s' "$stored" | grep -Fq "\"alertname\":\"$NAME\""; then
  echo "Alarm $NAME steht nach dem POST nicht in /api/v2/alerts" >&2
  exit 1
fi
if ! printf '%s' "$stored" | grep -Fq "\"endsAt\":\"$ENDS\""; then
  echo "Alarm $NAME ist gespeichert, aber mit anderem endsAt — läuft noch ein älterer Test? Dann anderen Namen nehmen." >&2
  exit 1
fi

# Der Test trifft den Alertmanager direkt. Ob Prometheus ihn überhaupt findet,
# sagt dessen eigene Sicht — sonst bliebe die halbe Kette ungeprüft.
PROM=${PROMETHEUS_URL:-http://127.0.0.1:9090}
if discovered=$(curl -fsS --max-time 3 "$PROM/api/v1/alertmanagers" 2>/dev/null); then
  if printf '%s' "$discovered" | grep -Fq '"activeAlertmanagers":[]'; then
    echo "Prometheus $PROM kennt keinen Alertmanager — alerting:-Block und Prometheus-Neustart prüfen." >&2
    exit 1
  fi
  if ! printf '%s' "$discovered" | grep -Fq 'activeAlertmanagers'; then
    echo "Unerwartete Antwort von $PROM/api/v1/alertmanagers" >&2
    exit 1
  fi
  echo "Kette: Prometheus $PROM hat den Alertmanager entdeckt."
else
  echo "Hinweis: $PROM/api/v1/alertmanagers nicht abrufbar — die Zustellung Prometheus -> Alertmanager bleibt ungeprüft." >&2
fi

echo "Testalarm $NAME aktiv (endsAt $ENDS)."
echo "Mail: nach group_wait 10-30 s in der Alarm-Mailbox."
echo "Entwarnung nach endsAt (group_interval kann sie bis zu 5 min später schicken)."
echo "Sichtbar unter $BASE/#/alerts (per SSH-Tunnel auf 127.0.0.1:9093)."
