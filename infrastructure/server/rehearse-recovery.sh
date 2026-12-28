#!/usr/bin/env bash
# CI ONLY (.github/workflows/operations.yml). Destroys the database it made and restores it from the off-machine store,
# twice: to the latest point after the disk is lost, and to a chosen time before a destructive change. It prints what was
# lost and how long each took, and FAILS above the targets. Synthetic data; the API must be built.
# shellcheck disable=SC2154 # the DB_* passwords and PILOT_DB_PORT come from the database.env read below
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the recovery rehearsal destroys a database: it runs only in GitHub Actions" >&2; exit 1; }

# The owner's targets (docs/architecture/TARGET_ARCHITECTURE.md): at most 5 minutes lost, back within 1 hour.
RPO_TARGET=300
RTO_TARGET=3600
# Long enough for archive_timeout (60 s) to send several segments while rows are still being written.
WRITE_SECONDS=${WRITE_SECONDS:-150}

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/recovery.XXXXXX")
export ALPHAKOLECT_ETC=$work/etc REHEARSAL_CERTS=$work/certs ALPHAKOLECT_REMOVALS_DIR=$work/removals
export RECOVERY_COMPOSE_EXTRA=$here/rehearse-recovery.compose.yaml
mkdir -p "$ALPHAKOLECT_ETC" "$REHEARSAL_CERTS"
recovery() { bash "$here/recovery.sh" "$@"; }
compose() {
  docker compose --env-file "$ALPHAKOLECT_ETC/database.env" --env-file "$ALPHAKOLECT_ETC/recovery.env" \
    -f "$here/compose.yaml" -f "$here/compose.recovery.yaml" -f "$RECOVERY_COMPOSE_EXTRA" "$@"
}
sql() { docker exec -i alphakolect-pilot-postgres psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c "$1"; }
now() { date +%s.%N; }
seconds() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", b - a }'; }
over() { awk -v v="$1" -v max="$2" 'BEGIN { exit !(v > max) }'; }

api_pid=""
writer_pid=""
cleanup() {
  status=$?
  [ -n "$writer_pid" ] && kill "$writer_pid" 2>/dev/null
  [ -n "$api_pid" ] && kill "$api_pid" 2>/dev/null
  if [ "$status" != 0 ]; then
    docker logs --tail 60 alphakolect-pilot-postgres 2>&1 || true
    cat "$work/api.log" 2>/dev/null | tail -n 20 || true
  fi
  compose down -v >/dev/null 2>&1 || true
  for unit in $units; do sudo systemctl stop "alphakolect-pilot-$unit.service" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

# The real unit files, with what they run replaced by a sleep: only whether they may start is rehearsed here.
units="api web jobs relay worker backup recovery-backup removals"
state=/var/lib/alphakolect-recovery
stand_in_units() {
  local unit file
  sudo install -d -o "$(id -un)" -m 755 "$state"
  for unit in $units; do
    file=$here/systemd/alphakolect-pilot-$unit.service
    [ -f "$file" ] || file=$here/systemd/later/alphakolect-pilot-$unit.service
    sudo install -D -m 644 "$file" "/etc/systemd/system/alphakolect-pilot-$unit.service"
    printf '%s\n' '[Service]' 'Type=simple' 'User=root' 'Group=root' 'WorkingDirectory=/' 'EnvironmentFile=' \
      'ExecStartPre=' 'ExecStart=' 'ExecStart=/bin/sleep 600' 'StateDirectory=' |
      sudo install -D -m 644 /dev/stdin "/etc/systemd/system/alphakolect-pilot-$unit.service.d/rehearsal.conf"
  done
  sudo systemctl daemon-reload
}
said='rehearsal: the operator asked every business'
# expect_refusal <words in the message> <arguments to recovery.sh>
expect_refusal() {
  local words=$1
  shift
  if recovery "$@" >"$work/refused" 2>&1; then echo "::error::recovery.sh $* was not refused"; exit 1; fi
  grep -q "$words" "$work/refused" || { cat "$work/refused"; echo "::error::refused, but not for: $words"; exit 1; }
  echo "refused, as it should be: $words"
}
units_cannot_start() {
  local unit
  for unit in $units; do
    if sudo systemctl start "alphakolect-pilot-$unit.service" 2>/dev/null; then
      echo "::error::alphakolect-pilot-$unit started while a recovery is open"
      exit 1
    fi
  done
}
units_can_start() {
  local unit
  for unit in $units; do
    sudo systemctl start "alphakolect-pilot-$unit.service"
    sudo systemctl stop "alphakolect-pilot-$unit.service"
  done
}
stand_in_units

# The API, as its unit runs it, and one request that has to reach the database: an unknown account is refused (401).
start_api() {
  (cd "$root/apps/api" && exec node --env-file="$ALPHAKOLECT_ETC/api.env" dist/server.js >"$work/api.log" 2>&1) &
  api_pid=$!
  local code=""
  for _ in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
      -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
      http://127.0.0.1:14000/v1/auth/login || true)
    [ "$code" = 401 ] && return 0
    sleep 1
  done
  echo "::error::the API did not answer from the database (last status $code)"
  return 1
}
stop_api() {
  kill "$api_pid" 2>/dev/null || true
  wait "$api_pid" 2>/dev/null || true
  api_pid=""
}

echo "── settings, made here and discarded here ──"
node "$here/make-secrets.mjs" database --out "$ALPHAKOLECT_ETC/database.env"
node "$here/make-secrets.mjs" api --database-env "$ALPHAKOLECT_ETC/database.env" --out "$ALPHAKOLECT_ETC/api.env" \
  --public-url https://pilot.test
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=Pilot <no-reply@pilot.test>#' \
  "$ALPHAKOLECT_ETC/api.env"
node "$here/make-secrets.mjs" recovery --out "$ALPHAKOLECT_ETC/recovery.env"
sed -i "s#^RECOVERY_S3_ENDPOINT=.*#RECOVERY_S3_ENDPOINT=recovery-store#
  s#^RECOVERY_S3_REGION=.*#RECOVERY_S3_REGION=us-east-1#
  s#^RECOVERY_S3_BUCKET=.*#RECOVERY_S3_BUCKET=pilot-recovery#
  s#^RECOVERY_S3_KEY=.*#RECOVERY_S3_KEY=backup-key#
  s#^RECORD_S3_BUCKET=.*#RECORD_S3_BUCKET=pilot-removals#
  s#^RECORD_S3_KEY=.*#RECORD_S3_KEY=record-key#
  s#^RECORD_S3_KEY_SECRET=.*#RECORD_S3_KEY_SECRET=$(openssl rand -hex 24)#
  s#^RECOVERY_S3_KEY_SECRET=.*#RECOVERY_S3_KEY_SECRET=$(openssl rand -hex 24)#
  s#^RECOVERY_S3_PORT=.*#RECOVERY_S3_PORT=7070#" "$ALPHAKOLECT_ETC/recovery.env"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=recovery-store -addext subjectAltName=DNS:recovery-store,DNS:localhost \
  -keyout "$REHEARSAL_CERTS/store.key" -out "$REHEARSAL_CERTS/store.crt" 2>/dev/null
chmod 644 "$REHEARSAL_CERTS/store.crt"

echo "── the database with archiving, its schema and synthetic data ──"
# The stand-in store's own owner: not the server, whose keys are made below.
printf 'REHEARSAL_STORE_KEY=store-owner\nREHEARSAL_STORE_SECRET=%s\n' "$(openssl rand -hex 24)" >>"$ALPHAKOLECT_ETC/recovery.env"
recovery up
# shellcheck source=rehearse-record-store.sh
. "$here/rehearse-record-store.sh"
set -a
# shellcheck source=/dev/null
. "$ALPHAKOLECT_ETC/database.env"
set +a
export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
(cd "$root" && pnpm --filter @alphakolect/db migrate:deploy >/dev/null &&
  pnpm --filter @alphakolect/api exec tsx ../../packages/db/test/support/rehearsal-seed.ts)
sql "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))" >/dev/null
sql "INSERT INTO identity.sessions (identity_id, audience, merchant_membership_id, absolute_expires_at)
     SELECT identity_id, 'merchant', id, now() + interval '1 day' FROM tenancy.merchant_memberships LIMIT 1" >/dev/null
sql "CREATE SCHEMA drill;
     CREATE TABLE drill.probe (n bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT clock_timestamp())"
merchants=$(sql "SELECT count(*) FROM tenancy.merchants")
echo "database size: $(sql "SELECT pg_size_pretty(pg_database_size(current_database()))")"

recovery init
recovery backup full
backup_done=$(sql "SELECT extract(epoch FROM clock_timestamp())")

echo "── the scheduled base backup, by its own unit and inside its own restrictions ──"
backups_held() { recovery info | grep -cE '(full|diff) backup:'; }
held=$(backups_held)
# Only where this rehearsal keeps its settings and its copy of the scripts differ from a server.
printf '%s\n' '[Service]' 'Type=oneshot' "WorkingDirectory=$root" \
  "Environment=ALPHAKOLECT_ETC=$ALPHAKOLECT_ETC RECOVERY_COMPOSE_EXTRA=$RECOVERY_COMPOSE_EXTRA" \
  "Environment=REHEARSAL_CERTS=$REHEARSAL_CERTS" 'StateDirectory=alphakolect-recovery' \
  'ExecStart=' "ExecStart=/usr/bin/bash $here/recovery.sh backup diff" |
  sudo install -D -m 644 /dev/stdin /etc/systemd/system/alphakolect-pilot-recovery-backup.service.d/zz-real.conf
sudo systemctl daemon-reload
sudo systemctl start alphakolect-pilot-recovery-backup.service ||
  { sudo journalctl -u alphakolect-pilot-recovery-backup -n 40 --no-pager; echo "::error::the unit could not back up"; exit 1; }
[ "$(backups_held)" = $((held + 1)) ] || { echo "::error::the unit added no backup to the store"; exit 1; }
sudo rm /etc/systemd/system/alphakolect-pilot-recovery-backup.service.d/zz-real.conf
sudo systemctl daemon-reload
echo "the unit, as root and with the system read-only to it, added a base backup to the store"

echo "── the record of removals: written by its own unit, locked, and not again while nothing changes ──"
records_held() { # [bucket]: how many versions of records it holds, as the store's owner sees it
  as_store_owner s3api list-object-versions --bucket "${1:-pilot-removals}" --prefix removals/ \
    --query 'length(Versions || `[]`)' --output text
}
use_record_bucket() { sed -i "s#^RECORD_S3_BUCKET=.*#RECORD_S3_BUCKET=$1#" "$ALPHAKOLECT_ETC/recovery.env"; }
record_bucket_made pilot-removals-empty
[ "$(records_held)" = 0 ] || { echo "::error::a record was written before the unit ran"; exit 1; }
printf '%s\n' '[Service]' 'Type=oneshot' "WorkingDirectory=$root" \
  "Environment=ALPHAKOLECT_ETC=$ALPHAKOLECT_ETC RECOVERY_COMPOSE_EXTRA=$RECOVERY_COMPOSE_EXTRA" \
  "Environment=REHEARSAL_CERTS=$REHEARSAL_CERTS" 'StateDirectory=alphakolect-recovery' \
  'ExecStart=' "ExecStart=/usr/bin/bash $here/recovery.sh record" |
  sudo install -D -m 644 /dev/stdin /etc/systemd/system/alphakolect-pilot-removals.service.d/zz-real.conf
sudo systemctl daemon-reload
sudo systemctl start alphakolect-pilot-removals.service ||
  { sudo journalctl -u alphakolect-pilot-removals -n 40 --no-pager; echo "::error::the unit could not write it"; exit 1; }
[ "$(records_held)" = 1 ] || { echo "::error::the unit wrote no record"; exit 1; }
# A timer's next minute: nothing changed, so the store is asked for nothing.
sudo systemctl start alphakolect-pilot-removals.service
[ "$(records_held)" = 1 ] || { echo "::error::an unchanged record was written again"; exit 1; }
sudo rm /etc/systemd/system/alphakolect-pilot-removals.service.d/zz-real.conf
sudo systemctl daemon-reload
echo "written once by the unit, and not again while nothing changed"
# The units ran as root; the rest of this rehearsal runs recovery.sh as itself.
sudo chown -R "$(id -un)" "$state"

echo "── write one row a second for ${WRITE_SECONDS} s, then lose the database while still writing ──"
: >"$work/acked"
(
  # Only rows the database confirmed as committed are recorded.
  while :; do
    sql "INSERT INTO drill.probe DEFAULT VALUES RETURNING n, extract(epoch FROM at)" 2>/dev/null >>"$work/acked" || true
    sleep 1
  done
) &
writer_pid=$!
sleep "$WRITE_SECONDS"
lost_at=$(now)
docker kill alphakolect-pilot-postgres >/dev/null
kill "$writer_pid"; wait "$writer_pid" 2>/dev/null || true
writer_pid=""
compose rm -f -s postgres >/dev/null
docker volume rm alphakolect-pilot_pilot-postgres16-data >/dev/null
echo "the database container and its data volume are destroyed"

# A store that holds no record: a person has to say what was checked.
use_record_bucket pilot-removals-empty

echo "── restore to the latest point, and bring the API back ──"
# The database cannot be inspected: it is gone. That takes the emergency option, which says what is not proved.
expect_refusal 'cannot be inspected' restore
test ! -e "$state/open"
recovery restore --emergency | tee "$work/first-restore"
grep -q 'NOT PROVED' "$work/first-restore"
# With the data gone there is nothing to list removals from: the restore says so, and the application stays closed until
# somebody says what was checked.
grep -q 'NOT LISTED' "$work/first-restore"
units_cannot_start
expect_refusal 'no backup is taken' backup full
expect_refusal 'a recovery is open' restore
expect_refusal 'nothing shows whose details came back' complete
grep -q 'REMOVALS_AFTER_CATASTROPHE.md' "$work/refused"
recovery complete --none-found 'rehearsal: no removal was made before the disk was lost'
grep -q 'record: missing: the store holds no record' "$state/history"
use_record_bucket pilot-removals
recovery up
units_can_start
start_api
back_at=$(now)

acked=$(wc -l <"$work/acked")
last_acked=$(tail -n 1 "$work/acked" | cut -d'|' -f2)
restored=$(sql "SELECT count(*) FROM drill.probe")
newest=$(sql "SELECT extract(epoch FROM max(at)) FROM drill.probe")
lost_seconds=$(seconds "$newest" "$last_acked")
took=$(seconds "$lost_at" "$back_at")
echo "RESULT disaster: rows committed $acked, restored $restored, lost $((acked - restored))"
echo "RESULT disaster: data lost ${lost_seconds} s (target ${RPO_TARGET} s); back in service in ${took} s (target ${RTO_TARGET} s)"
test "$restored" -gt 0
# Rows written after the base backup came back, so the WAL sent since then was replayed.
over "$newest" "$backup_done"
test "$(sql "SELECT count(*) FROM tenancy.merchants")" = "$merchants"
if over "$lost_seconds" "$RPO_TARGET"; then echo "::error::more than the data-loss target was lost"; exit 1; fi
if over "$took" "$RTO_TARGET"; then echo "::error::recovery took longer than the target"; exit 1; fi
test "$(sql "SELECT state FROM jobs.relay_state WHERE id = 1")" = held
test "$(sql "SELECT count(*) FROM identity.sessions WHERE revoked_at IS NULL")" = 0
test "$(sql "SELECT count(*) FROM identity.sessions WHERE revoke_reason = 'database_restored'")" = 1
echo "after the restore: the relay is held, and the session that was live is ended"

echo "── point in time: a destructive change, then back to the moment before it ──"
# Removals to follow through the restore: one customer's details removed before the chosen time, another's after it,
# and a ticket deleted after it.
remove_details() {
  sql "UPDATE customers.customers SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL,
         nickname = NULL, identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now()
       WHERE id = '$1'" >/dev/null
}
removed_before=$(sql "SELECT id FROM customers.customers ORDER BY id LIMIT 1")
removed_after=$(sql "SELECT id FROM customers.customers ORDER BY id OFFSET 1 LIMIT 1")
test -n "$removed_after"
ticket=$(sql "INSERT INTO support.tickets (merchant_id, opened_by, category, idem_key, subject)
  SELECT merchant_id, identity_id, 'other', 'rehearsal-ticket', 'Synthetic ticket'
  FROM tenancy.merchant_memberships LIMIT 1 RETURNING id")
remove_details "$removed_before"
# Money held for the customer who is removed later, in the books as they should be again after the restore.
savings=$(sql "SELECT o.account_id FROM customers.customers c
  JOIN ledger.ledgers l ON l.merchant_id = c.merchant_id,
  LATERAL ledger.open_subaccount(l.id, '2100', 'customer', c.id) o WHERE c.id = '$removed_after'")
test -n "$savings"
money() { # <key> <account debited: cash or savings>: 500 kobo between the office's cash and the customer's savings
  local posted
  posted=$(sql "SELECT p.outcome FROM ledger.accounts s
    JOIN ledger.accounts k ON k.ledger_id = s.ledger_id AND k.code = '1200',
    LATERAL ledger.post_entry(s.ledger_id, '$1', 'test', CURRENT_DATE, 'Rehearsal', NULL, NULL, jsonb_build_array(
      jsonb_build_object('accountId', CASE WHEN '$2' = 'cash' THEN k.id ELSE s.id END, 'side', 'debit', 'amountMinor', '500'),
      jsonb_build_object('accountId', CASE WHEN '$2' = 'cash' THEN s.id ELSE k.id END, 'side', 'credit', 'amountMinor', '500')
    ), NULL, NULL) p WHERE s.id = '$savings'")
  [ "$posted" = ok ] || { echo "::error::the money was not posted: $posted"; exit 1; }
}
books() { # every balance, then the trial balance, to the kobo
  sql "SELECT account_id, balance_minor FROM ledger.balance_projection ORDER BY account_id"
  sql "SELECT account_id, side, sum(amount_minor) FROM ledger.journal_lines GROUP BY 1, 2 ORDER BY 1, 2"
}
money rehearsal-deposit cash
books >"$work/books-at-target"
recovery backup full
sql "INSERT INTO drill.probe DEFAULT VALUES" >/dev/null
keep=$(sql "SELECT max(n) FROM drill.probe")
sleep 2
target=$(sql "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'")
sleep 2
sql "DELETE FROM drill.probe; CREATE TABLE drill.after_the_mistake (n int)"
money rehearsal-payout savings # paid out, so that the removal after it was allowed
remove_details "$removed_after"
sql "DELETE FROM support.tickets WHERE id = '$ticket'" >/dev/null
recovery init >/dev/null # its check sends the segment that holds the mistake, and proves it arrived

stop_api
# It refuses while a unit of the application runs, while another recovery.sh runs, and while anything is connected.
sudo systemctl start alphakolect-pilot-worker.service
expect_refusal 'stop these first: alphakolect-pilot-worker' restore --target "$target"
sudo systemctl stop alphakolect-pilot-worker.service
flock "$state/running.lock" sleep 15 &
holder=$!
sleep 2
expect_refusal 'another recovery.sh is running' restore --target "$target"
wait "$holder"
PGPASSWORD=$DB_APP_PASSWORD psql -q -h 127.0.0.1 -p "$PILOT_DB_PORT" -U alphakolect_app -d alphakolect \
  -c 'SELECT pg_sleep(20)' >/dev/null 2>&1 &
client=$!
sleep 3
expect_refusal 'application connections are open' restore --target "$target"
wait "$client" || true
test ! -e "$state/open"

damaged_at=$(now)
# A restore that fails while it is making the database safe: here the ending of the sessions fails. The database is
# back by then, so without a record of that step "complete" would reopen the application with old sessions alive.
real_docker=$(command -v docker)
mkdir -p "$work/broken"
cat >"$work/broken/docker" <<EOF
#!/usr/bin/env bash
case "\$*" in *revoke_reason*) echo "rehearsal: ending the sessions fails" >&2; exit 1 ;; esac
exec "$real_docker" "\$@"
EOF
chmod +x "$work/broken/docker"
if PATH="$work/broken:$PATH" recovery restore --target "$target" >"$work/broken-restore" 2>&1; then
  echo "::error::a restore that could not end the sessions reported success"; exit 1
fi
grep -q 'rehearsal: ending the sessions fails' "$work/broken-restore"
docker rm -f alphakolect-pilot-restore >/dev/null 2>&1 || true
compose up -d --wait postgres >/dev/null 2>&1
units_cannot_start
expect_refusal 'did not finish making the database safe' complete
test -e "$state/open"
recovery restore --target "$target" --again | tee "$work/second-restore"
units_cannot_start
# What came back is listed, by id: the later removal and the deleted ticket, and not the removal the restore kept.
grep -q 'REDO: 2 removal' "$work/second-restore"
redo=$(cat "$ALPHAKOLECT_REMOVALS_DIR"/redo-*.txt)
grep -q "^customer [0-9a-f-]* $removed_after " <<<"$redo"
grep -q "^ticket [0-9a-f-]* $ticket " <<<"$redo"
if grep -q "$removed_before" <<<"$redo"; then echo "::error::a removal that was kept is listed to redo"; exit 1; fi
test "$(sql "SELECT status FROM customers.customers WHERE id = '$removed_before'")" = anonymised
test "$(sql "SELECT status FROM customers.customers WHERE id = '$removed_after'")" != anonymised
# A list that is gone, or that names nobody, must not read as "nothing to remove": the application stays closed.
written=$(ls "$ALPHAKOLECT_REMOVALS_DIR"/before-*.txt | tail -n 1)
mv "$written" "$written.away"
expect_refusal 'missing or cannot be read' complete --checked "$said"
mv "$written.away" "$written"
chmod 000 "$written"
expect_refusal 'missing or cannot be read' complete --checked "$said"
chmod 600 "$written"
printf '# nobody\nticket 0 0 -\n\n' >"$work/no-ids.txt"
expect_refusal 'holds no customer id' complete --checked "$said" --list "$work/no-ids.txt"
test -e "$state/open"
test "$(sql "SELECT status FROM customers.customers WHERE id = '$removed_after'")" != anonymised
units_cannot_start
# A record that is whole and recent is not enough either: the last minutes before a loss are in no record.
grep -qx 'record-state ok' "$state/open"
cp "$state/open" "$work/open-before"
expect_refusal 'The record of removals is ok, but' complete
grep -q 'Removals may be missing from 20..-..-..T..:..:..Z until the old system stopped' "$work/refused"
grep -q 'REMOVALS_AFTER_CATASTROPHE.md' "$work/refused"
expect_refusal 'Nothing was changed' complete --checked ok
expect_refusal 'Nothing was changed' complete --leave-with-money 1
diff "$work/open-before" "$state/open"
test "$(sql "SELECT status FROM customers.customers WHERE id = '$removed_after'")" != anonymised
units_cannot_start
echo "RESULT statement: with the record whole and recent, complete is refused until a person says what was checked"
# Completing removes the details again, before anything of the application can start, and records it.
expect_refusal 'details removed, money kept, a person must settle it: 1 customer' complete --checked "$said"
# Refused the same way the second time: the count does not fall away once the details are gone.
expect_refusal 'details removed, money kept, a person must settle it: 1 customer' complete --checked "$said" \
  --leave-with-money 2
test -e "$state/open"
units_cannot_start
# Refused, the customer is already named, on the screen and in a file.
grep -q "customer $removed_after" "$work/refused"
grep -qx "$removed_after" "$ALPHAKOLECT_REMOVALS_DIR"/money-*.txt
recovery complete --checked "$said" --leave-with-money 1 | tee "$work/completed"
grep -q "record: ok; checked: $said" "$state/history"
grep -q 'money kept on 1' "$work/completed"
grep -q "customer $removed_after" "$work/completed"
grep -q "money to settle: $removed_after" "$state/history"
books >"$work/books-after"
diff "$work/books-at-target" "$work/books-after" || { echo "::error::the books changed with the removal"; exit 1; }
echo "RESULT money: the customer restored with money is removed again, balances and trial balance equal to the kobo"
test "$(sql "SELECT status FROM customers.customers WHERE id = '$removed_after'")" = anonymised
test "$(sql "SELECT count(*) FROM audit.audit_events WHERE action = 'customer.anonymisation_repeated'
  AND target_id = '$removed_after'")" = 1
list=$(ls "$ALPHAKOLECT_REMOVALS_DIR"/before-*.txt | head -n 1)
test "$(recovery removals "$list" | grep -c '^customer ' || true)" = 0
test ! -e "$state/open"
units_can_start
start_api
took=$(seconds "$damaged_at" "$(now)")
echo "RESULT removals: listed by id, removed again before the application could start, and recorded"
test "$(sql "SELECT max(n) FROM drill.probe")" = "$keep"
test "$(sql "SELECT to_regclass('drill.after_the_mistake') IS NULL")" = t
echo "RESULT point in time: restored to $target, nothing before it lost, the later change gone; ${took} s"
if over "$took" "$RTO_TARGET"; then echo "::error::recovery took longer than the target"; exit 1; fi
stop_api

echo "── the whole server is lost: the record in the store says whose details were removed ──"
# A customer of their own, there at the time restored to, and still with their details then.
removed_last=$(sql "INSERT INTO customers.customers (merchant_id, branch_id, full_name, phone)
  SELECT merchant_id, branch_id, 'Synthetic Customer Last', '+2340000000009' FROM customers.customers ORDER BY id LIMIT 1
  RETURNING id")
test -n "$removed_last"
never_final=$(sql "INSERT INTO customers.customers (merchant_id, branch_id, full_name, phone)
  SELECT merchant_id, branch_id, 'Synthetic Customer Unrecorded', '+2340000000008' FROM customers.customers ORDER BY id
  LIMIT 1 RETURNING id")
test -n "$never_final"
recovery backup full
sleep 2
before_removal=$(sql "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'")
sleep 2
remove_details "$removed_last"
recovery init >/dev/null
# A stop between the write and the mark: the record is in the store, and the mark fails.
marked() { sql "SELECT removal_recorded_at IS NOT NULL FROM customers.customers WHERE id = '$removed_last'"; }
sql "CREATE FUNCTION public.rehearsal_stop() RETURNS trigger LANGUAGE plpgsql AS
  \$\$ BEGIN RAISE EXCEPTION 'rehearsal: stopped before the mark'; END \$\$;
  CREATE TRIGGER rehearsal_stop BEFORE UPDATE OF removal_recorded_at ON customers.customers
  FOR EACH ROW EXECUTE FUNCTION public.rehearsal_stop()" >/dev/null
before=$(records_held)
expect_refusal 'rehearsal: stopped before the mark' record
test "$(records_held)" = $((before + 1))
test "$(marked)" = f
sql "DROP TRIGGER rehearsal_stop ON customers.customers; DROP FUNCTION public.rehearsal_stop()" >/dev/null
# The next run finds it unmarked, though the list has not changed, and marks it from the record already stored.
recovery record
test "$(marked)" = t
test "$(records_held)" = $((before + 1))
# Rows brought back without the mark are marked again the same way.
sql "UPDATE customers.customers SET removal_recorded_at = NULL WHERE id = '$removed_last'" >/dev/null
recovery record
test "$(marked)" = t
test "$(records_held)" = $((before + 1))
echo "RESULT mark: a stop between the write and the mark, and an unmarked row, are both marked on the next run"
# Removed after the last record was written: nobody was ever told that this one is final.
remove_details "$never_final"
test "$(sql "SELECT removal_recorded_at IS NULL FROM customers.customers WHERE id = '$never_final'")" = t
recovery init >/dev/null
# Everything this server held is gone: the database, the copies beside it, the lists and the notes. What a person keeps
# elsewhere remains: the settings files, and the store.
compose rm -f -s postgres >/dev/null
docker volume rm alphakolect-pilot_pilot-postgres16-data alphakolect-pilot_pilot-postgres16-aside >/dev/null
rm -rf "$ALPHAKOLECT_REMOVALS_DIR"
sudo find "$state" -mindepth 1 -delete
# A record that cannot be read stops the recovery before it changes anything.
printf '%s\n' '#!/usr/bin/env bash' 'case "$*" in *"removal-record read"*) echo "rehearsal: the store does not list" >&2; exit 1 ;; esac' \
  "exec \"$real_docker\" \"\$@\"" >"$work/broken/docker"
if PATH="$work/broken:$PATH" recovery restore --emergency --target "$before_removal" >"$work/no-record" 2>&1; then
  echo "::error::a restore went on without the record of removals"; exit 1
fi
grep -q 'record of removals in the off-machine store cannot be read' "$work/no-record" || { cat "$work/no-record"; exit 1; }
test ! -e "$state/open"
echo "refused, nothing changed, while the record could not be read"
# To a time before the last removal, straight onto the new server: nothing here could have listed it.
recovery restore --emergency --target "$before_removal" | tee "$work/new-server"
grep -q 'NOT LISTED' "$work/new-server"
grep -q 'the record of removals: ok' "$work/new-server"
grep -q 'every removal shown as final before then is in it' "$work/new-server"
grep -q "^customer [0-9a-f-]* $removed_last " "$ALPHAKOLECT_REMOVALS_DIR"/redo-*.txt
test "$(sql "SELECT status FROM customers.customers WHERE id = '$removed_last'")" != anonymised
units_cannot_start
# The customer removed with money is in the record too: their money is still in the books, so it is asked about again.
expect_refusal 'details removed, money kept, a person must settle it: 1 customer' complete --checked "$said"
recovery complete --checked "$said" --leave-with-money 1 | tee "$work/new-server-completed"
for id in "$removed_before" "$removed_after" "$removed_last"; do
  test "$(sql "SELECT status FROM customers.customers WHERE id = '$id'")" = anonymised
done
grep -q 'listed from the record in the store' "$state/history"
grep -q 'PASS ON TO EVERY BUSINESS: removals were not final after 20..-..-..T' "$work/new-server-completed"
grep -q 'to pass on: removals were not final after 20..-..-..T' "$state/history"
# The unrecorded one came back and stays: it was never final, and the operator was told the time the record reaches.
test "$(sql "SELECT status FROM customers.customers WHERE id = '$never_final'")" != anonymised
units_can_start
echo "RESULT server lost: removals read from the store and made again before the application could start"

echo "── what left the machine is encrypted, and useless without the passphrase ──"
compose exec -T recovery-store sh -euc '
  cd /data/store
  total=0; plain=0
  # .sgwtmp and .vgwlocks are the stand-in store'\''s own working files, not objects.
  for f in $(find . -type f ! -path "*/.sgwtmp/*" ! -path "*/.vgwlocks/*"); do
    total=$((total + 1))
    head -c 8 "$f" | grep -q "^Salted__" || { plain=$((plain + 1)); echo "not encrypted: $f"; }
  done
  echo "objects in the store: $total, not encrypted: $plain"
  test "$total" -gt 0
  test "$plain" -eq 0
'
if compose exec -T -u postgres -e PGBACKREST_REPO1_CIPHER_PASS=not-the-passphrase postgres \
  pgbackrest --stanza=alphakolect info >"$work/wrong-key" 2>&1 && grep -q 'full backup' "$work/wrong-key"; then
  echo "::error::the store was read with a wrong passphrase"; exit 1
fi
echo "the store cannot be read with another passphrase"
# With another passphrase no record opens: each is counted as damaged, none is read and no removal is learnt.
compose exec -T -u postgres -e PGBACKREST_REPO1_CIPHER_PASS=not-the-passphrase postgres removal-record read \
  >"$work/wrong-key" 2>&1 || { cat "$work/wrong-key"; exit 1; }
if ! grep -qx '# records 0' "$work/wrong-key" || ! grep -qx '# damaged [1-9][0-9]*' "$work/wrong-key" ||
  grep -q '^customer ' "$work/wrong-key"; then
  echo "::error::the record of removals was read with a wrong passphrase"; cat "$work/wrong-key"; exit 1
fi
echo "nor can the record of removals"
# A listing cut on its way, whether curl notices or not, must not read as fewer records.
compose exec -T -u postgres postgres bash -c 'mkdir -p /tmp/cut && cat >/tmp/cut/curl && chmod 755 /tmp/cut/curl' <<'CUT'
#!/bin/sh
/usr/bin/curl "$@" >/tmp/cut/answer
status=$?
case "$*" in
  *versions=*)
    if [ "$CUT" = unnoticed ]; then
      head -c 120 /tmp/cut/answer
    else
      cat /tmp/cut/answer
      exit 18
    fi
    ;;
  *) cat /tmp/cut/answer ;;
esac
exit "$status"
CUT
cut_listing() { # <how> <what must be said>
  if compose exec -T -u postgres -e CUT="$1" -e PATH=/tmp/cut:/usr/local/bin:/usr/bin:/bin postgres \
    removal-record read >"$work/cut" 2>&1; then
    echo "::error::a cut listing was read as a whole one"; exit 1
  fi
  grep -q "$2" "$work/cut" || { cat "$work/cut"; exit 1; }
}
cut_listing unnoticed 'did not answer with a whole listing'
cut_listing noticed 'could not be listed'
echo "a cut listing is refused"
recovery up

echo "── a record that is stale, unreachable or lost keeps the application closed until a person speaks ──"
remove_details "$never_final"
recovery init >/dev/null
rm -f "$state/recorded"
recovery record
sleep 3
RECORD_STALE_SECONDS=1 recovery restore | tee "$work/stale"
grep -q 'the record of removals: stale: recording last worked' "$work/stale"
units_cannot_start
expect_refusal 'The record of removals is stale' complete
expect_refusal 'unknown argument' complete --no-such-argument 1
recovery complete --checked 'rehearsal: the recorder was running until the restore' --leave-with-money 1 >/dev/null
grep -q 'record: stale: .*; checked: rehearsal: the recorder was running' "$state/history"
use_record_bucket pilot-no-such-bucket
expect_refusal 'record of removals in the off-machine store cannot be read' restore
test ! -e "$state/open"
recovery restore --without-record 'rehearsal: the bucket is gone' >/dev/null
units_cannot_start
expect_refusal 'The record of removals is unreadable' complete
recovery complete --checked 'rehearsal: nothing was removed since' --leave-with-money 1 >/dev/null
grep -q 'record: unreadable: restored without it: rehearsal: the bucket is gone' "$state/history"
use_record_bucket pilot-removals
recovery up
units_can_start
echo "RESULT fail closed: stale, unreachable and lost records each held the application until a logged statement"

echo "── nothing the server holds can destroy a record ──"
read -r record_name record_version < <(as_store_owner s3api list-object-versions --bucket pilot-removals \
  --prefix removals/ --query 'Versions[0].[Key,VersionId]' --output text)
as_key() { # <which key> <aws arguments>
  local key=$1 secret=RECORD_S3_KEY_SECRET
  [ "$key" = backup-key ] && secret=RECOVERY_S3_KEY_SECRET
  shift
  AWS_ACCESS_KEY_ID=$key AWS_SECRET_ACCESS_KEY=$(store_setting "$secret") AWS_DEFAULT_REGION=us-east-1 \
    aws --endpoint-url https://localhost:7070 --ca-bundle "$REHEARSAL_CERTS/store.crt" "$@"
}
denied() { # <which key> <aws arguments>
  if as_key "$@" >"$work/denied" 2>&1; then echo "::error::allowed: $*"; exit 1; fi
  grep -qiE 'AccessDenied|InvalidRequest|ObjectLocked|retention|403' "$work/denied" || { cat "$work/denied"; exit 1; }
  echo "refused to $1: $3"
}
printf 'junk' >"$work/junk"
later=$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)
denied backup-key s3api list-object-versions --bucket pilot-removals
denied backup-key s3api put-object --bucket pilot-removals --key "$record_name" --body "$work/junk"
denied backup-key s3api delete-object --bucket pilot-removals --key "$record_name"
denied backup-key s3api delete-object --bucket pilot-removals --key "$record_name" --version-id "$record_version"
denied record-key s3api delete-object --bucket pilot-removals --key "$record_name"
denied record-key s3api delete-object --bucket pilot-removals --key "$record_name" --version-id "$record_version"
denied record-key s3api put-object-retention --bucket pilot-removals --key "$record_name" --version-id "$record_version" \
  --retention "Mode=COMPLIANCE,RetainUntilDate=$later"
# Writing over a record is a new version beside it: the record is still read, and the writing over is counted.
read_records() { compose exec -T -u postgres postgres removal-record read; }
read_records >"$work/before-attack"
as_key record-key s3api put-object --bucket pilot-removals --key "$record_name" --body "$work/junk" >/dev/null
read_records >"$work/after-attack"
[ "$(grep -c '^customer ' "$work/after-attack")" = "$(grep -c '^customer ' "$work/before-attack")" ] ||
  { echo "::error::writing over a record lost removals"; exit 1; }
grep -qx '# damaged 1' "$work/after-attack"
echo "RESULT protection: neither of the server's keys deleted, shortened or replaced a record"
recovery info
