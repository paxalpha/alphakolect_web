#!/usr/bin/env bash
# After rehearse-role-upgrade.sh: the relay's role, signing in with the password the bootstrap gave it, reaches its three
# functions and is refused a table. CI only.
set -euo pipefail

compose=(docker compose --env-file "$DATABASE_ENV" -f infrastructure/server/compose.yaml)
"${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect \
  -c 'SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))'
export PGPASSWORD=$DB_PLATFORM_PASSWORD
sql() {
  "${compose[@]}" exec -T -e PGPASSWORD postgres psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -U alphakolect_platform -d alphakolect -At "$@"
}
nobody=00000000-0000-0000-0000-000000000000
sql -c 'SELECT event_name FROM jobs.claim_events(1, 1)'
sql -c "SELECT jobs.record_event_dispatched('$nobody', '$nobody', '[]')"
sql -c "SELECT jobs.retry_event('$nobody', '$nobody', 'rehearsal')"
if sql -c 'SELECT 1 FROM tenancy.merchants'; then
  echo "FAILED: the relay read a table" >&2
  exit 1
fi
echo "called its three functions; refused a table"
