#!/usr/bin/env bash
# Installs AlphaKolect on a SHARED AlmaLinux 9 server, one that already serves others
# (docs/operations/SHARED_SERVER_INSTALL.md). It is not setup-staging.sh, which is for a machine of its own.
#
#   sudo bash setup-shared.sh check     <settings> [<release archive>]   look only; changes nothing
#   sudo bash setup-shared.sh install   <settings> <release archive>     install; takes over no public name
#   sudo bash setup-shared.sh upgrade   <settings> <release archive>     back up, migrate, change release, keep two
#   sudo bash setup-shared.sh publish   <settings>                       answer for the public name
#   sudo bash setup-shared.sh unpublish <settings>                       stop answering for it
#   sudo bash setup-shared.sh uninstall <settings> [--delete-data]       remove what was added
#
# It never stops, edits, restarts or removes another program, site or database. To the web server already there it adds
# one file of its own, and only ever asks it to test its configuration and to reload.
set -euo pipefail

fail() { echo "FAILED: $*" >&2; exit 1; }
step() { echo; echo "── $* ──"; }

command=${1:-}
settings=${2:-}
case "$command" in check | install | upgrade | publish | unpublish | uninstall) ;; *)
  fail "use: setup-shared.sh check|install|upgrade|publish|unpublish|uninstall <settings> [...]" ;;
esac
[ -f "$settings" ] || fail "there is no settings file: $settings"
settings=$(realpath "$settings")

# The file is read line by line, never run.
setting() { # <name> [<default>]
  local value
  value=$(sed -n "s/^$1=//p" "$settings" | tail -n 1)
  printf '%s' "${value:-${2:-}}"
}

host=$(setting HOST_NAME)
address=$(setting SERVER_ADDRESS)
listen_address=$(setting LISTEN_ADDRESS)
nginx_bin=$(setting NGINX_BIN /usr/sbin/nginx)
nginx_conf=$(setting NGINX_CONF_DIR /etc/nginx/conf.d)
nginx_logs=$(setting NGINX_LOG_DIR /var/log/nginx)
nginx_reload=$(setting NGINX_RELOAD)
tls_cert=$(setting TLS_CERT)
tls_key=$(setting TLS_KEY)
mail_settings=$(setting MAIL_SETTINGS)
admin=$(setting ADMIN_EMAIL)
# Public sign-up has no check against robots yet, so it is closed unless the owner opens it.
sign_up=$(setting SIGN_UP closed)
home=$(setting HOME_DIR /opt/alphakolect-pilot)
etc=$(setting SETTINGS_DIR /etc/alphakolect-pilot)
backups=$(setting BACKUP_DIR /var/backups/alphakolect-pilot)
web_port=$(setting WEB_PORT 13000)
db_port=$(setting DB_PORT 15436)
# The web application is built with the API's address in it (web.env.example): this one is not a setting.
api_port=14000

node=$home/tools/node/bin/node
marker=$etc/installed-by-setup-shared
site=$nginx_conf/alphakolect.conf
docker_repo=/etc/yum.repos.d/docker-ce.repo
services="api web jobs relay"
docker_packages="docker-ce docker-ce-cli containerd.io docker-compose-plugin"
docker_packages_url=https://download.docker.com/linux/centos/9/x86_64/stable
# Where Docker keeps the database (the project and volume names are compose.yaml's).
database_volume=alphakolect-pilot_pilot-postgres16-data
docker_volumes=/var/lib/docker/volumes
# Docker's own entries in the firewall's permanent settings.
firewall_files="zones/docker.xml policies/docker-forwarding.xml"

# The runtime that was rehearsed, and no other: its version and the SHA-256 of its archive, from nodejs.org.
node_version=24.24.0
node_sha256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17

# What the machine has to have free beside its neighbours, from the measured rehearsal.
need_available_mb=900
need_swap_mb=1000

# Room on disk for two releases (the current and the one before), Docker and the database image, Node, a week of
# backups and something to spare. A release is measured from the archive's own list, which runs nothing from it.
need_disk_mb() { # [<archive>]
  local one=1000
  if [ -n "${1:-}" ] && [ -f "$1" ]; then
    one=$(tar -tzvf "$1" | awk '{s += $3} END {print int(s / 1048576) + 1}')
  fi
  echo $((2 * one + 1100 + 200 + 700 + 500))
}

# ── Looking ─────────────────────────────────────────────────────────────────────────────────────────────────────
problems=()
refuse() { problems+=("$1"); }
meminfo() { awk -v k="$1:" '$1 == k {print int($2 / 1024)}' /proc/meminfo; }
installed_here() { [ -f "$marker" ]; }
# Left by an uninstall that kept the records: whose folders these are.
kept_marker=$etc/records-kept-by-setup-shared
recorded() { sed -n "s/^$1=//p" "$marker" 2>/dev/null | tail -n 1; }
# SELinux as it runs now, and as the next boot will have it. This script reads both and never writes either.
selinux_now() { getenforce 2>/dev/null | tr '[:upper:]' '[:lower:]' || echo disabled; }
selinux_boot_arguments() { grubby --info=DEFAULT 2>/dev/null | sed -n 's/^args=//p' | tr -d '"'; }
selinux_next_boot() {
  local arguments
  arguments=" $(selinux_boot_arguments) "
  case "$arguments" in
    *" selinux=0 "*) echo disabled ;;
    *" enforcing=0 "*) echo permissive ;;
    *) sed -n 's/^SELINUX=//p' /etc/selinux/config 2>/dev/null | tail -n 1 ;;
  esac
}
# The setting file and the default boot entry, as one line to compare.
selinux_files() {
  echo "$(sha256sum /etc/selinux/config 2>/dev/null | cut -c1-64) $(selinux_boot_arguments | tr ' ' '\n' | grep -E '^(selinux|enforcing)=' | tr '\n' ' ')"
}

# Folders this script creates and later removes: a name of its own, two levels down, with no way round in it.
look_at_the_folders() {
  local path
  for path in "$home" "$etc" "$backups"; do
    [[ $path =~ ^/[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)+$ ]] && ! [[ $path/ == */./* || $path/ == */../* ]] ||
      refuse "not a folder of its own: $path"
  done
  [[ $home != "$etc" && $home != "$backups" && $etc != "$backups" ]] || refuse "the three folders must differ"
}

look_at_the_settings() {
  [[ $host =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || refuse "HOST_NAME is not a host name"
  [[ $address =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || refuse "SERVER_ADDRESS is not an IPv4 address"
  [ -z "$listen_address" ] || [[ $listen_address =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] ||
    refuse "LISTEN_ADDRESS is not an IPv4 address"
  [[ $admin =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || refuse "ADMIN_EMAIL is not an email address"
  look_at_the_folders
  [[ $sign_up == closed || $sign_up == open ]] || refuse "SIGN_UP is closed or open"
  [[ $web_port =~ ^[0-9]{2,5}$ && $db_port =~ ^[0-9]{2,5}$ ]] || refuse "WEB_PORT and DB_PORT are port numbers"
  if [ ! -f "$mail_settings" ]; then
    refuse "MAIL_SETTINGS names no file: real mail settings are required"
  else
    grep -qE '^SMTP_URL=smtps?://.+' "$mail_settings" || refuse "the mail settings have no SMTP_URL"
    grep -qE '^MAIL_FROM=.+@.+' "$mail_settings" || refuse "the mail settings have no MAIL_FROM"
  fi
}

look_at_the_machine() {
  [ "$(id -u)" = 0 ] || refuse "run it as root"
  [ "$(uname -m)" = x86_64 ] || refuse "the processor is $(uname -m), and the release is built for x86_64"
  local id version
  id=$(. /etc/os-release && echo "$ID")
  version=$(. /etc/os-release && echo "$VERSION_ID")
  [[ $id =~ ^(almalinux|rocky|rhel)$ && $version == 9* ]] || refuse "this is $id $version; it is made for AlmaLinux 9"
  [ "$(nproc)" -ge 2 ] || refuse "there is $(nproc) processor; 2 are needed"
  local tool
  for tool in tar xz curl openssl sha256sum ss getent iptables systemctl; do
    command -v "$tool" >/dev/null 2>&1 || refuse "the program $tool is not installed"
  done
  installed_here && return 0
  local available swap free need parent=$home
  available=$(meminfo MemAvailable)
  [ "$available" -ge "$need_available_mb" ] ||
    refuse "only $available MB of memory is free; $need_available_mb MB is needed beside what runs already"
  swap=$(meminfo SwapTotal)
  [ "$swap" -ge "$need_swap_mb" ] || refuse "there is $swap MB of swap; $need_swap_mb MB is needed"
  while [ ! -d "$parent" ]; do parent=$(dirname "$parent"); done
  free=$(df -BM --output=avail "$parent" | tail -n 1 | tr -dc 0-9)
  need=$(need_disk_mb "${1:-}")
  [ "$free" -ge "$need" ] || refuse "only $free MB of disk is free; $need MB is needed"
}

look_for_others() {
  local port name
  if ! installed_here; then
    for port in "$web_port" "$api_port" "$db_port"; do
      [ -z "$(ss -ltnH "( sport = :$port )")" ] || refuse "port $port is in use"
    done
    command -v docker >/dev/null 2>&1 && refuse "Docker is here already and was not put here by this script"
    for name in containerd runc podman-docker; do
      rpm -q "$name" >/dev/null 2>&1 && refuse "the package $name is installed: Docker's packages would replace it"
    done
    [ "$(sysctl -n net.ipv4.ip_forward)" = 0 ] ||
      refuse "this machine forwards traffic already (ip_forward=1), and Docker sets the forwarding policy to DROP"
    for name in "$home" "$site"; do
      [ ! -e "$name" ] || refuse "$name exists and was not put there by this script"
    done
    # --delete-data removes these two whole: one that holds somebody's files is refused now.
    local key
    for key in settings_dir:"$etc" backup_dir:"$backups"; do
      [ ! -e "${key#*:}" ] || grep -qxF "${key%%:*}=${key#*:}" "$kept_marker" 2>/dev/null ||
        refuse "${key#*:} exists and was not put there by this script"
    done
    for name in api web jobs relay backup monitor; do
      [ ! -e "/etc/systemd/system/alphakolect-pilot-$name.service" ] || refuse "a service of this name exists: $name"
    done
  fi
  if [ ! -x "$nginx_bin" ]; then
    refuse "NGINX_BIN is not a program: $nginx_bin"
    return 0
  fi
  [ -d "$nginx_conf" ] || refuse "NGINX_CONF_DIR is not a folder: $nginx_conf"
  "$nginx_bin" -t >/dev/null 2>&1 || refuse "the web server's configuration does not pass its own test now"
  local whole
  whole=$("$nginx_bin" -T 2>/dev/null || true)
  # A name another file answers for is not ours to take: nginx only warns, and the first file it reads wins.
  local others
  others=$(files_answering_for "$host" <<<"$whole" | sort -u | tr '\n' ' ')
  [ -z "$others" ] || refuse "the web server already answers for $host, in: $others"
  if installed_here && [ "$(recorded host_name)" != "$host" ]; then
    refuse "HOST_NAME is $host, and this was installed for $(recorded host_name)"
  fi
  # A site that listens on one address is preferred to one that listens on all of them.
  if [ -z "$listen_address" ] && grep -qE '^[[:space:]]*listen[[:space:]]+([0-9]{1,3}\.){3}[0-9]{1,3}:' <<<"$whole" &&
    grep -qE "^[[:space:]]*listen[[:space:]]+${address//./\\.}:" <<<"$whole"; then
    refuse "the web server listens on the address itself: set LISTEN_ADDRESS=$address"
  fi
  if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce)" = Enforcing ] &&
    ! getsebool httpd_can_network_connect 2>/dev/null | grep -q ' on$'; then
    refuse "SELinux keeps the web server from reaching the application (httpd_can_network_connect is off); the owner of
    the server decides whether to set it: setsebool -P httpd_can_network_connect 1"
  fi
}

# From "nginx -T" on stdin: every file, ours apart, with a server_name of this name.
files_answering_for() { # <name>
  awk -v host="$1" -v ours="$site" '
    /^# configuration file / { file = $4; sub(/:$/, "", file); inside = 0; next }
    { line = $0; sub(/#.*/, "", line) }
    line ~ /(^|[;{}[:space:]])server_name([[:space:]]|$)/ { inside = 1; sub(/.*server_name/, "", line) }
    inside {
      end = index(line, ";")
      if (end) line = substr(line, 1, end - 1)
      n = split(tolower(line), word, /[[:space:]]+/)
      for (i = 1; i <= n; i++) {
        value = word[i]
        gsub(/["\047]/, "", value)
        if ((value == host || value == "." host) && file != ours) print file
      }
      if (end) inside = 0
    }'
}

look_at_selinux() {
  if [ ! -f /etc/selinux/config ]; then
    refuse "there is no /etc/selinux/config: a package installed later could bring one that enforces at the next boot,
    over a disk never labelled. The owner of the server writes the file first, saying what SELinux is to be"
    return 0
  fi
  command -v grubby >/dev/null 2>&1 || { refuse "grubby is not installed: the default boot entry cannot be read"; return 0; }
  [ "$(selinux_now)" = "$(selinux_next_boot)" ] ||
    refuse "SELinux is $(selinux_now) now and will be $(selinux_next_boot) after the next boot: the owner of the server
    settles that first"
}

# What dnf would do, asked before anything is changed. Docker's packages may only be added: one already here that they
# would upgrade, downgrade, replace or remove is the server owner's to deal with first.
look_at_packages() {
  command -v docker >/dev/null 2>&1 && return 0
  local plan changed
  # shellcheck disable=SC2086 # one package name a word
  plan=$(LC_ALL=C dnf --repofrompath="ak-docker-check,$docker_packages_url" --setopt=ak-docker-check.gpgcheck=0 \
    --assumeno install $docker_packages 2>&1 || true)
  if ! grep -q '^Transaction Summary' <<<"$plan"; then
    refuse "dnf cannot say what installing Docker would do: $(tail -n 3 <<<"$plan" | tr '\n' ' ')"
    return 0
  fi
  changed=$(awk '
    /^Transaction Summary/ { exit }
    /^[A-Z].*:$/ { other = ($0 !~ /^Installing( dependencies| weak dependencies)?:$/); next }
    /^ +replacing / { print $2 }
    other && /^ [^ ]/ { print $1 }' <<<"$plan" | sort -u | tr '\n' ' ')
  [ -z "$changed" ] || refuse "installing Docker would also upgrade, downgrade, replace or remove: ${changed% }. The owner
    of the server updates these first, as a decision of their own"
}
installed_versions() { rpm -qa --qf '%{NAME} %{VERSION}-%{RELEASE}.%{ARCH}\n' | sort; }
# rpm lists every trusted signing key as a package named gpg-pubkey: they are told apart by their full names.
signing_keys() { rpm -qa 'gpg-pubkey*' | sort; }

look_at_the_name() {
  getent ahostsv4 "$host" | awk '{print $1}' | grep -qxF "$address" || refuse "$host does not point at $address"
  # The site listens on IPv4 only: a caller who used an IPv6 address would reach whatever else answers there.
  if getent ahostsv6 "$host" | awk '{print $1}' | grep -qv '^::ffff:'; then
    refuse "$host also has an IPv6 address, and the site listens on IPv4 only: take that record away first"
  fi
  if [ ! -f "$tls_cert" ] || [ ! -f "$tls_key" ]; then
    refuse "TLS_CERT and TLS_KEY must name the certificate and key for $host"
  else
    openssl x509 -in "$tls_cert" -noout -checkhost "$host" 2>/dev/null | grep -q 'does match' ||
      refuse "the certificate is not for $host"
    openssl x509 -in "$tls_cert" -noout -checkend 604800 >/dev/null 2>&1 || refuse "the certificate ends within a week"
  fi
}

# Before anything that came out of the archive is run.
look_at_the_archive() {
  local file=$1
  if [ ! -f "$file" ] || [ ! -f "$file.sha256" ]; then
    refuse "the release and its .sha256 must both be there"
  elif ! (cd "$(dirname "$file")" && sha256sum --quiet --status -c "$(basename "$file").sha256"); then
    refuse "the archive does not match its checksum: it is damaged or changed"
  fi
}

look() { # [<archive>]
  look_at_the_settings
  [ "${#problems[@]}" -gt 0 ] || { look_at_the_machine "${1:-}"; look_for_others; look_at_selinux; look_at_the_name; look_at_packages; }
  [ -z "${1:-}" ] || look_at_the_archive "$1"
  if [ "${#problems[@]}" -gt 0 ]; then
    printf 'NOT READY, and nothing was changed:\n' >&2
    printf '  - %s\n' "${problems[@]}" >&2
    exit 1
  fi
}

# ── Installing ──────────────────────────────────────────────────────────────────────────────────────────────────
compose() {
  docker compose --env-file "$etc/database.env" -f "$home/current/infrastructure/server/compose.yaml" \
    -f "$etc/compose.limits.yaml" "$@"
}

remember_the_machine() {
  install -d -m 755 "$etc"
  [ -f "$marker" ] && return 0
  {
    echo "host_name=$host"
    echo "home_dir=$home"
    echo "settings_dir=$etc"
    echo "backup_dir=$backups"
    echo "forward_policy=$(iptables -S FORWARD 2>/dev/null | awk '$1 == "-P" {print $3}')"
    echo "docker_repo_was_there=$([ -e "$docker_repo" ] && echo yes || echo no)"
  } >"$marker"
  rm -f "$kept_marker"
  local file
  for file in $firewall_files; do
    [ ! -e "/etc/firewalld/$file" ] || echo "firewall_file_was_there=$file" >>"$marker"
  done
  rpm -qa --qf '%{NAME}\n' | sort -u >"$etc/packages-before"
}

container_engine() {
  step "Docker, beside what is here: no package is removed to make room for it"
  if ! command -v docker >/dev/null 2>&1; then
    local before
    before="$(selinux_files) $(selinux_next_boot)"
    [ -e "$docker_repo" ] || curl -fsSL https://download.docker.com/linux/centos/docker-ce.repo -o "$docker_repo"
    installed_versions >"$etc/versions-before"
    signing_keys >"$etc/keys-before"
    # shellcheck disable=SC2086 # one package name a word
    dnf install -y -q $docker_packages >/dev/null
    # Listed before any check that can stop here, so that uninstall can still take them away.
    # Names, once each: a second version of a package that was here does not make its name one that was added.
    rpm -qa --qf '%{NAME}\n' | sort -u | comm -13 "$etc/packages-before" - | sed '/^gpg-pubkey$/d' >"$etc/packages-added"
    signing_keys | comm -13 "$etc/keys-before" - >"$etc/keys-added"
    local moved
    moved=$(installed_versions | comm -23 "$etc/versions-before" - | tr '\n' ' ')
    [ -z "$moved" ] || fail "installing Docker changed packages that were here: $moved"
    # Docker's packages bring a SELinux policy. Its installation must not change what the next boot does.
    [ "$before" = "$(selinux_files) $(selinux_next_boot)" ] || fail "STOP, AND DO NOT REBOOT THIS SERVER: installing
Docker's packages changed /etc/selinux/config or the default boot entry. SELinux is $(selinux_now) now and would be
$(selinux_next_boot) after a boot. This script writes neither. The owner of the server looks at both first"
  fi
  # Docker's own units say "kill me last of all", ahead of the neighbours: not on this machine.
  if [ -s "$etc/packages-added" ]; then
    local unit
    for unit in docker containerd; do
      mkdir -p "/etc/systemd/system/$unit.service.d"
      printf '[Service]\nOOMScoreAdjust=200\n' >"/etc/systemd/system/$unit.service.d/alphakolect.conf"
    done
    systemctl daemon-reload
  fi
  systemctl enable --now docker >/dev/null 2>&1
}

node_runtime() {
  step "Node $node_version, under this application's own folder"
  [ "$("$node" --version 2>/dev/null || true)" = "v$node_version" ] && return 0
  local folder file=node-v$node_version-linux-x64.tar.xz
  folder=$(mktemp -d)
  curl -fsS "https://nodejs.org/dist/v$node_version/$file" -o "$folder/$file"
  echo "$node_sha256  $folder/$file" | sha256sum --quiet -c || fail "Node's download is not the one that was rehearsed"
  install -d -o root -g root -m 755 "$home" "$home/releases"
  rm -rf "$home/tools/node"
  install -d -m 755 "$home/tools/node"
  tar --no-same-owner -xJf "$folder/$file" -C "$home/tools/node" --strip-components=1
  rm -rf "$folder"
}

install_release() { # <archive>
  step "the release"
  local version helpers
  version=$(tar -xzOf "$1" release/RELEASE_VERSION)
  [[ $version =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "the archive's version is not a plain name"
  release=$home/releases/$version
  [ -d "$release" ] && return 0
  helpers=$(mktemp -d)
  tar -xzOf "$1" release/infrastructure/server/releases.sh >"$helpers/releases.sh"
  ALPHAKOLECT_HOME=$home ALPHAKOLECT_ETC=$etc bash "$helpers/releases.sh" install "$1"
  rm -rf "$helpers"
}

own_accounts() {
  ALPHAKOLECT_HOME=$home ALPHAKOLECT_ETC=$etc ALPHAKOLECT_BACKUPS=$backups \
    bash "$release/infrastructure/server/accounts.sh"
}

secrets_and_settings() {
  step "passwords and keys, made here and shown to nobody"
  local make=$release/infrastructure/server/make-secrets.mjs
  [ -e "$etc/database.env" ] || "$node" "$make" database --out "$etc/database.env" --db-port "$db_port" >/dev/null
  if [ ! -e "$etc/api.env" ]; then
    "$node" "$make" api --database-env "$etc/database.env" --out "$etc/api.env" --public-url "https://$host" >/dev/null
  fi
  # The mail settings are copied line for line: no value is ever an argument or printed.
  local rest
  rest=$(mktemp "$etc/.api.XXXXXX")
  grep -vE '^(SMTP_URL|MAIL_FROM)=' "$etc/api.env" >"$rest"
  grep -E '^(SMTP_URL|MAIL_FROM)=' "$mail_settings" >>"$rest"
  cat "$rest" >"$etc/api.env"
  rm -f "$rest"
  if [ ! -e "$etc/web.env" ]; then
    sed "s/^WEB_PORT=.*/WEB_PORT=$web_port/" "$release/infrastructure/server/web.env.example" >"$etc/web.env"
  fi
  [ -e "$etc/backup.key" ] || (umask 077 && head -c 48 /dev/urandom | base64 -w0 >"$etc/backup.key")
  [ -e "$etc/jobs.env" ] || "$node" "$make" jobs --database-env "$etc/database.env" --out "$etc/jobs.env" >/dev/null
  [ -e "$etc/relay.env" ] || "$node" "$make" relay --database-env "$etc/database.env" --out "$etc/relay.env" >/dev/null
  if [ ! -e "$etc/monitor.env" ]; then
    (umask 077 && {
      grep -vE '^(MONITOR_UNITS|MONITOR_TLS_NAME|MONITOR_EXPECT_ARCHIVING)=' \
        "$release/infrastructure/server/monitor.env.example"
      echo "MONITOR_UNITS=$(printf 'alphakolect-pilot-%s,' $services | sed 's/,$//')"
      echo "MONITOR_TLS_NAME=$host"
      echo 'MONITOR_EXPECT_ARCHIVING=no'
    } >"$etc/monitor.env")
  fi
  own_accounts
}

memory_settings() {
  cat >"$etc/compose.limits.yaml" <<'YAML'
# Written by setup-shared.sh: the database's share of a small shared server.
services:
  postgres:
    command: [postgres, -c, shared_buffers=48MB, -c, max_connections=40, -c, work_mem=2MB,
              -c, maintenance_work_mem=32MB, -c, max_parallel_workers_per_gather=0]
    mem_limit: 192m
    # When the machine runs out of memory, ours is killed and not a neighbour's. The database last of ours.
    oom_score_adj: 600
YAML
}

limit() { # <unit> <MemoryMax> <OOMScoreAdjust> [<Node's old space, MB>]
  mkdir -p "/etc/systemd/system/alphakolect-pilot-$1.service.d"
  {
    printf '[Service]\nMemoryMax=%s\nOOMScoreAdjust=%s\n' "$2" "$3"
    [ -z "${4:-}" ] || printf 'Environment=NODE_OPTIONS=--max-old-space-size=%s\n' "$4"
  } >"/etc/systemd/system/alphakolect-pilot-$1.service.d/shared.conf"
}

units() {
  step "the services, each with a limit of its own"
  local from=$release/infrastructure/server/systemd unit
  for unit in "$from"/alphakolect-pilot-{api,web,backup}.service "$from"/alphakolect-pilot-backup.timer \
    "$from"/later/alphakolect-pilot-{jobs,relay}.service "$from"/later/alphakolect-pilot-monitor.{service,timer}; do
    sed -e "s#/opt/alphakolect-pilot#$home#g" -e "s#/etc/alphakolect-pilot#$etc#g" \
      -e "s#/var/backups/alphakolect-pilot#$backups#g" "$unit" >"/etc/systemd/system/${unit##*/}"
  done
  limit api 200M 800 128
  limit web 200M 900 128
  limit jobs 96M 900 64
  limit relay 96M 900 64
  limit backup 160M 900
  limit monitor 96M 900
  systemctl daemon-reload
}

database_and_application() {
  step "the database and its tables"
  [ -L "$home/current" ] || ln -sfn "$release" "$home/current"
  compose up -d --wait
  # As root: no service's account can read the migrator's password.
  # shellcheck disable=SC2016 # expanded by the inner shell, so that no password is in any argument
  env RELEASE="$release" NODE="$node" ETC="$etc" bash -euc '
    set -a; . "$ETC/database.env"; set +a
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
    cd "$RELEASE/packages/db"
    "$NODE" node_modules/prisma/build/index.js migrate deploy >/dev/null'
  step "the application"
  local unit
  for unit in $services; do systemctl enable --now "alphakolect-pilot-$unit" >/dev/null 2>&1; done
  local api="" web=""
  for _ in $(seq 1 90); do
    api=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "http://127.0.0.1:$api_port/v1/health" || true)
    web=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "http://127.0.0.1:$web_port/" || true)
    [[ $api == 200 && $web == [23]* ]] && break
    sleep 1
  done
  [ "$api" = 200 ] || fail "the API does not answer: see journalctl -u alphakolect-pilot-api"
  [[ $web == [23]* ]] || fail "the web app does not answer: see journalctl -u alphakolect-pilot-web"
}

first_administrator() {
  step "the first administrator"
  [ -e "$etc/first-admin-created" ] && return 0
  # shellcheck disable=SC2016 # expanded by the inner shell
  env RELEASE="$release" ETC="$etc" NODE_BIN="${node%/*}" ADMIN="$admin" bash -euc '
    set -a; . "$ETC/database.env"; set +a
    export PATH="$NODE_BIN:$PATH" NODE_ENV=production
    for name in SMTP_URL MAIL_FROM WEB_APP_URL; do
      value=$(sed -n "s/^$name=//p" "$ETC/api.env" | tail -n 1)
      export "$name=$value"
    done
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
    cd "$RELEASE/apps/api"
    node_modules/.bin/tsx --conditions=@alphakolect/source scripts/bootstrap-super-admin.ts --email "$ADMIN" >/dev/null'
  : >"$etc/first-admin-created"
  echo "created: the set-password mail is on its way"
}

background_work() {
  step "scheduled work, notifications and the nightly encrypted backup"
  # The relay starts held. On a new database nothing waits to be sent.
  compose exec -T postgres psql -U alphakolect -d alphakolect -XqAt -v ON_ERROR_STOP=1 -c \
    "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))" >/dev/null
  systemctl enable --now alphakolect-pilot-backup.timer >/dev/null 2>&1
  systemctl start alphakolect-pilot-backup.service
  [ -n "$(find "$backups" -name '*.dump.enc' -print -quit)" ] || fail "the backup wrote no file"
  if grep -qE '^ALERT_(WEBHOOK_URL|EMAIL_TO)=.' "$etc/monitor.env"; then
    systemctl enable --now alphakolect-pilot-monitor.timer >/dev/null 2>&1
    echo "monitoring runs every minute"
  else
    echo "NOT SET UP: no alert reaches anybody. Put a destination in $etc/monitor.env and run install again."
  fi
}

# ── A newer release ─────────────────────────────────────────────────────────────────────────────────────────────
releases() { ALPHAKOLECT_HOME=$home ALPHAKOLECT_ETC=$etc bash "$home/current/infrastructure/server/releases.sh" "$@"; }

# Only the release that runs and the one before it are kept: the disk is shared.
keep_two() {
  local folder version now before
  now=$(basename "$(readlink "$home/current")")
  before=$(cat "$home/previous-release" 2>/dev/null || true)
  for folder in "$home"/releases/*/; do
    version=$(basename "$folder")
    [ "$version" = "$now" ] || [ "$version" = "$before" ] || { rm -rf "${folder%/}" && echo "removed release $version"; }
  done
}

upgrade() { # <archive>
  installed_here && [ -L "$home/current" ] || fail "nothing is installed here"
  look_at_the_archive "$1"
  [ "${#problems[@]}" -eq 0 ] || fail "${problems[0]}"
  local version free one
  version=$(tar -xzOf "$1" release/RELEASE_VERSION)
  [[ $version =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "the archive's version is not a plain name"
  one=$(tar -tzvf "$1" | awk '{s += $3} END {print int(s / 1048576) + 1}')
  free=$(df -BM --output=avail "$home" | tail -n 1 | tr -dc 0-9)
  [ "$free" -ge $((one + 500)) ] || fail "only $free MB of disk is free; $((one + 500)) MB is needed for one more release"
  node_runtime
  step "a backup first"
  systemctl start alphakolect-pilot-backup.service
  step "the release"
  [ -d "$home/releases/$version" ] || releases install "$1"
  release=$home/releases/$version
  # shellcheck disable=SC2016 # expanded by the inner shell
  env RELEASE="$release" NODE="$node" ETC="$etc" bash -euc '
    set -a; . "$ETC/database.env"; set +a
    export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
    cd "$RELEASE/packages/db"
    "$NODE" node_modules/prisma/build/index.js migrate deploy >/dev/null'
  releases activate "$version"
  keep_two
}

# ── The public name ─────────────────────────────────────────────────────────────────────────────────────────────
reload_web_server() {
  if [ -n "$nginx_reload" ]; then
    local words
    read -ra words <<<"$nginx_reload"
    "${words[@]}"
  else
    "$nginx_bin" -s reload
  fi
}

unpublish() {
  [ -e "$site" ] || { echo "the public name is not answered for"; return 0; }
  rm -f "$site"
  "$nginx_bin" -t >/dev/null 2>&1 || fail "our file is gone, and the web server's own configuration does not pass: $nginx_bin -t"
  reload_web_server
  echo "the public name is no longer answered for"
}

# The site file as it was before this publish; a first publish had none.
put_back() { # <copy, or nothing>
  if [ -n "$1" ]; then
    cp -p "$1" "$site"
    rm -f "$1"
  else
    rm -f "$site"
  fi
}

publish() {
  installed_here && [ -L "$home/current" ] || fail "nothing is installed here"
  local from=$home/current/infrastructure/server/nginx on proxy draft
  on=${listen_address:+$listen_address:}
  proxy=$(grep -v '^#' "$from/alphakolect-pilot-proxy.conf" | sed "s#127.0.0.1:13000#127.0.0.1:$web_port#")
  draft=$(mktemp)
  # The template's own lines, with this server's names; the snippet is written into the one file.
  PROXY=$proxy awk '/include .*alphakolect-pilot-proxy.conf;/ { print ENVIRON["PROXY"]; next } { print }' \
    "$from/alphakolect-pilot.conf" |
    sed -e "s/PILOT_HOST/$host/g" -e "/listen \[::\]/d" \
      -e "s/listen 80;/listen ${on}80;/" -e "s/listen 443 ssl;/listen ${on}443 ssl;/" \
      -e "s#/etc/alphakolect-pilot/tls/fullchain.pem#$tls_cert#" -e "s#/etc/alphakolect-pilot/tls/privkey.pem#$tls_key#" \
      -e "s#/var/log/nginx/#$nginx_logs/#g" -e "s#/var/www/alphakolect-pilot-acme#$home/acme#" >"$draft"
  if [ "$sign_up" = closed ]; then
    # Written here, not taken from the release's template. nginx matches the decoded address with its slashes merged, so
    # this covers each way of writing it that the API, which ignores letter case and a last slash, would accept.
    local closed
    closed=$(mktemp)
    awk '/location \/v1\/auth\/ \{/ {
        print "    location ~* \"^/+v1/+auth/+signup/*$\" { return 403; }"
        found = 1
      }
      { print }
      END { exit !found }' "$draft" >"$closed" || fail "the site's template has changed: sign-up could not be closed"
    mv "$closed" "$draft"
  fi
  install -d "$home/acme"
  local previous=""
  if [ -e "$site" ]; then
    previous=$(mktemp)
    cp -p "$site" "$previous"
  fi
  install -m 644 "$draft" "$site"
  rm -f "$draft"
  if ! "$nginx_bin" -t >/dev/null 2>&1; then
    put_back "$previous"
    fail "the web server does not accept our file; what was there is back and nothing was reloaded"
  fi
  if ! reload_web_server; then
    put_back "$previous"
    fail "the web server did not reload; what was there is back"
  fi
  local code=""
  for _ in $(seq 1 15); do
    code=$(curl -sk -o /dev/null --max-time 5 -w '%{http_code}' --resolve "$host:443:$address" "https://$host/" || true)
    [[ $code == [23]* ]] && break
    sleep 1
  done
  if [[ $code != [23]* ]]; then
    put_back "$previous"
    "$nginx_bin" -t >/dev/null 2>&1 && reload_web_server
    fail "asked for $host, the server did not answer with the application ($code): what was there is back"
  fi
  rm -f "${previous:-}"
  echo "published: https://$host (public sign-up $sign_up)"
}

# ── Taking it away ──────────────────────────────────────────────────────────────────────────────────────────────
# The folders named in the settings must be the ones recorded, or nothing is removed.
folders_are_as_recorded() {
  look_at_the_folders
  [ "${#problems[@]}" -eq 0 ] || fail "${problems[0]}; nothing is removed"
  local key
  for key in home_dir:"$home" settings_dir:"$etc" backup_dir:"$backups"; do
    [ "$(recorded "${key%%:*}")" = "${key#*:}" ] ||
      fail "the settings say ${key#*:}, and this was installed with $(recorded "${key%%:*}"); nothing is removed"
  done
}

# After an uninstall that kept the records, only they and the mark naming their folders are left.
delete_kept_records() {
  marker=$kept_marker
  folders_are_as_recorded
  step "the kept records"
  if command -v docker >/dev/null 2>&1; then
    if docker volume inspect "$database_volume" >/dev/null 2>&1; then
      docker volume rm "$database_volume" >/dev/null || fail "the database volume is in use; nothing else is removed"
    fi
  elif [ -d "$docker_volumes/$database_volume" ]; then
    rm -rf "${docker_volumes:?}/$database_volume"
    # With no other volume beside it, Docker's own list of volumes goes too: it would still name this one.
    [ -n "$(find "$docker_volumes" -mindepth 1 -maxdepth 1 -type d)" ] || rm -rf "$docker_volumes"
  fi
  rm -rf "$etc" "$backups"
  echo "removed: the records, keys and backups that had been kept"
}

uninstall() { # <--delete-data or nothing>
  [ "$(id -u)" = 0 ] || fail "run it as root"
  local delete=${1:-}
  [ -z "$delete" ] || [ "$delete" = --delete-data ] || fail "the only option is --delete-data"
  if ! installed_here && [ -f "$kept_marker" ] && [ -n "$delete" ]; then
    delete_kept_records
    return 0
  fi
  installed_here || fail "nothing was installed here by this script; nothing is removed"
  folders_are_as_recorded
  unpublish
  step "the services"
  local unit name
  for name in $services backup monitor; do
    systemctl disable --now "alphakolect-pilot-$name.timer" >/dev/null 2>&1 || true
    systemctl disable --now "alphakolect-pilot-$name.service" >/dev/null 2>&1 || true
    rm -rf "/etc/systemd/system/alphakolect-pilot-$name.service" "/etc/systemd/system/alphakolect-pilot-$name.timer" \
      "/etc/systemd/system/alphakolect-pilot-$name.service.d"
  done
  systemctl daemon-reload
  step "the database"
  if command -v docker >/dev/null 2>&1 && [ -L "$home/current" ]; then
    compose down ${delete:+--volumes} >/dev/null 2>&1 || fail "the database container could not be taken down"
    docker image rm postgres:16 >/dev/null 2>&1 || true
  fi
  # Docker goes only if this script brought it and nothing else of anyone's is in it.
  if [ -s "$etc/packages-added" ] && command -v docker >/dev/null 2>&1; then
    if [ -z "$(docker ps -aq)$(docker images -q)" ]; then
      step "Docker, which this script installed and nothing else uses"
      systemctl disable --now docker docker.socket containerd >/dev/null 2>&1 || true
      # shellcheck disable=SC2046 # one package name a line
      dnf remove -y -q --noautoremove $(cat "$etc/packages-added") >/dev/null
      # Docker's signing key, which its installation added. Every other key stays.
      # shellcheck disable=SC2046 # one key a line
      [ ! -s "$etc/keys-added" ] || rpm -e $(cat "$etc/keys-added")
      grep -qx 'docker_repo_was_there=no' "$marker" && rm -f "$docker_repo"
      sysctl -qw net.ipv4.ip_forward=0
      local policy
      policy=$(sed -n 's/^forward_policy=//p' "$marker")
      [ -z "$policy" ] || iptables -P FORWARD "$policy"
      # What Docker told the firewall about itself. No reload here: it would drop rules others added for now only.
      local file
      for file in $firewall_files; do
        # Only what was not there before this script installed.
        grep -qxF "firewall_file_was_there=$file" "$marker" || rm -f "/etc/firewalld/$file"
      done
      rm -f "$etc/packages-added" "$etc/keys-added" /etc/systemd/system/{docker,containerd}.service.d/alphakolect.conf
      rmdir /etc/systemd/system/{docker,containerd}.service.d 2>/dev/null || true
      systemctl daemon-reload
    else
      echo "Docker stays: something else is in it now"
    fi
  fi
  step "files and accounts"
  for unit in web api jobs relay worker monitor; do userdel "ak-$unit" >/dev/null 2>&1 || true; done
  rm -rf "$home" /var/lib/alphakolect-pilot-monitor /run/alphakolect-pilot-facts
  if [ -n "$delete" ]; then
    rm -rf "$etc" "$backups"
    echo "removed, with its records, keys and backups"
  else
    # What was recorded about the machine goes: the next install looks at it afresh, with every refusal. What is left
    # says only whose folders these are.
    grep -E '^(home_dir|settings_dir|backup_dir)=' "$marker" >"$kept_marker"
    rm -f "$marker" "$etc/packages-before" "$etc/packages-added" "$etc/versions-before" "$etc/keys-before" "$etc/keys-added"
    echo "removed. KEPT: the database volume, the keys and settings in $etc and the backups in $backups"
  fi
}

case "$command" in
  check)
    look "${3:-}"
    echo "ready: nothing stands in the way, and nothing was changed"
    ;;
  install)
    archive=${3:-}
    [ -n "$archive" ] || fail "use: setup-shared.sh install <settings> <release archive>"
    archive=$(realpath "$archive")
    look "$archive"
    # It installs; it does not upgrade. An upgrade takes a backup first (the guide says how).
    if [ -L "$home/current" ]; then
      [ "$(basename "$(readlink "$home/current")")" = "$(tar -xzOf "$archive" release/RELEASE_VERSION)" ] ||
        fail "another release already runs here: upgrade it as the guide says; nothing was changed"
    fi
    remember_the_machine
    container_engine
    node_runtime
    install_release "$archive"
    memory_settings
    secrets_and_settings
    units
    database_and_application
    first_administrator
    background_work
    step "done"
    echo "Installed, and answering only on this machine. To answer for $host: setup-shared.sh publish <settings>"
    ;;
  upgrade)
    [ -n "${3:-}" ] || fail "use: setup-shared.sh upgrade <settings> <release archive>"
    upgrade "$(realpath "$3")"
    ;;
  publish)
    look
    publish
    ;;
  unpublish) unpublish ;;
  uninstall) uninstall "${3:-}" ;;
esac
