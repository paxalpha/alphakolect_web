#!/usr/bin/env bash
# The database steps that differ on a managed PostgreSQL (docs/operations/MANAGED_DATABASE.md). Every password comes
# from database.env, or is typed, and reaches PostgreSQL's programs through their environment or standard input, so
# that none is in an argument.
#
#   managed-database.sh roles <administrator>       make the application's database, roles and privileges
#   managed-database.sh migrate                     apply the release's migrations, as the migrator
#   managed-database.sh database <name> <admin>     an empty database set up like the application's, to restore into
#
# The administrator's password is asked for (or taken from PGPASSWORD) and is kept nowhere.
set -euo pipefail

fail() { echo "FAILED: $*" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
release=$(cd "$here/../.." && pwd)
file=${ALPHAKOLECT_DATABASE_ENV:-/etc/alphakolect-pilot/database.env}
node=${ALPHAKOLECT_NODE:-/opt/alphakolect-pilot/tools/node/bin/node}

value() { sed -n "s/^$1=//p" "$file" | head -n 1; }
host=$(value PILOT_DB_HOST)
port=$(value PILOT_DB_PORT)
ca=$(value PILOT_DB_CA)
[ -n "$host" ] && [ -n "$ca" ] || fail "$file names no managed database (PILOT_DB_HOST and PILOT_DB_CA)"

admin_environment() {
  [ -n "${1:-}" ] || fail "name the administrator role the service gave"
  export PGHOST=$host PGPORT=$port PGUSER=$1 PGSSLMODE=verify-full PGSSLROOTCERT=$ca
  if [ -z "${PGPASSWORD:-}" ]; then
    read -rsp "The password of $1 (not shown): " PGPASSWORD || fail "no password was typed"
    echo
    export PGPASSWORD
  fi
}

# A database, owned by the administrator, with nothing for PUBLIC.
make_database() {
  if [ "$(psql -XqAt -v ON_ERROR_STOP=1 -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$1'")" != 1 ]; then
    createdb --maintenance-db=postgres "$1"
    echo "database $1 created"
  fi
}

case "${1:-}" in
  roles)
    admin_environment "${2:-}"
    make_database alphakolect
    {
      for name in migrator app worker readonly core_jobs platform; do
        secret=$(value "DB_$(echo "$name" | tr '[:lower:]' '[:upper:]')_PASSWORD")
        [[ $secret =~ ^[A-Za-z0-9_-]{16,}$ ]] || fail "$file has no usable password for $name" >&2
        # Through standard input, never an argument. printf is the shell's own.
        printf "\\\\set %s_password '%s'\n" "$name" "$secret"
      done
      printf '\\i %s\n' "$release/packages/db/sql/bootstrap/bootstrap.psql"
    } | psql -Xq -v ON_ERROR_STOP=1 -d alphakolect
    echo "the roles and the database's privileges are set"
    ;;
  migrate)
    # Prisma's migration engine names the authority and the check differently from every other program.
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:$(value DB_MIGRATOR_PASSWORD)@$host:$port/alphakolect?sslmode=require&sslaccept=strict&sslcert=$ca"
    cd "$release/packages/db"
    "$node" node_modules/prisma/build/index.js migrate deploy
    ;;
  database)
    [[ ${2:-} =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || fail "the database name is not valid"
    admin_environment "${3:-}"
    make_database "$2"
    psql -Xq -v ON_ERROR_STOP=1 -d "$2" -f "$release/packages/db/sql/bootstrap/database.sql"
    echo "database $2 is ready to restore into"
    ;;
  *) fail "use: managed-database.sh roles <administrator> | migrate | database <name> <administrator>" ;;
esac
