#!/usr/bin/env bash
# READ-ONLY look at a Linux server before anything is installed on it (docs/mvp/SERVER_DEPLOYMENT.md, pre-flight).
# It changes nothing, starts nothing, and prints NO secrets: no environment values, no file contents beyond the lines named
# below, no web server configuration beyond `listen` and `server_name`, no container environment. Run it as the account
# you normally use; run it with sudo to also see which process holds each port.
#
#   bash infrastructure/server/inspect.sh > inspection.txt
#
# The lead may read the output before sharing it. It lists names and numbers of things on the server, nothing more.
set -u
PILOT_PORTS="${PILOT_PORTS:-13000 14000 15436}"

section() { printf '\n== %s ==\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

section "when and where"
date -u +%Y-%m-%dT%H:%M:%SZ
hostname 2>/dev/null
uname -sr 2>/dev/null
[ -r /etc/os-release ] && grep -E '^(PRETTY_NAME|VERSION_ID)=' /etc/os-release
uptime 2>/dev/null
printf 'account running this: %s, root: %s\n' "$(id -un 2>/dev/null)" "$([ "$(id -u 2>/dev/null)" = 0 ] && echo yes || echo no)"

section "cpu, memory, disk"
have nproc && printf 'cpus: %s\n' "$(nproc)"
have free && free -m
have df && df -hT -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null
have df && df -hi / 2>/dev/null | tail -n 1

section "listening TCP ports (address:port, and the process name if allowed)"
if have ss; then ss -ltnp 2>/dev/null | sed -E 's/users:\(\("([^"]+)".*/process=\1/' ; else echo "ss is not installed"; fi

section "our planned ports ($PILOT_PORTS), in use or free; 80 and 443 for the proxy"
for p in $PILOT_PORTS 80 443; do
  if have ss && ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${p}\$"; then echo "port $p: IN USE"; else echo "port $p: free"; fi
done

section "web servers (versions, and only the listen and server_name lines of their sites)"
for w in nginx apache2 httpd caddy; do
  if have "$w"; then
    printf '%s: ' "$w"; ("$w" -v 2>&1 || "$w" version 2>&1) | head -n 1
  fi
done
for unit in nginx apache2 httpd caddy; do
  have systemctl && printf '%s service: %s\n' "$unit" "$(systemctl is-active "$unit" 2>/dev/null)"
done
for dir in /etc/nginx /etc/apache2 /etc/httpd /etc/caddy; do
  [ -d "$dir" ] || continue
  echo "-- $dir: sites and includes (file names)"
  ls -1 "$dir/sites-enabled" "$dir/conf.d" "$dir/sites.d" 2>/dev/null | sed 's/^/   /'
  echo "-- $dir: listen / server_name / ServerName lines only"
  grep -RhE '^[[:space:]]*(listen|server_name|ServerName|ServerAlias)[[:space:]]' "$dir" 2>/dev/null \
    | sed -E 's/^[[:space:]]+//; s/[[:space:]]+/ /g' | sort | uniq -c | sort -rn | head -n 40
done
[ -d /etc/letsencrypt/live ] && { echo "-- certificates held (names only)"; ls -1 /etc/letsencrypt/live 2>/dev/null | sed 's/^/   /'; }

section "runtimes"
for t in node pnpm npm git docker; do
  if have "$t"; then printf '%s: %s (%s)\n' "$t" "$("$t" --version 2>&1 | head -n 1)" "$(command -v "$t")"; else echo "$t: not installed"; fi
done
have docker && { printf 'docker compose: '; docker compose version 2>&1 | head -n 1; }

section "containers (names, images, published ports; never their environment)"
if have docker; then
  docker ps --format '{{.Names}}  {{.Image}}  {{.Ports}}' 2>&1 | head -n 40
  echo "-- compose projects"; docker compose ls 2>&1 | head -n 20
  echo "-- volumes (names)"; docker volume ls --format '{{.Name}}' 2>&1 | head -n 40
else
  echo "docker is not installed"
fi

section "services running (names only) and timers"
if have systemctl; then
  systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null | awk '{print $1}' | head -n 60
  echo "-- timers"; systemctl list-timers --no-legend --plain 2>/dev/null | awk '{print $NF}' | head -n 20
fi
have pm2 && { echo "-- pm2 (names only)"; pm2 jlist 2>/dev/null | grep -oE '"name":"[^"]+"' | sort -u; }

section "firewall (read only; needs root to be complete)"
have ufw && ufw status 2>&1 | head -n 12
have firewall-cmd && firewall-cmd --state 2>&1 | head -n 2
have nft && [ "$(id -u)" = 0 ] && nft list tables 2>&1 | head -n 10

section "what is already here with our names (nothing is created by this script)"
for path in /opt/alphakolect-pilot /etc/alphakolect-pilot /var/backups/alphakolect-pilot /etc/systemd/system/alphakolect-pilot-api.service; do
  [ -e "$path" ] && echo "EXISTS: $path" || echo "free:   $path"
done
for user in akpilot ak-web ak-api ak-jobs ak-relay ak-worker ak-monitor; do
  id "$user" >/dev/null 2>&1 && echo "EXISTS: user $user" || echo "free:   user $user"
done
echo "-- top-level folders where applications usually live (names only)"
ls -1 /opt /srv /var/www 2>/dev/null | head -n 40

section "done"
echo "No file was written and nothing was changed."
