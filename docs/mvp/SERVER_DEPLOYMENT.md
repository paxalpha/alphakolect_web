# AlphaKolect pilot: server deployment pack (one shared Linux server)

**Status: prepared, not used.** Nothing in this pack has been run on a server. No deployment is authorized; the project lead decides later. The person who runs it needs `sudo` on the server. This pack never asks for, stores or sends a credential.

**The older AlphaKolect application is live on this server and must not be disturbed.** The whole design follows from that: the pilot has its own folder, user, systemd units, compose project, database volume, ports and proxy site, and the way back removes only those. Nothing here edits, restarts or reads anything of the older application.

All commands are for a root shell on the server (`sudo -i`) unless they say otherwise. Replace `PILOT_HOST` with the pilot's new sub-domain.

## The short way, for staging: one script

`infrastructure/server/setup-shared.sh` does the steps below for a **staging** copy, with invented data only, beside
whatever the server already serves. CI rehearses it on Ubuntu 24.04 beside another nginx site, another container and
another service, and compares them after each step; **no real server has run it**.

Copy four files into one folder on the server: the release archive and its `.sha256` (the download of the **Releases**
workflow; it is not changed), and `setup-shared.sh` with `shared-proxy-nginx.sh` from `infrastructure/server/`. Point
the staging name at the server first. Then look, which changes nothing:

```sh
sudo bash setup-shared.sh --look alphakolect-VERSION.tar.gz
```

If it says `Every check passed`, install. It asks its questions, shows the plan and waits for `yes`:

```sh
sudo bash setup-shared.sh alphakolect-VERSION.tar.gz
```

- It **stops, changing nothing**, if Docker with Compose v2 is missing, a port or name is taken, less than 1.5 GB of
  memory or 5 GB of disk is free, or ports 80 and 443 are held by anything but the system's own nginx. It installs no
  system package and no Docker, adds no firewall rule (Docker makes its own rules for its own network) and restarts
  nothing that is not its own. It downloads Node into its own folder and, if absent, two Docker images.
- The proxy step adds one site that sorts last, tests nginx and reloads it. If nginx refuses it, or another site then
  answers differently by name or by address, the site is taken away again. It needs the system's `certbot`, or a
  certificate you give with `--cert FILE --key FILE`.
- **Where a hosting panel owns the web server**, it stops. `--no-proxy` installs on `127.0.0.1` only and leaves the web
  server to you: forward the name to `127.0.0.1:13000`.
- Payments, automatic invoicing, restriction and deletion are off; mail goes to a test inbox on `127.0.0.1:8025`
  (from your computer: `ssh -L 8025:127.0.0.1:8025 <you>@<server>`, then open `http://127.0.0.1:8025`).

To take it away, keeping the data (running the installer again brings it back), or with the data:

```sh
sudo bash setup-shared.sh --remove
```

```sh
sudo bash setup-shared.sh --remove --delete-data
```

## 0. What must land first (the pack depends on other branches)

| Needed | Why | Where |
|---|---|---|
| `PAYMENT_PROVIDER=disabled` and a `HOST` setting for the API | A production API refuses to start on `main` without payment keys, and listens on every interface | PR 27, branch `feat/p9-payments-off` (it comes with the Paystack code) |
| The web app | It is the only thing the proxy talks to | `feat/mvp-sprint` (PR 22) |
| `WEB_PORT` and `WEB_TRUSTED_PROXIES` for the web app | The port, and believing the proxy's forwarded address (the pilot sets `13000` and `loopback`) | P13 lane, on `feat/mvp-sprint` (PR 22) |

Until the web app has those two settings it listens on fixed port 3000, and replaces the caller's address with the proxy's, so the API's rate limits and audit see one address for everybody.

## 1. Pre-flight: before touching the server

1. Copy `infrastructure/server/inspect.sh` to the server and run it. It only reads. It prints names, versions, ports and `listen` / `server_name` lines, and **no** environment value, no file content and no container environment (the Operations workflow proves this with planted secrets).

   ```sh
   bash inspect.sh > inspection.txt
   ```

2. Read the output and settle each line below. **If any answer is "no" or unknown, stop and decide before going on.**

| Check | What the output must show |
|---|---|
| The older application and its proxy | You know what owns ports 80 and 443 (nginx, Apache, something else) and which sites it serves. **Do not change any of it.** |
| Our ports are free | `13000`, `14000`, `15436` say `free` (or choose others: see 2). Port 80 and 443 are *meant* to be in use. |
| Proxy choice | nginx (or any web server) owns 80/443: use **nginx** and add a site (section 5). Nothing owns them: Caddy is allowed. |
| Domain and DNS | The lead has made an `A` (and `AAAA`) record for `PILOT_HOST` pointing at this server. It must not be a name the older application already answers for. |
| Disk and memory | At least 5 GB free on the disk holding `/opt`, `/var/lib/docker`, `/var/backups`, and about 1.5 GB of memory to spare (limits below add up to 2.3 GB at most, normally far less). |
| Docker with Compose v2 | Present. If not, **stop**: installing Docker changes the server and is the lead's decision. |
| Our names are free | The "what is already here" section says `free` for every line. |
| Node and pnpm | Not needed on the system: the pack keeps its own copies (section 3). The system's Node, if any, is never touched. |
| Outgoing email | The sending account exists; whoever holds it will enter its settings in `api.env` themselves. |
| Where backups go | The lead has named a place **off this server** (section 8). |
| A certificate | Either `certbot` is already how the older application gets its certificates, or the lead can issue one for `PILOT_HOST`. |
| A rollback owner | Someone with `sudo` who can run section 9 at any time. |

## 2. What the pack creates (and only this)

| Thing | Name |
|---|---|
| System users | `ak-web`, `ak-api`, `ak-jobs`, `ak-relay`, `ak-worker`, `ak-monitor` (`infrastructure/server/accounts.sh`): no login shell, **none in group `docker`**; the backup runs as root |
| Code and tools | `/opt/alphakolect-pilot/` (`releases/<id>`, `current` link, `tools/node`, `tools/pnpm`) |
| Secrets and settings | `/etc/alphakolect-pilot/` (`database.env`, `api.env`, `web.env`, `backup.key`, `tls/`), mode 600, nothing in the repository |
| Backups | `/var/backups/alphakolect-pilot/` |
| Database | compose project `alphakolect-pilot`, container `alphakolect-pilot-postgres`, volume `alphakolect-pilot_pilot-postgres16-data`, `127.0.0.1:15436` |
| API | `127.0.0.1:14000`, unit `alphakolect-pilot-api.service` |
| Web app | `127.0.0.1:13000`, unit `alphakolect-pilot-web.service` |
| Backup job | `alphakolect-pilot-backup.service` and `.timer` |
| Proxy | one nginx site, enabled as `zz-alphakolect-pilot` (and a snippet), or the Caddy file |
| Logs | journald for the three units; `/var/log/nginx/alphakolect-pilot.*.log` |

Resource limits: API 512 MB and one CPU; web 768 MB and one CPU; database 1 GB and one CPU (compose limits). If a pre-flight finding shows less room, lower them in the unit files before starting.

To use other ports, change `PORT` in `api.env.example`, `PILOT_DB_PORT` in `database.env.example`, and the proxy files, **before** section 3.

## 3. First install

**Get the code to the server without any credential on the server.** On the lead's own machine, from the commit to deploy:

```sh
git archive --format=tar.gz --prefix=release/ --add-virtual-file=release/RELEASE_COMMIT:$(git rev-parse <commit>) -o alphakolect-release.tar.gz <commit>
scp alphakolect-release.tar.gz <you>@<server>:/tmp/
```

On the server:

```sh
# the folders: code and settings are root's
install -d -o root -g root -m 755 /opt/alphakolect-pilot/releases /opt/alphakolect-pilot/tools /etc/alphakolect-pilot
install -d -o root -g root -m 700 /etc/alphakolect-pilot/tls /var/backups/alphakolect-pilot

# the release
REL=$(date +%Y%m%d-%H%M%S)
install -d /opt/alphakolect-pilot/releases/$REL
tar -xzf /tmp/alphakolect-release.tar.gz -C /opt/alphakolect-pilot/releases/$REL --strip-components=1
ln -sfn /opt/alphakolect-pilot/releases/$REL /opt/alphakolect-pilot/current
```

**Node 24 and pnpm 11.20.0, private to the pilot.** Download the Node 24 Linux tarball and its `SHASUMS256.txt` from nodejs.org on your own machine, check the checksum there, copy the tarball over, and unpack it:

```sh
install -d /opt/alphakolect-pilot/tools/node
tar -xJf /tmp/node-v24.*-linux-x64.tar.xz -C /opt/alphakolect-pilot/tools/node --strip-components=1
env PATH=/opt/alphakolect-pilot/tools/node/bin:$PATH npm install --prefix /opt/alphakolect-pilot/tools/pnpm pnpm@11.20.0
```

**Secrets, made on the server and never shown:**

```sh
cd /opt/alphakolect-pilot/current
N=/opt/alphakolect-pilot/tools/node/bin/node
$N infrastructure/server/make-secrets.mjs database --out /etc/alphakolect-pilot/database.env
$N infrastructure/server/make-secrets.mjs api --database-env /etc/alphakolect-pilot/database.env --out /etc/alphakolect-pilot/api.env --public-url https://PILOT_HOST
cp infrastructure/server/web.env.example /etc/alphakolect-pilot/web.env
(umask 077 && head -c 48 /dev/urandom | base64 -w0 > /etc/alphakolect-pilot/backup.key)
bash infrastructure/server/accounts.sh   # one account per service, each reading only its own file
```

The scripts print file names only. **Whoever holds the email account now edits `/etc/alphakolect-pilot/api.env` and fills `SMTP_URL` and `MAIL_FROM`** (an editor on the server; do not paste them anywhere else). The API refuses to start until they are set. **Keep a copy of `api.env` (above all `MFA_ENCRYPTION_KEY`) and `backup.key` off the server**, in the lead's password manager; the database backup does not contain them.

**The database, its roles, and the tables:**

```sh
docker compose --env-file /etc/alphakolect-pilot/database.env -f infrastructure/server/compose.yaml up -d --wait
# the roles are made by the first start; now the tables, as the migrator role, from a shell that shows nothing
bash -c '
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export PATH=/opt/alphakolect-pilot/tools/node/bin:/opt/alphakolect-pilot/tools/pnpm/node_modules/.bin:$PATH
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  cd /opt/alphakolect-pilot/current
  pnpm install --frozen-lockfile
  pnpm --filter @alphakolect/db generate
  pnpm --filter @alphakolect/db migrate:deploy
  API_ORIGIN=http://127.0.0.1:14000 pnpm build
'
```

(`pnpm build` builds the API and, once it is on the branch deployed, the web app, with the API's address fixed at build time. The web app also reads `API_ORIGIN` each time it starts, from `web.env`, and stops without it: **keep the two the same**. `WEB_PORT` and `WEB_TRUSTED_PROXIES` are read at start only, so changing them needs a restart, not a build.) Run it under `nice` if the server is busy, and watch its memory: building the web app is the heaviest step of the whole install.

**Check the release before starting it** (section 7.1; it only reads):

```sh
/opt/alphakolect-pilot/tools/node/bin/node infrastructure/server/check-release.mjs /opt/alphakolect-pilot/current --api-env /etc/alphakolect-pilot/api.env --database-env /etc/alphakolect-pilot/database.env
```

**Services** (the API and the web app only; there is **no payments worker** in the pilot, section 3.1):

```sh
cp infrastructure/server/systemd/alphakolect-pilot-*.service infrastructure/server/systemd/alphakolect-pilot-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-api.service alphakolect-pilot-web.service
journalctl -u alphakolect-pilot-api -n 30 --no-pager
curl -fsS http://127.0.0.1:14000/v1/health
curl -fsSI http://127.0.0.1:13000/ | head -n 1
```

The first administrator is created with the API's own script (`pnpm --filter @alphakolect/api admin:bootstrap`, read the head of `apps/api/scripts/bootstrap-super-admin.ts` for what it asks); do it the same way, from the shell that holds `api.env`.

**The scheduler and the relay** are installed after this, on their own database roles: `docs/operations/BACKGROUND_SERVICES.md`.

### 3.1 No payments worker, no webhook

Payments are disabled (`PAYMENT_PROVIDER=disabled`), so **the payments worker is not installed**. Its unit is kept for later in `infrastructure/server/systemd/later/`, outside the files the install step copies; with payments disabled the worker ends with status 78, and the unit tells systemd not to restart it on 78. **No webhook is registered at Paystack** while payments are disabled, and no Paystack key is put on the server.

### 3.2 The database is reached directly: no connection pooler

**Do not put PgBouncer or any other connection pooler between the API and the database.** Tenant isolation was proven on direct database connections only (finding P-24): a pooler that shares sessions could carry one business's context into another's request. `DATABASE_URL` names `127.0.0.1` and the database's own port, and nothing else. That port is `PILOT_DB_PORT`: `make-secrets.mjs` copies it from `database.env` into `api.env` (a port only; the API never gets the database file), so the check before each start can refuse any other port, and the release check also refuses the two files disagreeing. If you change the port, change it in both files and in the address. `check-env.mjs` refuses another host or port, a pooler's name or port (6432, 6543) and parameters that redirect the connection; it runs in the release check and before every start of the API. The same check refuses a `HOST` that is unset or not loopback. It reads the configuration only: it cannot see a pooler someone placed on the database's own port.

## 4. Check that only the proxy can reach us

```sh
env PATH=/opt/alphakolect-pilot/tools/node/bin:$PATH node infrastructure/ops/check-loopback.mjs --no-compose --ports 13000,14000,15436 --require 13000,14000,15436
```

The compose file itself publishes only on `127.0.0.1`; run `ALPHAKOLECT_COMPOSE_ENV_FILE=/etc/alphakolect-pilot/database.env ALPHAKOLECT_COMPOSE_FILE=infrastructure/server/compose.yaml node infrastructure/ops/check-loopback.mjs --ports 13000,14000,15436 --require 13000,14000,15436` to check that too. It must end "only this machine can reach the ports checked".

## 5. The proxy: add a site, change nothing else

**If nginx owns ports 80 and 443** (the likely case):

1. Pick up the files (Debian and Ubuntu paths; on other systems use the directories the existing configuration includes, and create `snippets` if it is missing):

   ```sh
   cp infrastructure/server/nginx/alphakolect-pilot-proxy.conf /etc/nginx/snippets/
   sed 's/PILOT_HOST/the.pilot.host/g' infrastructure/server/nginx/alphakolect-pilot.conf > /etc/nginx/sites-available/alphakolect-pilot
   ```

2. A certificate, without touching the other sites: first serve only port 80 (comment out the `listen 443` block, or temporarily use only the first `server` block), then
   ```sh
   install -d /var/www/alphakolect-pilot-acme
   nginx -t && systemctl reload nginx
   certbot certonly --webroot -w /var/www/alphakolect-pilot-acme -d the.pilot.host
   ln -sfn /etc/letsencrypt/live/the.pilot.host/fullchain.pem /etc/alphakolect-pilot/tls/fullchain.pem
   ln -sfn /etc/letsencrypt/live/the.pilot.host/privkey.pem /etc/alphakolect-pilot/tls/privkey.pem
   ```
   Use `certonly`, **not** `certbot --nginx`: that command rewrites nginx configuration, including the older application's.
3. Enable and test **before** loading:
   ```sh
   ln -s /etc/nginx/sites-available/alphakolect-pilot /etc/nginx/sites-enabled/zz-alphakolect-pilot
   nginx -t && systemctl reload nginx
   ```
   **The name must sort last.** Where the existing sites declare no `default_server`, nginx gives requests for unknown names (and by IP address) to the first site it reads; a pilot file read first would take them from the older application. On a layout with only `conf.d`, call the file `zz-alphakolect-pilot.conf`. Before and after, `curl -sI http://<server address>/` and `curl -skI https://<server address>/` must answer the same. The site does not turn on HTTP/2, which on a shared port would change the older sites too. If nothing else serves port 443, the pilot's site is its only answer there.

   If `nginx -t` fails, remove the symlink; nothing was loaded and the older application never noticed. Use `reload`, never `restart`.
4. Check from your own machine: `curl -fsSI https://the.pilot.host/` and `curl -fsS https://the.pilot.host/v1/health`. Then, once the certificate is seen to work in a browser, turn on the `Strict-Transport-Security` line.

**If nothing owns ports 80 and 443:** install Caddy and use `infrastructure/server/caddy/Caddyfile.example`. Never start Caddy on a server where something else owns those ports.

## 6. Smoke test of the pilot

From a browser at `https://PILOT_HOST/`: the sign-in page loads; signing in as the first administrator works; the confirmation email arrives; a customer can be created and listed. Payments are **off**: the product answers "payments unavailable" for anything involving a provider, by design.

## 7. Upgrade and rollback of the application

**Releases built once, staging, and `releases.sh`** (install, activate, rollback) are in `docs/operations/RELEASES_AND_STAGING.md`; use them instead of building on the server. The rules below still hold.

### 7.1 One release: the API and the web app together

**The merchant second-factor migration and API (PR 23) and the web screens (PR 22) deploy as one release, never the API alone: owners and administrators would be locked out.** The same holds for every release here: one commit, one folder, both built, both restarted. Before any restart, run on the built release folder:

```sh
/opt/alphakolect-pilot/tools/node/bin/node infrastructure/server/check-release.mjs /opt/alphakolect-pilot/releases/<id> --api-env /etc/alphakolect-pilot/api.env --database-env /etc/alphakolect-pilot/database.env
```

It must print the commit and "API and web built" (and, from PR 23 on, "second-factor migration with its web screens"). **If it fails, do not restart.** Once the second-factor migration has been applied to the database, **never roll back to a release from before the web screens**.

**Upgrade** (do it outside working hours; the pilot is down for a minute):

1. Take a backup (`systemctl start alphakolect-pilot-backup.service`) and confirm its file exists.
2. Copy the new tarball, unpack it into a new `releases/<id>`, run the install block's `pnpm install` / `generate` / `build` there (not in `current`), then the check of 7.1, and only then `migrate:deploy`.
3. `systemctl stop alphakolect-pilot-web alphakolect-pilot-api`, `ln -sfn .../releases/<new> /opt/alphakolect-pilot/current`, `systemctl start alphakolect-pilot-api alphakolect-pilot-web` (always both).
4. The checks of sections 3 and 4.

**Rollback of the application:** `systemctl stop` both, point `current` at the previous release, `systemctl start` both. This is safe only when the migrations of the new release did not change what the old release reads. Migrations only go forward. **If a migration must be undone, stop: the way back is the backup taken in step 1, restored into a new empty database, and that is the project lead's decision.** Never edit the database by hand.

## 8. Backups: off this server, with no credential here

`alphakolect-pilot-backup.timer` makes one encrypted backup a day at 19:00 into `/var/backups/alphakolect-pilot/` (the newest 35 are kept). **Copy them off the server by pulling them from the lead's side**, so that no key or password for the other place is ever stored on the server:

```sh
scp -p <you>@<server>:/var/backups/alphakolect-pilot/*.enc* /path/on/your/own/storage/
```

This daily copy does not meet the 5-minute target: continuous recovery does (`docs/operations/CONTINUOUS_RECOVERY.md`), and once it is set up the database is started only with `infrastructure/server/recovery.sh up`, never with `compose.yaml` alone. Check each copy against its `.sha256`. The decryption key (`backup.key`) is kept in the lead's password manager, never beside the copies. Restore and its rehearsal are in `OPERATIONS_RUNBOOK.md` section 1; on this server run the scripts with `ALPHAKOLECT_COMPOSE_FILE=/opt/alphakolect-pilot/current/infrastructure/server/compose.yaml` `ALPHAKOLECT_COMPOSE_ENV_FILE=/etc/alphakolect-pilot/database.env` and `ALPHAKOLECT_BACKUP_KEY_FILE=/etc/alphakolect-pilot/backup.key`. **Rehearse a restore before the first real record.** Nothing alerts anyone when the timer fails: look at `systemctl list-timers alphakolect-pilot-backup.timer` and the newest file every working day.

## 9. Taking the pilot away: only our pieces

```sh
systemctl disable --now alphakolect-pilot-web alphakolect-pilot-api alphakolect-pilot-backup.timer
rm -f /etc/systemd/system/alphakolect-pilot-*.service /etc/systemd/system/alphakolect-pilot-backup.timer && systemctl daemon-reload
rm -f /etc/nginx/sites-enabled/zz-alphakolect-pilot && nginx -t && systemctl reload nginx
```

That is enough to stop the pilot and leave the older application as it was. The data stays (`/opt`, `/etc/alphakolect-pilot`, the Docker volume, the backups); delete them only after the lead decides, and **export or back up first** (`OPERATIONS_RUNBOOK.md` section 4.4). To delete the database as well: `docker compose --env-file /etc/alphakolect-pilot/database.env -f infrastructure/server/compose.yaml down -v` (**`-v` deletes every record**), run from the pilot's folder only; the project name `alphakolect-pilot` keeps it away from anything else.

## 10. Firewall

The pack adds **no** firewall rule and starts **no** firewall: the API, web app and database listen on `127.0.0.1`, and the proxy uses ports 80 and 443 that the server already serves. Do not enable `ufw` or change an existing rule for this pilot; on a server shared with a live application that can cut it off. If the lead wants a rule, it is theirs to add after reading the inspection output.

## 11. Logs

The three units write to journald (`journalctl -u alphakolect-pilot-api`), which the server already rotates. nginx writes `/var/log/nginx/alphakolect-pilot.access.log` and `.error.log`; add `/etc/logrotate.d/alphakolect-pilot` for them (weekly, 8 rotations, compress, `postrotate` reloading nginx the way the server's own `nginx` logrotate file does). Treat the logs as possibly holding personal data (addresses, sign-in names) and share them only as the owner approves under G5.

## 12. What the Operations workflow proves for this pack, and what it cannot

Proved in GitHub Actions on every push (synthetic data, a self-signed certificate, never a real server): the inspection script prints no planted secret and changes nothing; the nginx site and proxy snippet pass `nginx -t` beside an existing site, and, added last, leave requests for other names with the older site on ports 80 and 443; the systemd units pass `systemd-analyze verify` (they are **not** started under systemd there, so their hardening and limits are untried until the first install); the secret-making script writes mode-600 files with no value on screen and never overwrites; and a production-mode boot of the API and web app on a fresh migrated database answers over HTTPS through the proxy, with their ports and the database's reachable on loopback only. Until the branches of section 0 are on `main`, the workflow merges them into its own working copy, which proves them as they are on that day, not as they will merge.

Not provable there: that this server has what the inspection shows; DNS; the real certificate; the firewall; Docker's behaviour on this server; the real email account; and the older application's own configuration. Each is a line of the pre-flight in section 1.

## 13. Decisions taken, with their reasons

The recommended option, chosen and recorded (standing rule of 7 December 2026). **Deployment itself waits for the project lead's separate go-ahead**, and the server's facts (what runs there, its addresses, the domain) are theirs to give.

| Decision | Reason |
|---|---|
| Add a site to the existing web server (nginx); Caddy only if nothing owns ports 80 and 443 | The older application is live; a second proxy cannot take those ports without stopping it |
| Own user, folder, ports (13000, 14000, 15436), compose project and volume | Nothing of the older application can be met by name or port, and removal is by our names alone |
| Enable the nginx site as `zz-alphakolect-pilot`, without HTTP/2 | So it never becomes the older application's default site, and changes nothing on a shared port |
| The API and web app are one release, checked by `check-release.mjs` before a restart | A second factor without its web screens locks owners and administrators out |
| No payments worker unit installed while payments are disabled | It has nothing it may do and ends with status 78; not installing it is simpler than a unit that always fails |
| Build on the server from a `git archive` of one commit | No repository credential is ever on the server, and the commit is recorded in the release |
| Add no firewall rule | Every service listens on loopback; changing a shared server's firewall can cut off the live application |
| Backups are pulled off the server by the lead's side | No key or password for the other place is ever stored on the server |
| The API's listen address is PR 27's `HOST`, not a setting of this pack's own | Two settings for one thing would conflict; `HOST=127.0.0.1` is set in the template and checked |
| Direct database connection, checked before every start | Isolation was proven only on direct connections (P-24); refusing at start is stronger than a sentence in a runbook |

## 14. Operator items on the real machine (not evidence)

**Nothing in this repository or its CI shows that any line below is done.** Each is done and checked by a person on the real server (or the pilot machine), who writes their name and the date. Until a line is filled in, treat it as not done.

| Item | What the person does | By, date |
|---|---|---|
| Disk encryption | Finds out whether the disks holding the database, `/etc/alphakolect-pilot` and the backups are encrypted (the host or provider's own statement, or `lsblk -f`), and records the answer. If they are not, the project lead decides before any real record | |
| OS accounts | Every person has their own account and key; no shared login; `sudo` and the `docker` group list only those who run the system (either gives access to the whole database); leavers are removed | |
| Secret and backup-key storage | Each service's file in `/etc/alphakolect-pilot` is mode 640 for its own account only; `database.env` and `backup.key` are root's alone; copies of `api.env` secrets and `backup.key` are in the lead's password manager, never beside the backups | |
| Daily encrypted backup | Sees the timer run and today's file exist, every working day | |
| Off-machine copy | Pulls the new backup to the agreed place and checks it against its `.sha256` | |
| Real restore rehearsal | Restores a copy taken from the off-machine place, compares fingerprints (`OPERATIONS_RUNBOOK.md` 1.5), and records the result; before the first real record, then monthly | |
| Firewall | Reads the server's rules with whoever runs it and records that only what the older application and the proxy need is open. The pack adds no rule | |
| Listening interfaces | Runs the check of section 4 with everything running, after every install, upgrade and restart of the server, and from another machine tries ports 13000, 14000 and 15436 on the server's address: none may answer | |
| Journal and disk | Each working day, checks free disk space, the journal and the API health check (`OPERATIONS_RUNBOOK.md` section 7: logging is synchronous, so a blocked journal can stall the API) | |

