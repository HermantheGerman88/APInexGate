#!/bin/sh
# Compatibility wrapper: provisioning lives in svix-provision.mjs, which also
# creates the application (and optionally an endpoint/test message) — the old
# script could only create event types.
#
#   SVIX_API_KEY='testsk_...eu' ./scripts/svix-setup.sh
#   SVIX_API_KEY='sk_...eu' SVIX_SERVER_URL='https://api.eu.svix.com' ./scripts/svix-setup.sh
#
# Read-only plan first:  ./scripts/svix-setup.sh --no-apply
# (svix-provision.mjs defaults to a read-only plan; --apply is appended here so
# existing callers keep their "set it up" meaning.)
set -eu
if [ "${1:-}" = "--no-apply" ]; then
  shift
  exec node "$(dirname "$0")/svix-provision.mjs" "$@"
fi
exec node "$(dirname "$0")/svix-provision.mjs" --apply "$@"
