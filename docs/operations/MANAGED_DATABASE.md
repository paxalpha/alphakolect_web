# Running on a managed PostgreSQL

For production, as `HOSTING_PLAN.md` recommends: PostgreSQL 16 run by the provider, on its own address, with a standby,
snapshots and point-in-time recovery. The application server is set up as before; **only the database steps change.**

**Status.** CI rehearses these steps against a PostgreSQL that takes TLS only and gives no superuser
(`infrastructure/server/rehearse-managed.sh`). **No real service has been tried**: its limits, its snapshots, its
takeover and its times are not proved. Do the rehearsals of the last section on the real account before real records.

## What to create

- PostgreSQL **16**, in the same private network as the server, **no public address**, a standby in a second zone,
  storage encryption, automated backups with point-in-time recovery, deletion protection.
- **Do not add a connection pooler or RDS Proxy.** Tenant isolation is proven on direct connections only (P-24); the
  start-up check refuses one it can recognise.
- Note the database's host name, the administrator's name the service gives, and download its **certificate
  authority** file to the server as `/etc/alphakolect-pilot/db-ca.pem` (owner root, readable by all).

## First installation

On the server, after the release is installed and `H` and `/etc/alphakolect-pilot` exist (`STAGING_INSTALL.md` steps 4
to 8, or their production equivalents). `DB` is the database's host name, `ADMIN` its administrator. The server needs
`postgresql-client-16`.

```sh
cd /opt/alphakolect-pilot/releases/V/infrastructure/server
```

```sh
/opt/alphakolect-pilot/tools/node/bin/node make-secrets.mjs database --out /etc/alphakolect-pilot/database.env --db-port 5432 --db-host DB --db-ca /etc/alphakolect-pilot/db-ca.pem
```

Then make `api.env`, `jobs.env` and `relay.env` with `make-secrets.mjs` as usual: they take the address, with
`sslmode=verify-full`, from `database.env`. Then:

```sh
bash managed-database.sh roles ADMIN
```

It asks for the administrator's password, which is kept nowhere on the server.

```sh
bash managed-database.sh migrate
```

Do **not** start `compose.yaml`'s database, `recovery.sh` or its timer: the provider does that work.

## Backups and monitoring

The daily encrypted dump still runs, so that a copy exists outside the provider's account. Create
`/etc/alphakolect-pilot/managed-db.env` (root:akpilot, mode 640) with one line, the migrator's address:

```text
ALPHAKOLECT_DATABASE_URL=postgresql://alphakolect_migrator:PASSWORD@DB:5432/alphakolect?sslmode=verify-full&sslrootcert=/etc/alphakolect-pilot/db-ca.pem
```

Put the same address in `monitor.env` as `MONITOR_DATABASE_URL`, and set `MONITOR_EXPECT_ARCHIVING=no`. The migrator is
used because it owns every table and no table forces row security on its owner, so its dump is whole without a
superuser. **It is a powerful password to keep on the server**, where `database.env` already holds it.

The monitor then watches what SQL can show: that the database answers, the schedules, the outbox and the relay. **It
cannot see the provider's backups, standby, storage or CPU**: set the provider's own alarms for those, to the same
people, and prove one of them arrives.

## A restore

The provider restores into a **new** server beside the old one, at a new address. Before anybody uses it:

1. Stop the API, web, scheduler and relay. They stay stopped until step 6.
2. While the old database still answers, list what was removed (ids only):

   ```sh
   set -a; . /etc/alphakolect-pilot/managed-db.env; set +a
   /opt/alphakolect-pilot/tools/node/bin/node /opt/alphakolect-pilot/current/infrastructure/ops/removals.mjs --out /root/removed.txt
   ```

3. Restore in the provider's console. Point `ALPHAKOLECT_DATABASE_URL` at the new server and run
   `removals.mjs --compare /root/removed.txt`. Every line it prints is a removal to do again **before** anybody signs
   in. If the old database could not be read, the list is **not proved complete**: follow
   `CONTINUOUS_RECOVERY.md` section 5.
4. End every session, expire unused links and hold the relay, as `recovery.sh` does for a database on the server.
   **No script does this for a managed database yet.**
5. Change the host name in `database.env`, `api.env`, `jobs.env`, `relay.env`, `managed-db.env` and `monitor.env`.
6. Do the removals again, then start the services and release the relay (`CONTINUOUS_RECOVERY.md`).

Step 4 being unscripted is a gap to close **before real records**.

## Restoring a daily dump

The migrator may not create a database, so the administrator does:

```sh
bash managed-database.sh database alphakolect_restore ADMIN
```

```sh
set -a; . /etc/alphakolect-pilot/managed-db.env; set +a
ALPHAKOLECT_BACKUP_KEY_FILE=/etc/alphakolect-pilot/backup.key /opt/alphakolect-pilot/tools/node/bin/node /opt/alphakolect-pilot/current/infrastructure/ops/restore.mjs --file BACKUP --database alphakolect_restore
```

## Rehearse on the real service before real records

| Rehearsal                                                  | Proves                             |
| ---------------------------------------------------------- | ---------------------------------- |
| Point-in-time restore, timed, with the steps above         | Minutes lost and time to recover   |
| Forced takeover by the standby, with the application up    | It comes back by itself            |
| A provider alarm and a monitor alert, each to a real phone | A person is told                   |
| Restore of a daily dump, compared                          | The outside copy is usable         |
| The start-up check against the real address                | No proxy or pooler is in between   |
