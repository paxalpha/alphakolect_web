#!/usr/bin/env bash
# Continuous recovery of the database (docs/operations/CONTINUOUS_RECOVERY.md). It prints no secret.
#
#   recovery.sh up                  start the database with WAL archiving (always start it this way)
#   recovery.sh init                create the store's stanza and prove that a WAL segment reaches it
#   recovery.sh backup [full|diff]  take a base backup (default: full on Sunday, otherwise diff)
#   recovery.sh record              write which customers' details were removed (ids only) to the store, if that changed,
#                                   mark them as recorded, and say in the store that recording works
#   recovery.sh info                what the store holds
#   recovery.sh restore [--target "YYYY-MM-DD HH:MM:SS+00"] [--emergency] [--again] [--without-record "why"]
#                                   replace the data directory from the store: the latest point, or a chosen time.
#                                   The application must be stopped, and stays unable to start until "complete".
#                                   --emergency: go on although the database cannot be inspected
#                                   --again: redo a restore of a recovery that is still open
#                                   --without-record: only when the record of removals is lost for good
#   recovery.sh complete --checked "what was checked, and by whom" [--list <file>] [--leave-with-money N]
#                                   remove again the personal details that came back, and mark the recovery done.
#                                   --checked is always required: no record can hold the last minutes before a loss
#                                   N: how many removed customers still have money, which a person must then settle
#   recovery.sh removals <list>     from the list written before a restore, what has come back since
#
# It reads database.env and recovery.env from ALPHAKOLECT_ETC (default /etc/alphakolect-pilot). A restore writes its
# lists of removals (ids only) to ALPHAKOLECT_REMOVALS_DIR (default /var/backups/alphakolect-removals).
#
# While ALPHAKOLECT_RECOVERY_STATE/open (default /var/lib/alphakolect-recovery/open) exists, a recovery is not complete:
# the application's units assert that it does not exist, so they cannot start, and no backup is taken. The units name
# the default path, so the setting is changed only to rehearse the script itself.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
etc=${ALPHAKOLECT_ETC:-/etc/alphakolect-pilot}
stanza=alphakolect
restoring=alphakolect-pilot-restore
removals=${ALPHAKOLECT_REMOVALS_DIR:-/var/backups/alphakolect-removals}
before=""
state=${ALPHAKOLECT_RECOVERY_STATE:-/var/lib/alphakolect-recovery}
open=$state/open
# Everything that reads or writes the database. The monitor keeps running: it reads nothing that a restore replaces.
units="api web jobs relay worker backup recovery-backup removals"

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

# One recovery.sh at a time. The lock goes with the process; the open marker stays until the recovery is completed.
take_lock() {
  mkdir -p "$state"
  chmod 755 "$state" # the units and the backup, under their own user, must see the marker
  exec 9>"$state/running.lock"
  flock -n 9 || fail "another recovery.sh is running"
}

# Nothing of the application may be running. A state that cannot be read counts as running.
units_stopped() {
  command -v systemctl >/dev/null || fail "systemctl is not here, so the application cannot be shown to be stopped"
  local unit now running=()
  for unit in $units; do
    now=$(systemctl is-active "alphakolect-pilot-$unit.service" 2>/dev/null) || true
    case "$now" in inactive | failed | unknown) ;; *) running+=("alphakolect-pilot-$unit (${now:-state unreadable})") ;; esac
  done
  [ "${#running[@]}" = 0 ] || fail "stop these first: ${running[*]}"
}

# A restore throws the current data directory away (after keeping a copy), so it refuses while anything of the
# application is connected. A database too broken to answer is the case a restore is for, but then nothing shows that it
# is unused, so it goes on only when told to.
refuse_while_in_use() {
  local clients
  if clients=$(sql_in alphakolect-pilot-postgres \
    "SELECT count(*) FROM pg_stat_activity WHERE usename LIKE 'alphakolect\_%'" 2>/dev/null); then
    [ "$clients" = 0 ] || fail "$clients application connections are open: stop whatever holds them first"
    return 0
  fi
  [ "$1" = yes ] || fail "the database cannot be inspected, so nothing shows that it is unused. Start it (recovery.sh up)
  and try again; if it cannot run, use restore --emergency"
  echo "EMERGENCY: the database was not inspected. NOT PROVED: that no program outside the application's units is using it,"
  echo "  and that what it held can still be read (the removals may not be listed)."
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

# The record of removals in the off-machine store (postgres-recovery/removal-record.sh).
record_store() { compose exec -T -u postgres postgres removal-record "$@"; }

# The list above lives on this machine. So which customers' details were removed is also written to the record in the
# store, as a new object each time it changes. A removal is marked as recorded, and only then shown as final, once the
# store has confirmed the record that holds it. Run every minute: with nothing changed the store is asked nothing until
# the sign of life is four minutes old.
record_removals() {
  [ ! -e "$open" ] || return 0
  mkdir -p "$state"
  chmod 755 "$state"
  exec 8>"$state/record.lock"
  flock -w 120 8 || fail "another record of removals is being written"
  local has list digest now names name="" kept="" alive=0 count can_mark unmarked=0
  has=$(sql_in alphakolect-pilot-postgres "SELECT to_regclass('customers.customers') IS NOT NULL")
  [ "$has" = t ] || return 0
  list=$(docker exec -i alphakolect-pilot-postgres psql -XqAt -F ' ' -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c \
    "SELECT 'customer', merchant_id, id, to_char(anonymised_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')
       FROM customers.customers WHERE status = 'anonymised' ORDER BY id")
  can_mark=$(sql_in alphakolect-pilot-postgres \
    "SELECT to_regprocedure('customers.mark_removals_recorded(uuid[], timestamp with time zone)') IS NOT NULL")
  # Asked every time, whatever the list says: a stop between the write and the mark, or a restore that brought back rows
  # without the mark, leaves removals unmarked while the list is the same.
  if [ "$can_mark" = t ]; then
    unmarked=$(sql_in alphakolect-pilot-postgres "SELECT count(*) FROM customers.customers c
      WHERE c.status = 'anonymised' AND to_jsonb(c) -> 'removal_recorded_at' = 'null'::jsonb")
  fi
  digest=$(sha256sum <<<"$list")
  digest=${digest%% *}
  now=$(date -u +%s)
  if [ -f "$state/recorded" ]; then read -r name kept alive <"$state/recorded"; fi
  if [ "$kept" = "$digest" ] && [ $((now - alive)) -lt 240 ] && [ "$unmarked" = 0 ]; then return 0; fi
  count=$(grep -c '^customer ' <<<"$list" || true)
  names=$(record_store list)
  # Written again when it changed, when the store no longer lists it, and before its lock comes near its end.
  if [ "$kept" != "$digest" ] || ! grep -qxF -- "$name" <<<"$names" ||
    [[ ${name:0:8} < $(date -u -d '30 days ago' +%Y%m%d) ]]; then
    name=$(date -u +%Y%m%d-%H%M%S-%N).txt
    printf '# removals as of %s\n%s\n# end\n' "$name" "$list" | record_store put "$name"
    echo "the record of removals is written to the store"
  fi
  record_store alive "$name" "$count"
  recorded_now
  # Noted before marking: if marking stops here, the next run marks from this same record.
  echo "$name $digest $now" >"$state/recorded"
  if [ "$can_mark" = t ] && [ "$count" -gt 0 ]; then
    # Exactly the ids in the record the store has just confirmed.
    local ids
    ids=$(awk '$1 == "customer" { printf "%s\047%s\047", comma, $3; comma = "," }' <<<"$list")
    echo "SELECT customers.mark_removals_recorded(ARRAY[$ids]::uuid[], now())" |
      docker exec -i alphakolect-pilot-postgres psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect >/dev/null
  fi
}

# What the store's record is worth to this recovery, from what was read of it: "ok", or why a person must say what was
# checked. Its age is told against the moment the recovery began.
judge_record() { # <file read> <epoch the recovery began>
  local records damaged alive="" latest="" age
  records=$(sed -n 's/^# records //p' "$1")
  damaged=$(sed -n 's/^# damaged //p' "$1")
  [[ $records =~ ^[0-9]+$ && $damaged =~ ^[0-9]+$ ]] || fail "the record of removals was not read to its end"
  read -r alive latest < <(sed -n 's/^# alive \([0-9]*\) \([^ ]*\) .*/\1 \2/p' "$1") || true
  if [ "$records" = 0 ]; then
    echo "missing: the store holds no record of removals"
  elif [ -z "$alive" ]; then
    echo "missing: the store holds no sign that removals were being recorded"
  elif ! grep -qxF -- "# record $latest" "$1"; then
    echo "missing: the newest record, $latest, is not among those read"
  elif [ "$damaged" != 0 ]; then
    echo "damaged: $damaged object(s) in the record's bucket are not records, or were written over"
  else
    age=$(($2 - alive))
    if [ "$age" -gt "${RECORD_STALE_SECONDS:-900}" ]; then
      echo "stale: recording last worked $((age / 60)) minutes before this recovery began, at $(date -u -d "@$alive" +%FT%TZ)"
    else
      echo "ok"
    fi
  fi
}

# When the store last confirmed what the database says, for the monitor, which alerts when this grows old.
recorded_now() {
  touch "$state/recorded-at"
  chmod 644 "$state/recorded-at"
}

# Every record in the store, then how many there were.
read_record() { compose run --rm --no-deps -T -u postgres postgres removal-record read; }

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
came_back() { # <container> <list> [no-tickets: the list holds none, so none can be told apart]
  {
    echo 'CREATE TEMP TABLE was (kind text, merchant_id uuid, id uuid, removed_at text);'
    echo "COPY was FROM STDIN WITH (DELIMITER ' ');"
    cat "$2"
    echo '\.'
    echo "SELECT 'customer', c.merchant_id, c.id, w.removed_at FROM was w JOIN customers.customers c ON c.id = w.id
      WHERE w.kind = 'customer' AND c.status <> 'anonymised';"
    if [ "${3:-}" = no-tickets ]; then
      echo '\set tickets false'
    else
      echo "SELECT to_regclass('support.tickets') IS NOT NULL AS tickets \\gset"
    fi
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
  # Each question is asked as a command of its own: inside a test, a failed one would read as "no" and its step would be
  # passed over.
  local has
  has=$(sql_in "$restoring" "SELECT to_regclass('identity.sessions') IS NOT NULL")
  if [ "$has" = t ]; then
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
  has=$(sql_in "$restoring" "SELECT to_regprocedure('jobs.relay_hold(text)') IS NOT NULL")
  if [ "$has" = t ]; then
    sql_in "$restoring" "SELECT jobs.relay_hold('the database was restored')" >/dev/null
    echo "the relay is HELD: release it only after the steps in CONTINUOUS_RECOVERY.md"
  fi
  has=$(sql_in "$restoring" "SELECT to_regclass('customers.customers') IS NOT NULL")
  local record
  record=$(sed -n 's/^record //p' "$open" | tail -n 1)
  if [ "$has" = t ] && { [ -n "$before" ] || [ -n "$record" ]; }; then
    local redo=$removals/redo-$stamp.txt known=$removals/known-$stamp.txt was=$before tickets=""
    # A later attempt reads an already restored copy: what came back is measured against the data as it was at first.
    if grep -qx 'first-list yes' "$open"; then was=$(sed -n 's/^list //p' "$open" | head -n 1); fi
    [ -z "$was" ] || [ -r "$was" ] || fail "the list of what had been removed cannot be read: $was"
    [ -z "$record" ] || [ -r "$record" ] || fail "the copy of the record of removals cannot be read: $record"
    [ -n "$was" ] || tickets=no-tickets
    # Both together, each customer once.
    (umask 077 && awk '($1 == "customer" || $1 == "ticket") && !seen[$1 " " $3]++' ${was:+"$was"} ${record:+"$record"} >"$known")
    (umask 077 && came_back "$restoring" "$known" $tickets >"$redo")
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
  local options=() emergency=no again=no without=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --target)
        [ -n "${2:-}" ] || fail '--target needs a time, such as "2026-12-24 09:30:00+00"'
        options=(--type=time "--target=$2" --target-action=promote)
        shift 2
        ;;
      --emergency) emergency=yes && shift ;;
      --again) again=yes && shift ;;
      --without-record)
        [ -n "${2:-}" ] || fail '--without-record needs the reason the record cannot be had'
        without=$2
        shift 2
        ;;
      *) fail "unknown argument: $1" ;;
    esac
  done
  take_lock
  if [ -e "$open" ] && [ "$again" != yes ]; then
    fail "a recovery is open ($(head -n 1 "$open")): finish it with 'recovery.sh complete', or, if its restore failed or is
  to be redone, restore again with --again"
  fi
  units_stopped
  refuse_while_in_use "$emergency"
  local stamp first=no
  stamp=$(date -u +%Y%m%d-%H%M%S)
  # Read before anything is touched: on a new machine this is all that says whose details were removed.
  local record=$removals/store-$stamp.txt records=0
  (umask 077 && mkdir -p "$removals")
  if [ -z "$without" ]; then
    if ! (umask 077 && read_record >"$record"); then
      rm -f "$record"
      fail "the record of removals in the off-machine store cannot be read, so nothing was changed: without it, removed
  personal details could come back unseen. If it is lost for good: restore --without-record \"why\""
    fi
    records=$(sed -n 's/^# records //p' "$record")
    [[ $records =~ ^[0-9]+$ ]] || fail "the record of removals was not read to its end, so nothing was changed"
  fi
  # Marked before anything is touched: from here the application's units refuse to start.
  if [ ! -e "$open" ]; then
    first=yes
    echo "recovery started $stamp" >"$open"
    chmod 644 "$open"
  fi
  sed -i '/^made-safe$/d' "$open"
  compose stop postgres >/dev/null
  # Which history the data was on before anything was restored over it. A restore makes a new one when it ends, which
  # forks at its target: a later attempt at a chosen time would follow that fork and never reach the time again.
  local timeline
  if [ "$first" = yes ]; then
    timeline=$(compose run --rm --no-deps -T -u postgres postgres bash -c \
      'pg_controldata /var/lib/postgresql/data | sed -n "s/^Latest checkpoint.s TimeLineID: *//p"' 2>/dev/null) || timeline=""
    timeline=${timeline//[$' \t\r\n']/}
    if [[ $timeline =~ ^[0-9]+$ ]]; then echo "timeline $timeline" >>"$open"; fi
  elif [ "${#options[@]}" -gt 0 ]; then
    timeline=$(sed -n 's/^timeline //p' "$open" | head -n 1)
    if [ -n "$timeline" ]; then options+=("--target-timeline=$timeline"); fi
  fi
  if ! grep -q '^begun ' "$open"; then echo "begun $(date -u +%s)" >>"$open"; fi
  local worth
  if [ -n "$without" ]; then
    worth="unreadable: restored without it: $without"
  else
    worth=$(judge_record "$record" "$(sed -n 's/^begun //p' "$open")")
  fi
  if [ "$records" -gt 0 ]; then echo "record $record" >>"$open"; fi
  sed -i '/^record-state /d' "$open"
  echo "record-state $worth" >>"$open"
  echo "the record of removals: $worth"
  local worked
  worked=$([ -n "$without" ] || sed -n 's/^# alive \([0-9]*\) .*/\1/p' "$record")
  if [ -n "$worked" ]; then
    # Kept for complete: a removal asked for after this may be in no record.
    sed -i '/^recorded-until /d' "$open"
    echo "recorded-until $worked" >>"$open"
    echo "  recording last worked at $(date -u -d "@$worked" +%FT%TZ): every removal shown as final before then is in it"
  fi
  keep_data_directory "$stamp"
  list_removed "$stamp"
  if [ -n "$before" ]; then echo "list $before" >>"$open"; fi
  # Only the first attempt reads the data as it was before the recovery: a later one reads an older, restored copy.
  if [ "$first" = yes ]; then
    if [ -n "$before" ]; then echo "first-list yes" >>"$open"; else echo "first-list no" >>"$open"; fi
  fi
  empty_data_directory
  # The restored database may hold removals that are not marked: the next record is written and marked afresh.
  rm -f "$state/recorded"
  compose run --rm --no-deps -T -u postgres postgres pgbackrest --stanza="$stanza" "${options[@]}" restore
  recover_then_make_safe
  echo made-safe >>"$open"
  compose up -d --wait postgres
  echo "restored. THE APPLICATION STAYS CLOSED until: recovery.sh complete --checked \"...\" (CONTINUOUS_RECOVERY.md section 5)"
}

# Removes again what came back, while the application cannot start, and only then lets it.
complete_recovery() {
  local given="" checked="" accepted=""
  while [ "$#" -gt 0 ]; do
    [ -n "${2:-}" ] || fail "$1 needs a value"
    case "$1" in
      --list)
        given=$2
        [ -f "$given" ] && [ -r "$given" ] || fail "--list needs a file of customer ids, one to a line: $given is not one"
        ;;
      --checked | --none-found) checked=$2 ;;
      --leave-with-money) accepted=$2 ;;
      *) fail "unknown argument: $1" ;;
    esac
    shift 2
  done
  take_lock
  [ -e "$open" ] || fail "no recovery is open"
  units_stopped
  grep -qx made-safe "$open" || fail "the restore did not finish making the database safe (sessions ended, links expired,
  relay held): restore again with --again. The application stays closed."
  local ready
  ready=$(sql_in alphakolect-pilot-postgres "SELECT NOT pg_is_in_recovery()
    AND to_regprocedure('customers.repeat_anonymisation(uuid)') IS NOT NULL" 2>/dev/null) || fail "the database does not answer"
  [ "$ready" = t ] || fail "the restored database is older than the release: run the release's migrations, then complete"
  local listed=no
  if grep -qx 'first-list yes' "$open" || grep -q '^record ' "$open"; then listed=yes; fi
  local worth
  worth=$(sed -n 's/^record-state //p' "$open" | tail -n 1)
  [ -n "$worth" ] || worth="unknown: the restore did not judge the record"
  # From when a removal may be in no record. Two minutes early: the list is read just before the sign of life is written.
  local until_when
  until_when=$(sed -n 's/^recorded-until //p' "$open")
  if [ -n "$until_when" ]; then
    until_when=$(date -u -d "@$((until_when - 120))" +%FT%TZ)
  else
    until_when="an unknown time (check every removal asked for recently)"
  fi
  # Always asked for, whatever the record is worth: a person looks at that period before the application opens. A word
  # alone says nothing, and the history holds one line for each completion.
  checked=${checked//[$'\r\n']/ }
  local words=()
  read -ra words <<<"$checked"
  if [ "${#words[@]}" -lt 3 ]; then
    local why="The record of removals is ok, but one asked for in the last minutes before the loss may be in no record."
    if [ "$worth" != ok ] || { [ "$listed" = no ] && [ -z "$given" ]; }; then
      why="nothing shows whose details came back, beyond what is listed. The record of removals is $worth."
    fi
    local began
    began=$(sed -n 's/^begun //p' "$open")
    [ -z "$began" ] || began=" (this recovery began at $(date -u -d "@$began" +%FT%TZ))"
    fail "$why
  Removals may be missing from $until_when until the old system stopped serving$began.
  Every removal shown as final before that is in a record. Follow REMOVALS_AFTER_CATASTROPHE.md (docs/operations), then
  say what was checked, and by whom, in a sentence: complete --checked \"...\" [--list <file of ids>].
  Nothing was changed. The application stays closed."
  fi
  # Nothing here may fail inside $( ... ) or a pipeline and be passed over: bash goes on there, an unreadable list reads
  # as an empty one, and the application would reopen with the removed details back. So every list is checked first, and
  # each reading is a command of its own whose failure stops this.
  local id list lists=() from_lists="" from_given=""
  while read -r _ list; do
    [ -f "$list" ] && [ -r "$list" ] || fail "a list written by this recovery is missing or cannot be read: $list"
    lists+=("$list")
  done < <(grep -E '^(list|record) ' "$open" || true)
  if [ "${#lists[@]}" -gt 0 ]; then
    from_lists=$(awk '$1 == "customer" { print $3 }' "${lists[@]}") || fail "a list written by this recovery could not be read"
  fi
  # The given file: an id to a line, or lines as this script writes them; blank lines and # comments are skipped.
  if [ -n "$given" ]; then
    from_given=$(awk '{ sub(/\r$/, "") } $1 == "customer" { print $3; next } $1 == "ticket" || $1 == "" || $1 ~ /^#/ { next }
      { print $0 }' "$given") || fail "$given could not be read"
    [ -n "$from_given" ] || fail "$given holds no customer id: if nobody was removed, say --none-found \"what was checked\""
  fi
  local ids
  ids=$(printf '%s\n%s\n' "$from_lists" "$from_given" | sort -u) || fail "the ids could not be sorted"
  local removed=0 already=0 missing=0 money=0 outcome with_money=""
  for id in $ids; do
    [[ "$id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || fail "not a customer id: $id"
  done
  for id in $ids; do
    outcome=$(sql_in alphakolect-pilot-postgres "SELECT customers.repeat_anonymisation('$id')")
    case "$outcome" in
      removed) removed=$((removed + 1)) ;;
      already) already=$((already + 1)) ;;
      not_found) missing=$((missing + 1)) ;;
      money_left)
        money=$((money + 1))
        with_money="$with_money $id"
        ;;
      *) fail "unexpected answer for $id: $outcome" ;;
    esac
  done
  echo "removed again $removed, already removed $already, not in the restored database $missing, money kept on $money"
  # Whatever was answered above, nothing opens while a listed customer still has their details.
  if [ -n "$ids" ]; then
    local wanted left
    wanted=$(awk 'NF { printf "%s\047%s\047", comma, $1; comma = "," }' <<<"$ids")
    left=$(sql_in alphakolect-pilot-postgres \
      "SELECT id FROM customers.customers WHERE status <> 'anonymised' AND id = ANY(ARRAY[$wanted]::uuid[])")
    [ -z "$left" ] || fail "these customers still have their details, so the application stays closed: $left"
  fi
  # Named, by id only, so that each can be settled: here, in a file and in the history.
  local settle=""
  if [ "$money" != 0 ]; then
    settle=$removals/money-$(date -u +%Y%m%d-%H%M%S).txt
    (umask 077 && mkdir -p "$removals" && tr ' ' '\n' <<<"${with_money# }" >"$settle")
    echo "removed, with money a person must settle (also in $settle):"
    sed 's/^/  customer /' "$settle"
  fi
  # Counted again on every run, for as long as the money is there.
  if [ "$money" != 0 ] && [ "$accepted" != "$money" ]; then
    fail "details removed, money kept, a person must settle it: $money customer(s). The application stays closed until
  that is accepted: complete --leave-with-money $money"
  fi
  # Whatever the record is worth: what was asked for after recording last worked was never shown as final.
  local notice
  notice="removals were not final after $until_when: check any customer you removed after that time, and remove them again if they are back."
  echo "PASS ON TO EVERY BUSINESS: $notice"
  local how="listed from the data as it was"
  if ! grep -qx 'first-list yes' "$open"; then how="listed from the record in the store"; fi
  if [ "$listed" = no ]; then how=${given:+"from a list given by the operator"}; fi
  echo "$(date -u +%Y%m%d-%H%M%S) completed; $(head -n 1 "$open"); removed again $removed; money kept on $money;" \
    "${how:-nothing listed}; record: $worth; checked: $checked${with_money:+; money to settle:$with_money};" \
    "to pass on: $notice" >>"$state/history"
  rm -f "$state/recorded"
  rm "$open"
  echo "the recovery is complete: the application may be started. Take a full backup: recovery.sh backup full"
}

case "${1:-}" in
  up) compose up -d --wait --build ;;
  init)
    pgbr stanza-create
    pgbr check
    ;;
  backup)
    [ ! -e "$open" ] || fail "a recovery is not complete: no backup is taken until 'recovery.sh complete'"
    type=${2:-}
    if [ -z "$type" ]; then
      type='diff'
      if [ "$(date -u +%u)" = 7 ]; then type='full'; fi
    fi
    case "$type" in full | diff) ;; *) fail "backup takes full or diff" ;; esac
    pgbr --type="$type" backup
    ;;
  record) record_removals ;;
  info) pgbr info ;;
  removals)
    [ -f "${2:-}" ] || fail "give a list written before a restore, such as $removals/before-TIME.txt"
    came_back alphakolect-pilot-postgres "$2"
    ;;
  restore)
    shift
    restore "$@"
    ;;
  complete)
    shift
    complete_recovery "$@"
    ;;
  *) fail "use: recovery.sh up | init | backup [full|diff] | record | info | restore | complete | removals <list>" ;;
esac
