#!/usr/bin/env bash
# Sets up STAGING on a new, clean Ubuntu server: any provider, any x86-64 machine with 2 processors, 4 GB and 40 GB.
# Invented data only. docs/operations/STAGING_INSTALL.md says what to do before and after.
#
#   sudo bash setup-staging.sh /path/to/alphakolect-VERSION.tar.gz     (its .sha256 beside it)
#
# It asks for what only a person knows, and prints none of it, and no password or key. Before it changes anything it
# looks for a control panel, another web server or other people's sites, and stops if it finds one. It may be run again
# after a failure: what is done is kept.
set -euo pipefail

SUPPORTED_UBUNTU='24.04 26.04'
NODE_LINE=latest-v24.x
MAIL_IMAGE=axllent/mailpit:v1.31.3

base=/opt/alphakolect-pilot
etc=/etc/alphakolect-pilot
backups=/var/backups/alphakolect-pilot
node=$base/tools/node/bin/node
marker=$etc/set-up-by-setup-staging
acme=/var/www/alphakolect-pilot-acme

fail() { echo "FAILED: $*" >&2; exit 1; }
step() { echo; echo "── $* ──"; }

# ── Before anything is changed ──────────────────────────────────────────────────────────────────────────────────
problems=()
refuse() { problems+=("$1"); }

look_at_the_machine() {
  [ "$(id -u)" = 0 ] || refuse "run it with sudo"
  [ "$(uname -m)" = x86_64 ] || refuse "the processor is $(uname -m), and the release is built for x86_64"
  local id version
  id=$(. /etc/os-release && echo "$ID")
  version=$(. /etc/os-release && echo "$VERSION_ID")
  [[ $id == ubuntu && " $SUPPORTED_UBUNTU " == *" $version "* ]] ||
    refuse "this is $id $version; it is made for Ubuntu $SUPPORTED_UBUNTU"
  [ "$(nproc)" -ge 2 ] || refuse "there is $(nproc) processor; 2 are needed"
  # A 4 GB machine shows a little less than 4 GB.
  [ "$(awk '/^MemTotal/ {print $2}' /proc/meminfo)" -ge 3500000 ] || refuse "there is less than 4 GB of memory"
  [ "$(df -k --output=size / | tail -n 1)" -ge 34000000 ] || refuse "the system disk is smaller than 40 GB"
}

# A server that already serves someone is never touched.
look_for_others() {
  local path name
  for path in /usr/local/webuzo /usr/local/softaculous /usr/local/emps /usr/local/cpanel /usr/local/psa /opt/psa \
    /usr/local/directadmin /usr/local/CyberCP /usr/local/hestia /usr/local/vesta /usr/local/ispconfig /etc/webmin \
    /usr/local/lsws; do
    [ -e "$path" ] && refuse "a control panel or its web server is here: $path"
  done
  for path in /home/*/public_html /home/*/htdocs /home/*/www /home/*/domains /var/www/vhosts; do
    [ -e "$path" ] && refuse "a site is here: $path"
  done
  for path in /var/www/*; do
    [ -e "$path" ] || continue
    case "$path" in
      "$acme") ;;
      /var/www/html)
        # Only the page a fresh web server puts there.
        name=$(find "$path" -mindepth 1 ! -name index.html ! -name index.nginx-debian.html -print -quit)
        [ -z "$name" ] || refuse "a site is here: $path"
        ;;
      *) refuse "a site is here: $path" ;;
    esac
  done
  for name in apache2 httpd lighttpd caddy openresty; do
    command -v "$name" >/dev/null 2>&1 && refuse "another web server is installed: $name"
  done
  if [ ! -e "$marker" ]; then
    command -v nginx >/dev/null 2>&1 && refuse "nginx is already installed, and this script did not install it"
    name=$(ss -ltnH '( sport = :80 or sport = :443 )' | head -n 1)
    [ -z "$name" ] || refuse "something already answers on port 80 or 443"
    name=$(ss -ltnH '( sport = :13000 or sport = :14000 or sport = :15436 or sport = :1025 or sport = :8025 )' | head -n 1)
    [ -z "$name" ] || refuse "something already uses one of the ports 13000, 14000, 15436, 1025 or 8025"
  else
    for path in /etc/nginx/sites-enabled/*; do
      [ -e "$path" ] || continue
      case "${path##*/}" in
        default | zz-alphakolect-pilot) ;;
        *) refuse "another site is enabled in nginx: ${path##*/}" ;;
      esac
    done
  fi
}

# ── What a person knows ─────────────────────────────────────────────────────────────────────────────────────────
host="" email="" webhook="" admin=""

ask() {
  step "a few questions; nothing typed here is printed again"
  if [ -f "$etc/host" ]; then
    host=$(cat "$etc/host")
  else
    read -rp 'The name pointed at this server (such as staging.example.org): ' host || fail "no name was typed"
  fi
  [[ $host =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail "that is not a host name"
  if [ ! -e "$etc/tls/fullchain.pem" ]; then
    local agreed
    echo 'The certificate comes from Let'"'"'s Encrypt. Its terms: https://letsencrypt.org/repository/'
    read -rp 'Do you accept them? (yes/no): ' agreed || agreed=no
    [ "$agreed" = yes ] || fail "without them there is no certificate; nothing was changed"
    read -rsp 'Your email address, for certificate warnings (not shown): ' email || fail "no address was typed"
    echo
    [[ $email == *?@?*.?* ]] || fail "that is not an email address"
  fi
  if [ ! -e "$etc/monitor.env" ]; then
    read -rsp 'The webhook address of your test chat channel, for alerts (not shown; empty to leave out): ' webhook ||
      webhook=""
    echo
    [ -z "$webhook" ] || [[ $webhook =~ ^https?://[^[:space:]]+$ ]] || fail "that is not a web address"
  fi
  if [ ! -e "$etc/first-admin-created" ]; then
    read -rp 'An INVENTED address for the first administrator [admin@example.test]: ' admin || admin=""
    admin=${admin:-admin@example.test}
    [[ $admin =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || fail "that is not an email address"
  fi
}

# ── The installation ────────────────────────────────────────────────────────────────────────────────────────────
system_programs() {
  step "system programs"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq docker.io docker-compose-v2 nginx certbot curl xz-utils >/dev/null
  systemctl enable --now docker nginx >/dev/null 2>&1
  timedatectl set-timezone UTC || true
}

users_and_folders() {
  step "one account for each service, and the folders"
  install -d -o root -g root -m 755 "$base" "$base/releases" "$base/tools/node"
  # The script the release carries, taken out by itself: the release is unpacked in a later step.
  local helpers
  helpers=$(mktemp -d)
  tar -xzOf "$archive" release/infrastructure/server/accounts.sh >"$helpers/accounts.sh"
  bash "$helpers/accounts.sh"
  rm -rf "$helpers"
}

node_runtime() {
  step "Node"
  if [ -x "$node" ]; then return 0; fi
  local folder file
  folder=$(mktemp -d)
  curl -fsS "https://nodejs.org/dist/$NODE_LINE/SHASUMS256.txt" -o "$folder/SHASUMS256.txt"
  file=$(awk '/linux-x64.tar.xz$/ {print $2}' "$folder/SHASUMS256.txt")
  curl -fsS "https://nodejs.org/dist/$NODE_LINE/$file" -o "$folder/$file"
  (cd "$folder" && grep " $file\$" SHASUMS256.txt | sha256sum --quiet -c) || fail "Node's download is damaged"
  tar --no-same-owner -xJf "$folder/$file" -C "$base/tools/node" --strip-components=1
  rm -rf "$folder"
}

install_release() {
  step "the release"
  version=$(tar -xzOf "$archive" release/RELEASE_VERSION)
  [[ $version =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "the archive's version is not a plain name"
  release=$base/releases/$version
  if [ -d "$release" ]; then
    echo "release $version is already installed"
    return 0
  fi
  local helpers
  helpers=$(mktemp -d)
  tar -xzOf "$archive" release/infrastructure/server/releases.sh >"$helpers/releases.sh"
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
  echo "$host" >"$etc/host"
}

test_inbox() {
  step "a test inbox that delivers to nobody"
  docker inspect staging-mail >/dev/null 2>&1 ||
    docker run -d --name staging-mail --restart unless-stopped -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 \
      "$MAIL_IMAGE" >/dev/null
  docker start staging-mail >/dev/null
}

database_and_application() {
  step "the database and its tables"
  local server=$release/infrastructure/server
  docker compose --env-file "$etc/database.env" -f "$server/compose.yaml" up -d --wait
  # As the installer, which is root: no service's account can read the migrator's password.
  # shellcheck disable=SC2016 # expanded by the inner shell, so that no password is in any argument
  env RELEASE="$release" NODE="$node" bash -euc '
    set -a; . /etc/alphakolect-pilot/database.env; set +a
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
    cd "$RELEASE/packages/db"
    "$NODE" node_modules/prisma/build/index.js migrate deploy >/dev/null'
  step "the application"
  local units=$server/systemd
  cp "$units"/alphakolect-pilot-{api,web,backup}.service "$units/alphakolect-pilot-backup.timer" \
    "$units"/later/alphakolect-pilot-{jobs,relay}.service "$units"/later/alphakolect-pilot-monitor.{service,timer} \
    /etc/systemd/system/
  systemctl daemon-reload
  [ "$(readlink "$base/current" 2>/dev/null)" = "$release" ] || bash "$server/releases.sh" activate "$version"
  systemctl enable --now alphakolect-pilot-api alphakolect-pilot-web >/dev/null 2>&1
  local api="" web=""
  for _ in $(seq 1 90); do
    api=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' http://127.0.0.1:14000/v1/health || true)
    web=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' http://127.0.0.1:13000/ || true)
    [[ $api == 200 && $web == [23]* ]] && break
    sleep 1
  done
  [ "$api" = 200 ] || fail "the API does not answer: see journalctl -u alphakolect-pilot-api"
  [[ $web == [23]* ]] || fail "the web app does not answer: see journalctl -u alphakolect-pilot-web"
}

https() {
  step "HTTPS"
  local server=$release/infrastructure/server
  cp "$server/nginx/alphakolect-pilot-proxy.conf" /etc/nginx/snippets/
  install -d "$acme"
  rm -f /etc/nginx/sites-enabled/default
  if [ ! -e "$etc/tls/fullchain.pem" ]; then
    printf 'server {\n listen 80;\n server_name %s;\n root %s;\n access_log off;\n error_log /dev/null emerg;\n}\n' \
      "$host" "$acme" >/etc/nginx/sites-enabled/zz-alphakolect-pilot
    nginx -t 2>/dev/null || fail "nginx does not accept its configuration: nginx -t"
    systemctl reload nginx
    # Let's Encrypt allows few failures and few certificates for one name. So its test service is asked first, which has
    # limits of its own: a wrong address or a closed port is found there, however often this is run again.
    certbot certonly --dry-run --non-interactive --agree-tos -m "$email" --webroot -w "$acme" -d "$host" >/dev/null ||
      fail "no certificate: check that the name points at this server (an IPv4 address and no IPv6 one) and that port 80 is
open to everyone, then run again. Only Let's Encrypt's test service was asked, so nothing is used up"
    certbot certonly --non-interactive --agree-tos -m "$email" --webroot -w "$acme" -d "$host" \
      --deploy-hook "systemctl reload nginx" >/dev/null ||
      fail "no certificate: check that the name points at this server and that port 80 is open to everyone, then run again"
    ln -sfn "/etc/letsencrypt/live/$host/fullchain.pem" "$etc/tls/fullchain.pem"
    ln -sfn "/etc/letsencrypt/live/$host/privkey.pem" "$etc/tls/privkey.pem"
  fi
  sed "s/PILOT_HOST/$host/g" "$server/nginx/alphakolect-pilot.conf" >/etc/nginx/sites-available/alphakolect-pilot
  ln -sfn /etc/nginx/sites-available/alphakolect-pilot /etc/nginx/sites-enabled/zz-alphakolect-pilot
  nginx -t 2>/dev/null || fail "nginx does not accept its configuration: nginx -t"
  systemctl reload nginx
}

first_administrator() {
  step "the first administrator"
  if [ -e "$etc/first-admin-created" ]; then
    echo "already created"
    return 0
  fi
  # shellcheck disable=SC2016 # expanded by the inner shell
  printf '%s\n' "$admin" | env RELEASE="$release" HOST_NAME="$host" NODE_BIN="${node%/*}" bash -euc '
    read -r admin
    set -a; . /etc/alphakolect-pilot/database.env; set +a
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
  systemctl enable --now alphakolect-pilot-jobs alphakolect-pilot-relay alphakolect-pilot-backup.timer >/dev/null 2>&1
  # The relay starts held. On staging its mail can reach only the test inbox.
  docker exec -i alphakolect-pilot-postgres psql -U alphakolect -d alphakolect -XqAt -v ON_ERROR_STOP=1 -c \
    "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))" >/dev/null
  systemctl start alphakolect-pilot-backup.service
  [ -n "$(find "$backups" -name '*.dump.enc' -print -quit)" ] || fail "the backup wrote no file"
}

monitoring() {
  step "alerts"
  if [ ! -e "$etc/monitor.env" ]; then
    local file=$etc/monitor.env
    # It will hold the webhook address: nobody else may read it, not even before accounts.sh gives it to the monitor.
    local mask
    mask=$(umask)
    umask 077
    grep -v -e '^ALERT_WEBHOOK_URL=' -e '^MONITOR_UNITS=' -e '^MONITOR_TLS_NAME=' -e '^MONITOR_EXPECT_ARCHIVING=' \
      "$release/infrastructure/server/monitor.env.example" >"$file"
    {
      echo 'MONITOR_UNITS=alphakolect-pilot-api,alphakolect-pilot-web,alphakolect-pilot-jobs,alphakolect-pilot-relay'
      echo "MONITOR_TLS_NAME=$host"
      echo 'MONITOR_EXPECT_ARCHIVING=no'
      echo 'MONITOR_NAME=alphakolect-staging'
      # Written by the shell itself, so that the address is in no program's arguments.
      echo "ALERT_WEBHOOK_URL=$webhook"
    } >>"$file"
    umask "$mask"
    bash "$release/infrastructure/server/accounts.sh"
  fi
  if grep -qE '^ALERT_(WEBHOOK_URL|EMAIL_TO)=.' "$etc/monitor.env"; then
    systemctl enable --now alphakolect-pilot-monitor.timer >/dev/null 2>&1
    echo "monitoring runs every minute"
  else
    echo "NOT SET UP: no alert reaches anybody. Put a destination in $etc/monitor.env and run this again."
  fi
}

archive=${1:-}
[ -n "$archive" ] || fail "use: setup-staging.sh /path/to/alphakolect-VERSION.tar.gz"
look_at_the_machine
look_for_others
if [ "${#problems[@]}" -gt 0 ]; then
  printf 'NOT INSTALLED, and nothing was changed:\n' >&2
  printf '  - %s\n' "${problems[@]}" >&2
  exit 1
fi
[ -f "$archive" ] && [ -f "$archive.sha256" ] || fail "the release and its .sha256 must both be there; nothing was changed"
archive=$(realpath "$archive")
(cd "$(dirname "$archive")" && sha256sum --quiet -c "$(basename "$archive").sha256") || fail "the archive is damaged or changed"
# It installs; it does not upgrade. An upgrade takes a backup first (the guide's step 20).
if [ -L "$base/current" ]; then
  offered=$(tar -xzOf "$archive" release/RELEASE_VERSION)
  [ "$(basename "$(readlink "$base/current")")" = "$offered" ] ||
    fail "another release already runs here: upgrade it as step 20 of STAGING_INSTALL.md says; nothing was changed"
fi
ask

# From here on the machine is changed. The marker lets a second run know its own web server from another's.
install -d -m 750 "$etc"
: >"$marker"
system_programs
users_and_folders
node_runtime
install_release
secrets_and_settings
test_inbox
database_and_application
https
first_administrator
background_work
monitoring

step "done"
cat <<'END'
Staging runs. What is left for a person (docs/operations/STAGING_INSTALL.md):
  1. Read the set-password mail in the test inbox, set the password, sign in at /platform/login, set up the second factor.
  2. Send the test alert and type its code back.
  3. Put copies of backup.key and MFA_ENCRYPTION_KEY in the password manager.
Not set up by this script: continuous recovery (it needs a bucket at a second company), and nothing about production.
END
