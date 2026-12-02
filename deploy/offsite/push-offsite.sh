#!/bin/sh
# Nightly encrypted offsite push of the local pg_dump.
#
# Reads today's dump made by deploy/cron/apinex-backup from the pg-backups
# volume, verifies its checksum, encrypts it with age (public key only — the
# VPS can never decrypt), and uploads the ciphertext plus the plaintext
# checksum to S3-compatible object storage (AWS S3, R2, …).
#
# Config comes from the environment (cron sources deploy/.env.offsite first):
#   OFFSITE_S3_BUCKET (required), OFFSITE_S3_REGION (required),
#   AGE_RECIPIENT (required, age1…), OFFSITE_S3_ENDPOINT (empty = AWS S3),
#   OFFSITE_S3_PREFIX (default nightly/), AWS_ACCESS_KEY_ID,
#   AWS_SECRET_ACCESS_KEY.
# Run from the repo root (/opt/apinex on the VPS). Exit 0 = uploaded and
# verified, anything else = nothing (or only part) was pushed; the local dump
# is never touched or deleted here.

set -eu

: "${OFFSITE_S3_BUCKET:?OFFSITE_S3_BUCKET missing (deploy/.env.offsite)}"
: "${OFFSITE_S3_REGION:?OFFSITE_S3_REGION missing (deploy/.env.offsite)}"
: "${AGE_RECIPIENT:?AGE_RECIPIENT missing (age1… public key in deploy/.env.offsite)}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID missing (deploy/.env.offsite)}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY missing (deploy/.env.offsite)}"

PREFIX="${OFFSITE_S3_PREFIX:-nightly/}"
DATE="$(date +%F)"

command -v age >/dev/null 2>&1 || { echo "age missing (sudo apt install -y age)"; exit 2; }
command -v aws >/dev/null 2>&1 || { echo "aws missing (sudo apt install -y awscli)"; exit 2; }

# Single entry points: compose flags and the optional S3 endpoint each live
# in exactly one place and stay quoted (no word-splitting tricks).
dc() {
  docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml "$@"
}

s3() {
  if [ -n "${OFFSITE_S3_ENDPOINT:-}" ]; then
    aws --endpoint-url "$OFFSITE_S3_ENDPOINT" --region "$OFFSITE_S3_REGION" s3 "$@"
  else
    aws --region "$OFFSITE_S3_REGION" s3 "$@"
  fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
CIPHERTEXT="$TMP/apinex-$DATE.dump.age"

# 1. Local integrity first: push nothing that fails its own checksum.
dc exec -T db sha256sum -c "/backups/apinex-$DATE.sha256"

# 2. Encrypt with the public key only (stream from the volume, ciphertext to tmp).
dc exec -T db cat "/backups/apinex-$DATE.dump" \
  | age --encrypt --recipient "$AGE_RECIPIENT" --output "$CIPHERTEXT"

# 3. Upload ciphertext + plaintext checksum (hash only, leaks nothing).
s3 cp "$CIPHERTEXT" "s3://$OFFSITE_S3_BUCKET/${PREFIX}apinex-$DATE.dump.age"
dc exec -T db cat "/backups/apinex-$DATE.sha256" \
  | s3 cp - "s3://$OFFSITE_S3_BUCKET/${PREFIX}apinex-$DATE.sha256"

# 4. Verify server-side: the object must exist and be non-empty. The awk
# guard passes only digits, so stray stdout noise can never poison the test.
SIZE="$(s3 ls "s3://$OFFSITE_S3_BUCKET/${PREFIX}apinex-$DATE.dump.age" | awk '$3 ~ /^[0-9]+$/ {print $3}')"
if [ -z "${SIZE:-}" ] || [ "$SIZE" -le 0 ]; then
  echo "upload verification failed: object missing or empty"
  exit 1
fi

echo "offsite ok: s3://$OFFSITE_S3_BUCKET/${PREFIX}apinex-$DATE.dump.age ($SIZE bytes)"
