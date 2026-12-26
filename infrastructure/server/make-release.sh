#!/usr/bin/env bash
# Makes one release archive from a BUILT checkout, to be built once and installed unchanged on staging and then on
# production (docs/operations/RELEASES_AND_STAGING.md).
#
#   make-release.sh <built checkout> <output folder>
#
# The version is RELEASE_VERSION if set (a tag such as v1.2.0), otherwise the date and the commit. No environment file
# goes in.
set -euo pipefail

fail() { echo "FAILED: $*" >&2; exit 1; }

tree=$(cd "${1:?the built checkout}" && pwd)
mkdir -p "${2:?the output folder}"
out=$(cd "$2" && pwd)

commit=$(git -C "$tree" rev-parse HEAD)
version=${RELEASE_VERSION:-$(date -u +%Y.%m.%d)-${commit:0:12}}
[[ $version =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "the version '$version' is not a plain name"
[ -z "$(git -C "$tree" status --porcelain --untracked-files=no)" ] || fail "the checkout has changes that are not committed"
[ -f "$tree/apps/api/dist/server.js" ] || fail "the API is not built"
[ -f "$tree/apps/web/.next/BUILD_ID" ] || fail "the web app is not built"

archive=$out/alphakolect-$version.tar.gz
[ ! -e "$archive" ] || fail "$archive already exists"
trap 'rm -f "$tree/RELEASE_COMMIT" "$tree/RELEASE_VERSION"' EXIT
echo "$commit" >"$tree/RELEASE_COMMIT"
echo "$version" >"$tree/RELEASE_VERSION"
# The S flag leaves symbolic links' own targets as they are: pnpm's are relative and must stay so.
tar -czf "$archive" -C "$tree" --exclude=.git --exclude=.env --exclude='.env.*' --exclude=./apps/web/.next/cache \
  --transform 's,^\./,release/,S' .
(cd "$out" && sha256sum "${archive##*/}" >"${archive##*/}.sha256")
echo "$archive"
