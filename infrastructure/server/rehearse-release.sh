#!/usr/bin/env bash
# CI ONLY (.github/workflows/releases.yml). With the real units on the runner's systemd: installs the previous release,
# fills its database, upgrades to this release, rolls back and goes forward again, checking the data each time. Then
# installs the same archive as a staging environment beside it and proves the two share nothing. Synthetic data only.
#
#   rehearse-release.sh <previous archive> <this archive>
#
# shellcheck disable=SC2154 # the DB_* passwords and PILOT_DB_PORT come from the database.env read below
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the release rehearsal changes this machine: it runs only in GitHub Actions" >&2; exit 1; }

previous=$(realpath "${1:?the previous release archive}")
next=$(realpath "${2:?this release archive}")
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/releases.XXXXXX")
home=/opt/alphakolect-pilot
etc=/etc/alphakolect-pilot
node=$(command -v node)

fail() { echo "::error::$*"; exit 1; }
releases() { sudo bash "$here/releases.sh" "$@"; }
compose() { docker compose --env-file "$work/database.env" -f "$here/compose.yaml" "$@"; }
staging_compose() {
  docker compose -p alphakolect-staging --env-file "$work/staging/database.env" -f "$here/compose.yaml" \
    -f "$work/staging/compose.override.yaml" "$@"
}
sql_in() { docker exec -i "$1" psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c "$2"; }
sql() { sql_in alphakolect-pilot-postgres "$1"; }
version_of() { tar -xzOf "$1" release/RELEASE_VERSION; }
# The records that must survive every step, as counts and hashes.
records() {
  sql "SELECT string_agg(part, ' ' ORDER BY part) FROM (
    SELECT 'merchants=' || count(*) || ':' || md5(coalesce(string_agg(id::text, ',' ORDER BY id), '')) AS part FROM tenancy.merchants
    UNION ALL SELECT 'branches=' || count(*) || ':' || md5(coalesce(string_agg(id::text, ',' ORDER BY id), '')) FROM tenancy.branches
    UNION ALL SELECT 'identities=' || count(*) || ':' || md5(coalesce(string_agg(id::text || email, ',' ORDER BY id), '')) FROM identity.identities
    UNION ALL SELECT 'customers=' || count(*) || ':' || md5(coalesce(string_agg(id::text || full_name || phone, ',' ORDER BY id), ''))
      FROM customers.customers) s"
}
migrations_applied() { sql "SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL"; }
# Migrations are applied by the release's own tool and files, as the runbook says.
migrate() {
  (cd "$1/packages/db" && DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect" \
    node node_modules/prisma/build/index.js migrate deploy >/dev/null)
}
# The API answers from its database (an unknown account is refused), and the web app serves a page.
serves() {
  local what=$1 code=""
  # The rehearsal signs in far more often than a person: its own attempts are forgotten, or they would be refused (429).
  sql "DELETE FROM util.rate_limit_counters" >/dev/null
  for _ in $(seq 1 90); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
      -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
      http://127.0.0.1:14000/v1/auth/login || true)
    [ "$code" = 401 ] && curl -sf -o /dev/null http://127.0.0.1:13000/ && break
    sleep 1
  done
  [ "$code" = 401 ] || fail "$what: the API does not answer from the database (status $code)"
  curl -sf -o /dev/null http://127.0.0.1:13000/ || fail "$what: the web app does not serve"
  # The running processes are the current release's own files.
  local pid
  pid=$(systemctl show alphakolect-pilot-api --property MainPID --value)
  [ "$(sudo readlink "/proc/$pid/cwd")" = "$(readlink -f "$home/current")/apps/api" ] || fail "$what: the API runs from another release"
  echo "$what: the API and the web app serve"
}

staging_pid=""
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    sudo journalctl -u alphakolect-pilot-api -u alphakolect-pilot-web -n 60 --no-pager || true
  fi
  [ -n "$staging_pid" ] && kill "$staging_pid" 2>/dev/null
  sudo systemctl stop alphakolect-pilot-web alphakolect-pilot-api 2>/dev/null || true
  compose down -v >/dev/null 2>&1 || true
  [ -f "$work/staging/database.env" ] && staging_compose down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

old=$(version_of "$previous")
new=$(version_of "$next")
[ "$old" != "$new" ] || fail "the two archives have the same version"
echo "previous release $old, this release $new"
for archive in "$previous" "$next"; do
  # Listed first: grep leaving a pipe early would end tar with an error and hide what it found.
  listing=$(tar -tzf "$archive")
  if grep -qE '(^|/)\.env($|\.)' <<<"$listing"; then fail "an environment file is in a release archive"; fi
done

echo "── install the previous release ──"
sudo useradd --system --no-create-home --shell /usr/sbin/nologin akpilot
sudo install -d "$home/tools/node/bin" "$home/releases"
sudo ln -sf "$node" "$home/tools/node/bin/node"
node "$here/make-secrets.mjs" database --out "$work/database.env"
node "$here/make-secrets.mjs" api --database-env "$work/database.env" --out "$work/api.env" --public-url https://pilot.test
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=Pilot <no-reply@pilot.test>#' "$work/api.env"
sudo install -d -m 750 -o root -g akpilot "$etc"
sudo install -m 640 -o root -g akpilot "$work/api.env" "$etc/api.env"
sudo install -m 640 -o root -g akpilot "$here/web.env.example" "$etc/web.env"
compose up -d --wait
# Read, not exported: Docker Compose ranks an exported variable above its --env-file, so staging would have been made
# with production's port and passwords.
# shellcheck source=/dev/null
. "$work/database.env"

# A changed archive is refused.
cp "$next" "$work/changed.tar.gz"
sed "s#  .*#  changed.tar.gz#" "$next.sha256" >"$work/changed.tar.gz.sha256"
printf 'x' >>"$work/changed.tar.gz"
if releases install "$work/changed.tar.gz" 2>/dev/null; then fail "a changed archive was installed"; fi
releases install "$previous"
# The archive records the builder's user id; an installed release must belong to the installer.
[ -z "$(sudo find "$home/releases/$old" ! -user root -print -quit)" ] || fail "installed files are not owned by root"
migrate "$home/releases/$old"
(cd "$home/releases/$old/apps/api" && DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect" \
  node --import tsx ../../packages/db/test/support/rehearsal-seed.ts)
releases activate "$old"
sudo cp "$here"/systemd/alphakolect-pilot-{api,web}.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now alphakolect-pilot-api alphakolect-pilot-web 2>/dev/null
serves "previous release"
before=$(records)
migrations_before=$(migrations_applied)
echo "$before" | grep -q 'customers=[1-9]' || fail "the database has no data to upgrade"

echo "── upgrade a database that has data ──"
head -c 48 /dev/urandom | base64 -w0 >"$work/backup.key"
ALPHAKOLECT_COMPOSE_FILE=$here/compose.yaml ALPHAKOLECT_COMPOSE_ENV_FILE=$work/database.env \
  ALPHAKOLECT_BACKUP_KEY_FILE=$work/backup.key node "$here/../ops/backup.mjs" --out "$work/backups" --keep 2 >/dev/null
releases install "$next"
if releases install "$next" 2>/dev/null; then fail "an installed release was overwritten"; fi
migrate "$home/releases/$new"
releases activate "$new"
serves "upgraded"
[ "$(records)" = "$before" ] || fail "the records changed in the upgrade: $before -> $(records)"
migrations_after=$(migrations_applied)
[ "$migrations_after" -gt "$migrations_before" ] || fail "the upgrade applied no migration: it rehearsed nothing"
echo "upgraded: $((migrations_after - migrations_before)) migration(s), the records unchanged"

echo "── roll back the application over the upgraded database ──"
releases rollback
[ "$(readlink -f "$home/current")" = "$home/releases/$old" ] || fail "rollback did not return to $old"
serves "rolled back"
[ "$(records)" = "$before" ] || fail "the records changed in the rollback"
# A new refusal by the upgraded database is one the previous API knows: it is asked, with its own files.
sql "DELETE FROM util.rate_limit_counters" >/dev/null
sudo cp "$here/../../apps/api/scripts/rehearse-removal.ts" "$home/releases/$old/apps/api/scripts/rehearse-removal.ts"
(cd "$home/releases/$old/apps/api" && DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect" \
  node --env-file="$work/api.env" --import tsx scripts/rehearse-removal.ts) ||
  fail "rolled back: the previous API does not handle a removal that waits for a collection"
sudo rm "$home/releases/$old/apps/api/scripts/rehearse-removal.ts"
# The rehearsal's own business and customer are now part of the records that must survive.
before=$(records)
releases rollback
[ "$(readlink -f "$home/current")" = "$home/releases/$new" ] || fail "going forward again did not return to $new"
serves "forward again"
releases list

echo "── a release that fails its check is put back by itself ──"
# <name> <file to break> [migration stated unsafe]: this release again, renamed, with one file made to exit at once.
broken() {
  rm -rf "$work/broken"
  mkdir -p "$work/broken"
  tar -xzf "$next" -C "$work/broken"
  echo "$1" >"$work/broken/release/RELEASE_VERSION"
  echo 'process.exit(1);' >"$work/broken/release/$2"
  if [ -n "${3:-}" ]; then
    mkdir -p "$work/broken/release/packages/db/prisma/migrations/$3"
    echo "$3 unsafe rehearsal" >>"$work/broken/release/packages/db/prisma/migration-safety.txt"
  fi
  tar -czf "$work/$1.tar.gz" -C "$work/broken" release
  (cd "$work" && sha256sum "$1.tar.gz" >"$1.tar.gz.sha256")
  releases install "$work/$1.tar.gz"
  rm -rf "$work/broken" "$work/$1.tar.gz" # each copy is large
}
# activate_fails <version> <words the message must carry>
activate_fails() {
  # shellcheck disable=SC2024 # the log is the runner's own file, not root's
  if sudo env ALPHAKOLECT_HEALTH_SECONDS=40 bash "$here/releases.sh" activate "$1" >"$work/activate" 2>&1; then
    cat "$work/activate"; fail "$1 was activated"
  fi
  cat "$work/activate"
  grep -q "$2" "$work/activate" || fail "$1 failed, but not for: $2"
}
broken broken-api apps/api/dist/server.js
activate_fails broken-api "$new was put back and is serving"
[ "$(readlink -f "$home/current")" = "$home/releases/$new" ] || fail "the release before was not put back"
[ "$(sudo cat "$home/previous-release")" = "$old" ] || fail "a release that failed became the one to roll back to"
serves "after a broken API release"
sudo rm -rf "$home/releases/broken-api"
broken broken-web apps/web/server/main.mjs
activate_fails broken-web "$new was put back and is serving"
serves "after a broken web release"
sudo rm -rf "$home/releases/broken-web"
[ "$(records)" = "$before" ] || fail "the records changed"

# The health check alone is not enough: with the database down the API still says it is alive.
compose stop postgres >/dev/null
activate_fails "$old" "is not healthy either"
compose start postgres >/dev/null
compose up -d --wait >/dev/null
releases activate "$new"
serves "the database back"

echo "── a migration that is not safe for the release before ──"
broken unsafe-next apps/api/dist/server.js 29990101000000_rehearsal
activate_fails unsafe-next "was NOT put back"
[ "$(readlink -f "$home/current")" = "$home/releases/unsafe-next" ] || fail "a release was put back over an unsafe migration"
if systemctl is-active --quiet alphakolect-pilot-api; then fail "the application was left running"; fi
activate_fails "$new" "is not stated to work with migrations"
# The rehearsal applied no such migration, so it is put back by hand and the rest goes on.
sudo ln -sfn "$home/releases/$new" "$home/current"
sudo systemctl restart alphakolect-pilot-api alphakolect-pilot-web
serves "after the unsafe case"

echo "── staging beside production: the same archive, nothing else shared ──"
mkdir -p "$work/staging/home"
node "$here/make-secrets.mjs" database --out "$work/staging/database.env" --db-port 15437
node "$here/make-secrets.mjs" api --database-env "$work/staging/database.env" --out "$work/staging/api.env" \
  --public-url https://staging.pilot.test
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1026#; s#^MAIL_FROM=.*#MAIL_FROM=Staging <no-reply@staging.pilot.test>#
  s#^PORT=.*#PORT=14001#' "$work/staging/api.env"
printf 'services:\n  postgres:\n    container_name: alphakolect-staging-postgres\n' >"$work/staging/compose.override.yaml"
staging_compose up -d --wait
ALPHAKOLECT_HOME="$work/staging/home" bash "$here/releases.sh" install "$next"
ALPHAKOLECT_HOME="$work/staging/home" ALPHAKOLECT_ETC="$work/staging" bash "$here/releases.sh" activate "$new"
staged=$work/staging/home/current
(
  # shellcheck source=/dev/null
  . "$work/staging/database.env"
  migrate "$staged"
)
(cd "$staged/apps/api" && exec node --env-file="$work/staging/api.env" dist/server.js >"$work/staging/api.log" 2>&1) &
staging_pid=$!
for _ in $(seq 1 60); do curl -sf -o /dev/null http://127.0.0.1:14001/v1/health && break; sleep 1; done
curl -sf -o /dev/null http://127.0.0.1:14001/v1/health || fail "staging does not answer"
# The same build.
sum() { (cd "$1" && find apps/api/dist apps/web/.next/server packages/db/prisma/migrations -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum); }
[ "$(sum "$staged")" = "$(sum "$home/current")" ] || fail "staging and production do not run the same files"
# Its own database: none of production's records.
[ "$(sql_in alphakolect-staging-postgres 'SELECT count(*) FROM customers.customers')" = 0 ] || fail "staging holds production's records"
[ "$(records)" = "$before" ] || fail "installing staging changed production's records"
# Its own credentials: staging's password opens staging, and production's opens nothing there.
(
  # shellcheck source=/dev/null
  . "$work/staging/database.env"
  PGPASSWORD=$DB_APP_PASSWORD psql -h 127.0.0.1 -p 15437 -U alphakolect_app -d alphakolect -c 'SELECT 1' >/dev/null
) || fail "staging's own database password does not work"
if PGPASSWORD=$DB_APP_PASSWORD psql -h 127.0.0.1 -p 15437 -U alphakolect_app -d alphakolect -c 'SELECT 1' >/dev/null 2>&1; then
  fail "production's database password works on staging"
fi
for name in AUTH_SIGNING_JWK MFA_ENCRYPTION_KEY DATABASE_URL WEB_APP_URL; do
  [ "$(grep "^$name=" "$work/api.env")" != "$(grep "^$name=" "$work/staging/api.env")" ] || fail "$name is the same in both"
done
echo "staging: the same files as production, its own database, passwords, keys and address"
