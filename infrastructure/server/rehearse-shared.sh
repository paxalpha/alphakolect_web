#!/usr/bin/env bash
# CI ONLY (.github/workflows/shared-server.yml). On an AlmaLinux 9 virtual machine of 2 processors and 2 GB that
# already serves others: the installer refuses what it must, installs, takes and gives back the public name, survives a
# firewall reload and a reboot, does a merchant's work for ten minutes (long enough for the Node heaps and the
# database cache to fill and for the jobs and backups to come round) with four of them at the neighbours' busy hour,
# changes release and goes back, restores its backup, survives running out of memory, and leaves. It FAILS, not only
# reports, when a neighbour answers or is set differently, the application does not work, the agreed memory is passed,
# something is killed for memory or restarts by itself, or a private port answers from outside. Synthetic data only.
#
#   rehearse-shared.sh <release archive> <a second release archive>
set -Eeuo pipefail
trap 'echo "::error::line $LINENO failed: $BASH_COMMAND"' ERR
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
# Memory and swap together: what was pushed out to swap is still ours to answer for.
used() {
  in_vm awk '/^MemTotal/ {t=$2} /^MemAvailable/ {a=$2} /^SwapTotal/ {s=$2} /^SwapFree/ {f=$2}
    END {print int((t - a + s - f) / 1024)}' /proc/meminfo
}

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
  # What the machine says about itself: without it a boot that hangs leaves nothing to read.
  sudo lxc info "$vm" || true
  sudo lxc console "$vm" --show-log 2>&1 | tail -n 80 || true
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
in_vm bash /root/neighbours.sh start "$name" "$ip"
# The installer is the one under test, from this checkout: the archive may have been made before it was written.
push "$here/setup-shared.sh" /root/setup-shared.sh
first=$(tar -xzOf "$archive" release/RELEASE_VERSION)
result "installing release $first, checksum $(cut -c1-64 "$archive.sha256")"
# The neighbours' own files: about 10 GB of disk stays free, as on the machine this stands for.
in_vm bash -c 'f=$(($(df -BM --output=avail / | tail -n 1 | tr -dc 0-9) - 10240)); [ "$f" -le 0 ] || fallocate -l "${f}M" /srv/neighbour-files'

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

echo "── SELinux, as on a server that runs with it off ──"
refuses_selinux() { # <words>
  if setup check /root/shared.conf "$release" >"$work/refusal" 2>&1; then cat "$work/refusal"; fail "not refused: $1"; fi
  grep -q "$1" "$work/refusal" || { cat "$work/refusal"; fail "refused, but not for: $1"; }
  echo "refused, nothing changed: $1"
}
in_vm test ! -e /etc/selinux/config || fail "the image has a setting file: the missing one cannot be tried"
refuses_selinux 'there is no /etc/selinux/config'
in_vm bash -c 'mkdir -p /etc/selinux && echo SELINUX=enforcing >/etc/selinux/config'
refuses_selinux 'after the next boot'
# The setting and the boot entry both say off, and the machine has started once like that before anything is installed.
in_vm bash -euc 'echo SELINUX=disabled >/etc/selinux/config; grubby --update-kernel=DEFAULT --args=selinux=0'
sudo lxc restart "$vm"
ready
sleep 45
[ "$(address)" = "$ip" ] || fail "the machine came back with another address"
in_vm bash -c "grep -q ' $name\$' /etc/hosts || echo '$ip $name' >>/etc/hosts"
[ "$(in_vm getenforce)" = Disabled ] || fail "SELinux is not off after the machine started again"
selinux_as_set() { in_vm bash -c 'sha256sum /etc/selinux/config; grubby --info=DEFAULT | grep ^args=; getenforce'; }
selinux_as_set >"$work/selinux"
result "SELinux before installing: $(tr '\n' ' ' <"$work/selinux" | cut -c65-)"
in_vm bash /root/neighbours.sh state >"$work/before"
cat "$work/before"
grep -q 'NO ANSWER' "$work/before" && fail "a stand-in neighbour does not answer before anything was done"
grep -q 'port 80: neighbour-row' "$work/before" || fail "the neighbours' site does not reach its database"
base=$(used)
result "the neighbours alone: $base MB in use"


echo "── it refuses, and changes nothing ──"
untouched() { in_vm bash -c 'ls -d /etc/alphakolect-pilot /opt/alphakolect-pilot /usr/bin/docker /srv/panel/conf.d/* 2>/dev/null' || true; }
refuses_with() { # <settings> <words>
  if setup check "$1" "$release" >"$work/refusal" 2>&1; then cat "$work/refusal"; fail "not refused: $2"; fi
  grep -q "$2" "$work/refusal" || { cat "$work/refusal"; fail "refused, but not for: $2"; }
  if setup install "$1" "$release" >"$work/refusal" 2>&1; then fail "installed although: $2"; fi
  [ -z "$(untouched)" ] || fail "something was changed although it refused: $(untouched)"
  echo "refused, nothing changed: $2"
}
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
in_vm bash -c 'fallocate -l "$(($(df -BM --output=avail / | tail -n 1 | tr -dc 0-9) - 2000))M" /srv/full'
refused 'of disk is free'
in_vm rm /srv/full
in_vm systemd-run -q --unit=squatter python3 -m http.server 13000 --bind 127.0.0.1
sleep 2
refused 'port 13000 is in use'
in_vm systemctl stop squatter
result "NOT PROVED: the refusal where SELinux enforces and keeps the web server from the application"
in_vm sysctl -qw net.ipv4.ip_forward=1
refused 'forwards traffic already'
in_vm sysctl -qw net.ipv4.ip_forward=0
in_vm bash -c "echo 'fd00::10 $name' >>/etc/hosts"
refused 'also has an IPv6 address'
in_vm sed -i '/^fd00::10 /d' /etc/hosts
in_vm bash -c 'mkdir -p /srv/theirs/files && echo theirs >/srv/theirs/files/one && sed "\$ a BACKUP_DIR=/srv/theirs/files" /root/shared.conf >/root/theirs.conf'
refuses_with /root/theirs.conf '/srv/theirs/files exists and was not put there'
in_vm rpm -i /root/old.rpm
# What dnf itself says it would do, so that a stand-in that no longer forces an upgrade is read at once.
in_vm bash -c 'LC_ALL=C dnf --repofrompath="ak-docker-check,https://download.docker.com/linux/centos/9/x86_64/stable" --setopt=ak-docker-check.gpgcheck=0 --assumeno install docker-ce docker-ce-cli containerd.io docker-compose-plugin 2>&1' || true
refused 'would also upgrade, downgrade, replace or remove: .*selinux-policy'
in_vm rpm -e selinux-policy
sleep 5
same_neighbours "after the refusals"

echo "── install ──"
# The highest memory and swap in use, looked at every second, across everything that follows.
in_vm bash -c 'cat >/root/sample.sh <<"SH"
while :; do
  busy=0; [ ! -e /root/busy ] || busy=1
  awk -v busy=$busy "/^MemTotal/ {t=\$2} /^MemAvailable/ {a=\$2} /^SwapTotal/ {s=\$2} /^SwapFree/ {f=\$2} END {print int((t-a)/1024), int((s-f)/1024), busy}" /proc/meminfo >>/root/samples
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
selinux_as_set | diff "$work/selinux" - || fail "installing changed SELinux's setting, boot entry or mode"
result "SELinux after installing: setting, boot entry and mode unchanged"
result "added to the firewall by Docker: $(in_vm bash -c 'cd /etc/firewalld && ls zones/docker.xml policies/docker-forwarding.xml 2>/dev/null' | tr '\n' ' ')"
result "added to rpm's trusted keys by installing: $(in_vm bash -c 'rpm -qa "gpg-pubkey*" | sort | comm -13 /root/their-keys - | xargs -r rpm -q --qf "%{NAME}-%{VERSION}-%{RELEASE} %{SUMMARY}; "')"
works "installed"
private "installed"
in_vm bash -c 'postqueue -p | grep -q admin@example.test || grep -q "to=<admin@example.test>" /var/log/maillog' ||
  fail "the set-password mail did not reach the mail service"
same_neighbours "installed"
if curl -sk -m 5 --resolve "$name:443:$ip" "https://$name/" 2>/dev/null | grep -qi alphakolect; then
  fail "installing took over the public name"
fi

result "rehearsed with Node $(in_vm /opt/alphakolect-pilot/tools/node/bin/node --version), Docker $(in_vm docker version --format '{{.Server.Version}}'), containerd $(in_vm bash -c "rpm -q --qf '%{VERSION}' containerd.io"), Compose $(in_vm docker compose version --short)"
result "database image $(in_vm docker image inspect --format '{{index .RepoDigests 0}}' postgres:16)"

echo "── the public name: taken, given back, and refused when the web server does not accept the file ──"
site_sum() { in_vm sha256sum /srv/panel/conf.d/alphakolect.conf; }
setup publish /root/shared.conf
works "published" published
private "published"
in_vm bash -c 'openssl genrsa -out /root/tls/other.pem 2048 2>/dev/null; sed s#/root/tls/key.pem#/root/tls/other.pem# /root/shared.conf >/root/wrong.conf'
site_sum >"$work/site"
if setup publish /root/wrong.conf >"$work/wrong" 2>&1; then fail "published again with a key that is not the certificate's"; fi
site_sum | diff "$work/site" - || fail "a failed second publish changed the working site file"
works "after a failed second publish" published
result "a failed second publish keeps the file that was working"
setup unpublish /root/wrong.conf
if setup publish /root/wrong.conf >"$work/wrong" 2>&1; then fail "published with a key that is not the certificate's"; fi
grep -q 'the web server does not accept our file; what was there is back and nothing was reloaded' "$work/wrong" || { cat "$work/wrong"; fail "it failed for another reason"; }
in_vm test ! -e /srv/panel/conf.d/alphakolect.conf || fail "our file was left behind"
in_vm panel-nginx -t || fail "the web server's configuration was left broken"
same_neighbours "after a refused publish"

echo "── a name that is a neighbour's is not taken ──"
in_vm bash -c "printf 'server { listen 80; server_name $name; location / { return 204; } }\n' >/srv/panel/conf.d/aa-neighbour.conf && panel-nginx -s reload"
if setup publish /root/shared.conf >"$work/wrong" 2>&1; then fail "published over a name another file answers for"; fi
grep -q "already answers for $name, in: /srv/panel/conf.d/aa-neighbour.conf" "$work/wrong" || { cat "$work/wrong"; fail "refused for another reason"; }
in_vm bash -c 'rm /srv/panel/conf.d/aa-neighbour.conf && panel-nginx -s reload'
in_vm bash -c "sed 's/^HOST_NAME=.*/HOST_NAME=shop.test/' /root/shared.conf >/root/renamed.conf"
if setup publish /root/renamed.conf >"$work/wrong" 2>&1; then fail "published over a neighbour's site"; fi
grep -q 'already answers for shop.test' "$work/wrong" && grep -q "this was installed for $name" "$work/wrong" ||
  { cat "$work/wrong"; fail "refused for another reason"; }
in_vm test ! -e /srv/panel/conf.d/alphakolect.conf || fail "a refused publish wrote a file"
same_neighbours "after publishing over a neighbour was refused"
result "publish refuses a name another file answers for, and a host name other than the installed one"
in_vm bash -c "sed '\$ a BACKUP_DIR=/srv/theirs/files' /root/shared.conf >/root/theirs.conf"
if setup uninstall /root/theirs.conf --delete-data >"$work/wrong" 2>&1; then fail "uninstalled with another backup folder"; fi
grep -q 'nothing is removed' "$work/wrong" || { cat "$work/wrong"; fail "refused for another reason"; }
in_vm test -e /srv/theirs/files/one -a -e /opt/alphakolect-pilot/current || fail "a refused uninstall removed something"
result "uninstall refuses folders other than the ones recorded at install"
setup publish /root/shared.conf

echo "── the order in which processes are killed when memory runs out ──"
score() { in_vm cat "/proc/$1/oom_score_adj"; }
for unit in api web jobs relay; do
  pid=$(in_vm systemctl show "alphakolect-pilot-$unit" --property MainPID --value)
  [ "$(score "$pid")" -ge 800 ] || fail "alphakolect-pilot-$unit is not set to be killed first"
done
pid=$(in_vm bash -c 'docker inspect -f "{{.State.Pid}}" "$(docker ps -q | head -n 1)"')
[ "$(score "$pid")" = 600 ] || fail "the database is not set to be killed before a neighbour"
for unit in mariadb httpd panel-nginx postgresql postfix neighbour-memory; do
  pid=$(in_vm systemctl show "$unit" --property MainPID --value)
  [ "$(score "$pid")" -le 0 ] || fail "$unit would be killed as readily as ours"
done

echo "── ten minutes of a merchant's work, the neighbours' busy hour inside it ──"
in_vm cat /root/tls/cert.pem >"$work/cert.pem"
echo "$ip $name" | sudo tee -a /etc/hosts >/dev/null
businesses() {
  in_vm bash -c 'docker exec alphakolect-pilot-postgres psql -U alphakolect -d alphakolect -XqAt -c "SELECT count(*) FROM tenancy.merchants"'
}
# Every way of writing the sign-up address that the API might take for it.
signup_forms="/v1/auth/signup /V1/Auth/SignUp /v1/auth/signup/ //v1//auth///signup /v1%2Fauth%2Fsignup /v1/auth/%73ignup /v1/auth/signup?x=1 /v1/auth/./signup /v1/x/../auth/signup /v1/auth//signup//"
try_signup() { # <form>
  curl -sk --path-as-is -o /dev/null -w '%{http_code}' --resolve "$name:443:$ip" -H 'content-type: application/json' \
    -H "origin: https://$name" \
    -d "{\"email\":\"robot-$RANDOM$RANDOM@example.test\",\"password\":\"synthetic robot passphrase $RANDOM\",\"businessName\":\"Robot $RANDOM\"}" \
    "https://$name$1" || true
}
# Encoded twice: nginx decodes once, and the web app and the API may each decode again. Any answer, but no business.
twice_encoded="/v1/auth/%2573ignup /v1%252Fauth%252Fsignup"
closed_to_all() { # <when>
  local form code before
  before=$(businesses)
  for form in $signup_forms; do
    code=$(try_signup "$form")
    [ "$code" = 403 ] || fail "$1: sign-up is closed, and $form answers $code"
  done
  local answers=""
  for form in $twice_encoded; do answers+="$form answers $(try_signup "$form"); "; done
  sleep 3
  [ "$(businesses)" = "$before" ] || fail "$1: a business was made while sign-up was closed"
  result "$1: sign-up answers 403 in each of $(wc -w <<<"$signup_forms") forms; twice encoded, ${answers}no business is made"
}
# A reload is only asked for: for a moment processes with the old settings still answer. Waits until three answers in a
# row are of the new ones, and says how long that took. The form is empty, so it can make no business.
changed_over() { # <open|closed>
  local code now row=0 begun=$SECONDS
  while [ $((SECONDS - begun)) -lt 20 ]; do
    code=$(curl -sk -o /dev/null --max-time 5 -w '%{http_code}' --resolve "$name:443:$ip" \
      -H 'content-type: application/json' -H "origin: https://$name" -d '{}' "https://$name/v1/auth/signup" || true)
    case $code in 403) now=closed ;; 400 | 422) now=open ;; *) now="answering $code" ;; esac
    if [ "$now" = "$1" ]; then row=$((row + 1)); else row=0; fi
    if [ "$row" = 3 ]; then
      echo "sign-up is $1, $((SECONDS - begun)) s after it was published so"
      return
    fi
    sleep 0.5
  done
  fail "sign-up was published as $1, and 20 s later it is $now"
}
closed_to_all "closed by default"
in_vm bash -c "sed '\$ a SIGN_UP=open' /root/shared.conf >/root/open.conf"
setup publish /root/open.conf
changed_over open
NODE_EXTRA_CA_CERTS=$work/cert.pem node "$here/rehearse-shared-work.mjs" "https://$name" 600 "$work/closed-again" >"$work/work" 2>&1 &
worker=$!
for _ in $(seq 1 150); do
  grep -qx registered "$work/work" && break
  kill -0 "$worker" 2>/dev/null || break
  sleep 2
done
grep -qx registered "$work/work" || { cat "$work/work"; fail "the merchant could not register while sign-up was open"; }
result "open: the merchant registers"
setup publish /root/shared.conf
changed_over closed
closed_to_all "closed again"
# What follows of the work is done with sign-up closed: confirming the address, signing in, inviting, resetting.
: >"$work/closed-again"
for _ in $(seq 1 300); do
  grep -qx working "$work/work" && break
  kill -0 "$worker" 2>/dev/null || break
  sleep 2
done
grep -qx working "$work/work" || { cat "$work/work"; fail "the merchant could not start work"; }
sleep 120
in_vm touch /root/busy
# The stand-ins grow by 300 MB and keep touching it, so that it cannot simply be put away in swap.
in_vm systemd-run -q --unit=busy-hour --property=RuntimeMaxSec=240 python3 -c '
import time
h = bytearray(300 * 1048576)
while True:
    h[::4096] = b"x" * len(h[::4096])
    time.sleep(1)'
sleep 60
same_neighbours "in the busy hour"
works "in the busy hour" published
# The scheduled work and the nightly backup, while the merchant works and the neighbours are busy.
in_vm systemctl start alphakolect-pilot-backup.service || fail "the backup failed in the busy hour"
sleep 200
in_vm rm /root/busy
wait "$worker" || { cat "$work/work"; fail "the merchant's work failed"; }
grep RESULT "$work/work"
# Each part's own peak against its ceiling, after the day's work.
for unit in api web jobs relay; do
  pid=$(in_vm systemctl show "alphakolect-pilot-$unit" --property MainPID --value)
  peak_kb=$(in_vm awk '/^VmHWM/ {print $2}' "/proc/$pid/status")
  limit=$(in_vm systemctl show "alphakolect-pilot-$unit" --property MemoryMax --value)
  result "alphakolect-pilot-$unit: highest resident $((peak_kb / 1024)) MB, limit $((limit / 1048576)) MB"
done
result "database container, in use after the day: $(in_vm docker stats --no-stream --format '{{.MemUsage}}')"
works "after the merchant's day" published
no_harm "after the merchant's day"
same_neighbours "after the merchant's day"

echo "── a firewall reload ──"
in_vm firewall-cmd -q --reload
sleep 5
works "after a firewall reload" published
private "after a firewall reload"
in_vm bash /root/neighbours.sh state >"$work/now"
diff <(grep -v '^firewalld:' "$work/before") <(grep -v '^firewalld:' "$work/now") || fail "a neighbour changed at the reload"

echo "── another release, and back, under the same limits ──"
releases() { in_vm bash /opt/alphakolect-pilot/current/infrastructure/server/releases.sh "$@"; }
setup upgrade /root/shared.conf "/root/$(basename "$next")"
works "on the second release" published
releases rollback
[ "$(in_vm readlink /opt/alphakolect-pilot/current)" = "/opt/alphakolect-pilot/releases/$first" ] || fail "the rollback did not return"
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

highest() { in_vm awk -v busy="$1" -v column="$2" '$3 == busy { v = column == 0 ? $1 + $2 : $column; if (v > m) m = v } END {print m + 0}' /root/samples; }
peak=$(highest 0 0)
result "highest in use outside the busy hour: $peak MB of memory and swap together, $((peak - base)) MB over the neighbours (budget $budget_mb); memory $(highest 0 1) MB, swap $(highest 0 2) MB"
result "highest in the busy hour: memory $(highest 1 1) MB, swap $(highest 1 2) MB"
result "disk in use: $(in_vm df -BM --output=used / | tail -n 1 | tr -d ' ')"
[ $((peak - base)) -le "$budget_mb" ] || fail "the agreed memory was passed"

echo "── a reboot needs no person ──"
sudo lxc restart "$vm"
ready
sleep 45
[ "$(address)" = "$ip" ] || fail "the machine came back with another address"
selinux_as_set | diff "$work/selinux" - || fail "after the reboot SELinux is not as before"
result "after the reboot SELinux is still off, its setting and boot entry unchanged"
works "after a reboot" published
private "after a reboot"
no_harm "after a reboot"
same_neighbours "after a reboot" rebooted

echo "── out of memory: ours is killed, a neighbour never ──"
in_vm bash /root/neighbours.sh state >"$work/before"
in_vm bash -euc '
  since=$(date "+%F %T")
  systemd-run -q --unit=runaway python3 -c "
import time
held = []
while True:
    held.append(bytearray(b\"x\" * (20 * 1048576)))
    time.sleep(0.1)"
  for _ in $(seq 1 1200); do
    journalctl -k --since "$since" --no-pager | grep "Killed process" >/root/killed && break
    sleep 0.2
  done
  systemctl stop runaway 2>/dev/null || true
  systemctl reset-failed runaway 2>/dev/null || true'
in_vm cat /root/killed >"$work/killed" || fail "nothing was killed: the machine did not run out of memory"
cat "$work/killed"
[ -s "$work/killed" ] || fail "nothing was killed: the machine did not run out of memory"
grep -vE 'oom_score_adj:(600|800|900)' "$work/killed" && fail "something that is not ours was killed"
sleep 30
works "after running out of memory" published
same_neighbours "after running out of memory"
result "out of memory: killed $(grep -oE 'Killed process [0-9]+ \([^)]*\)' "$work/killed" | awk '{print $4}' | tr '\n' ' ')and no neighbour"

echo "── it leaves, keeping the records; then installs again and leaves nothing ──"
in_vm bash /root/neighbours.sh state >"$work/before"
setup uninstall /root/shared.conf
same_neighbours "uninstalled"
in_vm bash -c 'test -e /etc/alphakolect-pilot/backup.key && ls /var/backups/alphakolect-pilot/*.dump.enc >/dev/null' ||
  fail "the records' keys or backups were removed without being asked"
left() {
  in_vm bash -c 'ls -d /opt/alphakolect-pilot /srv/panel/conf.d/alphakolect.conf /etc/systemd/system/alphakolect-pilot-* /usr/bin/docker \
      /etc/firewalld/zones/docker.xml /etc/firewalld/policies/docker-forwarding.xml 2>/dev/null
    getent passwd | grep "^ak-" || true
    rpm -qa "gpg-pubkey*" --qf "%{SUMMARY}\n" | grep -i docker || true' || true
}
[ -z "$(left)" ] || fail "something of ours was left: $(left)"
result "Docker's two firewall files and its signing key, absent before the install, are gone after the uninstall"
in_vm bash -c 'rpm -qa "gpg-pubkey*" | sort | diff /root/their-keys -' || fail "the trusted keys are not those that were there before"
result "after the uninstall rpm trusts what it did before: $(in_vm bash -c 'rpm -qa "gpg-pubkey*" --qf "%{SUMMARY}; "')"
in_vm bash -c 'mkdir -p /etc/firewalld/zones && printf "%s\n" "<?xml version=\"1.0\" encoding=\"utf-8\"?>" "<zone><short>docker</short></zone>" >/etc/firewalld/zones/docker.xml'
in_vm test ! -e /etc/alphakolect-pilot/installed-by-setup-shared -a ! -e /etc/alphakolect-pilot/packages-before ||
  fail "the record of the machine outlived the uninstall"
in_vm systemd-run -q --unit=squatter2 python3 -m http.server 13000 --bind 127.0.0.1
sleep 2
if setup install /root/shared.conf "$release" >"$work/again" 2>&1; then fail "installed over kept records although a port is in use"; fi
grep -q 'port 13000 is in use' "$work/again" || { cat "$work/again"; fail "refused for another reason"; }
[ -z "$(left | grep -v firewalld)" ] || fail "the refused second install changed something: $(left)"
in_vm systemctl stop squatter2
result "after an uninstall that keeps the records, the next install is refused for a port in use, as a first one is"
setup install /root/shared.conf "$release" >"$work/again" 2>&1 || { cat "$work/again"; fail "it cannot be installed again over the kept records"; }
works "installed again"
setup uninstall /root/shared.conf --delete-data
in_vm test -e /etc/firewalld/zones/docker.xml || fail "a firewall file that was there before the install was removed"
result "a firewall file that was there before the install is kept by the uninstall"
in_vm rm /etc/firewalld/zones/docker.xml
[ -z "$(left)" ] || fail "something of ours was left: $(left)"

echo "── kept records, then deleted ──"
setup install /root/shared.conf "$release" >"$work/again" 2>&1 || { cat "$work/again"; fail "the third install failed"; }
setup uninstall /root/shared.conf
in_vm test -d /var/lib/docker/volumes/alphakolect-pilot_pilot-postgres16-data || fail "the database volume is not there to be kept"
setup uninstall /root/shared.conf --delete-data
in_vm test ! -e /var/lib/docker/volumes/alphakolect-pilot_pilot-postgres16-data || fail "the database volume was left"
result "--delete-data after an uninstall that kept the records removes the volume, the settings and the backups"
[ -z "$(left)" ] || fail "something of ours was left: $(left)"
in_vm test ! -e /etc/alphakolect-pilot || fail "the settings are still there"
in_vm test ! -e /var/backups/alphakolect-pilot || fail "the backups are still there"
[ "$(in_vm sysctl -n net.ipv4.ip_forward)" = 0 ] || fail "forwarding was left on"
in_vm bash -c 'iptables -S FORWARD | grep -qx -- "-P FORWARD ACCEPT"' || fail "the forwarding policy was left changed"
same_neighbours "removed with its data"
result "rehearsal passed"
