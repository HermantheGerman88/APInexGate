#!/usr/bin/env bash
# Sets one key in deploy/.env.payments — the file the service actually reads
# (deploy/hosting/container-run.sh:16, compose env_file) — and never in the
# template. The value comes from stdin and is never echoed: the output only
# says which key changed and how long the value is.
#
#   printf '%s\n' "$URL" | deploy/hosting/set-env.sh DISCORD_OPS_WEBHOOK_URL
#   deploy/hosting/set-env.sh DISCORD_OPS_WEBHOOK_URL   # prompts, input hidden
#
# Idempotent: the key is replaced in place, everything else in the file stays.
# Exit 0 = written, 1 = usage/validation error (file untouched).
set -euo pipefail

if [[ $# -ne 1 ]]; then
  cat >&2 <<'EOF'
usage: set-env.sh KEY
  KEY   UPPER_SNAKE_CASE name, e.g. DISCORD_OPS_WEBHOOK_URL
  value is read from stdin (one line) or typed at a hidden prompt
EOF
  exit 1
fi

key="$1"
if [[ ! "$key" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
  echo "error: ungültiger Key '$key' — erwartet UPPER_SNAKE_CASE" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target="$script_dir/../.env.payments"

# -t 0: stdin is a terminal -> ask without echoing. Otherwise read the line.
if [[ -t 0 ]]; then
  read -r -s -p "Wert für ${key}: " value
  echo >&2
else
  IFS= read -r value || true
fi

value="${value%$'\r'}"
quotes=""
if [[ ${#value} -ge 2 && ( ( "$value" == \"*\" ) || ( "$value" == \'*\' ) ) ]]; then
  value="${value:1:${#value}-2}"
  quotes=", Anführungszeichen entfernt"
fi
# Blanks an den Rändern sind beim Einfügen fast immer ein Unfall; Leerzeichen
# mitten im Wert bleiben erlaubt, env-Dateien können das.
value="${value#"${value%%[![:space:]]*}"}"
value="${value%"${value##*[![:space:]]}"}"

if [[ -z "$value" ]]; then
  echo "error: leerer Wert — nichts geschrieben" >&2
  exit 1
fi
if [[ "$value" == *"<"* || "$value" == *">"* ]]; then
  echo "error: Platzhalter erkannt ('<' oder '>') — echten Wert einsetzen" >&2
  exit 1
fi

replaced="neu"
if [[ -f "$target" ]] && grep -qE "^${key}=" "$target"; then
  replaced="ersetzt"
fi

tmp="$(mktemp "${target}.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

if [[ -f "$target" ]]; then
  grep -vE "^${key}=" "$target" >"$tmp" || true
fi
printf '%s=%s\n' "$key" "$value" >>"$tmp"
chmod 600 "$tmp"
mv "$tmp" "$target"
trap - EXIT

printf 'file: deploy/.env.payments\n'
printf 'set: %s (len=%d, %s%s)\n' "$key" "${#value}" "$replaced" "$quotes"
printf 'next: payments neu starten — die Env wird nur beim Start gelesen\n'
