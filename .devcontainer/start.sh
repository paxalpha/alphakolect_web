#!/usr/bin/env bash
# Every start of the private preview: database, mail catcher, API, web app, scheduler and relay; and, the first time,
# the invented data. Safe to run again. Passwords are made here and stay in this workspace, in files git ignores.
set -euo pipefail
cd "$(dirname "$0")/.."
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
state=.devcontainer/.preview
mkdir -p "$state/logs"
secret() { openssl rand -hex 24; }

if [ -n "${CODESPACE_NAME:-}" ]; then
  web="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
else
  web="http://localhost:3000"
fi

if [ ! -f infrastructure/.env ]; then
  (
    umask 077
    for name in POSTGRES_PASSWORD DB_MIGRATOR_PASSWORD DB_APP_PASSWORD DB_WORKER_PASSWORD DB_READONLY_PASSWORD \
      DB_CORE_JOBS_PASSWORD DB_PLATFORM_PASSWORD; do
      echo "$name=$(secret)"
    done > infrastructure/.env
  )
fi
value() { sed -n "s/^$1=//p" infrastructure/.env; }

for _ in $(seq 1 60); do
  docker info > /dev/null 2>&1 && break
  sleep 2
done
if ! docker info > /dev/null 2>&1; then
  echo "Docker did not start inside this container. Its log ends:" >&2
  sudo tail -n 40 /tmp/dockerd.log >&2 || true
  exit 1
fi
docker compose -f infrastructure/compose.yaml up -d --wait

migrator="postgresql://alphakolect_migrator:$(value DB_MIGRATOR_PASSWORD)@127.0.0.1:5436/alphakolect"
DATABASE_MIGRATOR_URL="$migrator" pnpm --filter @alphakolect/db migrate:deploy
pnpm --filter @alphakolect/api secrets:local
# A new installation holds its relay until an operator releases it (docs/operations/BACKGROUND_SERVICES.md). This one is
# never a restored copy and holds only invented data, so it is released here.
docker compose -f infrastructure/compose.yaml exec -T postgres psql -U alphakolect -d alphakolect -XqAt \
  -v ON_ERROR_STOP=1 -c 'SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))' > /dev/null
(
  umask 077
  echo "CORE_JOBS_DATABASE_URL=postgresql://alphakolect_core_jobs:$(value DB_CORE_JOBS_PASSWORD)@127.0.0.1:5436/alphakolect" > apps/api/.env.jobs
  echo "PLATFORM_DATABASE_URL=postgresql://alphakolect_platform:$(value DB_PLATFORM_PASSWORD)@127.0.0.1:5436/alphakolect" > apps/api/.env.relay
)

# Each service runs on its own, after this script has ended; its output is in $state/logs.
# A process id is only trusted while that process is the one started then: ids are reused after a restart, so the file
# keeps the id and the process's start time.
born() { awk '{ print $22 }' "/proc/$1/stat" 2> /dev/null || true; }
run() {
  local name=$1 package=$2 script=$3 pid='' since=''
  shift 3
  if [ -r "$state/$name.pid" ]; then read -r pid since < "$state/$name.pid" || true; fi
  if [ -n "$since" ] && [ "$(born "$pid")" = "$since" ]; then
    kill -- "-$pid" 2> /dev/null || true
    for _ in $(seq 1 30); do
      kill -0 -- "-$pid" 2> /dev/null || break
      sleep 1
    done
    kill -9 -- "-$pid" 2> /dev/null || true
  fi
  setsid nohup "$@" pnpm --filter "@alphakolect/$package" "$script" >> "$state/logs/$name.log" 2>&1 < /dev/null &
  echo "$! $(born $!)" > "$state/$name.pid"
}
ready() {
  curl --silent --show-error --fail --retry 90 --retry-delay 1 --retry-all-errors --output /dev/null "$1"
}

# Payments are off and no key is set. The API listens on this machine only; the web app is the one way in.
# The localhost origins are how a forwarded request can name its own address.
run api api start env HOST=127.0.0.1 PAYMENT_PROVIDER=disabled CUSTOMER_APP_INVITATIONS=on \
  WEB_ORIGINS="$web,http://localhost:3000,https://localhost:3000" WEB_APP_URL="$web"
run web web start env API_ORIGIN=http://127.0.0.1:4000
# The scheduler and the relay refuse to start when handed anything that is not theirs: a bare environment.
bare=(env -i "PATH=$PATH" "HOME=$HOME" COREPACK_ENABLE_DOWNLOAD_PROMPT=0)
run jobs api jobs "${bare[@]}"
run relay api relay "${bare[@]}"
ready http://127.0.0.1:4000/v1/health
ready http://127.0.0.1:3000/v1/health

if [ ! -f "$state/accounts.json" ]; then
  administrator="platform-$(openssl rand -hex 5)@example.test"
  DATABASE_MIGRATOR_URL="$migrator" WEB_APP_URL="$web" \
    pnpm --filter @alphakolect/api admin:bootstrap -- --email "$administrator" --allow-additional
  (
    umask 077
    PLATFORM_EMAIL="$administrator" PREVIEW_ORIGIN="$web" node apps/web/demo/preview-seed.mjs > "$state/accounts.tmp"
    mv "$state/accounts.tmp" "$state/accounts.json"
  )
fi
echo "The preview is running. Type:  bash .devcontainer/show.sh"
