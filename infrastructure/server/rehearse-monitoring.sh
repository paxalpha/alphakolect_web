#!/usr/bin/env bash
# CI ONLY (.github/workflows/operations.yml). Runs the real monitoring unit against the real database, store, scheduler
# and relay, breaks one thing at a time and reads what reached the webhook and the mail server; then searches every log
# for personal details and secrets planted in requests. Synthetic data only; the API must be built.
# shellcheck disable=SC2154 # the DB_* passwords and PILOT_DB_PORT come from the database.env read below
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the monitoring rehearsal changes this machine: it runs only in GitHub Actions" >&2; exit 1; }

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/monitoring.XXXXXX")
etc=/etc/alphakolect-pilot
release=/opt/alphakolect-pilot/releases/ci
export ALPHAKOLECT_ETC=$work/etc REHEARSAL_CERTS=$work/certs
export RECOVERY_COMPOSE_EXTRA=$here/rehearse-recovery.compose.yaml
# recovery.sh runs as root on a server; here it runs as the runner, which is given its folder, where the monitor looks.
sudo install -d -o "$(id -un)" -m 755 /var/lib/alphakolect-recovery
mkdir -p "$ALPHAKOLECT_ETC" "$REHEARSAL_CERTS" "$work/sink"
started=$(date +%s)
monitor=alphakolect-pilot-monitor

compose() {
  docker compose --env-file "$ALPHAKOLECT_ETC/database.env" --env-file "$ALPHAKOLECT_ETC/recovery.env" \
    -f "$here/compose.yaml" -f "$here/compose.recovery.yaml" -f "$RECOVERY_COMPOSE_EXTRA" "$@"
}
sql() { docker exec -i alphakolect-pilot-postgres psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c "$1"; }
fail() { echo "::error::$*"; exit 1; }
wait_for() {
  local what=$1
  shift
  for _ in $(seq 1 90); do
    "$@" && return 0
    sleep 1
  done
  fail "timed out: $what"
}
answers() { curl -s -o /dev/null "http://127.0.0.1:$1$2"; }

# A service under the name the monitor watches, as a transient unit.
service() {
  local name=$1
  shift
  sudo systemd-run --quiet --collect --unit="$name" --property=Restart=no --working-directory="$root/apps/api" "$@"
}
api() { service alphakolect-pilot-api "$(command -v node)" --env-file="$work/api.env" dist/server.js; }

# systemd refuses a sixth start of one unit within ten seconds, which these looks can reach on a fast machine. The count
# is cleared before each; a unit that is not loaded has none to clear.
look() {
  sudo systemctl reset-failed "$monitor" 2>/dev/null || true
  sudo systemctl start "$monitor"
}
# What the last look sent, by webhook and by mail.
forget() { : >"$work/sink/webhook.txt"; : >"$work/sink/mail.txt"; }
told() {
  grep -qF -- "$1" "$work/sink/webhook.txt" || fail "the webhook was not told: $1"
  grep -qF -- "$1" "$work/sink/mail.txt" || fail "no mail said: $1"
  echo "told: $1"
}
quiet() { [ ! -s "$work/sink/webhook.txt" ] && [ ! -s "$work/sink/mail.txt" ] || fail "something was sent: $(cat "$work/sink/webhook.txt")"; }
setting() {
  sed -i "/^$1=/d" "$work/monitor.env"
  echo "$1=$2" >>"$work/monitor.env"
  sudo install -m 640 -o root -g ak-monitor "$work/monitor.env" "$etc/monitor.env"
}

sink_pid=""
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    sudo journalctl -u "$monitor" -u alphakolect-pilot-api -n 60 --no-pager || true
    cat "$work/sink/webhook.txt" 2>/dev/null || true
    docker logs --tail 40 alphakolect-pilot-postgres 2>&1 || true
  fi
  sudo systemctl stop alphakolect-pilot-api alphakolect-pilot-jobs alphakolect-pilot-relay 2>/dev/null || true
  [ -n "$sink_pid" ] && kill "$sink_pid" 2>/dev/null
  compose down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "── the pilot, with its store, as the monitor will see it ──"
node "$here/make-secrets.mjs" database --out "$ALPHAKOLECT_ETC/database.env"
node "$here/make-secrets.mjs" api --database-env "$ALPHAKOLECT_ETC/database.env" --out "$work/api.env" \
  --public-url https://pilot.test
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:18025#; s#^MAIL_FROM=.*#MAIL_FROM=Pilot <no-reply@pilot.test>#' \
  "$work/api.env"
node "$here/make-secrets.mjs" jobs --database-env "$ALPHAKOLECT_ETC/database.env" --out "$work/jobs.env"
node "$here/make-secrets.mjs" relay --database-env "$ALPHAKOLECT_ETC/database.env" --out "$work/relay.env"
sed -i 's/^JOBS_PASS_SECONDS=.*/JOBS_PASS_SECONDS=2/' "$work/jobs.env"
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

# The stand-in store's own owner: not the server, whose keys are made below.
printf 'REHEARSAL_STORE_KEY=store-owner\nREHEARSAL_STORE_SECRET=%s\n' "$(openssl rand -hex 24)" >>"$ALPHAKOLECT_ETC/recovery.env"
bash "$here/recovery.sh" up
# shellcheck source=rehearse-record-store.sh
. "$here/rehearse-record-store.sh"
set -a
# shellcheck source=/dev/null
. "$ALPHAKOLECT_ETC/database.env"
set +a
(cd "$root" && export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect" &&
  pnpm --filter @alphakolect/db migrate:deploy >/dev/null &&
  pnpm --filter @alphakolect/api exec tsx ../../packages/db/test/support/rehearsal-seed.ts)
bash "$here/recovery.sh" init
bash "$here/recovery.sh" backup full
bash "$here/recovery.sh" record

node "$here/rehearse-alert-sink.mjs" "$work/sink" &
sink_pid=$!
forget
api
service alphakolect-pilot-web "$(command -v sleep)" 3600
service alphakolect-pilot-jobs "$(command -v node)" --env-file="$work/jobs.env" dist/jobs-worker.js
service alphakolect-pilot-relay "$(command -v node)" --env-file="$work/relay.env" dist/relay-worker.js
wait_for "the API" answers 14000 /v1/health
wait_for "the web stand-in" answers 13000 /
# The scheduler runs every task that is switched on once at its first start; what they found is cleared so that the day
# of the month does
# not decide this rehearsal.
tasks_ran() {
  [ "$(sql "SELECT count(*) FROM jobs.schedules s JOIN jobs.task_catalog c ON c.task = s.task
    WHERE c.enabled AND s.last_run_at IS NULL")" = 0 ]
}
wait_for "the scheduler's first run" tasks_ran
sql "UPDATE jobs.schedules SET last_result = NULL" >/dev/null
sql "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))" >/dev/null

echo "── the monitor's own unit, installed as on the server ──"
sudo bash "$here/accounts.sh"
if sudo runuser -u ak-monitor -- docker ps >/dev/null 2>&1; then fail "the monitor's account can use Docker"; fi
sudo install -d /opt/alphakolect-pilot/tools/node/bin "$release/infrastructure/server" /var/backups/alphakolect-pilot
sudo ln -sf "$(command -v node)" /opt/alphakolect-pilot/tools/node/bin/node
sudo cp "$here/monitor.mjs" "$release/infrastructure/server/"
sudo ln -sfn "$release" /opt/alphakolect-pilot/current
sudo touch /var/backups/alphakolect-pilot/rehearsal.dump.enc
cp "$here/monitor.env.example" "$work/monitor.env"
setting MONITOR_UNITS alphakolect-pilot-api,alphakolect-pilot-web,alphakolect-pilot-jobs,alphakolect-pilot-relay
setting ALERT_WEBHOOK_URL http://127.0.0.1:18099/hook
setting ALERT_EMAIL_TO owner@pilot.test
setting ALERT_EMAIL_FROM '"Pilot alerts <alerts@pilot.test>"'
setting ALERT_SMTP_URL smtp://127.0.0.1:18025
setting HEARTBEAT_URL http://127.0.0.1:18099/beat
setting MONITOR_DISK_PERCENT 99
sudo cp "$here/systemd/later/$monitor.service" "$here/systemd/later/$monitor.timer" /etc/systemd/system/
sudo systemd-analyze verify "/etc/systemd/system/$monitor.service" "/etc/systemd/system/$monitor.timer"
sudo systemctl daemon-reload

echo "── healthy ──"
# A task that is switched off has been due since the day it was made: that is not a scheduler that has stopped.
off=$(sql "WITH due AS (UPDATE jobs.schedules s SET next_run_at = now() - interval '2 days'
                         FROM jobs.task_catalog c WHERE c.task = s.task AND NOT c.enabled RETURNING s.task)
           SELECT count(*) FROM due")
[ "$off" -ge 1 ] || fail "no task is switched off, so nothing shows that one raises no alarm"
look
quiet
[ -s "$work/sink/beat.txt" ] || fail "no heartbeat was sent"
echo "healthy: nothing sent, the heartbeat arrived"

echo "── one command sends a test alert, and succeeds only when a person types back what arrived ──"
forget
test_alert() { node --env-file="$work/monitor.env" "$here/monitor.mjs" --test-alert; }
code_in() { grep -o 'with the code [0-9]\{6\}' "$1" | tail -n 1 | grep -o '[0-9]\{6\}$'; }
arrived() { code_in "$work/sink/webhook.txt" >/dev/null && code_in "$work/sink/mail.txt" >/dev/null; }
mkfifo "$work/typed"
test_alert <"$work/typed" >"$work/test-alert" 2>&1 &
pending=$!
exec 7>"$work/typed" # the person at the keyboard
wait_for "the test alert by webhook and by mail" arrived
kill -0 "$pending" || fail "the command did not wait for a person"
printf '%s\n%s\n' "$(code_in "$work/sink/webhook.txt")" "$(code_in "$work/sink/mail.txt")" >&7
exec 7>&-
wait "$pending" || { cat "$work/test-alert"; fail "the typed codes were not accepted"; }
grep -q 'CONFIRMED .* by webhook and email' "$work/test-alert" || { cat "$work/test-alert"; fail "not recorded as confirmed"; }
if grep -qE '[0-9]{6}$' "$work/test-alert"; then fail "a code was shown on the screen it must be typed at"; fi
forget
if printf 'not-the-code\n' | test_alert >"$work/test-alert" 2>&1; then fail "a wrong code was accepted"; fi
grep -q 'NOT CONFIRMED' "$work/test-alert"
forget
echo "test alert: confirmed with the codes that arrived, refused with a wrong one"

echo "── the database step fails: the look still runs, and says so ──"
# A file where its folder belongs: the step run as root cannot write, and fails. The database itself is up.
sudo rm -rf /run/alphakolect-pilot-facts
sudo touch /run/alphakolect-pilot-facts
look
look
look
told 'PROBLEM: the database does not answer'
forget
sudo rm /run/alphakolect-pilot-facts
look
told 'RESOLVED: the database does not answer'
forget

echo "── the API stops ──"
sudo systemctl stop alphakolect-pilot-api
look
quiet
look
quiet
look
told 'PROBLEM: the API does not answer'
told 'PROBLEM: alphakolect-pilot-api is not running'
forget
look
quiet
echo "told once, after three looks, and not again"
api
wait_for "the API" answers 14000 /v1/health
look
told 'RESOLVED: the API does not answer'
forget

echo "── the scheduler stops, an event is dead, the relay is held ──"
sudo systemctl stop alphakolect-pilot-jobs
sql "UPDATE jobs.schedules SET next_run_at = now() - interval '1 hour'" >/dev/null
sql "INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
     VALUES ('rehearsal.dead', 1, 'platform', 'rehearsal', '{}')" >/dev/null
sql "INSERT INTO jobs.outbox_events (event_name, schema_version, subject_ref, sequence, dedupe_key, occurred_on,
       payload, state, created_epoch, error_code, terminal_at)
     VALUES ('rehearsal.dead', 1, 'rehearsal', 1, 'rehearsal', current_date, '{}', 'dead', 1, 'rehearsal', now())" >/dev/null
sql "SELECT jobs.relay_hold('rehearsal')" >/dev/null
sql "UPDATE jobs.schedules SET consecutive_failures = 3 WHERE task = 'jobs.purge_reminder_state'" >/dev/null
look
told 'the scheduled task jobs.purge_reminder_state has failed 3 times in a row'
told 'the scheduler is 60 minutes overdue'
told '1 outbox event(s) are dead'
told 'the relay is held'
forget

echo "── disk, certificate, daily backup ──"
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -subj /CN=pilot.test -keyout "$work/tls.key" -out "$work/tls.crt" 2>/dev/null
node -e 'const fs = require("node:fs");
  require("node:tls").createServer({ key: fs.readFileSync(process.argv[1]), cert: fs.readFileSync(process.argv[2]) },
    (s) => s.end()).listen(18443, "127.0.0.1");' "$work/tls.key" "$work/tls.crt" &
tls_pid=$!
sleep 2
sudo touch -d '3 days ago' /var/backups/alphakolect-pilot/rehearsal.dump.enc
setting MONITOR_DISK_PERCENT 1
setting MONITOR_TLS_NAME pilot.test
setting MONITOR_TLS_PORT 18443
look
told 'the disk at / is'
told 'the certificate for pilot.test ends in 2 day(s)'
told 'the newest daily backup is 72'
kill "$tls_pid" 2>/dev/null || true
sudo touch /var/backups/alphakolect-pilot/rehearsal.dump.enc
setting MONITOR_DISK_PERCENT 99
setting MONITOR_TLS_NAME ''
forget

echo "── errors in a row, and an activity record that could not be written ──"
sudo systemctl stop alphakolect-pilot-relay
sql "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))" >/dev/null
printf '%s\n' '#!/bin/sh' \
  "echo '{\"level\":50,\"msg\":\"A relay pass failed\"}'" \
  "echo '{\"level\":50,\"msg\":\"A relay pass failed\"}'" \
  "echo '{\"level\":50,\"signal\":\"audit_write_failure\",\"msg\":\"audit_write_failure\"}'" \
  'sleep 600' >"$work/failing-relay.sh"
service alphakolect-pilot-relay /bin/sh "$work/failing-relay.sh"
sleep 2
look
told 'alphakolect-pilot-relay logged 3 errors'
told 'alphakolect-pilot-relay: 1 activity record(s) could not be written'
forget

echo "── the store goes away ──"
compose stop recovery-store >/dev/null
sql "SELECT pg_logical_emit_message(false, 'rehearsal', 'x'); SELECT pg_switch_wal()" >/dev/null
archive_failed() { [ "$(sql "SELECT coalesce(last_failed_time > last_archived_time, false) FROM pg_stat_archiver")" = t ]; }
wait_for "a failed archive attempt" archive_failed
look
told 'and the last attempt failed'
told 'the off-machine store holds no readable base backup'
forget
compose start recovery-store >/dev/null
archive_recovered() { [ "$(sql "SELECT coalesce(last_archived_time > last_failed_time, false) FROM pg_stat_archiver")" = t ]; }
wait_for "archiving again" archive_recovered
look
told 'RESOLVED: no WAL has reached'
forget

echo "── the record of removals is no longer written ──"
compose stop recovery-store >/dev/null
rm /var/lib/alphakolect-recovery/recorded # so that the next run has to reach the store
# A removal that cannot be recorded is not marked, and after ten minutes a person is told.
waiting=$(sql "SELECT id FROM customers.customers ORDER BY id LIMIT 1")
test -n "$waiting"
sql "UPDATE customers.customers SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL,
       nickname = NULL, identity_id = NULL, status = 'anonymised', deactivated_at = NULL,
       anonymised_at = now() - interval '11 minutes' WHERE id = '$waiting'" >/dev/null
if bash "$here/recovery.sh" record >/dev/null 2>&1; then fail "the record was called written with no store"; fi
[ "$(sql "SELECT removal_recorded_at IS NULL FROM customers.customers WHERE id = '$waiting'")" = t ] ||
  fail "a removal was marked as recorded with no store"
# As if that had gone on for two hours.
touch -d '2 hours ago' /var/lib/alphakolect-recovery/recorded-at
look
told 'the record of removals was last written 2.0 h ago'
told 'a removal has waited 11 minutes to be recorded off this machine'
forget
compose start recovery-store >/dev/null
record_written() { bash "$here/recovery.sh" record >/dev/null 2>&1; }
wait_for "the record to be written again" record_written
look
told 'RESOLVED: the record of removals was last written'
told 'RESOLVED: a removal has waited'
[ "$(sql "SELECT removal_recorded_at IS NOT NULL FROM customers.customers WHERE id = '$waiting'")" = t ] ||
  fail "the recorder did not mark the removal once the store held it"
forget

echo "── nobody can be reached ──"
setting ALERT_WEBHOOK_URL http://127.0.0.1:1/hook
setting ALERT_SMTP_URL smtp://127.0.0.1:1
sql "UPDATE jobs.schedules SET last_result = '{\"outcome\":\"purge_due\"}' WHERE task = 'jobs.purge_reminder_state'" >/dev/null
unreached=$(date +%s)
if look 2>/dev/null; then fail "the monitor succeeded with nobody reached"; fi
# It failed for that reason, and not because systemd refused to start it.
sudo journalctl --sync
sudo journalctl -u "$monitor" --since "@$unreached" --no-pager | grep 'there is something to tell and nobody was reached' >/dev/null ||
  fail "the monitor failed for another reason than that nobody was reached"
sudo systemctl reset-failed "$monitor"
setting ALERT_WEBHOOK_URL http://127.0.0.1:18099/hook
setting ALERT_SMTP_URL smtp://127.0.0.1:18025
look
told 'jobs.purge_reminder_state asks for a person'
echo "the unit failed while nobody could be reached, and the alert was sent once somebody could"

echo "── no personal detail or secret in any log or alert ──"
# Planted where a careless log line would pick them up.
marker=zzplanted7c41x
send() { curl -s -o /dev/null -w '%{http_code}\n' -A "agent-$marker" "$@"; }
json='content-type: application/json'
send -H "$json" -d "{\"email\":\"$marker@example.test\",\"password\":\"Password-$marker!\",\"audience\":\"merchant\"}" \
  http://127.0.0.1:14000/v1/auth/login
send -H "$json" -d "{\"email\":\"$marker@example.test\"}" http://127.0.0.1:14000/v1/auth/password/forgot
send -H "authorization: Bearer $marker" "http://127.0.0.1:14000/v1/merchant/branches?q=$marker"
send -H "cookie: ak_access=$marker; ak_refresh=$marker" -X POST http://127.0.0.1:14000/v1/auth/refresh
send -H "$json" -d "{\"email\":\"$marker@example.test\", broken" http://127.0.0.1:14000/v1/auth/login
send "http://127.0.0.1:14000/v1/nothing/$marker"
sleep 3
{
  sudo journalctl -u alphakolect-pilot-api -u alphakolect-pilot-jobs -u alphakolect-pilot-relay -u "$monitor" \
    --since "@$started" --no-pager
  docker logs alphakolect-pilot-postgres 2>&1
  cat "$work/sink/webhook.txt" "$work/sink/mail.txt"
} >"$work/all-logs.txt"
grep -q '"msg":"request' "$work/all-logs.txt" || fail "the API's request lines are not in what was searched"
searched=0
for value in "$marker" 'Synthetic Customer' '+2340000000001' \
  $(grep -hE '^(POSTGRES|DB_[A-Z_]+)_?PASSWORD=|^(RECOVERY_CIPHER_PASS|RECOVERY_S3_KEY_SECRET|RECORD_S3_KEY_SECRET|REHEARSAL_STORE_SECRET)=' "$ALPHAKOLECT_ETC"/{database,recovery}.env | cut -d= -f2) \
  $(grep -hE '^(AUTH_SIGNING_JWK|MFA_ENCRYPTION_KEY)=' "$work/api.env" | cut -d= -f2- | cut -c2-40); do
  searched=$((searched + 1))
  if grep -qF -- "$value" "$work/all-logs.txt"; then
    grep -F -- "$value" "$work/all-logs.txt" | head -n 3 | cut -c1-120 | sed "s/$marker/<the planted value>/g"
    fail "value number $searched of those searched for is in a log or an alert"
  fi
done
[ "$searched" -ge 14 ] || fail "only $searched values were searched for"
echo "$searched values searched for in the journals, the database's log and the alerts: none found"
