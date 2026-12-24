#!/usr/bin/env bash
# CI ONLY (.github/workflows/operations.yml). Installs the scheduler, relay and worker units on the runner's own systemd,
# as the server has them, and proves: each connects as its own database role; a healthy one is left alone; a killed or
# hung one is restarted; all come back after the database has been away; a wrong role or disabled payments stops the
# service without a restart loop; and their journals hold no password or key. Synthetic settings only.
# The API must be built. Only the watchdog's limit and the restart delay are shortened, by a drop-in.
# shellcheck disable=SC2154 # the DB_* passwords and PILOT_DB_PORT come from the database.env read below
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the services rehearsal changes this machine: it runs only in GitHub Actions" >&2; exit 1; }

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/services.XXXXXX")
etc=/etc/alphakolect-pilot
release=/opt/alphakolect-pilot/releases/ci
jobs=alphakolect-pilot-jobs
relay=alphakolect-pilot-relay
worker=alphakolect-pilot-worker
WATCHDOG=15
started=$(date +%s)

compose() { docker compose --env-file "$work/database.env" -f "$here/compose.yaml" "$@"; }
sql() { docker exec -i alphakolect-pilot-postgres psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c "$1"; }
show() { systemctl show "$1" --property "$2" --value; }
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
connected() { [ "$(sql "SELECT count(*) FROM pg_stat_activity WHERE usename = '$1'")" -ge 1 ]; }
# Has the unit's journal said this since that time (seconds since 1970)?
said() {
  local journal
  journal=$(sudo journalctl -u "$1" --since "@$2" -o cat --no-pager)
  grep -qF -- "$3" <<<"$journal"
}
replaced() { local pid; pid=$(show "$1" MainPID); [ "$pid" != 0 ] && [ "$pid" != "$2" ] && systemctl is-active --quiet "$1"; }

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    for unit in "$jobs" "$relay" "$worker"; do
      sudo systemctl status "$unit" --no-pager --full || true
      sudo journalctl -u "$unit" -n 40 --no-pager || true
    done
  fi
  sudo systemctl stop "$jobs" "$relay" "$worker" 2>/dev/null || true
  compose down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Healthy past the watchdog's limit: the same process, never restarted.
left_alone() {
  local unit=$1 pid restarts
  pid=$(show "$unit" MainPID)
  restarts=$(show "$unit" NRestarts)
  sleep $((WATCHDOG * 2 + 5))
  systemctl is-active --quiet "$unit" || fail "$unit stopped while healthy"
  [ "$(show "$unit" MainPID)" = "$pid" ] && [ "$(show "$unit" NRestarts)" = "$restarts" ] ||
    fail "$unit was restarted while healthy"
  echo "$unit: healthy and left alone for $((WATCHDOG * 2 + 5)) s with a ${WATCHDOG} s watchdog"
}
# A process that dies, and one that hangs, are each replaced.
restarted() {
  local unit=$1 pid from
  pid=$(show "$unit" MainPID)
  sudo kill -KILL "$pid"
  wait_for "$unit restarting after a crash" replaced "$unit" "$pid"
  echo "$unit: killed, and restarted"
  pid=$(show "$unit" MainPID)
  from=$(date +%s)
  sudo kill -STOP "$pid"
  wait_for "$unit restarting after a hang" replaced "$unit" "$pid"
  said "$unit" "$from" 'Watchdog timeout' || fail "$unit was restarted, but not by the watchdog"
  echo "$unit: hung, noticed by the watchdog, and restarted"
}
# A wrong configuration stops the service at once, with no restart loop.
refused() {
  local unit=$1
  if sudo systemctl restart "$unit" 2>/dev/null; then fail "$unit started when it should refuse"; fi
  sleep 5
  [ "$(show "$unit" ExecMainStatus)" = 78 ] || fail "$unit ended with $(show "$unit" ExecMainStatus), not 78"
  [ "$(show "$unit" ActiveState)" = failed ] || fail "$unit is $(show "$unit" ActiveState)"
  [ "$(show "$unit" NRestarts)" = 0 ] || fail "$unit was restarted in a loop"
  sudo systemctl reset-failed "$unit"
}

echo "── the release, the settings and the database, laid out as on the server ──"
sudo useradd --system --no-create-home --shell /usr/sbin/nologin akpilot
sudo install -d /opt/alphakolect-pilot/tools/node/bin "$release"
sudo ln -sf "$(command -v node)" /opt/alphakolect-pilot/tools/node/bin/node
# Copied, not linked: the units cannot see /home.
sudo rsync -a --exclude .git "$root/" "$release/"
sudo ln -sfn "$release" /opt/alphakolect-pilot/current

node "$here/make-secrets.mjs" database --out "$work/database.env"
node "$here/make-secrets.mjs" api --database-env "$work/database.env" --out "$work/api.env" --public-url https://pilot.test
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=Pilot <no-reply@pilot.test>#' \
  "$work/api.env"
node "$here/make-secrets.mjs" jobs --database-env "$work/database.env" --out "$work/jobs.env"
node "$here/make-secrets.mjs" relay --database-env "$work/database.env" --out "$work/relay.env"
node "$here/make-secrets.mjs" worker --database-env "$work/database.env" --api-env "$work/api.env" --out "$work/worker.env"
sed -i 's/^JOBS_PASS_SECONDS=.*/JOBS_PASS_SECONDS=2/' "$work/jobs.env"
sed -i 's/^RELAY_PASS_SECONDS=.*/RELAY_PASS_SECONDS=1/' "$work/relay.env"
sudo install -d -m 750 -o root -g akpilot "$etc"
put() { sudo install -m 640 -o root -g akpilot "$work/$1.env" "$etc/$1.env"; }
for name in jobs relay worker; do put "$name"; done

compose up -d --wait
set -a
# shellcheck source=/dev/null
. "$work/database.env"
set +a
(cd "$root" && DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect" \
  pnpm --filter @alphakolect/db migrate:deploy >/dev/null)

sudo cp "$here"/systemd/later/{"$jobs","$relay","$worker"}.service /etc/systemd/system/
for unit in "$jobs" "$relay" "$worker"; do
  sudo install -d "/etc/systemd/system/$unit.service.d"
  printf '[Service]\nWatchdogSec=%s\nTimeoutAbortSec=5\nRestartSec=2\n' "$WATCHDOG" |
    sudo tee "/etc/systemd/system/$unit.service.d/ci.conf" >/dev/null
done
sudo systemctl daemon-reload

echo "── the scheduler and the relay, each as its own role ──"
# Type=notify: the start returns only once the process has checked its settings and its role.
sudo systemctl enable --now "$jobs" "$relay" 2>/dev/null
wait_for "the scheduler's connection" connected alphakolect_core_jobs
wait_for "a scheduler pass" said "$jobs" "$started" 'Scheduler pass completed'
wait_for "the relay to say it is held" said "$relay" "$started" 'Relay is held'
[ "$(sql "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))")" = released ]
wait_for "the released relay" said "$relay" "$started" 'Relay is running again'
# Only now: a held pass ends in the database's error, and the pool drops a connection that failed.
wait_for "the relay's connection" connected alphakolect_platform
for unit in "$jobs" "$relay"; do
  systemctl is-enabled --quiet "$unit" || fail "$unit would not start after a reboot"
  left_alone "$unit"
  restarted "$unit"
done

echo "── the database goes away and comes back ──"
docker stop alphakolect-pilot-postgres >/dev/null
sleep 10
docker start alphakolect-pilot-postgres >/dev/null
wait_for "the database" docker exec alphakolect-pilot-postgres pg_isready -q -U alphakolect -d alphakolect
back=$(($(date +%s) + 1))
wait_for "a scheduler pass after the outage" said "$jobs" "$back" 'Scheduler pass completed'
wait_for "the relay's connection after the outage" connected alphakolect_platform
for unit in "$jobs" "$relay"; do
  systemctl is-active --quiet "$unit" || fail "$unit did not come back after the database outage"
done
echo "the scheduler and the relay came back without anyone touching them"

echo "── another role's address is refused ──"
sed "s#^CORE_JOBS_DATABASE_URL=.*#CORE_JOBS_DATABASE_URL=$(grep '^DATABASE_URL=' "$work/api.env" | cut -d= -f2-)#" \
  "$work/jobs.env" >"$work/wrong.env"
sudo install -m 640 -o root -g akpilot "$work/wrong.env" "$etc/jobs.env"
refused "$jobs"
said "$jobs" "$started" 'must connect as alphakolect_core_jobs' || fail "the refusal did not say why"
put jobs
sudo systemctl start "$jobs"
echo "the scheduler refuses the application's role, once, and says why"

echo "── the payments worker ──"
refused "$worker"
echo "with payments disabled the worker ends with 78 and stays stopped"
# Payments are off, so a running worker is rehearsed with the fake provider, in a test configuration: the production
# check before start would refuse it, and is taken out here only.
sed -i 's/^NODE_ENV=.*/NODE_ENV=test/; s/^PAYMENT_PROVIDER=.*/PAYMENT_PROVIDER=fake/' "$work/worker.env"
echo 'WORKER_PASS_SECONDS=1' >>"$work/worker.env"
put worker
printf '[Service]\nExecStartPre=\n' | sudo tee "/etc/systemd/system/$worker.service.d/ci-fake.conf" >/dev/null
sudo systemctl daemon-reload
sudo systemctl start "$worker"
wait_for "the worker's connection" connected alphakolect_worker
wait_for "a worker pass" said "$worker" "$started" 'Worker pass completed'
left_alone "$worker"
restarted "$worker"

echo "── the journals hold no password or key ──"
journal=$(sudo journalctl -u "$jobs" -u "$relay" -u "$worker" --since "@$started" --no-pager)
secrets=0
for value in $(grep -hE '^(POSTGRES|DB_[A-Z_]+)_?PASSWORD=' "$work/database.env" | cut -d= -f2) \
  $(grep -hE '^(AUTH_SIGNING_JWK|MFA_ENCRYPTION_KEY)=' "$work/api.env" | cut -d= -f2- | cut -c2-40); do
  secrets=$((secrets + 1))
  if grep -qF -- "$value" <<<"$journal"; then fail "a password or key is in a journal"; fi
done
[ "$secrets" -ge 9 ] || fail "only $secrets secrets were looked for"
echo "$secrets secrets looked for in the three journals: none found"
