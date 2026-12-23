#!/usr/bin/env bash
# After rehearse-role-upgrade.sh: the scheduler's role, signing in with the password the bootstrap gave it, claims a
# task, runs it and records it, and is refused a table. CI only.
set -euo pipefail

export PGPASSWORD=$DB_CORE_JOBS_PASSWORD
sql() {
  docker compose --env-file "$DATABASE_ENV" -f infrastructure/server/compose.yaml exec -T -e PGPASSWORD postgres \
    psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -U alphakolect_core_jobs -d alphakolect -At "$@"
}
claim=$(sql -F ' ' -c 'SELECT task, lease_token FROM jobs.claim_schedule(60)')
task=${claim% *}
token=${claim#* }
sql -c "SELECT outcome, processed FROM jobs.run_scheduled_task('$task', '$token', 100)"
sql -c "SELECT jobs.record_schedule_run('$task', '$token', '{\"outcome\": \"done\"}')"
if sql -c 'SELECT 1 FROM tenancy.merchants'; then
  echo "FAILED: the scheduler read a table" >&2
  exit 1
fi
echo "claimed, ran and recorded $task; refused a table"
