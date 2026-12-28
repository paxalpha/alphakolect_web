#!/usr/bin/env bash
# CI ONLY, inside a throwaway AlmaLinux 9 virtual machine of 2 processors and 2 GB (.github/workflows/shared-server.yml).
# Measures, before any installer is written for such a host: what Docker changes on a machine that already serves others,
# and how much memory the application takes there. Stand-ins for the neighbours: a site behind nginx, PostgreSQL 13 on
# 5432, programs on 3000, 3001 and 8080, firewalld, and about 900 MB in use.
#
#   probe-shared.sh <release archive>
set -euo pipefail
[ "${ALPHAKOLECT_THROWAWAY:-}" = yes ] || { echo "this changes the machine: only in the CI virtual machine" >&2; exit 1; }
archive=$(realpath "${1:?the release archive}")
base=/opt/alphakolect-pilot
etc=/etc/alphakolect-pilot
node=$base/tools/node/bin/node

say() { echo; echo "── $* ──"; }
result() { echo "RESULT $*"; }
mem() { awk -v k="$1:" '$1 == k {print int($2 / 1024)}' /proc/meminfo; }
used() { echo $(($(mem MemTotal) - $(mem MemAvailable))); }
swapped() { echo $(($(mem SwapTotal) - $(mem SwapFree))); }
disk() { df -BM --output=used / | tail -n 1 | tr -dc 0-9; }

say "the neighbours"
if [ "$(mem SwapTotal)" -lt 1500 ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
fi
dnf install -y -q firewalld nginx postgresql-server python3 curl tar xz openssl >/dev/null
systemctl enable --now firewalld >/dev/null 2>&1
firewall-cmd -q --permanent --add-service=http
firewall-cmd -q --permanent --add-port=8080/tcp
firewall-cmd -q --reload
postgresql-setup --initdb >/dev/null
systemctl enable --now postgresql nginx >/dev/null 2>&1
echo 'the neighbour site' >/usr/share/nginx/html/index.html
for port in 3000 3001 8080; do
  mkdir -p "/srv/neighbour-$port"
  echo "neighbour on $port" >"/srv/neighbour-$port/index.html"
  systemd-run -q --unit="neighbour-$port" python3 -m http.server "$port" --directory "/srv/neighbour-$port"
done
sleep 3
# The rest of the neighbours' memory, held and touched, until about 900 MB of the machine is in use.
more=$((900 - $(used)))
if [ "$more" -gt 0 ]; then
  systemd-run -q --unit=neighbour-memory python3 -c \
    "import time; held = bytearray($more * 1024 * 1024); held[::4096] = b'x' * len(held[::4096]); time.sleep(10**9)"
  sleep 5
fi
result "machine: $(mem MemTotal) MB of memory, $(mem SwapTotal) MB of swap, $(nproc) processors"
result "with the neighbours alone: $(used) MB used, $(swapped) MB swapped, $(disk) MB of disk"

answers() {
  local port
  for port in 80 3000 3001 8080; do curl -s -m 5 "http://127.0.0.1:$port/" || echo "NO ANSWER on $port"; done
  runuser -u postgres -- psql -XqAt -c 'SHOW server_version' 2>&1 | cut -d. -f1
}
network() {
  echo "ip_forward=$(sysctl -n net.ipv4.ip_forward)"
  iptables -S 2>/dev/null | grep -E '^-P' || true
  echo "chains and rules (iptables): $(iptables -S 2>/dev/null | wc -l)"
  echo "nftables lines: $(nft list ruleset | wc -l)"
  firewall-cmd --get-active-zones | paste -sd' ' -
}
answers >/root/answers.before
network >/root/network.before
rpm -qa | sort >/root/packages.before

say "Docker CE"
free_before=$(used)
disk_before=$(disk)
dnf install -y -q dnf-plugins-core >/dev/null
dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo >/dev/null
# No --allowerasing: nothing of the host's may be removed to make room for it.
dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
systemctl enable --now docker >/dev/null 2>&1
sleep 10
rpm -qa | sort >/root/packages.after
result "packages removed by installing Docker: $(comm -23 /root/packages.before /root/packages.after | wc -l)"
result "packages added: $(comm -13 /root/packages.before /root/packages.after | wc -l)"
result "Docker idle: +$(($(used) - free_before)) MB of memory, +$(($(disk) - disk_before)) MB of disk"
network >/root/network.after
echo "network before:"
cat /root/network.before
echo "network after:"
cat /root/network.after
answers >/root/answers.after
if diff /root/answers.before /root/answers.after; then
  result "neighbours answer the same after Docker"
else
  result "NEIGHBOURS CHANGED after Docker"
fi

say "Node, the release and the database, with small settings"
install -d -m 755 "$base/releases" "$base/tools/node"
install -d -m 750 "$etc"
folder=$(mktemp -d)
curl -fsS https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt -o "$folder/SHASUMS256.txt"
file=$(awk '/linux-x64.tar.xz$/ {print $2}' "$folder/SHASUMS256.txt")
curl -fsS "https://nodejs.org/dist/latest-v24.x/$file" -o "$folder/$file"
(cd "$folder" && grep " $file\$" SHASUMS256.txt | sha256sum --quiet -c)
tar --no-same-owner -xJf "$folder/$file" -C "$base/tools/node" --strip-components=1
disk_before=$(disk)
tar -xzOf "$archive" release/infrastructure/server/releases.sh >"$folder/releases.sh"
bash "$folder/releases.sh" install "$archive" >/dev/null
rm -rf "$folder"
release=$(echo "$base"/releases/*)
server=$release/infrastructure/server
result "one unpacked release: $(du -sm "$release" | cut -f1) MB"
"$node" "$server/make-secrets.mjs" database --out "$etc/database.env" >/dev/null
"$node" "$server/make-secrets.mjs" api --database-env "$etc/database.env" --out "$etc/api.env" \
  --public-url https://shared.example.test >/dev/null
sed -i 's#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=no-reply@example.test#' "$etc/api.env"
"$node" "$server/make-secrets.mjs" jobs --database-env "$etc/database.env" --out "$etc/jobs.env" >/dev/null
"$node" "$server/make-secrets.mjs" relay --database-env "$etc/database.env" --out "$etc/relay.env" >/dev/null
cp "$server/web.env.example" "$etc/web.env"
cat >/root/small.yaml <<'YAML'
services:
  postgres:
    command: [postgres, -c, shared_buffers=64MB, -c, max_connections=40, -c, work_mem=2MB,
              -c, maintenance_work_mem=32MB, -c, max_parallel_workers_per_gather=0]
    mem_limit: 256m
YAML
docker_disk=$(disk)
docker compose --env-file "$etc/database.env" -f "$server/compose.yaml" -f /root/small.yaml up -d --wait >/dev/null 2>&1
result "PostgreSQL 16 image and empty data: +$(($(disk) - docker_disk)) MB of disk"
# shellcheck disable=SC2016 # expanded by the inner shell
env RELEASE="$release" NODE="$node" bash -euc '
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  cd "$RELEASE/packages/db"
  "$NODE" node_modules/prisma/build/index.js migrate deploy >/dev/null'

say "the application"
bash "$server/accounts.sh" >/dev/null
ln -sfn "$release" "$base/current"
cp "$server"/systemd/alphakolect-pilot-{api,web}.service "$server"/systemd/later/alphakolect-pilot-{jobs,relay}.service \
  /etc/systemd/system/
limit() { # <service> <MemoryMax> <old space>
  mkdir -p "/etc/systemd/system/alphakolect-pilot-$1.service.d"
  printf '[Service]\nMemoryMax=%s\nEnvironment=NODE_OPTIONS=--max-old-space-size=%s\n' "$2" "$3" \
    >"/etc/systemd/system/alphakolect-pilot-$1.service.d/small.conf"
}
limit api 256M 160
limit web 256M 160
limit jobs 128M 80
limit relay 128M 80
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-{api,web,jobs,relay} >/dev/null 2>&1
for _ in $(seq 1 90); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:14000/v1/health || true)" = 200 ] &&
    curl -s -o /dev/null http://127.0.0.1:13000/ && break
  sleep 1
done

say "used for two minutes: pages, sign-ins, several at a time"
peak=0 peak_swap=0
end=$((SECONDS + 120))
while [ "$SECONDS" -lt "$end" ]; do
  for page in / /sign-in /login /sign-up; do curl -s -o /dev/null -m 10 "http://127.0.0.1:13000$page" & done
  for _ in 1 2 3 4; do
    curl -s -o /dev/null -m 10 -H 'content-type: application/json' \
      -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
      http://127.0.0.1:13000/v1/auth/login &
  done
  wait
  now=$(used)
  [ "$now" -le "$peak" ] || peak=$now
  now=$(swapped)
  [ "$now" -le "$peak_swap" ] || peak_swap=$now
  sleep 1
done

say "what it takes"
for unit in api web jobs relay; do
  state=$(systemctl is-active "alphakolect-pilot-$unit" || true)
  restarts=$(systemctl show "alphakolect-pilot-$unit" --property NRestarts --value)
  pid=$(systemctl show "alphakolect-pilot-$unit" --property MainPID --value)
  result "$unit: $state, restarts $restarts, $(awk '/^Vm(RSS|HWM|Swap)/ {printf "%s %d MB  ", $1, $2 / 1024}' "/proc/$pid/status" 2>/dev/null)"
done
result "database container: $(docker stats --no-stream --format '{{.MemUsage}}' alphakolect-pilot-postgres)"
result "Docker's own processes (resident): $(ps -eo rss,comm | awk '$2 ~ /dockerd|containerd|docker-proxy/ {s += $1} END {print int(s / 1024)}') MB"
result "peak while used: $peak MB used of $(mem MemTotal), $peak_swap MB swapped"
result "added by AlphaKolect and Docker over the neighbours: $((peak - free_before)) MB (budget 850)"
result "disk used now: $(disk) MB"
result "kernel out-of-memory kills: $(dmesg | grep -c 'Out of memory' || true)"
answers >/root/answers.end
if diff /root/answers.before /root/answers.end; then result "neighbours answer the same at the end"; else result "NEIGHBOURS CHANGED"; fi
say "a firewall reload, as a control panel does"
firewall-cmd -q --reload
sleep 3
result "after a firewalld reload the API answers $(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:14000/v1/health || true)"
