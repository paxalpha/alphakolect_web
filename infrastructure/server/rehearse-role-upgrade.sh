#!/usr/bin/env bash
# Rehearses, on a THROWAWAY machine (CI) only, the upgrade of a database made before a role existed: a cluster built by
# the release before that role, filled with synthetic data, then upgraded with exactly the commands of
# packages/db/README.md ("A cluster made before a role existed"). It starts and leaves a database on this machine.
#
#   infrastructure/server/rehearse-role-upgrade.sh <role> <migration> "<the role's functions, comma separated>"
set -euo pipefail

role=$1
migration=$2
expected=$3
new=$(pwd)
work=$(mktemp -d)
export DATABASE_ENV="$work/database.env"
echo "DATABASE_ENV=$DATABASE_ENV"
# Until the upgrade, the running release's compose file: the new one already asks for the password it does not have.
compose=(docker compose --env-file "$DATABASE_ENV" -f "$work/before/infrastructure/server/compose.yaml")

say() { printf '\n== %s\n' "$*"; }
psql_super() { "${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -At "$@"; }

say "the release before $role"
before=$(git log --format=%H -S "$role" -- packages/db/sql/bootstrap/roles.sql | tail -1)~1
git worktree add --detach "$work/before" "$before" > /dev/null
(
  cd "$work/before"
  pnpm install --frozen-lockfile > /dev/null
  node infrastructure/server/make-secrets.mjs database --out "$DATABASE_ENV"
  docker compose --env-file "$DATABASE_ENV" -f infrastructure/server/compose.yaml up -d --wait
)
set -a
# shellcheck disable=SC1090
. "$DATABASE_ENV"
set +a
export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
(cd "$work/before" && pnpm --filter @alphakolect/db migrate:deploy)
test "$(psql_super -c "SELECT count(*) FROM pg_roles WHERE rolname = '$role'")" = 0

say "synthetic data"
psql_super <<'SQL'
SELECT identity.signup_merchant_owner('rehearsal@example.test',
  '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x', 'Rehearsal Ltd');
INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
  VALUES ('harness.rehearsal', 1, 'tenant', 'harness', '{}');
SELECT jobs.enqueue_event('harness.rehearsal', 1, (SELECT id FROM tenancy.merchants), 'r:1', 1, 'r-1', '2026-12-23', '{}');
SQL
# Events are compared value by value without the empty ones, so that a column a later migration adds (empty on these
# rows) does not count, while any value changed, cleared or filled in still does.
# Memberships are compared the same way: a new empty column (display_name) is not a change to the data.
snapshot() {
  psql_super <<'SQL'
SELECT 'identities', count(*), md5(string_agg(i::text, ',' ORDER BY i.id)) FROM identity.identities i;
SELECT 'merchants', count(*), md5(string_agg(m::text, ',' ORDER BY m.id)) FROM tenancy.merchants m;
SELECT 'memberships', count(*), md5(string_agg(jsonb_strip_nulls(to_jsonb(m))::text, ',' ORDER BY m.id)) FROM tenancy.merchant_memberships m;
SELECT 'events', count(*), md5(string_agg(jsonb_strip_nulls(to_jsonb(e))::text, ',' ORDER BY e.id)) FROM jobs.outbox_events e;
SELECT 'keys', count(*), md5(string_agg(k::text, ',' ORDER BY k.event_id)) FROM jobs.dedupe_keys k;
SELECT 'relay', state, epoch FROM jobs.relay_state;
SQL
}
snapshot > "$work/before.txt"
cat "$work/before.txt"
# Leaving empty values out would also hide a dropped column that was empty in every row, so the columns themselves are
# compared too: every column the release before had must still be there.
columns() {
  psql_super -c "SELECT table_schema || '.' || table_name || '.' || column_name FROM information_schema.columns
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')" | LC_ALL=C sort
}
lost_columns() { LC_ALL=C comm -23 "$work/columns-before.txt" <(columns); }
columns > "$work/columns-before.txt"
test -s "$work/columns-before.txt"

say "the upgrade without the role is refused"
cd "$new"
for name in $(grep -o 'DB_[A-Z_]*_PASSWORD' infrastructure/server/compose.yaml | sort -u); do
  grep -q "^$name=" "$DATABASE_ENV" || echo "$name=$(openssl rand -hex 24)" >> "$DATABASE_ENV"
done
set -a
# shellcheck disable=SC1090
. "$DATABASE_ENV"
set +a
if pnpm --filter @alphakolect/db migrate:deploy > "$work/refused.txt" 2>&1; then
  cat "$work/refused.txt"
  echo "FAILED: the migration applied without the role" >&2
  exit 1
fi
cat "$work/refused.txt"
grep -q "the role $role does not exist" "$work/refused.txt"

say "the documented commands"
export FAILED_MIGRATION=$migration
sed -n '/^```bash upgrade-role$/,/^```$/p' packages/db/README.md | sed '1d;$d' > "$work/commands.sh"
cat "$work/commands.sh"
test -s "$work/commands.sh"
bash -euo pipefail "$work/commands.sh"

compose=(docker compose --env-file "$DATABASE_ENV" -f infrastructure/server/compose.yaml)

say "the data is unchanged"
snapshot > "$work/after.txt"
diff "$work/before.txt" "$work/after.txt"

say "no column is gone"
gone=$(lost_columns)
echo "$gone"
test -z "$gone"
# The check itself: an empty column taken away is reported, then put back.
psql_super -c "ALTER TABLE tenancy.merchant_memberships RENAME COLUMN branch_id TO branch_id_gone" > /dev/null
test "$(lost_columns)" = "tenancy.merchant_memberships.branch_id"
psql_super -c "ALTER TABLE tenancy.merchant_memberships RENAME COLUMN branch_id_gone TO branch_id" > /dev/null

say "the memberships comparison still catches damage (all rolled back)"
psql_super <<'SQL'
BEGIN;
CREATE FUNCTION pg_temp.hash() RETURNS text LANGUAGE sql AS
  $$ SELECT md5(string_agg(jsonb_strip_nulls(to_jsonb(m))::text, ',' ORDER BY m.id)) FROM tenancy.merchant_memberships m $$;
CREATE FUNCTION pg_temp.must_differ(change text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE before text := pg_temp.hash();
BEGIN
  EXECUTE change;
  IF pg_temp.hash() = before THEN RAISE EXCEPTION 'not caught: %', change; END IF;
  RETURN 'caught: ' || change;
END $$;
-- a staff member with a branch, so that there is a set value to clear
INSERT INTO identity.identities (email) VALUES ('rehearsal-staff@example.test');
INSERT INTO tenancy.roles (merchant_id, name) SELECT id, 'Rehearsal' FROM tenancy.merchants;
INSERT INTO tenancy.branches (merchant_id, name) SELECT id, 'Rehearsal' FROM tenancy.merchants;
INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id, branch_id)
  SELECT r.merchant_id, i.id, 'staff', r.id, b.id FROM identity.identities i, tenancy.roles r, tenancy.branches b
   WHERE i.email = 'rehearsal-staff@example.test';
SELECT pg_temp.must_differ($c$UPDATE tenancy.merchant_memberships SET status = 'deactivated', deactivated_at = now() WHERE kind = 'staff'$c$);
SELECT pg_temp.must_differ($c$UPDATE tenancy.merchant_memberships SET branch_id = NULL WHERE kind = 'staff'$c$);
SELECT pg_temp.must_differ($c$UPDATE tenancy.merchant_memberships SET display_name = 'Filled' WHERE kind = 'staff'$c$);
ROLLBACK;
SQL

say "$role can call its functions and nothing else"
granted=$(psql_super -c "SELECT string_agg(n.nspname || '.' || p.proname, ',' ORDER BY p.proname)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = '$role'::regrole)")
echo "$granted"
test "$granted" = "$expected"
test "$(psql_super -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'v', 'm', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND has_table_privilege('$role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')")" = 0
