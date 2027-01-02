#!/usr/bin/env bash
# Rehearses replace-site.sh inside a throwaway AlmaLinux 9 container (the "Replace a site" workflow). Invented names.
# The installer is the real one, with the parts that need a whole machine (Docker, the database, the services) left
# out: its look at the name and the web server, its publish and its unpublish run as they are. Installing the
# application itself is rehearse-shared.sh's work.
set -euo pipefail
[ "${ALPHAKOLECT_THROWAWAY:-}" = yes ] || { echo "only in a throwaway container" >&2; exit 1; }

here=$(cd "$(dirname "$0")" && pwd)
host=books.example.test
work=/root/rehearsal
mkdir -p "$work" /var/old-acme/www /srv/old /srv/new/v1
fail() { echo "::error::$*"; exit 1; }
result() { echo "RESULT $*"; }

dnf install -y -q nginx openssl python3 iproute procps-ng diffutils findutils gawk tar >/dev/null
grep -q "$host" /etc/hosts || echo "127.0.0.1 $host www.$host" >>/etc/hosts

openssl req -x509 -newkey rsa:2048 -nodes -days 60 -subj "/CN=$host" -addext "subjectAltName=DNS:$host,DNS:www.$host" \
  -keyout "$work/site.key" -out "$work/site.crt" 2>/dev/null
echo "the old application" >/srv/old/index.html
echo "the new application" >/srv/new/index.html
serve() { # <port> <folder>: returns once it answers
  python3 -m http.server "$1" --bind 127.0.0.1 --directory "$2" >/dev/null 2>&1 &
  for _ in $(seq 1 50); do
    curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$1/" && return 0
    sleep 0.2
  done
  fail "the stand-in on port $1 does not answer"
}
serve 3000 /srv/old

# The old site, as such a server has it: both names in one file, and the answers to certificate renewals in a folder.
old=/etc/nginx/conf.d/oldsite.conf
cat >"$old" <<CONF
server {
    listen 80;
    server_name $host www.$host;
    location /.well-known/acme-challenge/ { root /var/old-acme/www; }
    location / { return 301 https://$host\$request_uri; }
}
server {
    listen 443 ssl http2;
    server_name $host www.$host;
    ssl_certificate $work/site.crt;
    ssl_certificate_key $work/site.key;
    location / { proxy_pass http://127.0.0.1:3000; }
}
CONF
cat >/etc/nginx/conf.d/00-catchall.conf <<CONF
server { listen 80 default_server; server_name _; return 444; }
server { listen 443 ssl default_server; server_name _; ssl_certificate $work/site.crt; ssl_certificate_key $work/site.key; return 444; }
CONF
cat >/etc/nginx/conf.d/neighbour.conf <<CONF
server { listen 80; server_name shop.example.test; location / { return 200 "the neighbour"; } }
CONF
nginx

# The real installer with its heavy parts left out, put in just before it reads which command was asked for.
cat >"$work/left-out.sh" <<PARTS
look_at_the_machine() { [ ! -e $work/other-reason ] || refuse "a reason of another kind"; }
look_at_selinux() { :; }
look_at_packages() { :; }
container_engine() { [ ! -e $work/install-fails ] || fail "the install failed, on purpose"; }
node_runtime() { :; }
install_release() {
  install -d -m 755 "\$home/releases/x/infrastructure/server"
  cp -r $here/nginx "\$home/releases/x/infrastructure/server/"
  echo 1.0.0 >"\$home/releases/x/RELEASE_VERSION"
  ln -sfn "\$home/releases/x" "\$home/current"
}
memory_settings() { :; }
secrets_and_settings() { :; }
units() { :; }
database_and_application() { :; }
first_administrator() { :; }
background_work() { :; }
PARTS
last=$(grep -n '^case "$command" in$' "$here/setup-shared.sh" | tail -n 1 | cut -d: -f1)
{
  head -n "$((last - 1))" "$here/setup-shared.sh"
  cat "$work/left-out.sh"
  tail -n "+$last" "$here/setup-shared.sh" | sed 's#\[ "$(basename "$(readlink "$home/current")")" = .* \] ||#true ||#'
} >"$work/setup-shared.sh"
bash -n "$work/setup-shared.sh"

mkdir -p "$work/release" && echo 1.0.0 >"$work/release/RELEASE_VERSION"
tar -czf "$work/release.tar.gz" -C "$work" release
(cd "$work" && sha256sum release.tar.gz >release.tar.gz.sha256)
printf 'SMTP_URL=smtp://127.0.0.1:25\nMAIL_FROM=books@%s\n' "$host" >"$work/mail.env"
cat >"$work/shared.conf" <<CONF
HOST_NAME=$host
SERVER_ADDRESS=127.0.0.1
ADMIN_EMAIL=admin@$host
TLS_CERT=$work/site.crt
TLS_KEY=$work/site.key
MAIL_SETTINGS=$work/mail.env
CONF
cat >"$work/replace.conf" <<CONF
OLD_SITE=$old
OLD_SITE_SHA256=$(sha256sum "$old" | cut -c1-64)
INSTALLER=$work/setup-shared.sh
INSTALLER_SHA256=$(sha256sum "$work/setup-shared.sh" | cut -c1-64)
INSTALLER_SETTINGS=$work/shared.conf
ARCHIVE=$work/release.tar.gz
KEEP_DIR=$work/kept
ACME_WEBROOT=/var/old-acme/www
CONF

replace() { bash "$here/replace-site.sh" "$1" "${2:-$work/replace.conf}"; }
conf_state() { find /etc/nginx -type f -print0 | sort -z | xargs -0 sha256sum; }
page() { curl -sk --max-time 5 "https://$host/" || true; }
renewal() { # <name>: is a file the renewal writes in its old folder answered?
  mkdir -p /var/old-acme/www/.well-known/acme-challenge
  echo proof-of-"$1" >/var/old-acme/www/.well-known/acme-challenge/t
  [ "$(curl -s --max-time 5 "http://$1/.well-known/acme-challenge/t")" = "proof-of-$1" ]
}
is_old() {
  [ "$(page)" = "the old application" ] || fail "$1: the old application does not answer: $(page)"
  conf_state | diff "$work/before" - || fail "$1: the web server's files are not as they were"
  renewal "$host" && renewal "www.$host" || fail "$1: a renewal is not answered by the old site"
  echo "$1: the old site answers, and every web server file is as it was"
}
refused() { # <what it must say>
  local said
  if said=$(replace "${2:-check}" "$work/wrong.conf" 2>&1); then fail "not refused: $1"; fi
  grep -q "$1" <<<"$said" || fail "refused for another reason: $said"
  is_old "refused ($1)"
}
conf_state >"$work/before"
is_old "before"

echo "── it refuses, and changes nothing ──"
sed 's/^OLD_SITE_SHA256=.*/OLD_SITE_SHA256=0/' "$work/replace.conf" >"$work/wrong.conf"
refused "has changed since it was read" go
sed 's/^INSTALLER_SHA256=.*/INSTALLER_SHA256=0/' "$work/replace.conf" >"$work/wrong.conf"
refused "the installer is not the one named" go
cp "$work/replace.conf" "$work/wrong.conf"
touch "$work/other-reason"
refused "a reason of another kind" go
rm "$work/other-reason"
mv "$work/mail.env" "$work/mail.away"
refused "real mail settings are required" go
mv "$work/mail.away" "$work/mail.env"
echo damaged >>"$work/release.tar.gz"
refused "does not match its checksum" go
tar -czf "$work/release.tar.gz" -C "$work" release
(cd "$work" && sha256sum release.tar.gz >release.tar.gz.sha256)
replace check
is_old "after a check"
result "refuses a changed old site, another installer, any other reason of the installer, no mail settings, a damaged archive"

echo "── a failure part way puts the old site back by itself ──"
touch "$work/install-fails"
if replace go; then fail "a failed install was taken for a success"; fi
rm "$work/install-fails"
is_old "after a failed install"
# Nothing answers in the application's place yet, so publishing fails.
if replace go; then fail "a failed publish was taken for a success"; fi
is_old "after a failed publish"
serve 13000 /srv/new
# The folder of the renewals cannot be read by the web server, so the last look fails.
chmod 700 /var/old-acme
if replace go; then fail "a renewal nobody would answer was taken for a success"; fi
chmod 755 /var/old-acme
is_old "after a failed last look"
result "a failed install, a failed publish and a failed last look each put the old site back"

is_new() {
  [ "$(page)" = "the new application" ] || fail "$1: the new application does not answer: $(page)"
  [ "$(curl -sk --max-time 5 -o /dev/null -w '%{http_code} %{redirect_url}' "https://www.$host/a?b=c")" = \
    "301 https://$host/a?b=c" ] || fail "$1: www does not lead to the new site"
  [ "$(curl -sk --max-time 5 -o /dev/null -w '%{redirect_url}' "http://www.$host/a")" = "https://$host/a" ] ||
    fail "$1: www without https does not lead to the new site"
  renewal "$host" && renewal "www.$host" || fail "$1: a certificate renewal would not be answered"
  [ "$(curl -sk --max-time 5 -o /dev/null -w '%{http_code}' -X POST "https://$host/v1/auth/signup")" = 403 ] ||
    fail "$1: public sign-up is not closed"
  [ "$(curl -s --max-time 5 -H 'Host: shop.example.test' http://127.0.0.1/)" = "the neighbour" ] ||
    fail "$1: the neighbour does not answer"
  [ ! -e "$old" ] || fail "$1: the old site's file is still read"
  echo "$1: the new site, www, both renewals, closed sign-up and the neighbour are as they should be"
}
echo "── in its place, back, and in its place again ──"
replace go
is_new "after going"
replace back
is_old "after going back"
replace go
is_new "after going again"
replace back
is_old "after going back again"
replace back
is_old "after going back with nothing to do"
result "in its place twice and back twice; www, certificate renewals for both names, and closed sign-up work"
result "rehearsal passed"
