#!/usr/bin/env bash
# The record of removals in the off-machine store (recovery.sh). It has a bucket of its own, with versioning and Object
# Lock, and a key of its own that can write and read there but cannot delete or shorten a lock. pgBackRest offers no way
# to store a file of one's own, so this does, encrypted with the backups' passphrase before it leaves this machine.
#
#   removal-record list                    the names of the records held
#   removal-record put <name>              store standard input under that name, locked, and confirm that it is
#   removal-record alive <latest> <count>  say that recording works, and which record is the newest
#   removal-record read                    every record, then what was said last and how many were read
#
# It prints no key and no passphrase, and takes none as an argument.
set -euo pipefail
export LC_ALL=C

records=removals/
sign=alive/recorder
days=${RECORD_RETENTION_DAYS:-90}

fail() { echo "removal-record: $*" >&2; exit 1; }

[ -n "${RECORD_S3_BUCKET:-}" ] && [ -n "${RECORD_S3_KEY:-}" ] && [ -n "${RECORD_S3_KEY_SECRET:-}" ] ||
  fail "the record's bucket and key are not set (RECORD_S3_BUCKET, RECORD_S3_KEY, RECORD_S3_KEY_SECRET)"
[ "$RECORD_S3_KEY" != "${PGBACKREST_REPO1_S3_KEY:-}" ] ||
  fail "the record needs a key of its own: the backups' key must not be able to write or destroy it"
[[ $days =~ ^[0-9]+$ ]] && [ "$days" -ge 1 ] || fail "RECORD_RETENTION_DAYS must be a number of days"

region=${PGBACKREST_REPO1_S3_REGION:?}
endpoint=${PGBACKREST_REPO1_S3_ENDPOINT:?}:${PGBACKREST_REPO1_STORAGE_PORT:-443}
if [ "${PGBACKREST_REPO1_S3_URI_STYLE:-path}" = path ]; then
  objects=https://$endpoint/$RECORD_S3_BUCKET
  listing=$objects
else
  objects=https://$RECORD_S3_BUCKET.$endpoint
  listing=$objects/
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
: >"$work/nothing"

cipher() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass env:PGBACKREST_REPO1_CIPHER_PASS "$@"; }
hash_of() { sha256sum "$1" | cut -c1-64; }
nothing=$(hash_of "$work/nothing")

request() { # <url> <sha256 of what is sent> [curl arguments]
  local url=$1 sent=$2
  shift 2
  local trust=()
  if [ -n "${PGBACKREST_REPO1_STORAGE_CA_FILE:-}" ]; then trust=(--cacert "$PGBACKREST_REPO1_STORAGE_CA_FILE"); fi
  # The keys go to curl on its standard input, so that no list of processes shows them.
  printf 'user = "%s:%s"\n' "$RECORD_S3_KEY" "$RECORD_S3_KEY_SECRET" |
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

value() { sed -n "s/.*<$2>\([^<]*\)<.*/\1/p" <<<"$1"; } # <xml> <tag>

# Every version of every record, "name version" a line: a record that was written over or marked deleted is still there.
versions() {
  local key="" version="" query page block name
  while :; do
    query="prefix=$(encoded "$records")"
    if [ -n "$key" ]; then query="key-marker=$(encoded "$key")&$query&version-id-marker=$(encoded "$version")"; fi
    # This runs inside $(...), where bash goes on after a failed command: each failure is named here.
    page=$(request "$listing?$query&versions=" "$nothing") || fail "the store could not be listed"
    page=${page//$'\n'/}
    # Anything but a whole listing must not read as "there are no more": a cut one would leave records out.
    [[ $page == *"<ListVersionsResult"* && $page == *"</ListVersionsResult>"* ]] ||
      fail "the store did not answer with a whole listing"
    while read -r block; do
      [[ $block == "<Version>"* ]] || continue
      name=$(value "$block" Key)
      echo "${name#"$records"} $(value "$block" VersionId)"
    done < <(sed -e 's#<Version>#\n<Version>#g' -e 's#</Version>#</Version>\n#g' <<<"$page")
    [[ $page == *"<IsTruncated>true</IsTruncated>"* ]] || break
    key=$(value "$page" NextKeyMarker)
    version=$(value "$page" NextVersionIdMarker)
    [ -n "$key" ] || fail "the store cut the listing short and did not say where it goes on"
  done
}

upload() { # <file> <key in the bucket> [curl arguments]
  local file=$1 to=$2 md5
  shift 2
  md5=$(openssl dgst -md5 -binary "$file" | base64)
  request "$objects/$to" "$(hash_of "$file")" -X PUT --data-binary "@$file" -H "content-md5: $md5" \
    -H 'content-type: application/octet-stream' "$@" >/dev/null
}

case "${1:-}" in
  list)
    held=$(versions) || fail "the records could not be listed"
    if [ -n "$held" ]; then cut -d' ' -f1 <<<"$held" | sort -u; fi
    ;;
  put)
    name=${2:?a name}
    [[ $name =~ ^[0-9][0-9-]*\.txt$ ]] || fail "not a record's name: $name"
    cat >"$work/plain"
    cipher -salt -in "$work/plain" -out "$work/sealed"
    until=$(date -u -d "+$days days" +%Y-%m-%dT%H:%M:%SZ)
    upload "$work/sealed" "$records$name" -H 'x-amz-object-lock-mode: COMPLIANCE' \
      -H "x-amz-object-lock-retain-until-date: $until" || fail "the store did not take $name"
    # Taken is not enough: a bucket without Object Lock would take it and let it be deleted.
    headers=$(request "$objects/$records$name" "$nothing" -I) || fail "$name cannot be read back"
    headers=${headers//$'\r'/}
    grep -qi '^x-amz-object-lock-mode: *COMPLIANCE$' <<<"$headers" || fail "$name is not locked"
    kept=$(sed -n 's/^x-amz-object-lock-retain-until-date: *//Ip' <<<"$headers")
    [ -n "$kept" ] && [ "$(date -u -d "$kept" +%s)" -ge "$(date -u -d "+$days days -1 hour" +%s)" ] ||
      fail "$name is not locked for $days days"
    ;;
  alive)
    latest=${2:?the newest record} count=${3:?how many removals it holds}
    printf '# alive %s %s %s\n' "$(date -u +%s)" "$latest" "$count" >"$work/plain"
    cipher -salt -in "$work/plain" -out "$work/sealed"
    upload "$work/sealed" "$sign" || fail "the store did not take the sign of life"
    ;;
  read)
    held=$(versions) || fail "the records could not be listed"
    count=0 damaged=0
    while read -r name version; do
      [ -n "$name" ] || continue
      request "$objects/$records$name?versionId=$(encoded "$version")" "$nothing" -o "$work/sealed" ||
        fail "$name could not be fetched"
      # A version that is not a whole record of ours is passed over and counted: the others are still used, and the
      # application stays closed until a person has said what was checked.
      if cipher -d -in "$work/sealed" -out "$work/plain" 2>/dev/null &&
        [[ $(head -n 1 "$work/plain") == '# removals '* && $(tail -n 1 "$work/plain") == '# end' ]]; then
        cat "$work/plain"
        echo "# record $name"
        count=$((count + 1))
      else
        damaged=$((damaged + 1))
      fi
    done <<<"$held"
    # No sign of life is told apart from a store that does not answer: the listing above has just answered.
    if request "$objects/$sign" "$nothing" -o "$work/sealed" 2>/dev/null &&
      cipher -d -in "$work/sealed" -out "$work/plain" 2>/dev/null && [[ $(head -n 1 "$work/plain") == '# alive '* ]]; then
      head -n 1 "$work/plain"
    else
      echo "# alive none"
    fi
    echo "# damaged $damaged"
    echo "# records $count"
    ;;
  *) fail "use: removal-record list | put <name> | alive <latest> <count> | read" ;;
esac
