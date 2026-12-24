#!/usr/bin/env bash
# Continuous recovery of the database (docs/operations/CONTINUOUS_RECOVERY.md). It prints no secret.
#
#   recovery.sh up                  start the database with WAL archiving (always start it this way)
#   recovery.sh init                create the store's stanza and prove that a WAL segment reaches it
#   recovery.sh backup [full|diff]  take a base backup (default: full on Sunday, otherwise diff)
#   recovery.sh info                what the store holds
#
# It reads database.env and recovery.env from ALPHAKOLECT_ETC (default /etc/alphakolect-pilot).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
etc=${ALPHAKOLECT_ETC:-/etc/alphakolect-pilot}
stanza=alphakolect

fail() { echo "FAILED: $*" >&2; exit 1; }

compose() {
  docker compose --env-file "$etc/database.env" --env-file "$etc/recovery.env" \
    -f "$here/compose.yaml" -f "$here/compose.recovery.yaml" \
    ${RECOVERY_COMPOSE_EXTRA:+-f "$RECOVERY_COMPOSE_EXTRA"} "$@"
}

pgbr() { compose exec -T -u postgres postgres pgbackrest --stanza="$stanza" "$@"; }

case "${1:-}" in
  up) compose up -d --wait --build ;;
  init)
    pgbr stanza-create
    pgbr check
    ;;
  backup)
    type=${2:-}
    if [ -z "$type" ]; then
      type=diff
      if [ "$(date -u +%u)" = 7 ]; then type=full; fi
    fi
    case "$type" in full | diff) ;; *) fail "backup takes full or diff" ;; esac
    pgbr --type="$type" backup
    ;;
  info) pgbr info ;;
  *) fail "use: recovery.sh up | init | backup [full|diff] | info" ;;
esac
