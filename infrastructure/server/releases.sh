#!/usr/bin/env bash
# The releases on one server (docs/operations/RELEASES_AND_STAGING.md). Run as root.
#
#   releases.sh install <archive.tar.gz>   check its checksum and unpack it to releases/<version>; nothing changes yet
#   releases.sh activate <version>         check that release, point `current` at it, restart its services and check
#                                          that they are healthy; if they are not, the release before is put back
#   releases.sh rollback                   activate the release that was current before
#   releases.sh list                       what is installed, and which is current
#
# It never touches the database: a migration is its own step, after a backup. Each release states, for each migration,
# whether the release before can still run on the database after it (packages/db/prisma/migration-safety.txt): a release
# is never put back over a migration that is not stated safe for it.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
home=${ALPHAKOLECT_HOME:-/opt/alphakolect-pilot}
etc=${ALPHAKOLECT_ETC:-/etc/alphakolect-pilot}
recovery_open=/var/lib/alphakolect-recovery/open
node=$home/tools/node/bin/node
[ -x "$node" ] || node='node'

fail() { echo "FAILED: $*" >&2; exit 1; }
current() { if [ -L "$home/current" ]; then basename "$(readlink "$home/current")"; fi; }
plain() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "'$1' is not a version"; }

install_release() {
  local archive=$1 version staged
  [ -f "$archive.sha256" ] || fail "$archive.sha256 is missing: bring the checksum with the archive"
  (cd "$(dirname "$archive")" && sha256sum --quiet -c "$(basename "$archive").sha256") || fail "the archive is damaged or changed"
  version=$(tar -xzOf "$archive" release/RELEASE_VERSION)
  plain "$version"
  [ ! -e "$home/releases/$version" ] || fail "release $version is already installed; a release is never changed in place"
  mkdir -p "$home/releases"
  staged=$(mktemp -d "$home/releases/.unpacking.XXXXXX")
  # Owned by who installs (root), not by the user id recorded on the build machine: whoever has that id on this server
  # could otherwise change the code the services run.
  tar --no-same-owner -xzf "$archive" -C "$staged" --strip-components=1
  chmod 755 "$staged"
  mv "$staged" "$home/releases/$version"
  echo "installed $version (not yet current)"
  local now
  now=$(current)
  if [ -n "$now" ]; then statement "$home/releases/$version" "$home/releases/$now"; fi
}

migrations_of() {
  local folder
  for folder in "$1"/packages/db/prisma/migrations/*/; do
    if [ -d "$folder" ]; then basename "$folder"; fi
  done | sort
}

# The migrations the newer release has and the older has not, that the newer does not state safe for its previous one.
unsafe_between() {
  local newer=$1 older=$2 name verdict
  while read -r name; do
    [ -n "$name" ] || continue
    verdict=$(awk -v n="$name" '$1 == n { print $2 }' "$newer/packages/db/prisma/migration-safety.txt" 2>/dev/null) || true
    [ "$verdict" = safe ] || echo "  $name: ${verdict:-not stated}"
  done < <(comm -23 <(migrations_of "$newer") <(migrations_of "$older"))
}

statement() {
  local unsafe
  unsafe=$(unsafe_between "$1" "$2")
  if [ -z "$unsafe" ]; then
    echo "migrations: nothing here stops $(basename "$2") running after $(basename "$1")'s migrations"
  else
    echo "migrations: $(basename "$2") CANNOT be put back once $(basename "$1")'s migrations are applied:"
    echo "$unsafe"
  fi
}

# The services of this home: only those that run from its `current`, and only the installed ones.
restarted=()
restart_services() {
  local unit
  restarted=()
  for unit in api web jobs relay worker; do
    if systemctl is-enabled --quiet "alphakolect-pilot-$unit" 2>/dev/null &&
      [[ $(systemctl show "alphakolect-pilot-$unit" --property WorkingDirectory --value) == "$home/current/"* ]]; then
      restarted+=("$unit")
      # A failed start is found by the health check, which can then put the release before back.
      systemctl reset-failed "alphakolect-pilot-$unit" 2>/dev/null || true # a crash loop would refuse the restart
      systemctl restart "alphakolect-pilot-$unit" || true
    fi
  done
}
has() { [[ " ${restarted[*]} " == *" $1 "* ]]; }
port_of() { sed -n "s/^$1=//p" "$etc/$2" 2>/dev/null | tail -n 1; }
status_of() { curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$@" || true; }

why=""
check_once() {
  local unit code port
  for unit in "${restarted[@]}"; do
    [ "$(systemctl is-active "alphakolect-pilot-$unit" 2>/dev/null)" = active ] ||
      { why="alphakolect-pilot-$unit is not running"; return 1; }
  done
  if has api; then
    port=$(port_of PORT api.env)
    code=$(status_of "http://127.0.0.1:${port:-14000}/v1/health")
    [ "$code" = 200 ] || { why="the API's health check answers $code"; return 1; }
  fi
  if has web; then
    port=$(port_of WEB_PORT web.env)
    code=$(status_of "http://127.0.0.1:${port:-13000}/")
    [[ $code == [23]* ]] || { why="the web app answers $code"; return 1; }
  fi
}

# Healthy five times running, within the time allowed; then one request that has to reach the database: an account that
# does not exist is refused.
healthy() {
  [ "${#restarted[@]}" -gt 0 ] || { echo "no service runs from this home yet: health is not checked"; return 0; }
  local until_=$((SECONDS + ${ALPHAKOLECT_HEALTH_SECONDS:-90})) good=0 code port
  while [ "$good" -lt 5 ] && [ "$SECONDS" -lt "$until_" ]; do
    if check_once; then good=$((good + 1)); else good=0; fi
    sleep 1
  done
  [ "$good" -ge 5 ] || return 1
  if has api; then
    port=$(port_of PORT api.env)
    code=$(status_of -H 'content-type: application/json' \
      -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
      "http://127.0.0.1:${port:-14000}/v1/auth/login")
    # 429 is the same proof: the count of attempts is kept in the database. A good release is not put back for it.
    [[ $code == 401 || $code == 429 ]] ||
      { why="a sign-in that must be refused answers $code, not 401: the database is not being reached"; return 1; }
  fi
  echo "healthy: ${restarted[*]}"
}

# One rename: there is no moment with no current release.
point_at() {
  ln -sfn "$home/releases/$1" "$home/current.next"
  mv -T "$home/current.next" "$home/current"
}

activate() {
  local version=$1 release before unit blocked
  plain "$version"
  release=$home/releases/$version
  [ -d "$release" ] || fail "release $version is not installed"
  [ ! -e "$recovery_open" ] || fail "a database recovery is not complete: nothing is started until recovery.sh complete"
  "$node" "$here/check-release.mjs" "$release" --api-env "$etc/api.env"
  before=$(current)
  if [ -n "$before" ] && [ "$before" != "$version" ]; then
    # Going to a release without migrations the current one brought: the database keeps them.
    blocked=$(unsafe_between "$home/releases/$before" "$release")
    [ -z "$blocked" ] || fail "$version is not stated to work with migrations the database holds from $before:
$blocked"
    statement "$release" "$home/releases/$before"
  fi
  point_at "$version"
  restart_services
  if healthy; then
    if [ -n "$before" ] && [ "$before" != "$version" ]; then echo "$before" >"$home/previous-release"; fi
    echo "current: $version${before:+ (before: $before)}"
    return 0
  fi
  local failed=$why
  if [ -z "$before" ] || [ "$before" = "$version" ]; then
    fail "$version is current and NOT healthy ($failed): there is no other release to go back to"
  fi
  if [ -n "$(unsafe_between "$release" "$home/releases/$before")" ]; then
    for unit in "${restarted[@]}"; do systemctl stop "alphakolect-pilot-$unit" || true; done
    fail "$version failed its check ($failed). $before was NOT put back: the migrations are not safe for it. The
application is stopped; fix forward with a newer release, or restore the database from before the upgrade"
  fi
  point_at "$before"
  restart_services
  healthy || fail "$version failed its check ($failed), and $before, put back, is not healthy either ($why)"
  fail "$version failed its check ($failed). $before was put back and is serving"
}

case "${1:-}" in
  install) install_release "${2:?the archive}" ;;
  activate) activate "${2:?the version}" ;;
  rollback)
    [ -f "$home/previous-release" ] || fail "there is no release to go back to"
    activate "$(cat "$home/previous-release")"
    ;;
  list)
    now=$(current)
    for release in "$home"/releases/*/; do
      version=$(basename "$release")
      mark=' '
      [ "$version" = "$now" ] && mark='*'
      echo "$mark $version $(cut -c1-12 "$release/RELEASE_COMMIT" 2>/dev/null || true)"
    done
    ;;
  *) fail "use: releases.sh install <archive> | activate <version> | rollback | list" ;;
esac
