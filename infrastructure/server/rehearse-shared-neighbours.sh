#!/usr/bin/env bash
# CI ONLY, inside the throwaway AlmaLinux 9 machine of rehearse-shared.sh: the other people a shared server serves, and
# a record of them to compare with later. A panel's nginx with its own configuration folder in front of Apache with PHP
# and MariaDB, a PostgreSQL 13, programs on 3000 and 3001, a mail service, firewalld, and memory in use up to about
# 900 MB. Everything is invented.
#
#   rehearse-shared-neighbours.sh start <name> <address>   make them
#   rehearse-shared-neighbours.sh state                    print what they answer and how they are set
set -Eeuo pipefail
trap 'echo "neighbours: line $LINENO failed: $BASH_COMMAND" >&2' ERR
[ "${ALPHAKOLECT_THROWAWAY:-}" = yes ] || { echo "this changes the machine: only in the CI virtual machine" >&2; exit 1; }

units="panel-nginx httpd php-fpm mariadb postgresql postfix neighbour-3000 neighbour-3001 neighbour-memory firewalld"

start() {
  local name=$1 address=$2 port more
  if [ "$(awk '/^SwapTotal/ {print $2}' /proc/meminfo)" -lt 1500000 ]; then
    dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    echo '/swapfile none swap defaults 0 0' >>/etc/fstab
  fi
  dnf install -y -q firewalld nginx httpd php php-fpm php-mysqlnd mariadb-server postgresql-server postfix \
    python3 curl tar xz openssl policycoreutils-python-utils rpm-build >/dev/null

  systemctl enable --now firewalld >/dev/null 2>&1
  firewall-cmd -q --permanent --add-service=http
  firewall-cmd -q --permanent --add-service=https
  firewall-cmd -q --permanent --add-port=8080/tcp
  firewall-cmd -q --reload

  systemctl enable --now mariadb >/dev/null 2>&1
  mysql -e "CREATE DATABASE shop; CREATE TABLE shop.items (name text); INSERT INTO shop.items VALUES ('neighbour-row');
    CREATE USER shop@localhost IDENTIFIED BY 'invented'; GRANT SELECT ON shop.* TO shop@localhost"
  cat >/var/www/html/index.php <<'PHP'
<?php echo (new mysqli('localhost', 'shop', 'invented', 'shop'))->query('SELECT name FROM items')->fetch_row()[0], "\n";
PHP
  sed -i 's/^Listen 80$/Listen 8080/' /etc/httpd/conf/httpd.conf
  if selinuxenabled 2>/dev/null; then
    setsebool -P httpd_can_network_connect=1 httpd_can_network_connect_db=1
  fi
  systemctl enable --now php-fpm httpd >/dev/null 2>&1

  # The panel's own web server: the system's program with a configuration folder of its own.
  install -d /srv/panel/conf.d
  cat >/srv/panel/nginx.conf <<NGINX
user nginx;
worker_processes 1;
pid /run/panel-nginx.pid;
events { worker_connections 256; }
http {
  server_names_hash_bucket_size 64;
  server {
    listen 80 default_server;
    location / { proxy_pass http://127.0.0.1:8080; }
  }
  server {
    listen 80;
    server_name shop.test;
    location / { proxy_pass http://127.0.0.1:3000; }
  }
  include /srv/panel/conf.d/*.conf;
}
NGINX
  printf '#!/bin/sh\nexec /usr/sbin/nginx -c /srv/panel/nginx.conf "$@"\n' >/usr/local/bin/panel-nginx
  chmod 755 /usr/local/bin/panel-nginx
  cat >/etc/systemd/system/panel-nginx.service <<'UNIT'
[Unit]
After=network.target
[Service]
Type=forking
PIDFile=/run/panel-nginx.pid
ExecStart=/usr/local/bin/panel-nginx
ExecReload=/usr/local/bin/panel-nginx -s reload
[Install]
WantedBy=multi-user.target
UNIT

  postgresql-setup --initdb >/dev/null
  systemctl enable --now postgresql >/dev/null 2>&1
  # Mail to anywhere else is held in the queue: the invented people's links are read from there.
  postconf -e smtpd_tls_security_level=none defer_transports=smtp
  systemctl enable --now postfix >/dev/null 2>&1

  for port in 3000 3001; do
    install -d "/srv/neighbour-$port"
    echo "neighbour on $port" >"/srv/neighbour-$port/index.html"
    printf '[Service]\nExecStart=/usr/bin/python3 -m http.server %s --bind 127.0.0.1 --directory /srv/neighbour-%s\n[Install]\nWantedBy=multi-user.target\n' \
      "$port" "$port" >"/etc/systemd/system/neighbour-$port.service"
  done
  systemctl daemon-reload
  systemctl enable --now panel-nginx neighbour-3000 neighbour-3001 >/dev/null 2>&1

  # The name, and a certificate of our own: there is no certificate authority for it.
  echo "$address $name" >>/etc/hosts
  install -d -m 700 /root/tls
  openssl req -x509 -newkey rsa:2048 -nodes -days 60 -subj "/CN=$name" -addext "subjectAltName=DNS:$name" \
    -keyout /root/tls/key.pem -out /root/tls/cert.pem 2>/dev/null

  # A package of theirs that Docker's would have to replace with a newer one: built here, installed only for the
  # rehearsal of that refusal.
  # Docker's packages ask for container-selinux at any version, and it asks for a newer selinux-policy than this
  # (38.1.84 or later). Not older than 38.1.29: rsyslog and firewalld, which are here, conflict with those.
  printf '%s\n' 'Name: selinux-policy' 'Version: 38.1.80' 'Release: 1' 'Summary: stand-in' 'License: MIT' \
    'BuildArch: noarch' '%description' 'stand-in' '%files' >/root/old.spec
  rpmbuild -bb --define '_topdir /root/rpm' /root/old.spec >/dev/null 2>&1
  cp /root/rpm/RPMS/noarch/selinux-policy-38.1.80-1.noarch.rpm /root/old.rpm
  rpm -qa --qf '%{NAME}\n' | sed '/^gpg-pubkey$/d' | sort -u >/root/their-packages
  # Another vendor's signing key, made for this rehearsal and thrown away with the machine.
  local keys
  keys=$(mktemp -d)
  GNUPGHOME=$keys gpg --batch --quiet --pinentry-mode loopback --passphrase '' \
    --quick-generate-key 'Neighbour Vendor <vendor@example.test>' rsa2048 sign never 2>/dev/null
  GNUPGHOME=$keys gpg --batch --armor --export >/root/their-vendor.key
  rm -rf "$keys"
  rpm --import /root/their-vendor.key
  # Signing keys are all called gpg-pubkey: theirs are kept by their full names.
  rpm -qa 'gpg-pubkey*' | sort >/root/their-keys

  sleep 5
  more=$((900 - $(awk '/^MemTotal/ {t = $2} /^MemAvailable/ {a = $2} END {print int((t - a) / 1024)}' /proc/meminfo)))
  if [ "$more" -gt 0 ]; then
    cat >/etc/systemd/system/neighbour-memory.service <<UNIT
[Service]
ExecStart=/usr/bin/python3 -c "import time; h = bytearray($more * 1048576); h[::4096] = b'x' * len(h[::4096]); time.sleep(10**9)"
[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload
    systemctl enable --now neighbour-memory >/dev/null 2>&1
    sleep 5
  fi
}

# What must be the same before, during and after: what they answer, how they are set, and that none was restarted.
state() {
  local port unit
  for port in 80 8080 3000 3001; do echo "port $port: $(curl -s -m 10 "http://127.0.0.1:$port/" || echo 'NO ANSWER')"; done
  echo "postgresql: $(runuser -u postgres -- psql -XqAt -c 'SELECT 13' 2>&1)"
  echo "mariadb: $(mysql -N -e 'SELECT name FROM shop.items' 2>&1)"
  echo "mail: $(timeout 10 bash -c 'exec 3<>/dev/tcp/127.0.0.1/25; head -c 3 <&3' || echo 'NO ANSWER')"
  for unit in $units; do
    systemctl cat "$unit" >/dev/null 2>&1 || continue
    echo "$unit: $(systemctl is-active "$unit") since $(systemctl show "$unit" --property ActiveEnterTimestampMonotonic --value)"
  done
  # Their settings, ours apart.
  find /etc/nginx /srv/panel /etc/httpd /etc/php.ini /etc/php.d /etc/php-fpm.conf /etc/php-fpm.d /etc/my.cnf /etc/my.cnf.d \
    /etc/postfix /var/lib/pgsql/data/postgresql.conf /var/lib/pgsql/data/pg_hba.conf /etc/firewalld -type f \
    ! -path /srv/panel/conf.d/alphakolect.conf \
    ! -path /etc/firewalld/zones/docker.xml ! -path /etc/firewalld/policies/docker-forwarding.xml -print0 | sort -z | xargs -0 sha256sum
  echo "site with a name: $(curl -s -m 10 -H 'Host: shop.test' http://127.0.0.1/ || echo 'NO ANSWER')"
  # Each package that is theirs, at its version: none upgraded or removed.
  xargs rpm -q </root/their-packages | sort
  # Each signing key that is theirs is still trusted. A new one is not looked for here.
  xargs rpm -q </root/their-keys | sort
  echo "selinux: $(getenforce) | $(sha256sum /etc/selinux/config 2>/dev/null | cut -c1-64 || true) | $(grubby --info=DEFAULT | sed -n 's/^args=//p')"
  echo "public zone: $(firewall-cmd --zone=public --list-services) | $(firewall-cmd --zone=public --list-ports)"
}

case "${1:-}" in
  start) start "${2:?the name}" "${3:?the address}" ;;
  state) state ;;
  *) echo "use: start <name> <address> | state" >&2; exit 1 ;;
esac
