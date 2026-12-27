#!/usr/bin/env bash
# The record of removals in the off-machine store (recovery.sh). pgBackRest offers no way to put a file of one's own
# there, so this does: the same bucket and keys, encrypted with the same passphrase before it leaves this machine.
#
#   removal-record list            the names of the records held
#   removal-record put <name>      store what is read from standard input under that name
#   removal-record read            every record, then "# records <how many>"
#
# It prints no key and no passphrase, and takes none as an argument.
set -euo pipefail
export LC_ALL=C

prefix=alphakolect/removals/
region=${PGBACKREST_REPO1_S3_REGION:?}
endpoint=${PGBACKREST_REPO1_S3_ENDPOINT:?}:${PGBACKREST_REPO1_STORAGE_PORT:-443}
if [ "${PGBACKREST_REPO1_S3_URI_STYLE:-path}" = path ]; then
  objects=https://$endpoint/${PGBACKREST_REPO1_S3_BUCKET:?}
  listing=$objects
else
  objects=https://${PGBACKREST_REPO1_S3_BUCKET:?}.$endpoint
  listing=$objects/
fi

fail() { echo "removal-record: $*" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

cipher() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass env:PGBACKREST_REPO1_CIPHER_PASS "$@"; }
hash_of() { sha256sum "$1" | cut -c1-64; }

request() { # <url> <sha256 of what is sent> [curl arguments]
  local url=$1 sent=$2
  shift 2
  local trust=()
  if [ -n "${PGBACKREST_REPO1_STORAGE_CA_FILE:-}" ]; then trust=(--cacert "$PGBACKREST_REPO1_STORAGE_CA_FILE"); fi
  # The keys go to curl on its standard input, so that no list of processes shows them.
  printf 'user = "%s:%s"\n' "${PGBACKREST_REPO1_S3_KEY:?}" "${PGBACKREST_REPO1_S3_KEY_SECRET:?}" |
    curl -K - -sSf --retry 2 --max-time 60 "${trust[@]}" --aws-sigv4 "aws:amz:$region:s3" \
      -H "x-amz-content-sha256: $sent" "$@" "$url"
}

encoded() {
  local text=$1 i c
  for ((i = 0; i < ${#text}; i++)); do
    c=${text:i:1}
    case "$c" in [a-zA-Z0-9._~-]) printf '%s' "$c" ;; *) printf '%%%02X' "'$c" ;; esac
  done
}

list() {
  local token="" query page nothing
  : >"$work/nothing"
  nothing=$(hash_of "$work/nothing")
  while :; do
    query="list-type=2&prefix=$(encoded "$prefix")"
    if [ -n "$token" ]; then query="continuation-token=$(encoded "$token")&$query"; fi
    # This runs inside $(...), where bash goes on after a failed command: each failure is named here.
    page=$(request "$listing?$query" "$nothing") || fail "the store could not be listed"
    # Anything but a whole listing must not read as "there are no more": a cut one would leave records out.
    [[ $page == *"<ListBucketResult"* && $page == *"</ListBucketResult>"* ]] ||
      fail "the store did not answer with a whole listing"
    { grep -o '<Key>[^<]*</Key>' <<<"$page" || true; } | sed -e 's/<[^>]*>//g' -e "s#^$prefix##"
    [[ $page == *"<IsTruncated>true</IsTruncated>"* ]] || break
    token=$(sed -n 's/.*<NextContinuationToken>\([^<]*\)<.*/\1/p' <<<"$page")
    [ -n "$token" ] || fail "the store cut the listing short and did not say where it goes on"
  done
}

case "${1:-}" in
  list) list ;;
  put)
    name=${2:?a name}
    [[ $name =~ ^[0-9][0-9-]*\.txt$ ]] || fail "not a record's name: $name"
    cat >"$work/plain"
    cipher -salt -in "$work/plain" -out "$work/sealed"
    request "$objects/$prefix$name" "$(hash_of "$work/sealed")" -X PUT --data-binary "@$work/sealed" \
      -H 'content-type: application/octet-stream' >/dev/null
    ;;
  read)
    names=$(list) || fail "the records could not be listed"
    : >"$work/nothing"
    count=0
    for name in $names; do
      request "$objects/$prefix$name" "$(hash_of "$work/nothing")" -o "$work/sealed" || fail "$name could not be fetched"
      cipher -d -in "$work/sealed" -out "$work/plain" 2>/dev/null || fail "$name cannot be decrypted with this passphrase"
      # The first and last lines show that it is a whole record.
      [[ $(head -n 1 "$work/plain") == '# removals '* && $(tail -n 1 "$work/plain") == '# end' ]] ||
        fail "$name is not a whole record"
      cat "$work/plain"
      count=$((count + 1))
    done
    echo "# records $count"
    ;;
  *) fail "use: removal-record list | put <name> | read" ;;
esac
