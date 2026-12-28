#!/usr/bin/env bash
# Sets up STAGING beside other things on a server that already serves them (docs/mvp/SERVER_DEPLOYMENT.md). Invented
# data only. For a server of its own, setup-staging.sh is the script.
#
#   sudo bash setup-shared.sh --look /path/to/alphakolect-VERSION.tar.gz    says what it would do; changes nothing
#   sudo bash setup-shared.sh /path/to/alphakolect-VERSION.tar.gz           installs (its .sha256 beside it)
#   sudo bash setup-shared.sh --remove                                      takes our pieces away and KEEPS the data
#   sudo bash setup-shared.sh --remove --delete-data                        takes the data too
#
# Options: --cert FILE --key FILE  use this certificate instead of asking certbot for one
#          --no-proxy              install on this machine only and leave the web server alone
#
# It works from outside the release archive, which it does not change, and builds nothing. It installs no system package
# and no Docker, adds no firewall rule, restarts no service that is not its own, and edits no site that is not its own.
# Everything it creates is named alphakolect-pilot or ak-*. shared-proxy-nginx.sh, the proxy step, must be beside it.
set -euo pipefail
umask 022

NODE_LINE=latest-v24.x
MAIL_IMAGE=axllent/mailpit:v1.31.3
NEED_MEMORY_KB=1500000
NEED_DISK_KB=5000000

prefix=alphakolect-pilot
base=/opt/$prefix
etc=/etc/$prefix
backups=/var/backups/$prefix
acme=/var/www/$prefix-acme
mail=$prefix-mail
accounts="ak-web ak-api ak-jobs ak-relay ak-worker ak-monitor"
ports="13000 14000 15436 1025 8025"
units=/etc/systemd/system
node=$base/tools/node/bin/node
marker=$etc/installed-by-setup-shared
here=$(cd "$(dirname "$0")" && pwd)

fail() { echo "FAILED: $*" >&2; exit 1; }
step() { echo; echo "── $* ──"; }

problems=()
refuse() { problems+=("$1"); }
stop_if_refused() {
  [ "${#problems[@]}" -eq 0 ] && return 0
  echo 'NOT INSTALLED, and nothing was changed:' >&2
  printf '  - %s\n' "${problems[@]}" >&2
  exit 1
}

mode=install archive="" cert="" key="" delete_data=no proxy=yes host=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --look) mode=look ;;
    --remove) mode=remove ;;
    --delete-data) delete_data=yes ;;
    --no-proxy) proxy=no ;;
    --cert) cert=${2:?--cert needs a file}; shift ;;
    --key) key=${2:?--key needs a file}; shift ;;
    -*) fail "unknown option $1; nothing was changed" ;;
    *) [ -z "$archive" ] || fail "one archive only; nothing was changed"; archive=$1 ;;
  esac
  shift
done

[ "$(id -u)" = 0 ] || fail "run it with sudo; nothing was changed"
# Set by the proxy step; named here for the plan and for --no-proxy.
nginx_link=""
if [ "$proxy" = yes ]; then
  [ -f "$here/shared-proxy-nginx.sh" ] || fail "shared-proxy-nginx.sh must be beside this script; nothing was changed"
  # shellcheck source=shared-proxy-nginx.sh
  . "$here/shared-proxy-nginx.sh"
fi

# ── Taking it away ──────────────────────────────────────────────────────────────────────────────────────────────
remove() {
  [ -e "$marker" ] || fail "this script installed nothing here; nothing was changed"
  local answer="" unit account
  if [ "$delete_data" = yes ]; then
    echo "This takes AlphaKolect's staging away WITH its database, backups, keys and accounts. It cannot be undone."
    read -rp 'Type delete to go on: ' answer || answer=""
    [ "$answer" = delete ] || fail "nothing was changed"
  else
    read -rp 'Take AlphaKolect staging off this server, keeping its data? (yes/no): ' answer || answer=""
    [ "$answer" = yes ] || fail "nothing was changed"
  fi
  [ "$proxy" = no ] || proxy_remove
  for unit in "$units/$prefix"-*.timer "$units/$prefix"-*.service; do
    [ -e "$unit" ] || continue
    systemctl disable --now "${unit##*/}" >/dev/null 2>&1 || true
    systemctl reset-failed "${unit##*/}" >/dev/null 2>&1 || true
    rm -f "$unit"
  done
  systemctl daemon-reload
  docker rm -f "$mail" >/dev/null 2>&1 || true
  if [ -e "$etc/database.env" ] && [ -e "$base/current/infrastructure/server/compose.yaml" ]; then
    local volumes=()
    [ "$delete_data" = no ] || volumes=(--volumes)
    docker compose --env-file "$etc/database.env" -f "$base/current/infrastructure/server/compose.yaml" down "${volumes[@]}"
  fi
  if [ "$delete_data" = no ]; then
    echo "taken away. Kept: $base, $etc, $backups, the database's volume and the accounts. Running the installer again"
    echo "brings it back over the same data."
    return 0
  fi
  rm -rf "$base" "$etc" "$backups" "$acme" "/var/lib/$prefix-monitor" "/var/log/nginx/$prefix".*
  for account in $accounts; do
    userdel "$account" >/dev/null 2>&1 || true
  done
  echo "taken away, with its data. A certificate certbot issued is left: certbot delete --cert-name <the name>"
}

if [ "$mode" = remove ]; then
  [ -z "$archive" ] || fail "--remove takes no archive; nothing was changed"
  remove
  exit 0
fi

# ── Looking, before anything is changed ─────────────────────────────────────────────────────────────────────────
[ -n "$archive" ] || fail "use: setup-shared.sh [--look] /path/to/alphakolect-VERSION.tar.gz"
[ -f "$archive" ] && [ -f "$archive.sha256" ] || fail "the release and its .sha256 must both be there; nothing was changed"
archive=$(realpath "$archive")
(cd "$(dirname "$archive")" && sha256sum --quiet -c "$(basename "$archive").sha256") || fail "the archive is damaged or changed"
if [ -n "$cert$key" ]; then
  [ -f "$cert" ] && [ -f "$key" ] || fail "--cert and --key go together and must be files; nothing was changed"
  cert=$(realpath -s "$cert")
  key=$(realpath -s "$key")
fi
version=$(tar -xzOf "$archive" release/RELEASE_VERSION)
[[ $version =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "the archive's version is not a plain name"

free_kb() { # <path that may not exist yet>
  local path=$1
  while [ ! -e "$path" ]; do path=$(dirname "$path"); done
  df -k --output=avail "$path" | tail -n 1 | tr -d ' '
}

look() {
  local tool path name port account docker_root need
  [ "$(uname -m)" = x86_64 ] || refuse "the processor is $(uname -m), and the release is built for x86_64"
  [ -d /run/systemd/system ] || refuse "this system does not run systemd"
  for tool in curl tar xz openssl ss useradd userdel sha256sum timeout; do
    command -v "$tool" >/dev/null 2>&1 || refuse "the program '$tool' is missing, and this script installs no package"
  done
  if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
    refuse "Docker with Compose v2 is missing, and this script installs no Docker"
  elif ! docker info >/dev/null 2>&1; then
    refuse "Docker does not answer, and this script starts no service that is not its own"
  fi

  if [ ! -e "$marker" ]; then
    for path in "$base" "$etc" "$backups" "$acme" "/var/lib/$prefix-monitor" "$units/$prefix"-*; do
      if [ -e "$path" ]; then refuse "the name is taken: $path"; fi
    done
    for account in $accounts; do
      if id "$account" >/dev/null 2>&1; then refuse "the name is taken: the account $account"; fi
    done
    for name in "$prefix-postgres" "$mail"; do
      if docker container inspect "$name" >/dev/null 2>&1; then refuse "the name is taken: the container $name"; fi
    done
    if docker volume inspect "${prefix}_pilot-postgres16-data" >/dev/null 2>&1; then
      refuse "the name is taken: the Docker volume ${prefix}_pilot-postgres16-data"
    fi
    for port in $ports; do
      [ -z "$(ss -ltnH "( sport = :$port )")" ] || refuse "the port $port is taken"
    done
    # A larger figure may be asked for; a smaller one may not.
    need=${ALPHAKOLECT_NEED_MEMORY_KB:-0}
    [ "$need" -ge "$NEED_MEMORY_KB" ] || need=$NEED_MEMORY_KB
    [ "$(awk '/^MemAvailable/ {print $2}' /proc/meminfo)" -ge "$need" ] ||
      refuse "less than $((need / 1000)) MB of memory is free"
  fi
  need=${ALPHAKOLECT_NEED_DISK_KB:-0}
  [ "$need" -ge "$NEED_DISK_KB" ] || need=$NEED_DISK_KB
  docker_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) || docker_root=""
  for path in "$base" "$backups" "${docker_root:-/var/lib/docker}"; do
    [ "$(free_kb "$path")" -ge "$need" ] || refuse "less than $((need / 1000000)) GB of disk is free for $path"
  done
  if [ -L "$base/current" ] && [ "$(basename "$(readlink "$base/current")")" != "$version" ]; then
    refuse "another release already runs here: upgrade it with releases.sh (RELEASES_AND_STAGING.md)"
  fi
  [ "$proxy" = no ] || proxy_look
}

plan() {
  cat <<END
release $version of $archive
  folders    $base (code, its own Node), $etc (settings, keys), $backups
  accounts   $accounts (no sign-in, none in the docker group)
  Docker     project $prefix: its database and volume; the container $mail, a test inbox that delivers to nobody
  ports      $ports, on 127.0.0.1 only
  services   $units/$prefix-*.service and .timer
  downloads  Node 24 from nodejs.org, the postgres:16 and $MAIL_IMAGE images if absent
END
  if [ "$proxy" = yes ]; then
    echo "  web server one new nginx site, $nginx_link, and one snippet; nginx is tested, then reloaded"
  else
    echo "  web server nothing: the application answers on 127.0.0.1:13000 only"
  fi
  if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce)" = Enforcing ]; then
    echo "  note       SELinux is enforcing: nginx may be refused the connection to 127.0.0.1:13000 (a 502)."
  fi
  if ! grep -qx 'ID=ubuntu' /etc/os-release 2>/dev/null; then
    echo "  note       this is not Ubuntu: nothing here was rehearsed on this system."
  fi
}

[ -f "$etc/host" ] && host=$(cat "$etc/host")
look
stop_if_refused
if [ "$mode" = look ]; then
  plan
  echo
  echo "Looked only: nothing was changed. Every check passed."
  exit 0
fi

# ── What a person knows ─────────────────────────────────────────────────────────────────────────────────────────
# shellcheck disable=SC2034 # email is read by the proxy step
email="" webhook="" admin=""
ask() {
  step "a few questions; nothing typed here is printed again"
  if [ -z "$host" ]; then
    read -rp 'The name pointed at this server for staging: ' host || fail "no name was typed"
  fi
  [[ $host =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail "that is not a host name; nothing was changed"
  if [ "$proxy" = yes ] && [ -z "$cert" ] && [ ! -e "$etc/tls/fullchain.pem" ]; then
    local agreed
    echo 'The certificate comes from Let'"'"'s Encrypt. Its terms: https://letsencrypt.org/repository/'
    read -rp 'Do you accept them? (yes/no): ' agreed || agreed=no
    [ "$agreed" = yes ] || fail "without them there is no certificate; nothing was changed"
    read -rsp 'Your email address, for certificate warnings (not shown): ' email || fail "no address was typed"
    echo
    [[ $email == *?@?*.?* ]] || fail "that is not an email address; nothing was changed"
  fi
  if [ ! -e "$etc/monitor.env" ]; then
    read -rsp 'The webhook address of your test chat channel, for alerts (not shown; empty to leave out): ' webhook ||
      webhook=""
    echo
    [ -z "$webhook" ] || [[ $webhook =~ ^https?://[^[:space:]]+$ ]] || fail "that is not a web address; nothing was changed"
  fi
  if [ ! -e "$etc/first-admin-created" ]; then
    read -rp 'An INVENTED address for the first administrator [admin@example.test]: ' admin || admin=""
    admin=${admin:-admin@example.test}
    [[ $admin =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || fail "that is not an email address; nothing was changed"
  fi
  # The name may be one another site already answers for.
  problems=()
  [ "$proxy" = no ] || proxy_look
  stop_if_refused
  echo
  plan
  local go
  read -rp 'Go on? (yes/no): ' go || go=no
  [ "$go" = yes ] || fail "nothing was changed"
}

# ── The installation ────────────────────────────────────────────────────────────────────────────────────────────
from_archive() { # <folder> <file in infrastructure/server>...
  local folder=$1 file
  shift
  for file in "$@"; do tar -xzOf "$archive" "release/infrastructure/server/$file" >"$folder/$file"; done
}

users_and_folders() {
  step "one account for each service, and the folders"
  install -d -o root -g root -m 755 "$base" "$base/releases" "$base/tools" "$base/tools/node"
  local helpers
  helpers=$(mktemp -d)
  from_archive "$helpers" accounts.sh
  bash "$helpers/accounts.sh"
  rm -rf "$helpers"
}

node_runtime() {
  step "Node, for this application only"
  if [ -x "$node" ]; then return 0; fi
  local folder file
  folder=$(mktemp -d)
  curl -fsS "https://nodejs.org/dist/$NODE_LINE/SHASUMS256.txt" -o "$folder/SHASUMS256.txt"
  file=$(awk '/linux-x64.tar.xz$/ {print $2}' "$folder/SHASUMS256.txt")
  curl -fsS "https://nodejs.org/dist/$NODE_LINE/$file" -o "$folder/$file"
  (cd "$folder" && grep " $file\$" SHASUMS256.txt | sha256sum --quiet -c) || fail "Node's download is damaged"
  tar --no-same-owner -xJf "$folder/$file" -C "$base/tools/node" --strip-components=1
  rm -rf "$folder"
  "$node" --version >/dev/null || fail "Node does not run on this system"
}

install_release() {
  step "the release"
  release=$base/releases/$version
  if [ -d "$release" ]; then
    echo "release $version is already installed"
    return 0
  fi
  local helpers
  helpers=$(mktemp -d)
  from_archive "$helpers" releases.sh
  bash "$helpers/releases.sh" install "$archive"
  rm -rf "$helpers"
}

secrets_and_settings() {
  step "passwords and keys, made here and shown to nobody"
  local make=$release/infrastructure/server/make-secrets.mjs
  [ -e "$etc/database.env" ] || "$node" "$make" database --out "$etc/database.env" >/dev/null
  if [ ! -e "$etc/api.env" ]; then
    "$node" "$make" api --database-env "$etc/database.env" --out "$etc/api.env" --public-url "https://$host" >/dev/null
    sed -i "s#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=no-reply@$host#" "$etc/api.env"
  fi
  [ -e "$etc/web.env" ] || cp "$release/infrastructure/server/web.env.example" "$etc/web.env"
  [ -e "$etc/backup.key" ] || (umask 077 && head -c 48 /dev/urandom | base64 -w0 >"$etc/backup.key")
  [ -e "$etc/jobs.env" ] || "$node" "$make" jobs --database-env "$etc/database.env" --out "$etc/jobs.env" >/dev/null
  [ -e "$etc/relay.env" ] || "$node" "$make" relay --database-env "$etc/database.env" --out "$etc/relay.env" >/dev/null
  bash "$release/infrastructure/server/accounts.sh"
  grep -qx 'PAYMENT_PROVIDER=disabled' "$etc/api.env" || fail "payments are not off in $etc/api.env"
  echo "$host" >"$etc/host"
}

test_inbox() {
  step "a test inbox that delivers to nobody"
  docker container inspect "$mail" >/dev/null 2>&1 ||
    docker run -d --name "$mail" --restart unless-stopped --memory 128m -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 \
      "$MAIL_IMAGE" >/dev/null
  docker start "$mail" >/dev/null
}

database_and_application() {
  step "the database and its tables"
  local server=$release/infrastructure/server
  docker compose --env-file "$etc/database.env" -f "$server/compose.yaml" up -d --wait
  # shellcheck disable=SC2016 # expanded by the inner shell, so that no password is in any argument
  env RELEASE="$release" NODE="$node" ETC="$etc" bash -euc '
    set -a; . "$ETC/database.env"; set +a
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
    cd "$RELEASE/packages/db"
    "$NODE" node_modules/prisma/build/index.js migrate deploy >/dev/null'
  step "the application"
  local from=$server/systemd
  cp "$from/$prefix"-{api,web,backup}.service "$from/$prefix-backup.timer" \
    "$from/later/$prefix"-{jobs,relay}.service "$from/later/$prefix"-monitor.{service,timer} "$units/"
  systemctl daemon-reload
  [ "$(readlink "$base/current" 2>/dev/null)" = "$release" ] || bash "$server/releases.sh" activate "$version"
  systemctl enable --now "$prefix-api" "$prefix-web" >/dev/null 2>&1
  local api="" web=""
  for _ in $(seq 1 90); do
    api=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' http://127.0.0.1:14000/v1/health || true)
    web=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' http://127.0.0.1:13000/ || true)
    [[ $api == 200 && $web == [23]* ]] && break
    sleep 1
  done
  [ "$api" = 200 ] || fail "the API does not answer: see journalctl -u $prefix-api"
  [[ $web == [23]* ]] || fail "the web app does not answer: see journalctl -u $prefix-web"
}

sql() { docker exec -i "$prefix-postgres" psql -U alphakolect -d alphakolect -XqAt -v ON_ERROR_STOP=1 -c "$1"; }

first_administrator() {
  step "the first administrator"
  if [ -e "$etc/first-admin-created" ]; then
    echo "already created"
    return 0
  fi
  # shellcheck disable=SC2016 # expanded by the inner shell
  printf '%s\n' "$admin" | env RELEASE="$release" HOST_NAME="$host" NODE_BIN="${node%/*}" ETC="$etc" bash -euc '
    read -r admin
    set -a; . "$ETC/database.env"; set +a
    export PATH="$NODE_BIN:$PATH" NODE_ENV=production
    export SMTP_URL=smtp://127.0.0.1:1025 MAIL_FROM="no-reply@$HOST_NAME" WEB_APP_URL="https://$HOST_NAME"
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
    cd "$RELEASE/apps/api"
    node_modules/.bin/tsx --conditions=@alphakolect/source scripts/bootstrap-super-admin.ts --email "$admin" >/dev/null'
  : >"$etc/first-admin-created"
  echo "created: the set-password mail is in the test inbox"
}

background_work() {
  step "scheduled work, notifications and the daily backup"
  systemctl enable --now "$prefix-jobs" "$prefix-relay" "$prefix-backup.timer" >/dev/null 2>&1
  # The relay starts held. On staging its mail can reach only the test inbox.
  sql "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))" >/dev/null
  systemctl start "$prefix-backup.service"
  [ -n "$(find "$backups" -name '*.dump.enc' -print -quit)" ] || fail "the backup wrote no file"
  [ "$(sql "SELECT count(*) FROM jobs.task_catalog WHERE enabled AND task IN ('billing.restrict_overdue', 'support.purge_closed')")" = 0 ] ||
    fail "restriction or deletion is switched on"
  if [ "$(sql "SELECT to_regclass('billing.automatic_issuing') IS NOT NULL")" = t ]; then
    [ "$(sql "SELECT count(*) FROM billing.automatic_issuing WHERE enabled")" = 0 ] || fail "automatic invoicing is on"
  fi
}

monitoring() {
  step "alerts"
  if [ ! -e "$etc/monitor.env" ]; then
    local file=$etc/monitor.env mask
    # It will hold the webhook address: nobody else may read it, not even before accounts.sh gives it to the monitor.
    mask=$(umask)
    umask 077
    grep -v -e '^ALERT_WEBHOOK_URL=' -e '^MONITOR_UNITS=' -e '^MONITOR_TLS_NAME=' -e '^MONITOR_EXPECT_ARCHIVING=' \
      "$release/infrastructure/server/monitor.env.example" >"$file"
    {
      echo "MONITOR_UNITS=$prefix-api,$prefix-web,$prefix-jobs,$prefix-relay"
      echo "MONITOR_TLS_NAME=$([ "$proxy" = no ] || echo "$host")"
      echo 'MONITOR_EXPECT_ARCHIVING=no'
      echo 'MONITOR_NAME=alphakolect-staging'
      # Written by the shell itself, so that the address is in no program's arguments.
      echo "ALERT_WEBHOOK_URL=$webhook"
    } >>"$file"
    umask "$mask"
    bash "$release/infrastructure/server/accounts.sh"
  fi
  if grep -qE '^ALERT_(WEBHOOK_URL|EMAIL_TO)=.' "$etc/monitor.env"; then
    systemctl enable --now "$prefix-monitor.timer" >/dev/null 2>&1
    echo "monitoring runs every minute"
  else
    echo "NOT SET UP: no alert reaches anybody. Put a destination in $etc/monitor.env and run this again."
  fi
}

ask
# From here on the server has our pieces. The marker lets a second run, and removal, know them as ours.
install -d -m 755 "$etc"
: >"$marker"
users_and_folders
node_runtime
install_release
secrets_and_settings
test_inbox
database_and_application
if [ "$proxy" = yes ]; then
  step "the web server: one new site"
  proxy_apply
fi
first_administrator
background_work
monitoring

step "done"
if [ "$proxy" = no ]; then
  echo "The web server was not touched. To serve staging, forward https://$host to http://127.0.0.1:13000, passing the"
  echo "Host, X-Forwarded-For and X-Forwarded-Proto headers (infrastructure/server/nginx in the release shows how)."
fi
cat <<'END'
Staging runs. What is left for a person:
  1. Read the set-password mail in the test inbox, set the password, sign in at /platform/login, set up the second factor.
  2. Send the test alert and type its code back.
  3. Put copies of backup.key and MFA_ENCRYPTION_KEY in the password manager.
Not set up by this script: continuous recovery (it needs a bucket at a second company), and nothing about production.
END
