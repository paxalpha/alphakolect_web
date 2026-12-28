#!/usr/bin/env bash
# CI ONLY (.github/workflows/staging-install.yml). On a fresh Ubuntu virtual machine made to look like a server that
# already serves others (an nginx site on 80 and 443, a container and an older application's service): setup-shared.sh
# only looks, refuses, fails part way, installs, runs again and removes itself, and after each the others are as they
# were. The release installed is the one given, unchanged. Synthetic data only.
#
#   rehearse-shared.sh <release archive> <Ubuntu version>
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the shared-server rehearsal changes this machine: it runs only in GitHub Actions" >&2; exit 1; }

archive=$(realpath "${1:?the release archive}")
image=${2:?the Ubuntu version}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/shared.XXXXXX")
vm=shared
name=staging.pilot.test
theirs=shop.example.test
file=/root/$(basename "$archive")
webhook='http://127.0.0.1:18099/hook?zzsecretzz'

fail() { echo "::error::$*"; exit 1; }
in_vm() { sudo lxc exec "$vm" -- "$@"; }
installer() { sudo lxc exec "$vm" -- bash /root/setup-shared.sh "$@"; }

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    in_vm journalctl -n 80 --no-pager -u 'alphakolect-pilot-*' -u nginx -u docker || true
  fi
  sudo lxc delete -f "$vm" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "── a server that already serves others (Ubuntu $image) ──"
sudo snap list lxd >/dev/null 2>&1 || sudo snap install lxd
sudo lxd waitready
sudo lxd init --auto
# Docker on the runner drops forwarded traffic, the new machine's included.
sudo iptables -P FORWARD ACCEPT
sudo lxc launch "ubuntu:$image" "$vm" --vm -c limits.cpu=2 -c limits.memory=4GiB -d root,size=40GiB
for _ in $(seq 1 180); do
  in_vm true 2>/dev/null && break
  sleep 2
done
in_vm cloud-init status --wait >/dev/null 2>&1 || true
in_vm systemctl stop unattended-upgrades apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true
# What the server has before we come: none of it is installed by our script.
in_vm bash -euc 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq
  apt-get install -y -qq docker.io docker-compose-v2 nginx certbot curl xz-utils openssl >/dev/null'
sudo lxc file push -q "$archive" "$vm$file"
sudo lxc file push -q "$archive.sha256" "$vm$file.sha256"
sudo lxc file push -q "$here/setup-shared.sh" "$vm/root/setup-shared.sh"
sudo lxc file push -q "$here/shared-proxy-nginx.sh" "$vm/root/shared-proxy-nginx.sh"
in_vm bash -euc "
  install -d /srv/their-shop
  echo 'their shop' >/srv/their-shop/index.html
  openssl req -x509 -newkey rsa:2048 -nodes -days 60 -subj '/CN=$theirs' -keyout /etc/ssl/their.key -out /etc/ssl/their.crt 2>/dev/null
  openssl req -x509 -newkey rsa:2048 -nodes -days 60 -subj '/CN=$name' -addext 'subjectAltName=DNS:$name' \
    -keyout /root/staging.key -out /root/staging.crt 2>/dev/null
  systemd-run --quiet --unit=their-marker --working-directory=/srv/their-shop python3 -m http.server 3000 --bind 127.0.0.1
  docker run -d --quiet --name their-app --restart unless-stopped postgres:16 sleep infinity >/dev/null"

# The older site: the default for names nobody else claims, on both ports.
their_site() {
  in_vm bash -euc "
    rm -f /etc/nginx/sites-enabled/default
    cat >/etc/nginx/sites-available/their-shop <<'SITE'
server {
    listen 80 default_server;
    server_name $theirs www.$theirs;
    location / { proxy_pass http://127.0.0.1:3000; }
}
server {
    listen 443 ssl default_server;
    server_name $theirs www.$theirs;
    ssl_certificate /etc/ssl/their.crt;
    ssl_certificate_key /etc/ssl/their.key;
    location / { proxy_pass http://127.0.0.1:3000; }
}
SITE
    ln -sfn /etc/nginx/sites-available/their-shop /etc/nginx/sites-enabled/their-shop
    nginx -t 2>/dev/null
    systemctl reload nginx"
}

# Everything that is theirs, in words that must not change.
snapshot() {
  # shellcheck disable=SC2016 # expanded inside the machine
  in_vm env THEIRS="$theirs" bash -euc '
    ip=$(hostname -I | cut -d" " -f1)
    echo "nginx master $(cat /run/nginx.pid) since $(systemctl show nginx --property ActiveEnterTimestamp --value)"
    find /etc/nginx -type f,l ! -name "*alphakolect*" -exec sha256sum {} + | sort -k2
    echo "their service $(systemctl show their-marker --property MainPID --value)"
    docker inspect their-app --format "their container {{.Id}} {{.State.StartedAt}}"
    echo "docker since $(systemctl show docker --property ActiveEnterTimestamp --value)"
    for url in "http://$THEIRS/" "https://$THEIRS/" "http://$ip/" "https://$ip/" "http://unknown.example.test/"; do
      echo "$url $(curl -sk -m 10 -w " %{http_code}" --resolve "$THEIRS:80:127.0.0.1" --resolve "$THEIRS:443:127.0.0.1" \
        --resolve "unknown.example.test:80:127.0.0.1" "$url" | tr "\n" " ")"
    done
    openssl s_client -connect "$ip:443" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256
    sha256sum /var/lib/dpkg/status
    ufw status 2>/dev/null || true
    find /etc/ufw -type f -exec sha256sum {} + | sort -k2
    timedatectl show --property=Timezone --value'
}
unchanged() {
  snapshot >"$work/now"
  diff "$work/theirs" "$work/now" || fail "$1: something that is not ours changed"
  echo "$1: the other site, container, service, packages and firewall are as they were"
}
# Nothing on the server was written since the mark.
untouched() {
  local changed
  changed=$(in_vm find /etc /opt /usr/local /var/www /var/backups /var/lib/dpkg/status -newer /root/before 2>/dev/null || true)
  [ -z "$changed" ] || fail "$1: something was written: $changed"
}
refused() { # <words the refusal must carry> [variable=value]
  in_vm touch /root/before
  if in_vm env "${2:-UNUSED=}" bash /root/setup-shared.sh "$file" </dev/null >"$work/refusal" 2>&1; then
    cat "$work/refusal"
    fail "not refused: $1"
  fi
  grep -q 'NOT INSTALLED, and nothing was changed' "$work/refusal" && grep -qF "$1" "$work/refusal" ||
    { cat "$work/refusal"; fail "refused, but not for: $1"; }
  untouched "$1"
  echo "refused, nothing changed: $1"
}

echo "── what it cannot stand beside, it refuses ──"
in_vm systemctl stop nginx
in_vm systemd-run --quiet --unit=other-web python3 -m http.server 80
sleep 2
refused "port 80 or 443 is held by 'python3'"
in_vm systemctl stop other-web
refused 'nothing answers on port 80 or 443'
in_vm systemctl start nginx
their_site
snapshot >"$work/theirs"
grep -q 'their shop  *200' "$work/theirs" || { cat "$work/theirs"; fail "their site does not answer before we begin"; }
in_vm systemd-run --quiet --unit=squatter python3 -m http.server 13000 --bind 127.0.0.1
sleep 2
refused 'the port 13000 is taken'
in_vm systemctl stop squatter
in_vm useradd --system ak-web
refused 'the name is taken: the account ak-web'
in_vm userdel ak-web
in_vm mkdir /opt/alphakolect-pilot
refused 'the name is taken: /opt/alphakolect-pilot'
in_vm rmdir /opt/alphakolect-pilot
refused 'GB of disk is free' ALPHAKOLECT_NEED_DISK_KB=900000000
refused 'MB of memory is free' ALPHAKOLECT_NEED_MEMORY_KB=900000000
in_vm mv /usr/libexec/docker/cli-plugins/docker-compose /root/docker-compose.aside
refused 'Docker with Compose v2 is missing'
in_vm mv /root/docker-compose.aside /usr/libexec/docker/cli-plugins/docker-compose

echo "── only looking says what it would do, and does nothing ──"
in_vm touch /root/before
installer --look "$file" | tee "$work/look"
grep -q 'Looked only: nothing was changed' "$work/look" && grep -q 'zz-alphakolect-pilot' "$work/look" ||
  fail "the look did not say what it would do"
untouched "after looking"
unchanged "after looking"

echo "── a run that fails at the web server takes its site away again ──"
in_vm bash -c 'echo not-a-certificate >/root/bad.crt; echo not-a-key >/root/bad.key'
if printf '%s\n' "$name" "$webhook" '' yes | installer --cert /root/bad.crt --key /root/bad.key "$file" >"$work/failed" 2>&1; then
  cat "$work/failed"
  fail "it succeeded with a certificate that is none"
fi
grep -q 'the new site was taken away' "$work/failed" || { cat "$work/failed"; fail "it failed for another reason"; }
[ -z "$(in_vm find /etc/nginx /etc/alphakolect-pilot/tls -name '*alphakolect*' -o -name '*.pem')" ] ||
  fail "the failed run left web server files"
in_vm nginx -t
unchanged "after a failed run"

echo "── install ──"
# There is no public name here: a certbot of the rehearsal's own puts a certificate where the real one would.
in_vm bash -euc '
  cat >/usr/local/bin/certbot <<\CERTBOT
#!/bin/sh
echo "$*" >>/root/certbot-asked
case "$*" in *--dry-run*) exit 0 ;; esac
while [ "$#" -gt 0 ]; do [ "$1" = -d ] && host=$2; shift; done
mkdir -p "/etc/letsencrypt/live/$host"
cp /root/staging.crt "/etc/letsencrypt/live/$host/fullchain.pem"
cp /root/staging.key "/etc/letsencrypt/live/$host/privkey.pem"
CERTBOT
  chmod 755 /usr/local/bin/certbot'
# The answers, in the order asked: the terms, the email, the webhook, the administrator, go on. The name is remembered.
printf '%s\n' yes ops@example.test "$webhook" '' yes | installer "$file" 2>&1 | tee "$work/install"
sudo lxc file push -q "$work/install" "$vm/root/install.log"
# shellcheck disable=SC2016 # expanded inside the machine
in_vm bash -euc '
  cd /etc/alphakolect-pilot
  { sed -n "s/^[A-Z_]*PASSWORD=//p" database.env; sed -n "s/^MFA_ENCRYPTION_KEY=//p" api.env; cat backup.key; echo; } >/root/secrets
  if grep -qF -f <(grep . /root/secrets) /root/install.log; then echo "a secret was printed"; exit 1; fi
  if grep -q zzsecretzz /root/install.log; then echo "the webhook address was printed"; exit 1; fi
  rm /root/secrets'

serves() {
  local unit ip code port
  for unit in api web jobs relay; do
    in_vm systemctl is-active --quiet "alphakolect-pilot-$unit" || fail "$1: alphakolect-pilot-$unit is not running"
  done
  ip=$(sudo lxc list "$vm" -c 4 --format csv | tr -d '"' | grep -E '\(enp' | head -n 1 | cut -d' ' -f1)
  [ -n "$ip" ] || fail "$1: the machine has no address"
  for _ in $(seq 1 90); do
    code=$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$name:443:$ip" -H 'content-type: application/json' \
      -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
      "https://$name/v1/auth/login" || true)
    [ "$code" = 401 ] && break
    sleep 2
  done
  [ "$code" = 401 ] || fail "$1: a sign-in over HTTPS answers $code, not 401"
  for port in 13000 14000 15436 1025 8025; do
    if curl -s -m 3 -o /dev/null "http://$ip:$port/"; then fail "$1: port $port can be reached from outside"; fi
  done
  echo "$1: staging serves over HTTPS on its own name, and its ports answer on this machine only"
}
serves "installed"
unchanged "after install"

echo "── run again: nothing but the go-ahead is asked, and no secret changes ──"
secrets() { in_vm bash -c 'sha256sum /etc/alphakolect-pilot/*.env /etc/alphakolect-pilot/backup.key'; }
before=$(secrets)
echo yes | installer "$file" >"$work/again" 2>&1 || { cat "$work/again"; fail "a second run failed"; }
[ "$(secrets)" = "$before" ] || fail "a second run changed a secret or a setting"
serves "after a second run"
unchanged "after a second run"

echo "── removal keeps the data ──"
echo yes | installer --remove 2>&1 | tee "$work/removed"
in_vm bash -euc '
  [ -z "$(ls /etc/systemd/system/alphakolect-pilot-* 2>/dev/null)" ]
  [ -z "$(docker ps -aq --filter name=alphakolect-pilot)" ]
  [ -z "$(find /etc/nginx -name "*alphakolect*")" ]
  [ -z "$(ss -ltnH "( sport = :13000 or sport = :14000 or sport = :15436 or sport = :1025 or sport = :8025 )")" ]
  docker volume inspect alphakolect-pilot_pilot-postgres16-data >/dev/null
  test -s /etc/alphakolect-pilot/database.env' || fail "removal left a piece of ours running, or took the data"
unchanged "after removal"
echo yes | installer "$file" >"$work/back" 2>&1 || { cat "$work/back"; fail "it could not be brought back"; }
[ "$(secrets)" = "$before" ] || fail "bringing it back changed a secret or a setting"
serves "brought back over the same data"

echo "── removal with the data ──"
if echo no | installer --remove --delete-data >/dev/null 2>&1; then fail "data was deleted without the word"; fi
echo delete | installer --remove --delete-data
in_vm bash -euc '
  for path in /opt/alphakolect-pilot /etc/alphakolect-pilot /var/backups/alphakolect-pilot /var/www/alphakolect-pilot-acme; do
    [ ! -e "$path" ]
  done
  if id ak-api >/dev/null 2>&1; then exit 1; fi
  if docker volume inspect alphakolect-pilot_pilot-postgres16-data >/dev/null 2>&1; then exit 1; fi' ||
  fail "removal with the data left something of ours"
unchanged "after removal with the data"
