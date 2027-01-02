#!/usr/bin/env bash
# Puts AlphaKolect, installed by setup-shared.sh, in the place of a site this server already serves under the same name,
# and puts that site back (docs/operations/SHARED_SERVER_INSTALL.md, "In the place of another site").
#
#   sudo bash replace-site.sh check <settings>   look only; changes nothing
#   sudo bash replace-site.sh go    <settings>   take the old site off the name, install, publish; on any failure, back
#   sudo bash replace-site.sh back  <settings>   the old site answers again; the new one stays installed, unpublished
#
# Of the old site only its one web server file is moved. Its programs, database and files are not touched.
set -euo pipefail

fail() { echo "FAILED: $*" >&2; exit 1; }

command=${1:-}
settings=${2:-}
case "$command" in check | go | back | steps) ;; *) fail "use: replace-site.sh check|go|back <settings>" ;; esac
[ -f "$settings" ] || fail "there is no settings file: $settings"
settings=$(realpath "$settings")
self=$(realpath "$0")

# The files are read line by line, never run.
value() { # <file> <name> [<default>]
  local found
  found=$(sed -n "s/^$2=//p" "$1" | tail -n 1)
  printf '%s' "${found:-${3:-}}"
}

old_site=$(value "$settings" OLD_SITE)
old_sha256=$(value "$settings" OLD_SITE_SHA256)
installer=$(value "$settings" INSTALLER)
installer_sha256=$(value "$settings" INSTALLER_SHA256)
installer_settings=$(value "$settings" INSTALLER_SETTINGS)
archive=$(value "$settings" ARCHIVE)
keep=$(value "$settings" KEEP_DIR)
acme_root=$(value "$settings" ACME_WEBROOT)
for name in old_site old_sha256 installer installer_sha256 installer_settings archive keep acme_root; do
  [ -n "${!name}" ] || fail "the settings have no $name"
done
[ -f "$installer_settings" ] || fail "there is no file $installer_settings"

host=$(value "$installer_settings" HOST_NAME)
address=$(value "$installer_settings" SERVER_ADDRESS)
listen=$(value "$installer_settings" LISTEN_ADDRESS)
nginx_bin=$(value "$installer_settings" NGINX_BIN /usr/sbin/nginx)
nginx_conf=$(value "$installer_settings" NGINX_CONF_DIR /etc/nginx/conf.d)
tls_cert=$(value "$installer_settings" TLS_CERT)
tls_key=$(value "$installer_settings" TLS_KEY)
home=$(value "$installer_settings" HOME_DIR /opt/alphakolect-pilot)
site=$nginx_conf/alphakolect.conf
www_site=$nginx_conf/alphakolect-www.conf
www_mark="# Written by replace-site.sh"
kept=$keep/$(basename "$old_site")

sum() { sha256sum "$1" 2>/dev/null | cut -c1-64; }
# A reload is only asked for: for a moment the processes with the old settings still answer, and a look made then sees
# the site that is going away.
reload() {
  "$nginx_bin" -t >/dev/null 2>&1 && "$nginx_bin" -s reload 2>/dev/null || return 1
  sleep 3
}
ask() { # <address> <what curl prints>
  curl -sk --max-time 10 -o /dev/null -w "$2" --resolve "$host:80:$address" --resolve "$host:443:$address" \
    --resolve "www.$host:80:$address" --resolve "www.$host:443:$address" "$1" || true
}

look() {
  [ "$(id -u)" = 0 ] || fail "run it as root"
  [ "$(sum "$installer")" = "$installer_sha256" ] || fail "the installer is not the one named in the settings"
  [ -f "$old_site" ] || fail "the old site's file is not there: $old_site"
  [ "$(sum "$old_site")" = "$old_sha256" ] || fail "the old site's file has changed since it was read: look at it again"
  [ ! -e "$kept" ] || [ "$(sum "$kept")" = "$old_sha256" ] || fail "another copy is kept in $kept"
  [ ! -e "$site" ] || fail "$site is there already"
  [ ! -e "$www_site" ] || fail "$www_site is there already"
  [ -d "$acme_root" ] || fail "ACME_WEBROOT is not a folder: $acme_root"
  "$nginx_bin" -t >/dev/null 2>&1 || fail "the web server's configuration does not pass its own test now"
  openssl x509 -in "$tls_cert" -noout -checkhost "www.$host" 2>/dev/null | grep -q 'does match' ||
    fail "the certificate is not for www.$host"
  # The installer's own refusals stand. The one it must give is that the old site answers for the name.
  local said reasons
  said=$(bash "$installer" check "$installer_settings" "$archive" 2>&1 || true)
  reasons=$(grep '^  - ' <<<"$said" || true)
  [[ $reasons == "  - the web server already answers for $host, in: $old_site"* && $(wc -l <<<"$reasons") = 1 ]] ||
    fail "the installer has other reasons, and nothing was changed:
$said"
}

www_site_file() {
  local on=${listen:+$listen:}
  cat <<CONF
$www_mark
server {
    listen ${on}80;
    server_name www.$host;
    location /.well-known/acme-challenge/ { root $acme_root; }
    location / { return 301 https://$host\$request_uri; }
}
server {
    listen ${on}443 ssl;
    server_name www.$host;
    ssl_certificate     $tls_cert;
    ssl_certificate_key $tls_key;
    ssl_protocols TLSv1.2 TLSv1.3;
    return 301 https://$host\$request_uri;
}
CONF
}

# Run by "go" in a shell of its own, so that any failure ends it and the old site is put back.
steps() {
  install -d -m 700 "$keep"
  cp -p "$old_site" "$kept"
  [ "$(sum "$kept")" = "$old_sha256" ] || fail "the copy of the old site's file is not right"
  rm -f "$old_site"
  reload || fail "the web server did not reload without the old site"
  echo "the old site is off the name"
  bash "$installer" install "$installer_settings" "$archive"
  # Certificate renewals keep writing where they always did; the new site reads its answers through this link.
  [ -L "$home/acme" ] || { [ ! -d "$home/acme" ] || rmdir "$home/acme"; ln -s "$acme_root" "$home/acme"; }
  bash "$installer" publish "$installer_settings"
  www_site_file >"$www_site"
  reload || fail "the web server does not accept the file for www.$host"
  works
}

works() {
  local try code proof
  for try in $(seq 1 15); do
    code=$(ask "https://$host/" '%{http_code}')
    [[ $code == [23]* && $(ask "https://www.$host/" '%{http_code}') = 301 ]] && break
    [ "$try" -lt 15 ] || fail "asked for $host, the answer is $code"
    sleep 1
  done
  [ "$(ask "https://www.$host/some/page" '%{redirect_url}')" = "https://$host/some/page" ] ||
    fail "www.$host does not lead to $host"
  install -d -m 755 "$acme_root/.well-known/acme-challenge"
  proof=replace-site-$$
  echo "$proof" >"$acme_root/.well-known/acme-challenge/$proof"
  chmod 644 "$acme_root/.well-known/acme-challenge/$proof"
  local name renewed=yes
  for name in "$host" "www.$host"; do
    [ "$(ask "http://$name/.well-known/acme-challenge/$proof" '%{http_code}')" = 200 ] || renewed="no, for $name"
  done
  rm -f "$acme_root/.well-known/acme-challenge/$proof"
  [ "$renewed" = yes ] || fail "a certificate renewal would not be answered: $renewed"
  echo "works: $host answers, www leads to it, and a certificate renewal would be answered for both"
}

back() {
  [ "$(id -u)" = 0 ] || fail "run it as root"
  if [ -e "$site" ]; then
    bash "$installer" unpublish "$installer_settings" || rm -f "$site"
  fi
  [ ! -e "$www_site" ] || { head -n 1 "$www_site" | grep -qxF "$www_mark" && rm -f "$www_site"; }
  if [ ! -e "$old_site" ]; then
    [ "$(sum "$kept")" = "$old_sha256" ] || fail "the kept copy is not the old site's file: $kept"
    cp -p "$kept" "$old_site"
  fi
  reload || fail "the web server did not reload with the old site's file: $nginx_bin -t"
  local code=""
  for _ in $(seq 1 15); do
    code=$(ask "https://$host/" '%{http_code}')
    [[ $code == [23]* ]] && break
    sleep 1
  done
  [[ $code == [23]* ]] || fail "the old site's file is back, and the answer for $host is $code"
  echo "back: the old site answers for $host. What was entered in the new application is still in it"
}

case "$command" in
  check)
    look
    echo "ready: only the old site stands in the way, and nothing was changed"
    ;;
  go)
    look
    began=$(date +%s)
    if bash "$self" steps "$settings"; then
      echo "done: $host was away for at most $(($(date +%s) - began)) seconds. The way back: replace-site.sh back"
    else
      echo "it did not finish: the old site is put back" >&2
      back
      echo "the old site was away for at most $(($(date +%s) - began)) seconds"
      exit 1
    fi
    ;;
  steps) steps ;;
  back) back ;;
esac
