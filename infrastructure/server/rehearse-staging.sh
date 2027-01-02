#!/usr/bin/env bash
# CI ONLY (.github/workflows/staging-install.yml). On a fresh Ubuntu virtual machine of the size staging asks for: the
# install script refuses a machine that already serves someone, changing nothing; then installs from a release archive.
# On that one installed server: no service's account can use Docker or read another's secrets; the deletion and the
# restriction stay off; an alert arrives; the release is changed and rolled back; the script fails when the web app does
# not answer; it survives a reboot; it runs again without changing a secret; a server set up with one shared account is
# moved to separate ones; and its encrypted backup is restored on another machine and compared. Synthetic data only.
#
#   rehearse-staging.sh <release archive> <Ubuntu version> <a second release archive>
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "the staging rehearsal changes this machine: it runs only in GitHub Actions" >&2; exit 1; }

archive=$(realpath "${1:?the release archive}")
image=${2:?the Ubuntu version}
next=$(realpath "${3:?a second release archive}")
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/staging.XXXXXX")
vm=staging
name=staging.pilot.test
file=/root/$(basename "$archive")
# Never printed by the script: searched for in everything it prints.
# The query carries the mark; the stand-in that receives alerts looks at the path only.
webhook='http://127.0.0.1:18099/hook?zzsecretzz'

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

current=/opt/alphakolect-pilot/current
node=/opt/alphakolect-pilot/tools/node/bin/node
sql() { in_vm docker exec -i alphakolect-pilot-postgres psql -XqAt -v ON_ERROR_STOP=1 -U alphakolect -d alphakolect -c "$1"; }

# Nothing receives alerts yet, so a look that finds anything fails. In the week from the first working day of each month
# there is one thing to find on a sound server: the reminder of the monthly clean-up. That alone is let through, and only
# when the database says it is due.
if ! in_vm systemctl start alphakolect-pilot-monitor.service; then
  look_id=$(in_vm systemctl show alphakolect-pilot-monitor.service --property InvocationID --value)
  found=$(in_vm journalctl "_SYSTEMD_INVOCATION_ID=$look_id" -o cat --no-pager | grep '^problem: ' || true)
  [ "$found" = 'problem: the scheduled task jobs.purge_reminder_state asks for a person' ] ||
    fail "the monitor cannot look, or found a fault: ${found:-it named none}"
  [ "$(sql 'SELECT due FROM jobs.purge_reminder_state()')" = t ] || fail "the monthly reminder came when it was not due"
  echo "the monitor looks, and has only the monthly clean-up to tell"
fi

# Each service is its own account: it can read its own settings and nothing else's, and cannot use Docker.
isolated() {
  # shellcheck disable=SC2016 # expanded inside the machine
  in_vm bash -euc '
    cd /etc/alphakolect-pilot
    denied() { local who=$1; shift; if runuser -u "$who" -- "$@" >/dev/null 2>&1; then echo "$who could: $*"; exit 1; fi; }
    for service in web api jobs relay worker monitor; do
      user=ak-$service
      if id -nG "$user" | grep -qw docker; then echo "$user is in the docker group"; exit 1; fi
      denied "$user" test -r /var/run/docker.sock
      denied "$user" test -w /var/run/docker.sock
      denied "$user" docker ps
      for file in *.env backup.key; do
        if [ "$file" = "$service.env" ]; then
          runuser -u "$user" -- cat "$file" >/dev/null
        else
          denied "$user" cat "$PWD/$file"
        fi
      done
    done
    # The processes that are running, not only the accounts.
    docker_group=$(getent group docker | cut -d: -f3)
    for service in web api jobs relay; do
      pid=$(systemctl show "alphakolect-pilot-$service" --property MainPID --value)
      [ "$(stat -c %U "/proc/$pid")" = "ak-$service" ] || { echo "$service does not run as ak-$service"; exit 1; }
      if awk "/^Groups:/" "/proc/$pid/status" | grep -qw "$docker_group"; then echo "$service holds the docker group"; exit 1; fi
    done
    for other in web jobs relay; do
      pid=$(systemctl show "alphakolect-pilot-$other" --property MainPID --value)
      denied ak-api cat "/proc/$pid/environ"
    done
    pid=$(systemctl show alphakolect-pilot-api --property MainPID --value)
    denied ak-web cat "/proc/$pid/environ"
    if id akpilot >/dev/null 2>&1; then echo "the shared account exists"; exit 1; fi'
  echo "$1: every service has its own account, reads only its own settings, and cannot use Docker"
}
isolated "installed"

echo "── scheduled work: closing tickets runs; deleting, restricting and automatic invoicing are off ──"
switches=$(sql "SELECT string_agg(task || '=' || enabled::text, ' ' ORDER BY task) FROM jobs.task_catalog
  WHERE task IN ('billing.restrict_overdue', 'support.close_resolved', 'support.purge_closed')")
[ "$switches" = 'billing.restrict_overdue=false support.close_resolved=true support.purge_closed=false' ] ||
  fail "the task switches are: $switches"
if [ "$(sql "SELECT to_regclass('billing.automatic_issuing') IS NOT NULL")" = t ]; then
  [ "$(sql "SELECT count(*) FROM billing.automatic_issuing WHERE enabled")" = 0 ] || fail "automatic invoicing is on"
fi
for _ in $(seq 1 60); do
  ran=$(sql "SELECT last_run_at IS NOT NULL AND consecutive_failures = 0 FROM jobs.schedules
    WHERE task = 'support.close_resolved'")
  [ "$ran" = t ] && break
  sleep 2
done
[ "$ran" = t ] || fail "support.close_resolved has not run cleanly"
[ "$(sql "SELECT last_run_at IS NULL FROM jobs.schedules WHERE task = 'support.purge_closed'")" = t ] ||
  fail "the ticket deletion ran"

echo "── an alert reaches its destination ──"
sudo lxc file push -q "$here/rehearse-alert-sink.mjs" "$vm/root/rehearse-alert-sink.mjs"
in_vm install -d /root/sink
in_vm systemd-run --quiet --unit=alert-sink "$node" /root/rehearse-alert-sink.mjs /root/sink no-web
sleep 2
# systemd refuses a sixth start of one unit within ten seconds, which looks by hand and the timer's own can reach on a
# fast machine. The count is cleared before each; a unit that is not loaded has none to clear.
look() {
  in_vm systemctl reset-failed alphakolect-pilot-monitor.service 2>/dev/null || true
  in_vm systemctl start alphakolect-pilot-monitor.service || fail "the monitor cannot look"
}
look
in_vm grep -q '"database":{' /run/alphakolect-pilot-facts/database.json || fail "the monitor was not told what the database says"
in_vm systemctl stop alphakolect-pilot-web
for _ in 1 2 3 4; do look; sleep 2; done
in_vm grep -q 'alphakolect-pilot-web' /root/sink/webhook.txt || fail "no alert arrived for a stopped web app"
in_vm systemctl start alphakolect-pilot-web
sleep 5
look
echo "the alert for the stopped web app arrived"
in_vm systemctl stop alert-sink

echo "── another release, and back ──"
sudo lxc file push -q "$next" "$vm/root/$(basename "$next")"
sudo lxc file push -q "$next.sha256" "$vm/root/$(basename "$next").sha256"
releases() { in_vm bash "$current/infrastructure/server/releases.sh" "$@"; }
releases install "/root/$(basename "$next")"
releases activate rehearsal-next
serves "on the second release"
releases rollback
[ "$(in_vm readlink "$current")" = /opt/alphakolect-pilot/releases/rehearsal ] || fail "the rollback did not return"
serves "after the rollback"

echo "── a name that does not pass is found by the test service, and no real certificate is asked for ──"
# A certbot of the rehearsal's own, ahead of the real one, writes down what it was asked and refuses.
in_vm bash -euc '
  cat >/usr/local/bin/certbot <<\CERTBOT
#!/bin/sh
echo "$*" >>/root/certbot-asked
case "$*" in *--dry-run*) [ -e /root/name-is-wrong ] && exit 1; exit 0 ;; esac
exit 1
CERTBOT
  chmod 755 /usr/local/bin/certbot
  mkdir /root/aside
  mv /etc/alphakolect-pilot/tls/*.pem /etc/nginx/sites-enabled/zz-alphakolect-pilot /root/aside/
  touch /root/name-is-wrong'
asked() { # <what it must say>
  if printf '%s\n' yes ops@example.test | setup >"$work/certificate" 2>&1; then
    cat "$work/certificate"
    fail "it went on without a certificate"
  fi
  grep -q "$1" "$work/certificate" || { cat "$work/certificate"; fail "it failed for another reason"; }
}
asked 'nothing is used up'
asked 'nothing is used up'
[ "$(in_vm grep -c -- --dry-run /root/certbot-asked)" = 2 ] && [ "$(in_vm grep -c '' /root/certbot-asked)" = 2 ] ||
  fail "a real certificate was asked for although the test failed"
in_vm rm /root/name-is-wrong /root/certbot-asked
asked 'no certificate: check'
[ "$(in_vm head -n 1 /root/certbot-asked | grep -c -- --dry-run)" = 1 ] && [ "$(in_vm grep -c '' /root/certbot-asked)" = 2 ] &&
  [ "$(in_vm tail -n 1 /root/certbot-asked | grep -c -- --dry-run)" = 0 ] || fail "the real certificate is not asked for after the test"
in_vm bash -euc '
  rm /usr/local/bin/certbot /etc/nginx/sites-enabled/zz-alphakolect-pilot
  mv /root/aside/*.pem /etc/alphakolect-pilot/tls/
  mv /root/aside/zz-alphakolect-pilot /etc/nginx/sites-enabled/
  systemctl reload nginx'
serves "after the certificate rehearsal"

echo "── a web app that does not answer fails the installation ──"
in_vm bash -euc '
  install -d /etc/systemd/system/alphakolect-pilot-web.service.d
  printf "[Service]\nExecStart=\nExecStart=/bin/sleep 3600\n" >/etc/systemd/system/alphakolect-pilot-web.service.d/broken.conf
  systemctl daemon-reload
  systemctl stop alphakolect-pilot-web'
if setup </dev/null >"$work/broken" 2>&1; then cat "$work/broken"; fail "it reported success with no web app"; fi
grep -q 'FAILED: the web app does not answer' "$work/broken" || { cat "$work/broken"; fail "it failed for another reason"; }
if grep -q 'Staging runs' "$work/broken"; then fail "it said staging runs"; fi
in_vm bash -euc '
  rm -r /etc/systemd/system/alphakolect-pilot-web.service.d
  systemctl daemon-reload
  systemctl restart alphakolect-pilot-web'
echo "refused to call it done while the web app did not answer"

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
isolated "after a second run"

echo "── a server set up with one shared account is moved to separate ones ──"
in_vm bash -euc '
  useradd --system --no-create-home --shell /usr/sbin/nologin akpilot
  usermod -aG docker akpilot
  chown root:akpilot /etc/alphakolect-pilot/*.env /etc/alphakolect-pilot/backup.key
  chmod 640 /etc/alphakolect-pilot/*.env /etc/alphakolect-pilot/backup.key
  chown -R akpilot:akpilot /var/backups/alphakolect-pilot
  sed -i "s/^User=ak-.*/User=akpilot/; s/^Group=ak-.*/Group=akpilot/" /etc/systemd/system/alphakolect-pilot-*.service
  systemctl daemon-reload
  systemctl restart alphakolect-pilot-{api,web,jobs,relay}'
in_vm bash "$current/infrastructure/server/accounts.sh" --installed
sleep 10
serves "after moving to separate accounts"
isolated "after moving to separate accounts"

echo "── the encrypted backup, taken to another machine and restored there ──"
in_vm bash -euc '
  systemctl stop alphakolect-pilot-{jobs,relay,api,web} alphakolect-pilot-monitor.timer
  cd /opt/alphakolect-pilot/current
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  export PATH=/opt/alphakolect-pilot/tools/node/bin:$PATH
  (cd apps/api && GITHUB_ACTIONS=true node --import tsx ../../packages/db/test/support/rehearsal-seed.ts)
  export ALPHAKOLECT_COMPOSE_FILE=$PWD/infrastructure/server/compose.yaml
  export ALPHAKOLECT_COMPOSE_ENV_FILE=/etc/alphakolect-pilot/database.env
  export ALPHAKOLECT_BACKUP_KEY_FILE=/etc/alphakolect-pilot/backup.key
  node infrastructure/ops/fingerprint.mjs --database alphakolect --out /root/source.fp
  rm -rf /root/away && node infrastructure/ops/backup.mjs --out /root/away
  if grep -a -q "Synthetic Customer" /root/away/*.dump.enc; then echo "the backup holds readable records"; exit 1; fi'
mkdir -p "$work/away"
for file in $(in_vm ls /root/away); do sudo lxc file pull -q "$vm/root/away/$file" "$work/away/$file"; done
sudo lxc file pull -q "$vm/root/source.fp" "$work/source.fp"
sudo lxc file pull -q "$vm/etc/alphakolect-pilot/backup.key" "$work/backup.key"
sudo chown -R "$(id -u)" "$work/away" "$work/source.fp" "$work/backup.key"
# Elsewhere: this runner, with its own database, its own passwords, and only what was carried over.
node "$here/make-secrets.mjs" database --out "$work/elsewhere.env" >/dev/null
export ALPHAKOLECT_COMPOSE_FILE=$here/compose.yaml ALPHAKOLECT_COMPOSE_ENV_FILE=$work/elsewhere.env \
  ALPHAKOLECT_BACKUP_KEY_FILE=$work/backup.key
docker compose --env-file "$work/elsewhere.env" -f "$here/compose.yaml" up -d --wait
node "$here/../ops/restore.mjs" --file "$(ls "$work"/away/*.dump.enc)" --database alphakolect_restore
node "$here/../ops/fingerprint.mjs" --database alphakolect_restore --out "$work/restored.fp"
node "$here/../ops/fingerprint.mjs" --compare "$work/source.fp" --with "$work/restored.fp"
echo "restored elsewhere: every table, balances included, is as on the server"
