#!/usr/bin/env bash
# Prüft beide Health-Endpunkte und urteilt selbst: Statuszeile, database,
# providers. Exit 0 = beide grün, 1 = mindestens einer rot (mit Grund).
#
#   deploy/hosting/health-check.sh
#   PUBLIC_URL=https://staging.example/api/payments/health deploy/hosting/health-check.sh
#
# Der Sinn gegenüber zwei curl-Aufrufen: es wird nicht nur „läuft" gemeldet,
# sondern auseinandergehalten, wer schuld ist (Service/DB vs. Caddy).
set -uo pipefail

LOCAL_URL="${LOCAL_URL:-http://127.0.0.1:8090/api/payments/health}"
PUBLIC_URL="${PUBLIC_URL:-https://apinex.bond/api/payments/health}"
TIMEOUT="${TIMEOUT:-10}"
PROVIDERS="stripe nowpayments"

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

field() { # field <name> -> Wert aus dem JSON-Body (kein jq nötig)
  sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$TMP" | head -1
}

list_providers() { # -> "stripe,nowpayments"
  sed -n 's/.*"providers":\[\([^]]*\)\].*/\1/p' "$TMP" | tr -d '" '
}

# check <label> <url> -> CODE, VERDICT
# Ein JSON-Body gewinnt gegen den Statuscode: antwortet der Service mit
# 503/degraded, ist er erreichbar und die DB das Problem — nicht der Proxy.
check() {
  local label="$1" url="$2" code status db provs missing=""
  : >"$TMP"
  code="$(curl -sS -m "$TIMEOUT" -o "$TMP" -w '%{http_code}' "$url" 2>/dev/null)"
  code="${code:-000}"
  status="$(field status)"
  db="$(field database)"
  provs="$(list_providers)"

  if [ "$code" = "000" ] && [ -z "$status" ]; then
    VERDICT="keine Antwort (Timeout/Verbindung)"
  elif [ -n "$status" ]; then
    for p in $PROVIDERS; do
      case ",$provs," in *",$p,"*) ;; *) missing="$missing $p";; esac
    done
    if [ "$status" != "ok" ]; then
      VERDICT="$code, status=$status${db:+, database=$db} — Service erreichbar, DB/Abhängigkeit nicht"
    elif [ "$db" != "up" ]; then
      VERDICT="$code, database=${db:-?} (select 1 schlägt fehl)"
    elif [ -n "$missing" ]; then
      VERDICT="$code, Provider fehlt:$missing"
    elif [ "$code" != "200" ]; then
      VERDICT="$code trotz gültigem Body — Statuszeile falsch"
    else
      VERDICT="ok"
    fi
  else
    case "$code" in
      404)
        if grep -q '"statusCode":404' "$TMP"; then
          VERDICT="404 von einer anderen App (JSON statusCode) — Proxy zeigt auf den falschen Upstream"
        else
          VERDICT="404 — Pfad nicht geroutet (falscher Port/Pfad, oder fehlende Caddy-Regel)"
        fi
        ;;
      502|503|504) VERDICT="$code ohne JSON — Proxy erreicht den Service nicht";;
      *) VERDICT="$code — unerwartet (kein JSON im Body)";;
    esac
  fi

  printf '%-6s %-3s status=%-8s database=%-4s providers=%s\n' \
    "$label" "$code" "${status:--}" "${db:--}" "${provs:--}"
  CODE="$code"
}

check local "$LOCAL_URL";  LOCAL_VERDICT="$VERDICT"
check public "$PUBLIC_URL"; PUBLIC_VERDICT="$VERDICT"

echo
if [ "$LOCAL_VERDICT" = "ok" ] && [ "$PUBLIC_VERDICT" = "ok" ]; then
  echo "OK: beide Aufrufe grün (200, status=ok, database=up, alle Provider)"
  exit 0
fi

if [ "$LOCAL_VERDICT" != "ok" ]; then
  echo "FAIL: local — $LOCAL_VERDICT"
  case "$LOCAL_VERDICT" in
    404*) echo "      → local läuft ohne Caddy: lauscht auf 8090 etwas anderes? (ss -ltnp | grep 8090)";;
    *Provider\ fehlt*) echo "      → Provider-Keys: deploy/.env.payments prüfen (set-env.sh), payments neu starten";;
    *) echo "      → Service/DB: Container läuft? DATABASE_URL? Migrationen eingespielt?";;
  esac
  [ "$PUBLIC_VERDICT" = "ok" ] && echo "      → public ist grün, obwohl local rot ist: zeigt auf eine andere Instanz?"
else
  echo "FAIL: public — $PUBLIC_VERDICT"
  case "$PUBLIC_VERDICT" in
    404*) echo "      → local grün, also nur Caddy: handle /api/payments/* fehlt oder steht hinter dem Website-handle";;
    *Proxy*|*keine\ Antwort*) echo "      → local grün, also Caddy→127.0.0.1:8090 (Upstream) oder TLS";;
    *) echo "      → local grün, der Unterschied liegt in der Proxy-Kette";;
  esac
fi
exit 1
