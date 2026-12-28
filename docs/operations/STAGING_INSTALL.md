# First staging installation, step by step

One list, start to finish: nothing else needs to be open. **Status: never run on a server.** CI has rehearsed parts of
it on its own machines; the last section says which. Where a command fails, stop and send the output (it holds no
password) to the technical lead.

**Staging holds invented data only.** No real person's details, no copy of a real database, no payment keys. Use a
**new** server: never the one that runs the old application.

## The short way

`infrastructure/server/setup-staging.sh` does steps 3 to 15 and the alert settings of step 17 for you. You do four
things: **create the server** (step 2), **point a name at it**, **copy the release** (steps 1 and 7) and **run**:

```sh
tar -xzOf alphakolect-V.tar.gz release/infrastructure/server/setup-staging.sh > setup-staging.sh
```

```sh
sudo bash setup-staging.sh ~/alphakolect-V.tar.gz
```

It asks for the name, your agreement to Let's Encrypt's terms, your email address for certificate warnings, the alert
webhook and an invented address for the first administrator. The email address and the webhook are not shown as you type
them, and it prints no password or key. It **refuses, changing nothing**, a server with a control panel (Webuzo, cPanel, Plesk and others),
another web server, anything already on port 80 or 443, or other people's sites, as the old application's server has.
After a failure, run the same command again. It installs only: an upgrade is step 20.

Any clean x86-64 Ubuntu 26.04 or 24.04 server with 2 processors, 4 GB and 40 GB will do, from any provider. For the
Google Cloud free trial, follow [STAGING_GOOGLE_CLOUD.md](STAGING_GOOGLE_CLOUD.md).

**Rehearsed by CI** on fresh virtual machines of that size, both Ubuntu versions: the refusals, the installation, a
reboot and a second run. CI has no public name, so **the real certificate is not proved**.

The numbered steps below remain: to do the same by hand, and for what the script leaves to a person (16, the rest of
17, 19 and 20).

## Before you start

- [ ] From the technical lead: a branch (`main`, or one that starts with `release/`) and a commit's full number, whose
      checks all passed.
- [ ] A name you can point at the server, such as `staging.example.org` (below: `H`).
- [ ] Access to the GitHub repository, and the GitHub CLI (`gh`) signed in on your own computer.
- [ ] A password manager, and a chat channel that can receive test alerts (a "webhook" address).

Write your name and the date beside each step as you finish it.

## Who runs what

| Runs as | What | Can read |
| ------- | ---- | -------- |
| `ak-web`, `ak-api`, `ak-jobs`, `ak-relay`, `ak-worker` | that one service | its own settings file |
| `ak-monitor` | the monitor | `monitor.env`, the journals, how old the newest backup is |
| `root` | the installer, the database backup, continuous recovery, and the monitor's one look into the database | everything |

No account is in the `docker` group: that group is root by another name. The database owner's and migrator's passwords
(`database.env`), `recovery.env` and `backup.key` are root's alone.

**A server set up before 27 December 2026** ran everything as one account, `akpilot`, in the `docker` group. Upgrade it
to a release that has `infrastructure/server/accounts.sh` (step 20), then run once, as root:

```sh
bash /opt/alphakolect-pilot/current/infrastructure/server/accounts.sh --installed
```

It gives each service its account and its file, installs this release's units, restarts what runs and removes
`akpilot`. Then walk through step 14 again. None is known to exist: nothing has been deployed.

## Part 1. On your own computer

### 1. Build the release

Without the GitHub command line, use the browser: [STAGING_GOOGLE_CLOUD.md](STAGING_GOOGLE_CLOUD.md) step 6 gives the
clicks, and the file downloaded there is the same. A release candidate that is not on `main` is built from its
`release/…` branch: use `--ref release/NAME` and add `-f commit=FULL_NUMBER`. Either way a commit is built only when
all its checks passed.

```powershell
gh workflow run releases.yml --ref main
```

```powershell
gh run list --workflow releases.yml --event workflow_dispatch --limit 1
```

Wait for it, then download it (replace `RUN_ID`):

```powershell
gh run watch RUN_ID
```

```powershell
gh run download RUN_ID -D release
```

You now have `alphakolect-VERSION.tar.gz` and its `.sha256` in the `release` folder (or in a folder inside it: move them up). Write `VERSION` down (below: `V`).

Proves: that commit of `main` builds. Before going on, check on GitHub that the other checks on the same commit are
green.

## Part 2. The server

### 2. Create it

As in `HOSTING_PLAN.md`: **Ubuntu 26.04 LTS, x86-64** (the release is built on it), 2 processors, 4 GB memory, 40 GB
disk **with disk encryption on**, a fixed public address. Firewall at the provider:

| Port | Open to                       |
| ---- | ----------------------------- |
| 22   | your own address only         |
| 443  | the testers' addresses only   |
| 80   | everyone (certificates only)  |

Point the name `H` at the server's address (an `A` record), then:

```powershell
nslookup H
```

Proves: the name leads to this server.

### 3. Sign in and set the values used below

```powershell
ssh ubuntu@H
```

```sh
sudo -i
```

```sh
# Type the two values. Run this block again if you sign in again.
H=staging.example.org
V=VERSION
R=/opt/alphakolect-pilot/releases/$V
N=/opt/alphakolect-pilot/tools/node/bin/node
E=/etc/alphakolect-pilot
S=/opt/alphakolect-pilot/current/infrastructure/server
```

```sh
apt-get update && apt-get upgrade -y
timedatectl set-timezone UTC
uname -m
sshd -T | grep -i '^passwordauthentication'
```

Must show `x86_64` and `passwordauthentication no`. Proves: the right kind of machine, and nobody can guess a password
to get in.

### 4. Install the system's programs

```sh
apt-get install -y docker.io docker-compose-v2 nginx certbot curl
docker compose version && systemctl is-active docker nginx
```

Proves: the database has something to run in, and there is a web server to put in front.

### 5. Make the folders

```sh
install -d -o root -g root -m 755 /opt/alphakolect-pilot /opt/alphakolect-pilot/releases /opt/alphakolect-pilot/tools/node
install -d -o root -g root -m 755 $E
install -d -o root -g root -m 700 $E/tls /var/backups/alphakolect-pilot
```

Proves: the code and the settings belong to root. The services' accounts are made at step 8.

### 6. Put Node on the server

```sh
cd /tmp
curl -fsSO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
F=$(awk '/linux-x64.tar.xz$/ {print $2}' SHASUMS256.txt)
curl -fsSO https://nodejs.org/dist/latest-v24.x/$F
grep " $F\$" SHASUMS256.txt | sha256sum -c
tar --no-same-owner -xJf $F -C /opt/alphakolect-pilot/tools/node --strip-components=1
$N --version
```

Must print `OK` and then `v24...`. Proves: the download matches what nodejs.org published.

### 7. Copy the release and unpack it

On **your own computer**:

```powershell
scp release\alphakolect-VERSION.tar.gz release\alphakolect-VERSION.tar.gz.sha256 ubuntu@H:/tmp/
```

On the server:

```sh
cd /tmp
sha256sum -c alphakolect-$V.tar.gz.sha256 &&
  tar -xzOf alphakolect-$V.tar.gz release/infrastructure/server/releases.sh > releases.sh &&
  bash releases.sh install /tmp/alphakolect-$V.tar.gz
```

Must print `OK` after the name of the archive, then `installed V (not yet current)`. If it says `FAILED`, nothing from
the archive was run: send the file again. Proves: the file arrived exactly as built.

## Part 3. Settings, database, application

### 8. Make the secrets (nobody types or sees one)

```sh
$N $R/infrastructure/server/make-secrets.mjs database --out $E/database.env
$N $R/infrastructure/server/make-secrets.mjs api --database-env $E/database.env --out $E/api.env --public-url https://$H
cp $R/infrastructure/server/web.env.example $E/web.env
(umask 077 && head -c 48 /dev/urandom | base64 -w0 > $E/backup.key)
sed -i "s#^SMTP_URL=.*#SMTP_URL=smtp://127.0.0.1:1025#; s#^MAIL_FROM=.*#MAIL_FROM=no-reply@$H#" $E/api.env
bash $R/infrastructure/server/accounts.sh
ls -l $E
```

It makes one account for each service, none of them in the `docker` group, and must end without an error. `api.env` and
`web.env` show `-rw-r-----` with their own account (`ak-api`, `ak-web`); `database.env` shows `-rw-------` and
`backup.key` `-r--------`, both `root`. Put a copy of `backup.key` and of the `MFA_ENCRYPTION_KEY` line of `api.env` in the
password manager (practice for production, where without them backups and second factors are lost).

Proves: this machine has its own passwords and keys.

### 9. Start a test inbox that delivers to nobody

```sh
docker run -d --name staging-mail --restart unless-stopped -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit:v1.31.3
```

To read the mail, on **your own computer**, leave this running and open `http://127.0.0.1:8025`:

```powershell
ssh -N -L 8025:127.0.0.1:8025 ubuntu@H
```

Proves: the application can send mail, and none of it can reach a real person.

### 10. Start the database and make its tables

```sh
bash $R/infrastructure/server/releases.sh activate $V
docker compose --env-file $E/database.env -f $S/compose.yaml up -d --wait
bash -c '
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  cd /opt/alphakolect-pilot/current/packages/db
  /opt/alphakolect-pilot/tools/node/bin/node node_modules/prisma/build/index.js migrate deploy
'
```

`activate` must say the API and web are built; the last command must end with all migrations applied. Proves: the
release passes its own check, and builds the tables from empty.

### 11. Start the application

```sh
cp $S/systemd/alphakolect-pilot-{api,web,backup}.service $S/systemd/alphakolect-pilot-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-api alphakolect-pilot-web
sleep 10
curl -fsS http://127.0.0.1:14000/v1/health; echo
curl -fsSI http://127.0.0.1:13000/ | head -n 1
cd /opt/alphakolect-pilot/current
$N infrastructure/ops/check-loopback.mjs --no-compose --ports 13000,14000,15436,1025,8025 --require 13000,14000,15436
```

The health line answers, the web app says `200`, and the check ends "only this machine can reach the ports checked".
Proves: the application runs, and only the web server can reach it.

### 12. Put it on HTTPS

```sh
cp $R/infrastructure/server/nginx/alphakolect-pilot-proxy.conf /etc/nginx/snippets/
install -d /var/www/alphakolect-pilot-acme
rm -f /etc/nginx/sites-enabled/default
printf 'server {\n listen 80;\n server_name %s;\n root /var/www/alphakolect-pilot-acme;\n}\n' $H > /etc/nginx/sites-enabled/zz-alphakolect-pilot
nginx -t && systemctl reload nginx
certbot certonly --webroot -w /var/www/alphakolect-pilot-acme -d $H --deploy-hook "systemctl reload nginx"
```

`certbot` asks for an email address and agreement to its terms. Then:

```sh
ln -sfn /etc/letsencrypt/live/$H/fullchain.pem $E/tls/fullchain.pem
ln -sfn /etc/letsencrypt/live/$H/privkey.pem $E/tls/privkey.pem
sed "s/PILOT_HOST/$H/g" $R/infrastructure/server/nginx/alphakolect-pilot.conf > /etc/nginx/sites-available/alphakolect-pilot
ln -sfn /etc/nginx/sites-available/alphakolect-pilot /etc/nginx/sites-enabled/zz-alphakolect-pilot
nginx -t && systemctl reload nginx
certbot renew --dry-run
```

From a tester's computer, `https://H/` opens without a warning. Proves: traffic is encrypted and the certificate will
renew itself.

### 13. Create the first administrator

Use an invented address: the mail goes to the test inbox.

```sh
env H=$H bash -c '
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export PATH=/opt/alphakolect-pilot/tools/node/bin:$PATH NODE_ENV=production
  export SMTP_URL=smtp://127.0.0.1:1025 MAIL_FROM=no-reply@$H WEB_APP_URL=https://$H
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  cd /opt/alphakolect-pilot/current/apps/api
  node_modules/.bin/tsx --conditions=@alphakolect/source scripts/bootstrap-super-admin.ts --email admin@example.test
'
```

Open the set-password mail in the inbox, set a password, sign in at `https://H/platform/login` and set up the second
factor. Proves: mail works end to end, and an administrator needs a second factor.

### 14. Walk through the product with invented names

Sign a business up from the front page, confirm it from the inbox, set up its second factor, add a branch, a savings
package and a customer, record a collection and approve it. The sign-in pages refuse more than about 10 tries a minute
from one address.

Proves: the journey works on this installation. It does not replace the tests on GitHub.

## Part 4. The pieces that keep it running

### 15. The scheduler and the notification relay

```sh
$N $S/make-secrets.mjs jobs --database-env $E/database.env --out $E/jobs.env
$N $S/make-secrets.mjs relay --database-env $E/database.env --out $E/relay.env
bash $S/accounts.sh
cp $S/systemd/later/alphakolect-pilot-{jobs,relay}.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-jobs alphakolect-pilot-relay
```

The relay starts **held**. Release it (on staging its mail can only reach the test inbox):

```sh
docker exec -i alphakolect-pilot-postgres psql -U alphakolect -d alphakolect -XqAt -c "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))"
systemctl is-active alphakolect-pilot-jobs alphakolect-pilot-relay
```

Must print `released`, then `active` twice. Proves: scheduled work and notifications run. There is **no payments
worker**: payments are off.

### 16. The daily backup, and getting it back

```sh
systemctl enable --now alphakolect-pilot-backup.timer
systemctl start alphakolect-pilot-backup.service
ls -l /var/backups/alphakolect-pilot/
```

Then restore it beside the working database and compare:

```sh
export ALPHAKOLECT_COMPOSE_FILE=$S/compose.yaml ALPHAKOLECT_COMPOSE_ENV_FILE=$E/database.env ALPHAKOLECT_BACKUP_KEY_FILE=$E/backup.key
systemctl stop alphakolect-pilot-web alphakolect-pilot-api alphakolect-pilot-jobs alphakolect-pilot-relay
cd /opt/alphakolect-pilot/current
$N infrastructure/ops/fingerprint.mjs --database alphakolect --out /root/source.fp
$N infrastructure/ops/backup.mjs --out /root/rehearsal
$N infrastructure/ops/restore.mjs --file "$(ls /root/rehearsal/*.enc | tail -n 1)" --database alphakolect_restore
$N infrastructure/ops/fingerprint.mjs --database alphakolect_restore --out /root/restored.fp
$N infrastructure/ops/fingerprint.mjs --compare /root/source.fp --with /root/restored.fp
docker compose --env-file $E/database.env -f $S/compose.yaml exec -T postgres dropdb -U alphakolect alphakolect_restore
systemctl start alphakolect-pilot-api alphakolect-pilot-web alphakolect-pilot-jobs alphakolect-pilot-relay
```

The comparison must say the databases match. Proves: a backup from this machine can be read back, complete.

### 17. Alerts that reach a person

```sh
install -m 600 $S/monitor.env.example $E/monitor.env
sed -i "s#^MONITOR_UNITS=.*#MONITOR_UNITS=alphakolect-pilot-api,alphakolect-pilot-web,alphakolect-pilot-jobs,alphakolect-pilot-relay#; s#^MONITOR_TLS_NAME=.*#MONITOR_TLS_NAME=$H#; s#^MONITOR_EXPECT_ARCHIVING=.*#MONITOR_EXPECT_ARCHIVING=no#" $E/monitor.env
echo 'MONITOR_NAME=alphakolect-staging' >> $E/monitor.env
nano $E/monitor.env
bash $S/accounts.sh
```

In the editor, set `ALERT_WEBHOOK_URL` to your test channel (and `HEARTBEAT_URL` if you have the outside monitor).

```sh
cp $S/systemd/later/alphakolect-pilot-monitor.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-monitor.timer
systemctl stop alphakolect-pilot-web
```

Wait four minutes. An alert must arrive on your phone. Then:

```sh
systemctl start alphakolect-pilot-web
```

A "resolved" message must follow. Proves: a fault reaches a person.

### 18. It comes back by itself

```sh
reboot
```

Sign in again, run the block of step 3, then:

```sh
systemctl is-active alphakolect-pilot-api alphakolect-pilot-web alphakolect-pilot-jobs alphakolect-pilot-relay nginx
docker ps --format '{{.Names}}: {{.Status}}'
```

All `active`; the database and the inbox are up. Proves: a restart of the machine needs no person.

## Part 5. Rehearsals that need more

### 19. Continuous recovery, timed (needs two buckets at a second company)

This is what meets "5 minutes lost" while the database is on the server. It needs, both **private** and used by staging
only ([CONTINUOUS_RECOVERY.md](CONTINUOUS_RECOVERY.md) section 4 says which stores can do it, and each permission):

- a bucket for the backups, with a key that reaches only it;
- a second bucket for the **record of removals**, created with Object Lock, with a **second key** that can write and
  read there and **cannot delete**. What is written there is locked for 90 days, and nobody can remove it sooner.

Then:

```sh
$N $S/make-secrets.mjs recovery --out $E/recovery.env
nano $E/recovery.env
bash $S/accounts.sh
bash $S/recovery.sh up
bash $S/recovery.sh init
bash $S/recovery.sh backup full
bash $S/recovery.sh record
cp $S/systemd/later/alphakolect-pilot-recovery-backup.* $S/systemd/later/alphakolect-pilot-removals.* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-recovery-backup.timer alphakolect-pilot-removals.timer
sed -i 's#^MONITOR_EXPECT_ARCHIVING=.*#MONITOR_EXPECT_ARCHIVING=yes#' $E/monitor.env
```

In the editor type the backups' values (`RECOVERY_S3_*`) and the record's (`RECORD_S3_BUCKET`, `RECORD_S3_KEY`,
`RECORD_S3_KEY_SECRET`), and copy `RECOVERY_CIPHER_PASS` and both keys to the password manager. `record` must say the
record is written to the store: if it fails, stop there, because a restore would refuse. From now on start the
database **only** with `recovery.sh up`.

Add a customer in the browser, wait two minutes, then restore and time it:

```sh
systemctl stop alphakolect-pilot-backup.timer alphakolect-pilot-recovery-backup.timer alphakolect-pilot-removals.timer
systemctl stop alphakolect-pilot-web alphakolect-pilot-api alphakolect-pilot-jobs alphakolect-pilot-relay
date; bash $S/recovery.sh restore; date
bash $S/recovery.sh complete --checked "staging rehearsal with invented data, run by YOUR NAME"
bash $S/recovery.sh backup full
docker exec -i alphakolect-pilot-postgres psql -U alphakolect -d alphakolect -XqAt -c "SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state WHERE id = 1))"
systemctl start alphakolect-pilot-api alphakolect-pilot-web alphakolect-pilot-jobs alphakolect-pilot-relay
systemctl start alphakolect-pilot-backup.timer alphakolect-pilot-recovery-backup.timer alphakolect-pilot-removals.timer
```

You are signed out, and the customer is there. Write down the two times.

Then see that a restore lists what it brings back. Note the time (`date -u "+%F %T+00"`), wait a minute, remove the
details of a customer with no savings (Customers, the customer, Remove personal details), wait two minutes, and repeat
the block above with `bash $S/recovery.sh restore --target "THE TIME"` as the second line. It must say
`REDO: 1 removal(s) came back`, and after `complete` the customer's details are gone again. Proves: the database can be rebuilt from the
second company, and how long it takes **with this little data**.

### 20. Upgrade and roll back (with the next release)

Build the next release (step 1), copy it (step 7), then, with `W` for its version:

```sh
W=NEXT_VERSION
bash $S/releases.sh install /tmp/alphakolect-$W.tar.gz
systemctl start alphakolect-pilot-backup.service
env W=$W bash -c '
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  cd /opt/alphakolect-pilot/releases/$W/packages/db
  /opt/alphakolect-pilot/tools/node/bin/node node_modules/prisma/build/index.js migrate deploy
'
bash /opt/alphakolect-pilot/releases/$W/infrastructure/server/releases.sh activate $W
bash $S/releases.sh rollback
bash $S/releases.sh rollback
bash $S/releases.sh list
```

After each of the three switches, sign in and open a customer. `list` must mark `W` as current. Proves: a release can
be applied over data, taken back, and applied again. A rollback does not undo a database change.

## What CI has rehearsed, and what only this installation shows

| Rehearsed on GitHub (its own machines, invented data)                               | Shown for the first time here                                    |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Building the release; install, activate, rollback; upgrade of a database with data  | This server, this provider, the download and copy                |
| The services under systemd; monitoring alerts; recovery from a store run inside CI  | A real certificate, DNS, firewall, reboot                        |
| The proxy settings with a self-signed certificate; restore of a backup              | A real second-company store and its speed; alerts on a phone     |
|                                                                                     | Step 13 from an installed release, and every command as typed    |

Staging runs its database on the server. If production uses the managed database of `HOSTING_PLAN.md`, steps 10, 16
and 19 change, and **this installation does not rehearse that**.
