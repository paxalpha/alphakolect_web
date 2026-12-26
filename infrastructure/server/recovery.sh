#!/usr/bin/env bash
# Continuous recovery of the database (docs/operations/CONTINUOUS_RECOVERY.md). It prints no secret.
#
#   recovery.sh up                  start the database with WAL archiving (always start it this way)
#   recovery.sh init                create the store's stanza and prove that a WAL segment reaches it
#   recovery.sh backup [full|diff]  take a base backup (default: full on Sunday, otherwise diff)
#   recovery.sh info                what the store holds
#   recovery.sh restore [--target "YYYY-MM-DD HH:MM:SS+00"]
#                                   replace the data directory from the store: the latest point, or a chosen time
#   recovery.sh removals <list>     from the list written before a restore, what has come back since
#
# It reads database.env and recovery.env from ALPHAKOLECT_ETC (default /etc/alphakolect-pilot). A restore writes its
# lists of removals (ids only) to ALPHAKOLECT_REMOVALS_DIR (default /var/backups/alphakolect-removals).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
etc=${ALPHAKOLECT_ETC:-/etc/alphakolect-pilot}
stanza=alphakolect
restoring=alphakolect-pilot-restore
removals=${ALPHAKOLECT_REMOVALS_DIR:-/var/backups/alphakolect-removals}
before=""

# A restore brings back what was removed after the point restored to (CONTINUOUS_RECOVERY.md section 5), so it is listed
# from the database as it was: customers whose personal details were removed, and every ticket, to see which were deleted.
# A database with no business in it is refused: an empty one would read as "nothing was removed".
read -r -d '' removed_sql <<'SQL' || true
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenancy.merchants) THEN RAISE EXCEPTION 'no business in this database'; END IF;
END $$;
SELECT 'customer', merchant_id, id, to_char(anonymised_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  FROM customers.customers WHERE status = 'anonymised';
SELECT to_regclass('support.tickets') IS NOT NULL AS tickets \gset
\if :tickets
SELECT 'ticket', merchant_id, id, '-' FROM support.tickets;
\endif
SQL

fail() { echo "FAILED: $*" >&2; exit 1; }

compose() {
  docker compose --env-file "$etc/database.env" --env-file "$etc/recovery.env" \
    -f "$here/compose.yaml" -f "$here/compose.recovery.yaml" \
    ${RECOVERY_COMPOSE_EXTRA:+-f "$RECOVERY_COMPOSE_EXTRA"} "$@"
}

pgbr() { compose exec -T -u postgres postgres pgbackrest --stanza="$stanza" "$@"; }

# SQL as the cluster's superuser, in a named container.
sql_in() { docker exec -i "$1" psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c "$2"; }

# A restore throws the current data directory away (after keeping a copy), so it refuses while the application is using
# the database. A database too broken to answer is the case a restore is for, so that does not stop it.
refuse_while_in_use() {
  local clients
  clients=$(sql_in alphakolect-pilot-postgres \
    "SELECT count(*) FROM pg_stat_activity WHERE usename LIKE 'alphakolect\_%'" 2>/dev/null) || return 0
  [ "$clients" = 0 ] || fail "$clients application connections are open: stop the API, web, scheduler and relay first"
}

keep_data_directory() {
  compose run --rm --no-deps -T -u root -e KEEP="$1" postgres bash -euc '
    data=/var/lib/postgresql/data
    if [ -n "$(ls -A "$data")" ]; then
      mkdir -p "/var/lib/postgresql/aside/$KEEP"
      cp -a "$data/." "/var/lib/postgresql/aside/$KEEP/"
      echo "the data directory as it was is kept in the aside volume: $KEEP"
    fi
  '
}

empty_data_directory() {
  compose run --rm --no-deps -T -u root postgres bash -euc '
    data=/var/lib/postgresql/data
    find "$data" -mindepth 1 -delete
    chown postgres:postgres "$data"
    chmod 700 "$data"
  '
}

# The data directory as it was is started for this alone: no port, a local socket, nothing archived. It cannot be read
# when there is none (a new machine), when it is damaged, or when an earlier restore of it did not finish.
read_removals() {
  compose run --rm --no-deps -T -u postgres -e REMOVED_SQL="$removed_sql" postgres bash -euc '
    data=/var/lib/postgresql/data
    [ -f "$data/PG_VERSION" ]
    [ ! -e "$data/recovery.signal" ]
    rm -f "$data/postmaster.pid"
    pg_ctl -D "$data" -o "-c listen_addresses= -k /tmp -c archive_mode=off" -w -t 600 -l /tmp/removals.log start >/dev/null
    trap "pg_ctl -D $data -m fast -w stop >/dev/null" EXIT
    printf "%s\n" "$REMOVED_SQL" | psql -XqAt -F " " -v ON_ERROR_STOP=1 -h /tmp -U alphakolect -d alphakolect
  '
}

list_removed() {
  (umask 077 && mkdir -p "$removals")
  before=$removals/before-$1.txt
  if (umask 077 && read_removals >"$before" 2>"$removals/before-$1.log"); then
    rm -f "$removals/before-$1.log"
  else
    rm -f "$before"
    before=""
    echo "WARNING: the database as it was could not be read, so what was removed after the restore point is NOT LISTED."
    echo "  See CONTINUOUS_RECOVERY.md section 5. Lists from earlier attempts, if any, are in $removals"
  fi
}

# Of what had been removed, what the database in the named container holds again: ids only.
came_back() {
  {
    echo 'CREATE TEMP TABLE was (kind text, merchant_id uuid, id uuid, removed_at text);'
    echo "COPY was FROM STDIN WITH (DELIMITER ' ');"
    cat "$2"
    echo '\.'
    echo "SELECT 'customer', c.merchant_id, c.id, w.removed_at FROM was w JOIN customers.customers c ON c.id = w.id
      WHERE w.kind = 'customer' AND c.status <> 'anonymised';"
    echo "SELECT to_regclass('support.tickets') IS NOT NULL AS tickets \\gset"
    echo '\if :tickets'
    echo "SELECT 'ticket', t.merchant_id, t.id, '-' FROM support.tickets t
      WHERE NOT EXISTS (SELECT 1 FROM was w WHERE w.kind = 'ticket' AND w.id = t.id);"
    echo '\endif'
  } | docker exec -i "$1" psql -XqAt -F ' ' -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect
}

# The restored database is first started with NO published port, so that nothing can reach it until it is made safe:
# sessions and unused links that were already ended after the restore point would otherwise work again, and the relay
# would send again what it sent after that point.
recover_then_make_safe() {
  docker rm -f "$restoring" >/dev/null 2>&1 || true
  compose run -d --no-deps --name "$restoring" postgres >/dev/null
  local state=""
  for _ in $(seq 1 1800); do
    [ "$(docker inspect -f '{{.State.Running}}' "$restoring")" = true ] || break
    state=$(sql_in "$restoring" "SELECT pg_is_in_recovery()" 2>/dev/null) && [ "$state" = f ] && break
    sleep 1
  done
  if [ "$state" != f ]; then
    docker logs --tail 40 "$restoring" >&2 || true
    docker rm -f "$restoring" >/dev/null 2>&1 || true
    fail "the restored database did not finish recovering (a target later than the newest WAL sent does this)"
  fi
  # A database restored to before its first migration has nothing to end.
  if [ "$(sql_in "$restoring" "SELECT to_regclass('identity.sessions') IS NOT NULL")" = t ]; then
    sql_in "$restoring" "UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'database_restored'
      WHERE revoked_at IS NULL" >/dev/null
    local table
    for table in identity.one_time_tokens identity.mfa_challenges identity.membership_selection_challenges; do
      sql_in "$restoring" "UPDATE $table SET expires_at = now() WHERE consumed_at IS NULL AND expires_at > now()" >/dev/null
    done
    for table in tenancy.invitations customers.app_invitations; do
      sql_in "$restoring" "UPDATE $table SET expires_at = now()
        WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()" >/dev/null
    done
    echo "every session is ended, and every unused link, code and invitation is expired"
  fi
  if [ "$(sql_in "$restoring" "SELECT to_regprocedure('jobs.relay_hold(text)') IS NOT NULL")" = t ]; then
    sql_in "$restoring" "SELECT jobs.relay_hold('the database was restored')" >/dev/null
    echo "the relay is HELD: release it only after the steps in CONTINUOUS_RECOVERY.md"
  fi
  if [ -n "$before" ] && [ "$(sql_in "$restoring" "SELECT to_regclass('customers.customers') IS NOT NULL")" = t ]; then
    local redo=${before/before-/redo-}
    (umask 077 && came_back "$restoring" "$before" >"$redo")
    if [ -s "$redo" ]; then
      echo "REDO: $(wc -l <"$redo") removal(s) came back with the restore. Ids only, in $redo"
    else
      echo "nothing that had been removed came back"
    fi
  fi
  docker stop -t 60 "$restoring" >/dev/null
  docker rm "$restoring" >/dev/null
}

restore() {
  local options=()
  if [ "${1:-}" = --target ]; then
    [ -n "${2:-}" ] || fail '--target needs a time, such as "2026-12-24 09:30:00+00"'
    options=(--type=time "--target=$2" --target-action=promote)
  elif [ -n "${1:-}" ]; then
    fail "unknown argument: $1"
  fi
  refuse_while_in_use
  compose stop postgres >/dev/null
  local stamp
  stamp=$(date -u +%Y%m%d-%H%M%S)
  keep_data_directory "$stamp"
  list_removed "$stamp"
  empty_data_directory
  compose run --rm --no-deps -T -u postgres postgres pgbackrest --stanza="$stanza" "${options[@]}" restore
  recover_then_make_safe
  compose up -d --wait postgres
  echo "restored. Take a full backup now: recovery.sh backup full"
}

case "${1:-}" in
  up) compose up -d --wait --build ;;
  init)
    pgbr stanza-create
    pgbr check
    ;;
  backup)
    type=${2:-}
    if [ -z "$type" ]; then
      type='diff'
      if [ "$(date -u +%u)" = 7 ]; then type='full'; fi
    fi
    case "$type" in full | diff) ;; *) fail "backup takes full or diff" ;; esac
    pgbr --type="$type" backup
    ;;
  info) pgbr info ;;
  removals)
    [ -f "${2:-}" ] || fail "give a list written before a restore, such as $removals/before-TIME.txt"
    came_back alphakolect-pilot-postgres "$2"
    ;;
  restore)
    shift
    restore "$@"
    ;;
  *) fail "use: recovery.sh up | init | backup [full|diff] | info | restore [--target TIME] | removals <list>" ;;
esac
