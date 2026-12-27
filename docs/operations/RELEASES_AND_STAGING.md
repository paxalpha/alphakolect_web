# Releases, staging and rollback

**Status:** rehearsed in CI (**Releases** workflow) with synthetic data. _No staging or production server exists yet for
these books, and nothing has been deployed with these scripts._

## One build, with a version

A tag `v*` on `main` builds **one archive** (`alphakolect-<version>.tar.gz` and its `.sha256`), kept by the workflow for
90 days. It is installed **unchanged** on staging and then on production: nothing is built on a server. It holds the
commit, the version and the built API and web app, and no environment file.

```sh
git tag -a v1.0.0 -m "v1.0.0" && git push origin v1.0.0
```

Download the two files from the workflow run and copy them to the server with `scp`. The archive is built on Ubuntu
x86-64: the server must be the same kind (_not proved here_ for the chosen server).

## Staging is a separate machine

Same layout and names as production (`SERVER_DEPLOYMENT.md`), and **nothing shared**:

|                 | staging                                        | production       |
| --------------- | ---------------------------------------------- | ---------------- |
| Machine and database | its own                                   | its own          |
| Passwords, signing and MFA keys | made on it by `make-secrets.mjs` | made on it       |
| Address         | its own host name and certificate              | its own          |
| Data            | synthetic only, never a copy of production     | the real records |
| Mail            | a test inbox that delivers to nobody real      | the real sender  |
| Backup store    | its own bucket and passphrase, or none         | its own          |
| Alerts          | its own `monitor.env`, a different `MONITOR_NAME` | the owner     |
| Payments        | disabled                                       | disabled         |

A staging machine on the same server as production is not supported: the names would collide.

## Upgrading (operator, _not proved here_)

Staging first, the same steps; production only after staging has been used and accepted. Outside working hours.

```sh
cd /opt/alphakolect-pilot/current
bash infrastructure/server/releases.sh install /tmp/alphakolect-v1.1.0.tar.gz
systemctl start alphakolect-pilot-backup.service          # and confirm the file exists
# the new release's migrations, from a shell that shows nothing:
bash -c '   # as root: no service's account can read the migrator's password
  set -a; . /etc/alphakolect-pilot/database.env; set +a
  export DATABASE_MIGRATOR_URL="postgresql://alphakolect_migrator:${DB_MIGRATOR_PASSWORD}@127.0.0.1:${PILOT_DB_PORT}/alphakolect"
  cd /opt/alphakolect-pilot/releases/v1.1.0/packages/db
  /opt/alphakolect-pilot/tools/node/bin/node node_modules/prisma/build/index.js migrate deploy
'
bash /opt/alphakolect-pilot/releases/v1.1.0/infrastructure/server/releases.sh activate v1.1.0
```

`install` says whether the release before can be put back once this release's migrations are applied. **Read it before
applying them.**

`activate` checks the release, switches `current` in one step, restarts the installed services and then checks them:
each is running, the API's health check answers, the web app serves, and one sign-in that must be refused is refused by
the database. It waits up to 90 seconds (`ALPHAKOLECT_HEALTH_SECONDS`). **If the check fails, it puts the release before
back by itself** and says so, ending in failure. It does not put it back over a migration that is not stated safe for
it: then it stops the application, and the way on is a newer release or the database restore. While a database recovery
is open, `activate` refuses. Then the checks of `SERVER_DEPLOYMENT.md` sections 3 and 4.

## Which migrations the release before can live with

`packages/db/prisma/migration-safety.txt` is part of every release and has a line for every migration: `safe` (the
release before still runs on the database after it), `unsafe` (it does not, and why) or `first-release`. A new migration
adds its line, or CI fails. The line is the author's statement and the reviewer checks it; the rehearsal below tests only
the newest migrations.

## Rolling back

```sh
bash /opt/alphakolect-pilot/current/infrastructure/server/releases.sh rollback
```

This returns the **application** to the previous release. It does not undo a migration: migrations only go forward, and
`rollback` refuses to cross one that is not stated safe. The rehearsal runs the previous release over the upgraded
database and checks that it serves and that the records are unchanged, **for the newest migrations only, and only for
what it exercises** (start, sign-in refusal, a page). It is not proof that every screen of the old release works on the
new tables. If a migration itself must be undone, the way back is the database restore (`CONTINUOUS_RECOVERY.md`), which
loses what was entered after the restore point: the project lead's decision. Never roll back to a release from before the
second-factor screens.

## What is not proved

A real server or network, the time a real upgrade takes with real data, a rollback across several releases at once,
and migrations that rewrite large tables.
