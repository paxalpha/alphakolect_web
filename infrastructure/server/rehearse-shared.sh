#!/usr/bin/env bash
# CI ONLY (.github/workflows/shared-server.yml). On an AlmaLinux 9 virtual machine of 2 processors and 2 GB that
# already serves others: the installer refuses what it must, installs, takes and gives back the public name, survives a
# firewall reload and a reboot, changes release and goes back, restores its backup, and leaves. It FAILS, not only
# reports, when a neighbour answers or is set differently, the application does not work, the agreed memory is passed,
# something is killed for memory or restarts by itself, or a private port answers from outside. Synthetic data only.
#
#   rehearse-shared.sh <release archive> <a second release archive>
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "this changes the machine it runs on: only in GitHub Actions" >&2; exit 1; }

archive=$(realpath "${1:?the release archive}")
next=$(realpath "${2:?a second release archive}")
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/shared.XXXXXX")
vm=shared
name=shared.pilot.test
# The most AlphaKolect and Docker together may add to what the neighbours use.
budget_mb=850

fail() { echo "::error::$*"; exit 1; }
result() { echo "RESULT $*"; }
in_vm() { sudo lxc exec "$vm" --env ALPHAKOLECT_THROWAWAY=yes -- "$@"; }
push() { sudo lxc file push -q "$1" "$vm$2"; }
setup() { in_vm bash /root/setup-shared.sh "$@"; }
used() { in_vm awk '/^MemTotal/ {t = $2} /^MemAvailable/ {a = $2} END {print int((t - a) / 1024)}' /proc/meminfo; }

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    in_vm journalctl -n 80 --no-pager -u 'alphakolect-pilot-*' -u panel-nginx -u docker || true
  fi
  sudo lxc delete -f "$vm" >/dev/null 2>&1 || true
}
trap cleanup EXIT

ready() {
  for _ in $(seq 1 180); do
    if in_vm true 2>/dev/null; then
      in_vm cloud-init status --wait >/dev/null 2>&1 || true
      return 0
    fi
    sleep 2
  done
  fail "the machine did not start"
}
address() { sudo lxc list "$vm" -c 4 --format csv | tr -d '"' | grep -E '\(e(np|th)' | head -n 1 | cut -d' ' -f1; }

echo "── a machine that already serves others ──"
sudo snap list lxd >/dev/null 2>&1 || sudo snap install lxd
sudo lxd waitready
sudo lxd init --auto
sudo iptables -P FORWARD ACCEPT # Docker on the runner drops forwarded traffic, the new machine's included.
sudo lxc launch images:almalinux/9/cloud "$vm" --vm -c limits.cpu=2 -c limits.memory=2GiB \
  -c boot.mode=uefi-nosecureboot -d root,size=20GiB
ready
ip=""
for _ in $(seq 1 60); do ip=$(address); [ -n "$ip" ] && break; sleep 2; done
[ -n "$ip" ] || fail "the machine has no address"
for file in "$archive" "$next"; do
  push "$file" "/root/$(basename "$file")"
  push "$file.sha256" "/root/$(basename "$file").sha256"
done
release=/root/$(basename "$archive")
push "$here/rehearse-shared-neighbours.sh" /root/neighbours.sh
in_vm bash -c "tar -xzOf '$release' release/infrastructure/server/setup-shared.sh >/root/setup-shared.sh"
in_vm bash /root/neighbours.sh start "$name" "$ip"

cat >"$work/shared.conf" <<CONF
HOST_NAME=$name
SERVER_ADDRESS=$ip
NGINX_BIN=/usr/local/bin/panel-nginx
NGINX_CONF_DIR=/srv/panel/conf.d
TLS_CERT=/root/tls/cert.pem
TLS_KEY=/root/tls/key.pem
MAIL_SETTINGS=/root/mail.env
ADMIN_EMAIL=admin@example.test
CONF
push "$work/shared.conf" /root/shared.conf
# The neighbour's mail service. The mark is searched for in everything the installer prints.
printf 'SMTP_URL=smtp://127.0.0.1:25\nMAIL_FROM=zzsecretzz@example.test\n' >"$work/mail.env"
push "$work/mail.env" /root/mail.env

in_vm bash /root/neighbours.sh state >"$work/before"
cat "$work/before"
grep -q 'NO ANSWER' "$work/before" && fail "a stand-in neighbour does not answer before anything was done"
grep -q 'port 80: neighbour-row' "$work/before" || fail "the neighbours' site does not reach its database"
base=$(used)
result "the neighbours alone: $base MB in use"

same_neighbours() { # <when>
  in_vm bash /root/neighbours.sh state >"$work/now"
  # A reboot restarts everything, so the times since which each runs are left out there.
  if [ "${2:-}" = rebooted ]; then
    diff <(sed 's/ since .*//' "$work/before") <(sed 's/ since .*//' "$work/now") || fail "$1: a neighbour is not as before"
  else
    diff "$work/before" "$work/now" || fail "$1: a neighbour is not as before"
  fi
  echo "$1: the neighbours answer, are set and have run as before"
}

echo "── it refuses, and changes nothing ──"
untouched() { in_vm bash -c 'ls -d /etc/alphakolect-pilot /opt/alphakolect-pilot /usr/bin/docker /srv/panel/conf.d/* 2>/dev/null' || true; }
refused() { # <words> [<archive>]
  if setup check /root/shared.conf "${2:-$release}" >"$work/refusal" 2>&1; then cat "$work/refusal"; fail "not refused: $1"; fi
  grep -q 'NOT READY, and nothing was changed' "$work/refusal" && grep -q "$1" "$work/refusal" ||
    { cat "$work/refusal"; fail "refused, but not for: $1"; }
  if setup install /root/shared.conf "${2:-$release}" >"$work/refusal" 2>&1; then fail "installed although: $1"; fi
  [ -z "$(untouched)" ] || fail "something was changed although it refused: $(untouched)"
  echo "refused, nothing changed: $1"
}
setup check /root/shared.conf "$release"
in_vm bash -c "cp '$release' /root/changed.tar.gz && sed 's#  .*#  changed.tar.gz#' '$release.sha256' >/root/changed.tar.gz.sha256 && echo x >>/root/changed.tar.gz"
refused 'does not match its checksum' /root/changed.tar.gz
in_vm rm /root/changed.tar.gz /root/changed.tar.gz.sha256
in_vm systemd-run -q --unit=fill python3 -c 'import time; h = bytearray(600 * 1048576); h[::4096] = b"x" * len(h[::4096]); time.sleep(10**9)'
sleep 8
refused 'of memory is free'
in_vm systemctl stop fill
in_vm systemd-run -q --unit=squatter python3 -m http.server 13000 --bind 127.0.0.1
sleep 2
refused 'port 13000 is in use'
in_vm systemctl stop squatter
in_vm setsebool httpd_can_network_connect 0
refused 'SELinux keeps the web server'
in_vm setsebool httpd_can_network_connect 1
in_vm sysctl -qw net.ipv4.ip_forward=1
refused 'forwards traffic already'
in_vm sysctl -qw net.ipv4.ip_forward=0
sleep 5
same_neighbours "after the refusals"

echo "── install ──"
# The highest memory and swap in use, looked at every second, across everything that follows.
in_vm bash -c 'cat >/root/sample.sh <<"SH"
while :; do
  awk "/^MemTotal/ {t=\$2} /^MemAvailable/ {a=\$2} /^SwapTotal/ {s=\$2} /^SwapFree/ {f=\$2} END {print int((t-a)/1024), int((s-f)/1024)}" /proc/meminfo >>/root/samples
  sleep 1
done
SH
printf "[Service]\nExecStart=/bin/bash /root/sample.sh\n[Install]\nWantedBy=multi-user.target\n" >/etc/systemd/system/sampler.service
systemctl daemon-reload && systemctl enable -q --now sampler'
setup install /root/shared.conf "$release" 2>&1 | tee "$work/install"
grep -q zzsecretzz "$work/install" && fail "a mail setting was printed"
in_vm bash -euc 'cd /etc/alphakolect-pilot; { sed -n "s/^[A-Z_]*PASSWORD=//p" database.env; cat backup.key; echo; } | grep . >/root/secrets'
sudo lxc file pull -q "$vm/root/secrets" "$work/secrets"
grep -qF -f "$work/secrets" "$work/install" && fail "a secret was printed"
rm -f "$work/secrets"

works() { # <when> [published]
  local code unit
  for unit in api web jobs relay; do
    in_vm systemctl is-active --quiet "alphakolect-pilot-$unit" || fail "$1: alphakolect-pilot-$unit is not running"
  done
  for _ in $(seq 1 90); do
    code=$(in_vm curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
      -d '{"email":"nobody@example.test","password":"not-a-password-123","audience":"merchant"}' \
      http://127.0.0.1:13000/v1/auth/login || true)
    [[ $code == 401 || $code == 429 ]] && break
    sleep 2
  done
  [[ $code == 401 || $code == 429 ]] || fail "$1: a sign-in that must be refused answers $code"
  if [ "${2:-}" = published ]; then
    code=$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$name:443:$ip" "https://$name/" || true)
    [[ $code == [23]* ]] || fail "$1: the public name answers $code"
  fi
  echo "$1: the application works"
}
private() { # <when>
  local port
  for port in 13000 14000 15436 5432 3306 25; do
    if curl -s -m 3 -o /dev/null "http://$ip:$port/" || timeout 3 bash -c "exec 3<>/dev/tcp/$ip/$port" 2>/dev/null; then
      fail "$1: port $port answers from outside"
    fi
  done
  in_vm bash -c '! ss -ltnH "( sport = :13000 or sport = :14000 or sport = :15436 )" | awk "{print \$4}" | grep -v "^127\.0\.0\.1:"' ||
    fail "$1: an application or database port listens beyond this machine"
  echo "$1: no database or application port answers from outside"
}
no_harm() { # <when>
  local unit restarts
  for unit in api web jobs relay; do
    restarts=$(in_vm systemctl show "alphakolect-pilot-$unit" --property NRestarts --value)
    [ "$restarts" = 0 ] || fail "$1: alphakolect-pilot-$unit restarted by itself $restarts times"
  done
  if in_vm bash -c 'journalctl -k --no-pager | grep -qE "Out of memory|oom-kill"'; then
    fail "$1: something was killed for memory"
  fi
}
works "installed"
private "installed"
in_vm bash -c 'postqueue -p | grep -q admin@example.test || grep -q "to=<admin@example.test>" /var/log/maillog' ||
  fail "the set-password mail did not reach the mail service"
same_neighbours "installed"
if curl -sk -m 5 --resolve "$name:443:$ip" "https://$name/" 2>/dev/null | grep -qi alphakolect; then
  fail "installing took over the public name"
fi

echo "── the public name: taken, given back, and refused when the web server does not accept the file ──"
setup publish /root/shared.conf
works "published" published
private "published"
in_vm bash -c 'openssl genrsa -out /root/tls/other.pem 2048 2>/dev/null; sed s#/root/tls/key.pem#/root/tls/other.pem# /root/shared.conf >/root/wrong.conf'
setup unpublish /root/wrong.conf
if setup publish /root/wrong.conf >"$work/wrong" 2>&1; then fail "published with a key that is not the certificate's"; fi
grep -q 'taken away again and nothing was reloaded' "$work/wrong" || { cat "$work/wrong"; fail "it failed for another reason"; }
in_vm test ! -e /srv/panel/conf.d/alphakolect.conf || fail "our file was left behind"
in_vm panel-nginx -t || fail "the web server's configuration was left broken"
same_neighbours "after a refused publish"
setup publish /root/shared.conf

echo "── a firewall reload ──"
in_vm firewall-cmd -q --reload
sleep 5
works "after a firewall reload" published
private "after a firewall reload"
in_vm bash /root/neighbours.sh state >"$work/now"
diff <(grep -v '^firewalld:' "$work/before") <(grep -v '^firewalld:' "$work/now") || fail "a neighbour changed at the reload"

echo "── another release, and back, under the same limits ──"
releases() { in_vm bash /opt/alphakolect-pilot/current/infrastructure/server/releases.sh "$@"; }
releases install "/root/$(basename "$next")"
releases activate rehearsal-next
works "on the second release" published
releases rollback
[ "$(in_vm readlink /opt/alphakolect-pilot/current)" = /opt/alphakolect-pilot/releases/rehearsal ] || fail "the rollback did not return"
works "after the rollback" published

echo "── the backup restores while everything runs ──"
in_vm bash -euc '
  cd /opt/alphakolect-pilot/current
  export ALPHAKOLECT_COMPOSE_FILE=$PWD/infrastructure/server/compose.yaml
  export ALPHAKOLECT_COMPOSE_ENV_FILE=/etc/alphakolect-pilot/database.env
  export ALPHAKOLECT_BACKUP_KEY_FILE=/etc/alphakolect-pilot/backup.key
  systemctl start alphakolect-pilot-backup.service
  /opt/alphakolect-pilot/tools/node/bin/node infrastructure/ops/restore.mjs \
    --file "$(ls -t /var/backups/alphakolect-pilot/*.dump.enc | head -n 1)" --database alphakolect_restore'
works "after a restore" published
no_harm "before the reboot"
same_neighbours "before the reboot"

echo "── a reboot needs no person ──"
sudo lxc restart "$vm"
ready
sleep 45
[ "$(address)" = "$ip" ] || fail "the machine came back with another address"
works "after a reboot" published
private "after a reboot"
no_harm "after a reboot"
same_neighbours "after a reboot" rebooted

peak=$(in_vm awk '$1 > m {m = $1} END {print m}' /root/samples)
swap=$(in_vm awk '$2 > m {m = $2} END {print m}' /root/samples)
result "highest in use: $peak MB of memory ($((peak - base)) MB over the neighbours, budget $budget_mb), $swap MB of swap"
result "disk in use: $(in_vm df -BM --output=used / | tail -n 1 | tr -d ' ')"
[ $((peak - base)) -le "$budget_mb" ] || fail "the agreed memory was passed"

echo "── it leaves, keeping the records; then installs again and leaves nothing ──"
in_vm bash /root/neighbours.sh state >"$work/before"
setup uninstall /root/shared.conf
same_neighbours "uninstalled"
in_vm bash -c 'test -e /etc/alphakolect-pilot/backup.key && ls /var/backups/alphakolect-pilot/*.dump.enc >/dev/null' ||
  fail "the records' keys or backups were removed without being asked"
left() {
  in_vm bash -c 'ls -d /opt/alphakolect-pilot /srv/panel/conf.d/alphakolect.conf /etc/systemd/system/alphakolect-pilot-* /usr/bin/docker 2>/dev/null
    getent passwd | grep "^ak-" || true' || true
}
[ -z "$(left)" ] || fail "something of ours was left: $(left)"
setup install /root/shared.conf "$release" >"$work/again" 2>&1 || { cat "$work/again"; fail "it cannot be installed again over the kept records"; }
works "installed again"
setup uninstall /root/shared.conf --delete-data
[ -z "$(left)" ] || fail "something of ours was left: $(left)"
in_vm test ! -e /etc/alphakolect-pilot || fail "the settings are still there"
in_vm test ! -e /var/backups/alphakolect-pilot || fail "the backups are still there"
[ "$(in_vm sysctl -n net.ipv4.ip_forward)" = 0 ] || fail "forwarding was left on"
in_vm bash -c 'iptables -S FORWARD | grep -qx -- "-P FORWARD ACCEPT"' || fail "the forwarding policy was left changed"
same_neighbours "removed with its data"
result "rehearsal passed"
