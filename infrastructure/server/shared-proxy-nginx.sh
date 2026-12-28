# shellcheck shell=bash
# The proxy step of setup-shared.sh, for a server whose own nginx holds ports 80 and 443. It is read by that script and
# is not run by itself. Where something else owns the web server, this file is what gets replaced: it must define
# proxy_look (checks only, reports with `refuse`), proxy_apply and proxy_remove.
#
# It adds one site that sorts last and one snippet, both named alphakolect-pilot, and tests nginx's configuration before
# every reload. It edits no other file, and it never restarts nginx. Every other site must answer after it as before, by
# name and by address: if one does not, the site is taken away again.

# shellcheck disable=SC2154 # prefix, marker, host, etc and the rest are set by setup-shared.sh, which reads this file
nginx_root=${ALPHAKOLECT_NGINX_ROOT:-/etc/nginx}
nginx_site="" nginx_link=""

# Where the site goes, from the configuration nginx itself reads.
nginx_layout() { # <nginx -T output>
  if grep -qE "^[[:space:]]*include[[:space:]]+($nginx_root/)?sites-enabled/\*" <<<"$1"; then
    nginx_site=$nginx_root/sites-available/$prefix
    nginx_link=$nginx_root/sites-enabled/zz-$prefix
  elif grep -qE "^[[:space:]]*include[[:space:]]+($nginx_root/)?conf\.d/\*\.conf" <<<"$1"; then
    nginx_site=$nginx_root/conf.d/zz-$prefix.conf
    nginx_link=$nginx_site
  else
    return 1
  fi
}

proxy_look() {
  command -v nginx >/dev/null 2>&1 || { refuse "no nginx command: the owner of ports 80 and 443 is not one this script knows"; return; }
  local ours listeners pid name binary conf
  ours=$(readlink -f "$(command -v nginx)")
  listeners=$(ss -ltnpH '( sport = :80 or sport = :443 )')
  [ -n "$listeners" ] || refuse "nothing answers on port 80 or 443: this script starts no web server"
  while read -r pid; do
    [ -n "$pid" ] || continue
    binary=$(readlink -f "/proc/$pid/exe" 2>/dev/null || true)
    name=$(cat "/proc/$pid/comm" 2>/dev/null || true)
    [ "$binary" = "$ours" ] || refuse "port 80 or 443 is held by '$name' ($binary), not by the nginx this script knows"
  done < <(grep -o 'pid=[0-9]*' <<<"$listeners" | cut -d= -f2 | sort -u)

  conf=$(nginx -T 2>&1) || { refuse "nginx does not accept the configuration it has now (nginx -t): it is not for this script to change"; return; }
  nginx_layout "$conf" || { refuse "nginx includes neither sites-enabled/* nor conf.d/*.conf: there is no place for one new site"; return; }
  # A site bound to one address takes all of that address's requests from a site bound to none.
  if grep -qE '^[[:space:]]*listen[[:space:]]+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+|\[[0-9a-fA-F]*:[0-9a-fA-F:]+\])(:(80|443))?([[:space:]]|;)' \
    <(grep -vE 'listen[[:space:]]+(127\.|0\.0\.0\.0|\[::\]|\[::1\])' <<<"$conf"); then
    refuse "a site listens on one address only: the new site would not be reached there, and this step must be adapted"
  fi
  local folder last
  folder=$(dirname "$nginx_link")
  # shellcheck disable=SC2012 # names in nginx's own folder, in the order nginx reads them
  last=$({ ls "$folder" 2>/dev/null; basename "$nginx_link"; } | LC_ALL=C sort | tail -n 1)
  [ "$last" = "$(basename "$nginx_link")" ] || refuse "$folder/$last sorts after the new site, which must be read last"
  if [ ! -e "$marker" ]; then
    local path
    for path in "$nginx_site" "$nginx_link" "$nginx_root/snippets/$prefix-proxy.conf"; do
      if [ -e "$path" ] || [ -L "$path" ]; then refuse "the name is taken: $path"; fi
    done
  fi
  if [ -n "$host" ] && [ ! -e "$nginx_link" ] &&
    grep -E '^[[:space:]]*server_name[[:space:]]' <<<"$conf" | tr -s ' \t;' '\n' | grep -qixF "$host"; then
    refuse "a site here already answers for $host"
  fi
  if [ -z "$cert" ] && [ ! -e "$etc/tls/fullchain.pem" ] && ! command -v certbot >/dev/null 2>&1; then
    refuse "there is no certbot: give a certificate with --cert FILE --key FILE"
  fi
}

# The names the other sites answer for. Wildcards and patterns cannot be asked for by name.
nginx_names() {
  nginx -T 2>/dev/null | sed -n 's/^[[:space:]]*server_name[[:space:]]\{1,\}\([^;]*\);.*/\1/p' | tr -s ' \t' '\n' |
    grep -vE '^$|^_$|[*~$"]' | grep -vixF "$host" | LC_ALL=C sort -u | head -n 100 || true
}

answer() { # <url> [curl options] -> status and where it sends the caller
  curl -sk -o /dev/null -m 10 -w '%{http_code} %{redirect_url}' "$@" 2>/dev/null || true
}
certificate_of() { # <address> <name>
  timeout 10 openssl s_client -connect "$1:443" -servername "$2" </dev/null 2>/dev/null |
    openssl x509 -noout -fingerprint -sha256 2>/dev/null || true
}

# How every other site answers now, for the ports that were already served.
nginx_answers() { # <ports>
  local port scheme name address
  for port in $1; do
    scheme=http
    [ "$port" = 443 ] && scheme=https
    for name in $(nginx_names); do
      echo "$port name $name: $(answer "$scheme://$name/" --resolve "$name:$port:127.0.0.1")"
      [ "$port" != 443 ] || echo "$port certificate $name: $(certificate_of 127.0.0.1 "$name")"
    done
    for address in 127.0.0.1 $(hostname -I 2>/dev/null | tr ' ' '\n' | grep -vF : | head -n 4); do
      echo "$port address $address: $(answer "$scheme://$address/")"
      [ "$port" != 443 ] || echo "$port certificate at $address: $(certificate_of "$address" "$address")"
    done
  done
}

nginx_reload() {
  nginx -t 2>/dev/null || return 1
  if systemctl is-active --quiet nginx; then systemctl reload nginx; else nginx -s reload; fi
  # The old workers finish in a moment; what is asked next must reach the new ones.
  sleep 2
}

# Our files are found by their names, in either layout, so that they go even when some other site's configuration is
# broken at that moment.
proxy_remove() {
  local path found=no
  for path in "$nginx_root/sites-enabled/zz-$prefix" "$nginx_root/sites-available/$prefix" "$nginx_root/conf.d/zz-$prefix.conf" \
    "$nginx_root/snippets/$prefix-proxy.conf"; do
    [ -e "$path" ] || [ -L "$path" ] || continue
    rm -f "$path"
    found=yes
  done
  [ "$found" = no ] || nginx_reload || { echo "FAILED: nginx -t fails without the new site: it was not reloaded" >&2; return 1; }
}

# Everything or nothing: on any failure the site, the snippet and the certificate links made here are taken away.
nginx_undo() { # <message> <whether the certificate links are ours>
  proxy_remove || true
  [ "$2" != yes ] || rm -f "$etc/tls/fullchain.pem" "$etc/tls/privkey.pem"
  fail "$1; the new site was taken away, and nginx runs as before"
}

proxy_apply() {
  local server=$release/infrastructure/server conf before after ports linked=no
  conf=$(nginx -T 2>/dev/null) || fail "nginx does not accept its configuration: nginx -t"
  nginx_layout "$conf" || fail "there is no place for one new site"
  ports=$(ss -ltnH '( sport = :80 or sport = :443 )' | awk '{n = split($4, part, ":"); print part[n]}' | sort -u)
  # On a second run the site is there already: what the others answer is then compared with it in place, as before it.
  before=$(nginx_answers "$ports")
  install -d "$nginx_root/snippets" "$(dirname "$nginx_site")" "$(dirname "$nginx_link")" "$acme"
  chmod 755 "$acme"
  install -m 644 "$server/nginx/$prefix-proxy.conf" "$nginx_root/snippets/$prefix-proxy.conf"
  if [ ! -e "$etc/tls/fullchain.pem" ]; then
    linked=yes
    if [ -n "$cert" ]; then
      ln -sfn "$cert" "$etc/tls/fullchain.pem"
      ln -sfn "$key" "$etc/tls/privkey.pem"
    else
      printf 'server {\n listen 80;\n server_name %s;\n root %s;\n access_log off;\n error_log /dev/null emerg;\n}\n' \
        "$host" "$acme" >"$nginx_site"
      [ "$nginx_link" = "$nginx_site" ] || ln -sfn "$nginx_site" "$nginx_link"
      nginx_reload || nginx_undo "nginx does not accept the new site" yes
      certbot certonly --dry-run --non-interactive --agree-tos -m "$email" --webroot -w "$acme" -d "$host" >/dev/null ||
        nginx_undo "no certificate: check that $host points at this server and that port 80 is open to everyone" yes
      certbot certonly --non-interactive --agree-tos -m "$email" --webroot -w "$acme" -d "$host" \
        --deploy-hook "nginx -t && nginx -s reload" >/dev/null || nginx_undo "no certificate was given for $host" yes
      ln -sfn "/etc/letsencrypt/live/$host/fullchain.pem" "$etc/tls/fullchain.pem"
      ln -sfn "/etc/letsencrypt/live/$host/privkey.pem" "$etc/tls/privkey.pem"
    fi
  fi
  sed "s/PILOT_HOST/$host/g" "$server/nginx/$prefix.conf" >"$nginx_site"
  [ "$nginx_link" = "$nginx_site" ] || ln -sfn "$nginx_site" "$nginx_link"
  nginx_reload || nginx_undo "nginx does not accept the new site" "$linked"
  after=$(nginx_answers "$ports")
  if [ "$after" != "$before" ]; then
    sleep 5
    after=$(nginx_answers "$ports")
  fi
  if [ "$after" != "$before" ]; then
    echo "these answers changed:" >&2
    diff <(echo "$before") <(echo "$after") >&2 || true
    nginx_undo "another site answers differently with the new site in place" "$linked"
  fi
  echo "the new site is $nginx_link; $(grep -c . <<<"$before") answers of the other sites are as before"
}
