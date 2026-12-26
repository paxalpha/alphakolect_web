#!/usr/bin/env bash
# The releases on one server (docs/operations/RELEASES_AND_STAGING.md). Run as root.
#
#   releases.sh install <archive.tar.gz>   check its checksum and unpack it to releases/<version>; nothing changes yet
#   releases.sh activate <version>         check that release, point `current` at it and restart its services
#   releases.sh rollback                   activate the release that was current before
#   releases.sh list                       what is installed, and which is current
#
# It never touches the database: a migration is its own step, after a backup.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
home=${ALPHAKOLECT_HOME:-/opt/alphakolect-pilot}
etc=${ALPHAKOLECT_ETC:-/etc/alphakolect-pilot}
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
}

activate() {
  local version=$1 release before unit
  plain "$version"
  release=$home/releases/$version
  [ -d "$release" ] || fail "release $version is not installed"
  "$node" "$here/check-release.mjs" "$release" --api-env "$etc/api.env"
  before=$(current)
  # One rename: there is no moment with no current release.
  ln -sfn "$release" "$home/current.next"
  mv -T "$home/current.next" "$home/current"
  if [ -n "$before" ] && [ "$before" != "$version" ]; then echo "$before" >"$home/previous-release"; fi
  # Only the services that run from this home's `current`, and only the installed ones.
  for unit in api web jobs relay worker; do
    if systemctl is-enabled --quiet "alphakolect-pilot-$unit" 2>/dev/null &&
      [[ $(systemctl show "alphakolect-pilot-$unit" --property WorkingDirectory --value) == "$home/current/"* ]]; then
      systemctl restart "alphakolect-pilot-$unit"
    fi
  done
  echo "current: $version${before:+ (before: $before)}"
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
