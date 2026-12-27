#!/usr/bin/env bash
# One system account for each service, none of them in the docker group, and each settings file readable by the one
# service it belongs to (docs/operations/STAGING_INSTALL.md). Run as root; safe to run again.
#
#   accounts.sh              make the accounts and folders, and give every settings file its owner
#   accounts.sh --installed  also move a server that ran everything as one account (akpilot): take its units from this
#                            release, restart what runs, and remove that account
#
# Membership of the docker group is root by another name, so no account has it. What has to reach the database's
# container (the backup, continuous recovery, and the monitor's look into the database) is run by root.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
base=${ALPHAKOLECT_HOME:-/opt/alphakolect-pilot}
etc=${ALPHAKOLECT_ETC:-/etc/alphakolect-pilot}
backups=${ALPHAKOLECT_BACKUPS:-/var/backups/alphakolect-pilot}
services="web api jobs relay worker monitor"
units=/etc/systemd/system

[ "$(id -u)" = 0 ] || { echo "FAILED: run it as root" >&2; exit 1; }

for service in $services; do
  id "ak-$service" >/dev/null 2>&1 ||
    useradd --system --user-group --no-create-home --home-dir "$base" --shell /usr/sbin/nologin "ak-$service"
  if id -nG "ak-$service" | grep -qw docker; then gpasswd -d "ak-$service" docker >/dev/null; fi
done

# The names in here are no secret; what is in the files is, and each file says who reads it.
install -d -o root -g root -m 755 "$etc"
install -d -o root -g root -m 700 "$etc/tls"
# Written by the backup, as root; the monitor reads how old the newest one is.
install -d -o root -g ak-monitor -m 750 "$backups"

shopt -s nullglob
for file in "$etc"/*.env; do
  name=${file##*/}
  name=${name%.env}
  case " $services " in
    *" $name "*)
      chown "root:ak-$name" "$file"
      chmod 640 "$file"
      ;;
    # database.env (the owner's and the migrator's passwords), recovery.env and anything unknown: root alone.
    *)
      chown root:root "$file"
      chmod 600 "$file"
      ;;
  esac
done
if [ -e "$etc/backup.key" ]; then
  chown root:root "$etc/backup.key"
  chmod 400 "$etc/backup.key"
fi

[ "${1:-}" = --installed ] || exit 0

# Code a service account could change would be run by the backup, as root.
if id akpilot >/dev/null 2>&1; then
  if id -nG akpilot | grep -qw docker; then gpasswd -d akpilot docker >/dev/null; fi
  [ ! -d "$base" ] || chown -R root:root "$base"
  chown -R root:root "$backups"
  chgrp ak-monitor "$backups"
fi
for unit in "$here"/systemd/*.service "$here"/systemd/*.timer "$here"/systemd/later/*.service "$here"/systemd/later/*.timer; do
  [ ! -e "$units/${unit##*/}" ] || install -m 644 "$unit" "$units/${unit##*/}"
done
systemctl daemon-reload
# A look started under the old account ends first.
systemctl stop alphakolect-pilot-monitor.service 2>/dev/null || true
for service in api web jobs relay worker; do
  systemctl try-restart "alphakolect-pilot-$service" 2>/dev/null || true
done
# What the monitor remembers belonged to the old account; systemd gives the folder to the new one when it next looks.
[ ! -d /var/lib/alphakolect-pilot-monitor ] || chown -R ak-monitor:ak-monitor /var/lib/alphakolect-pilot-monitor
if id akpilot >/dev/null 2>&1; then
  userdel akpilot || { echo "FAILED: akpilot still runs something: ps -u akpilot" >&2; exit 1; }
fi
echo "every service has its own account; none is in the docker group"
