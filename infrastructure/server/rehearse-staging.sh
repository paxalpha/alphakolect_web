#!/usr/bin/env bash
# CI ONLY (.github/workflows/staging-install.yml). On a fresh Ubuntu virtual machine of the size staging asks for: the
# install script refuses a machine that already serves someone, changing nothing; then installs from a release archive;
# survives a reboot; and runs again without changing a secret. Synthetic data only.
#
#   rehearse-staging.sh <release archive> <Ubuntu version>
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the staging rehearsal changes this machine: it runs only in GitHub Actions" >&2; exit 1; }

archive=$(realpath "${1:?the release archive}")
image=${2:?the Ubuntu version}
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/staging.XXXXXX")
vm=staging
name=staging.pilot.test
file=/root/$(basename "$archive")
# Never printed by the script: searched for in everything it prints.
webhook=http://127.0.0.1:9/hook-zzsecretzz

fail() { echo "::error::$*"; exit 1; }
in_vm() { sudo lxc exec "$vm" -- "$@"; }
setup() { sudo lxc exec "$vm" -- bash /root/setup-staging.sh "$file"; }

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    in_vm journalctl -n 80 --no-pager -u 'alphakolect-pilot-*' -u nginx -u docker || true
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

echo "── a fresh Ubuntu $image machine: 2 processors, 4 GB, 40 GB ──"
sudo snap list lxd >/dev/null 2>&1 || sudo snap install lxd
sudo lxd waitready
sudo lxd init --auto
# Docker on the runner drops forwarded traffic, the new machine's included.
sudo iptables -P FORWARD ACCEPT
sudo lxc launch "ubuntu:$image" "$vm" --vm -c limits.cpu=2 -c limits.memory=4GiB -d root,size=40GiB
ready
in_vm systemctl stop unattended-upgrades apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true
sudo lxc file push -q "$archive" "$vm$file"
sudo lxc file push -q "$archive.sha256" "$vm$file.sha256"
in_vm bash -c "tar -xzOf '$file' release/infrastructure/server/setup-staging.sh >/root/setup-staging.sh"

echo "── it refuses a machine that already serves someone, and changes nothing ──"
refused() { # <words the refusal must carry>
  in_vm touch /root/before
  if setup </dev/null >"$work/refusal" 2>&1; then cat "$work/refusal"; fail "not refused: $1"; fi
  grep -q 'NOT INSTALLED, and nothing was changed' "$work/refusal" && grep -q "$1" "$work/refusal" ||
    { cat "$work/refusal"; fail "refused, but not for: $1"; }
  local changed
  changed=$(in_vm find /etc /opt /usr/local /var/www /var/backups /var/lib/dpkg/status -newer /root/before 2>/dev/null || true)
  [ -z "$changed" ] || fail "something was changed although it refused: $changed"
  echo "refused, nothing changed: $1"
}
for panel in /usr/local/webuzo /usr/local/cpanel /usr/local/psa; do
  in_vm mkdir -p "$panel"
  refused "a control panel or its web server is here: $panel"
  in_vm rmdir "$panel"
done
in_vm systemd-run --quiet --unit=other-web python3 -m http.server 80
sleep 2
refused 'something already answers on port 80 or 443'
in_vm systemctl stop other-web
in_vm install -m 755 /bin/true /usr/local/bin/apache2
refused 'another web server is installed: apache2'
in_vm rm /usr/local/bin/apache2
in_vm mkdir -p /home/someone/public_html
refused 'a site is here: /home/someone/public_html'
in_vm rm -r /home/someone
in_vm mkdir -p /var/www/their-shop
refused 'a site is here: /var/www/their-shop'
in_vm rm -r /var/www

echo "── install ──"
# There is no public name here, so no certificate authority: a certificate of our own is put where the script looks.
in_vm install -d -m 750 /etc/alphakolect-pilot /etc/alphakolect-pilot/tls
in_vm openssl req -x509 -newkey rsa:2048 -nodes -days 60 -subj "/CN=$name" -addext "subjectAltName=DNS:$name" \
  -keyout /etc/alphakolect-pilot/tls/privkey.pem -out /etc/alphakolect-pilot/tls/fullchain.pem 2>/dev/null
# The answers, in the order asked: the name, the alert webhook, the administrator's invented address.
printf '%s\n' "$name" "$webhook" '' | setup 2>&1 | tee "$work/install"

echo "── nothing secret was printed ──"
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
  for unit in backup monitor; do
    in_vm systemctl is-active --quiet "alphakolect-pilot-$unit.timer" || fail "$1: the $unit timer is not running"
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
  curl -skf -o /dev/null --resolve "$name:443:$ip" "https://$name/" || fail "$1: the front page does not load"
  for port in 13000 14000 15436 1025 8025; do
    if curl -s -m 3 -o /dev/null "http://$ip:$port/"; then fail "$1: port $port can be reached from outside"; fi
  done
  echo "$1: the services run, HTTPS serves and signs nobody in, and only 80 and 443 answer"
}
serves "installed"
in_vm curl -sf http://127.0.0.1:8025/api/v1/messages | grep -q 'admin@example.test' ||
  fail "the set-password mail is not in the test inbox"
in_vm bash -c 'ls /var/backups/alphakolect-pilot/*.dump.enc >/dev/null' || fail "there is no backup"
in_vm systemctl start alphakolect-pilot-monitor.service || fail "the monitor cannot look"

echo "── a reboot needs no person ──"
sudo lxc restart "$vm"
ready
sleep 30
serves "after a reboot"

echo "── run again: nothing is asked, and no secret changes ──"
secrets() { in_vm bash -c 'sha256sum /etc/alphakolect-pilot/*.env /etc/alphakolect-pilot/backup.key'; }
before=$(secrets)
setup </dev/null >"$work/again" 2>&1 || { cat "$work/again"; fail "a second run failed"; }
[ "$(secrets)" = "$before" ] || fail "a second run changed a secret or a setting"
serves "after a second run"
