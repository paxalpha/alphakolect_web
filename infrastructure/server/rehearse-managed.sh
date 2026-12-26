#!/usr/bin/env bash
# CI ONLY (.github/workflows/managed-database.yml). A PostgreSQL shaped like a managed one: at its own address, TLS
# only, and an administrator that is NOT a superuser. The release's own steps make the roles, migrate, serve, back up,
# restore, watch and list removals against it. Synthetic data only; nothing is deployed.
#
# What it cannot show: a real service's own limits, its snapshots, its takeover and its times.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "this rehearsal changes /etc/hosts: it runs only in GitHub Actions" >&2; exit 1; }

root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/managed.XXXXXX")
server=$root/infrastructure/server
db=db.pilot.test
export ALPHAKOLECT_DATABASE_ENV=$work/database.env
export ALPHAKOLECT_NODE
ALPHAKOLECT_NODE=$(command -v node)
pids=()

fail() { echo "::error::$*"; exit 1; }
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    tail -n 40 "$work"/*.log 2>/dev/null || true
    docker logs --tail 40 managed-db 2>&1 || true
  fi
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  docker rm -f managed-db >/dev/null 2>&1 || true
}
trap cleanup EXIT
refused() { # <what> <command...>
  local what=$1
  shift
  if "$@" >"$work/refused" 2>&1; then cat "$work/refused"; fail "allowed, and must not be: $what"; fi
  echo "refused: $what"
}

echo "── a database that takes TLS only, from nobody without a password ──"
certificate() { # <name>: a certificate authority and, signed by it, a certificate for the database's name
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$1" -keyout "$work/$1.key" -out "$work/$1.pem" 2>/dev/null
}
certificate ca
certificate other-ca
openssl req -newkey rsa:2048 -nodes -subj "/CN=$db" -keyout "$work/server.key" -out "$work/server.csr" 2>/dev/null
openssl x509 -req -in "$work/server.csr" -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial -days 2 \
  -extfile <(echo "subjectAltName=DNS:$db") -out "$work/server.crt" 2>/dev/null
mkdir "$work/tls"
cp "$work/server.crt" "$work/server.key" "$work/tls/"
# The service's own superuser never comes over the network, as with a managed database.
printf '%s\n' 'local all all trust' 'hostssl all postgres all reject' 'hostssl all all all scram-sha-256' >"$work/tls/pg_hba.conf"
chmod 600 "$work/tls/server.key"
sudo chown -R 999:999 "$work/tls"
docker run -d --name managed-db -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" -v "$work/tls:/tls:ro" postgres:16 \
  -c ssl=on -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/tls/server.key -c hba_file=/tls/pg_hba.conf >/dev/null
address=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' managed-db)
[ -n "$address" ] || fail "the database container has no address"
echo "$address $db" | sudo tee -a /etc/hosts >/dev/null
for _ in $(seq 1 60); do
  pg_isready -q -h "$db" -p 5432 && break
  sleep 1
done
admin_password=$(openssl rand -hex 24)
printf "CREATE ROLE dbadmin LOGIN CREATEDB CREATEROLE PASSWORD '%s';\n" "$admin_password" |
  docker exec -i -u postgres managed-db psql -Xq -v ON_ERROR_STOP=1

echo "── the roles, made by an administrator that is not a superuser ──"
node "$server/make-secrets.mjs" database --out "$work/database.env" --db-port 5432 --db-host "$db" --db-ca "$work/ca.pem"
PGPASSWORD=$admin_password bash "$server/managed-database.sh" roles dbadmin
echo "and again, which must change nothing that matters"
PGPASSWORD=$admin_password bash "$server/managed-database.sh" roles dbadmin

echo "── migrations, over verified TLS ──"
sed "s#^PILOT_DB_CA=.*#PILOT_DB_CA=$work/other-ca.pem#" "$work/database.env" >"$work/wrong-ca.env"
refused "migrating when the certificate is not the authority's" \
  env ALPHAKOLECT_DATABASE_ENV="$work/wrong-ca.env" bash "$server/managed-database.sh" migrate
bash "$server/managed-database.sh" migrate >"$work/migrate.log" 2>&1 || fail "the migrations failed"

set -a
# shellcheck source=/dev/null
. "$work/database.env"
set +a
tls="sslmode=verify-full&sslrootcert=$work/ca.pem"
export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@$db:5432/alphakolect?$tls"
sql() { PGPASSWORD=$DB_MIGRATOR_PASSWORD psql -XqAt -v ON_ERROR_STOP=1 "host=$db user=alphakolect_migrator dbname=${2:-alphakolect} sslmode=verify-full sslrootcert=$work/ca.pem" -c "$1"; }

[ "$(sql "SELECT count(*) FROM pg_roles WHERE (rolname LIKE 'alphakolect\_%' OR rolname = 'dbadmin') AND (rolsuper OR rolbypassrls OR rolreplication)")" = 0 ] ||
  fail "an application role or the administrator is more than it should be"
PGPASSWORD=$DB_MIGRATOR_PASSWORD psql -X -v ON_ERROR_STOP=1 \
  "host=$db user=alphakolect_migrator dbname=alphakolect sslmode=verify-full sslrootcert=$work/ca.pem" \
  -f "$root/packages/db/sql/checks/worker-role.sql"
refused "a connection without TLS" env PGPASSWORD="$DB_APP_PASSWORD" psql -XqAt \
  "host=$db user=alphakolect_app dbname=alphakolect sslmode=disable" -c 'SELECT 1'

echo "── synthetic data, the API and the background services ──"
(cd "$root" && pnpm --filter @alphakolect/api exec tsx ../../packages/db/test/support/rehearsal-seed.ts >"$work/seed.log" 2>&1) ||
  fail "the synthetic data could not be loaded"
node "$server/make-secrets.mjs" api --database-env "$work/database.env" --out "$work/api.env" --public-url https://app.pilot.test
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=no-reply@pilot.test#' "$work/api.env"
node "$server/check-env.mjs" --env "$work/api.env" --database-env "$work/database.env"
for kind in jobs relay; do
  node "$server/make-secrets.mjs" "$kind" --database-env "$work/database.env" --out "$work/$kind.env"
done

start() { # <log name> <env file> <program>
  (cd "$root/apps/api" && exec node --env-file="$2" "dist/$3") >"$work/$1.log" 2>&1 &
  pids+=("$!")
}
sign_in() {
  curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
    -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
    http://127.0.0.1:14000/v1/auth/login || true
}
answers() {
  for _ in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:14000/v1/health || true)" = 200 ] && return 0
    sleep 1
  done
  return 1
}

# A certificate from another authority: whatever starts, nobody may be signed in or out through it.
sed "s#$work/ca.pem#$work/other-ca.pem#" "$work/api.env" >"$work/api-wrong.env"
start api-wrong "$work/api-wrong.env" server.js
answers || true
code=$(sign_in)
[ "$code" != 401 ] || fail "the API read the database through a certificate it should not trust"
echo "with the wrong authority a sign-in answers $code: the database is not read"
kill "${pids[-1]}" 2>/dev/null || true
sleep 2

start api "$work/api.env" server.js
answers || fail "the API did not start against the managed database"
[ "$(sign_in)" = 401 ] || fail "a sign-in does not reach the database"
api_pid=${pids[-1]}
start jobs "$work/jobs.env" jobs-worker.js
start relay "$work/relay.env" relay-worker.js
sleep 25
for i in 1 2; do kill -0 "${pids[-$i]}" 2>/dev/null || fail "a background service stopped"; done
if grep -qiE 'permission denied|self.signed|certificate' "$work/jobs.log" "$work/relay.log"; then
  fail "a background service cannot use the database"
fi
echo "the API serves, and the scheduler and relay run, each as its own role over verified TLS"

echo "── monitoring, with the database at its own address ──"
look() { # <database address>
  env MONITOR_DATABASE_URL="$1" MONITOR_UNITS= MONITOR_WEB_URL=http://127.0.0.1:14000/v1/health \
    MONITOR_EXPECT_ARCHIVING=no MONITOR_BACKUP_DIR="$work/none" MONITOR_DISK_PERCENT=99 \
    MONITOR_FAILURES_BEFORE_ALERT=1 STATE_DIRECTORY="$(mktemp -d -p "$work")" node "$server/monitor.mjs" 2>&1 || true
}
look "$DATABASE_MIGRATOR_URL" >"$work/monitor.log"
cat "$work/monitor.log"
grep -q '^looked: ' "$work/monitor.log" || fail "the monitor did not look"
if grep -q 'database does not answer' "$work/monitor.log"; then fail "the monitor cannot read the database"; fi
wrong=$(openssl rand -hex 12)
look "postgresql://alphakolect_migrator:${wrong}@$db:5432/alphakolect?$tls" | grep -q 'the database does not answer' ||
  fail "the monitor does not say when the database cannot be read"
for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
kill "$api_pid" 2>/dev/null || true
sleep 3

echo "── back up, and restore into a database the administrator makes ──"
export ALPHAKOLECT_DATABASE_URL=$DATABASE_MIGRATOR_URL
export ALPHAKOLECT_BACKUP_KEY_FILE=$work/backup.key
openssl rand -base64 48 >"$work/backup.key"
ops=$root/infrastructure/ops
node "$ops/fingerprint.mjs" --database alphakolect --out "$work/source.fp"
node "$ops/backup.mjs" --out "$work/backups"
backup=$(ls "$work"/backups/*.dump.enc)
refused "restoring into a database nobody has made" node "$ops/restore.mjs" --file "$backup" --database alphakolect_restore
PGPASSWORD=$admin_password bash "$server/managed-database.sh" database alphakolect_restore dbadmin
node "$ops/restore.mjs" --file "$backup" --database alphakolect_restore
node "$ops/fingerprint.mjs" --database alphakolect_restore --out "$work/restored.fp"
node "$ops/fingerprint.mjs" --compare "$work/source.fp" --with "$work/restored.fp"
refused "restoring over data" node "$ops/restore.mjs" --file "$backup" --database alphakolect_restore

echo "── what was removed after the backup is listed when an older copy comes back ──"
customer=$(sql "SELECT id FROM customers.customers ORDER BY id LIMIT 1")
sql "UPDATE customers.customers SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL,
       nickname = NULL, identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now()
     WHERE id = '$customer'"
node "$ops/removals.mjs" --out "$work/removed.txt"
grep -q "^customer [0-9a-f-]* $customer " "$work/removed.txt" || fail "the removal is not in the list"
node "$ops/removals.mjs" --compare "$work/removed.txt" --database alphakolect_restore | tee "$work/compare.log"
grep -q 'REDO: 1 removal' "$work/compare.log" && grep -q "$customer" "$work/compare.log" ||
  fail "the removal that came back is not listed"
node "$ops/removals.mjs" --compare "$work/removed.txt" | grep -q 'nothing that had been removed came back' ||
  fail "the database the list came from should show nothing come back"

echo "the managed database rehearsal passed"
