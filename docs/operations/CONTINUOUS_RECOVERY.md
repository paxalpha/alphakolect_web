# Continuous database recovery

**Targets (owner):** at most 5 minutes of data lost, and back in service within 1 hour. The daily logical backup
(`docs/mvp/OPERATIONS_RUNBOOK.md`) does not meet the first; it stays as a second, independent copy.

**Status:** built and rehearsed in CI against a local store with synthetic data. **Nothing here has run on a server or
against a real store.** Steps marked _not proved here_ need the machine and the accounts.

## 1. What runs

- PostgreSQL 16 sends every write-ahead-log (WAL) segment to an S3-compatible store, and at least every 60 seconds
  (`archive_timeout`), so a quiet database is at most about a minute behind.
- A base backup is taken daily: a full one on Sundays, otherwise the changes since the last full one. Four weekly full
  backups are kept, so about four weeks of points in time can be returned to.
- Everything is encrypted (AES-256) before it leaves the machine. The store never sees readable data.

Files, all in `infrastructure/server/`: `postgres-recovery/` (the image and pgBackRest's settings),
`compose.recovery.yaml`, `recovery.env.example`, `recovery.sh`.

## 2. Why pgBackRest

It is the established tool for this, and does in one program what would otherwise be several scripts: encrypted
repositories, native S3, base backups and WAL archiving, restore to a chosen time, retention, and a machine-readable
list of what exists (used by monitoring). WAL-G was the alternative; its encryption and retention need more assembling
around it.

**One risk to know:** the pgBackRest project was archived in April 2026 and resumed in May 2026 under a group of
sponsoring companies; it has released since (2.60.2, December 2026). If it stopped again, the version in use would keep
working with PostgreSQL 16, and the replacement would be WAL-G.

## 3. What the rehearsal proves, and what it does not

`rehearse-recovery.sh` (the **Operations** workflow, job _Continuous recovery_) writes one row a second, kills the
database and deletes its disk without warning, restores from the store, brings the API back and then, separately,
restores to the moment before a destructive change. It prints `RESULT` lines and fails above 300 s lost or 3600 s to
return. It also checks that every object in the store is encrypted and that another passphrase cannot read it.

It does **not** prove: the time for production's data size (the CI database is tiny), the speed of a real provider or
of the server's uplink, the time a person needs to notice and decide, or losing the whole machine (section 6 adds the
time to get another).

## 4. Setting it up (operator, _not proved here_)

Do this before the first real record.

1. Create a bucket with a provider **other than the server's**, private, with object versioning or an object lock of at
   least 30 days where offered, and a key that can reach only that bucket.
2. Make the settings and passphrase on the server, then type the store's values into the file:

   ```sh
   cd /opt/alphakolect-pilot/current
   N=/opt/alphakolect-pilot/tools/node/bin/node
   $N infrastructure/server/make-secrets.mjs recovery --out /etc/alphakolect-pilot/recovery.env
   chown root:akpilot /etc/alphakolect-pilot/recovery.env && chmod 640 /etc/alphakolect-pilot/recovery.env
   ```

3. **Copy `RECOVERY_CIPHER_PASS` and the store's key into the owner's password manager.** Without the passphrase no
   backup can ever be read, and the server that held it may be the thing that was lost.
4. Start the database with archiving, create the store's stanza, and take the first backup:

   ```sh
   bash infrastructure/server/recovery.sh up
   bash infrastructure/server/recovery.sh init
   bash infrastructure/server/recovery.sh backup full
   bash infrastructure/server/recovery.sh info
   ```

5. Take the base backup every night, and confirm it is listed:

   ```sh
   cp infrastructure/server/systemd/later/alphakolect-pilot-recovery-backup.* /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now alphakolect-pilot-recovery-backup.timer
   ```

   Nothing alerts yet when it fails or when the WAL stops arriving: that is the monitoring change.
6. **Always start the database with `recovery.sh up`.** `docker compose up` with `compose.yaml` alone recreates it
   without archiving.
7. Rehearse a restore on a second machine with the real store, and time it, before the pilot and every quarter.

## 5. Restoring

A restore replaces the database. It first copies the current data directory aside, and refuses while the application
is connected.

```sh
systemctl stop alphakolect-pilot-web alphakolect-pilot-api          # and the scheduler and relay, where installed
bash infrastructure/server/recovery.sh restore                       # the latest point the store has
bash infrastructure/server/recovery.sh restore --target "2026-12-24 09:30:00+00"   # or: just before a mistake
bash infrastructure/server/recovery.sh backup full
systemctl start alphakolect-pilot-api alphakolect-pilot-web
```

Before any service starts, the script ends every session, expires every unused one-time link, code and invitation,
and **holds the relay**. Then, by hand, because a restore also undoes these:

1. **Outbox messages** created after the restore point may already have been sent, and will not be in the database.
   Keep the relay held until what was sent has been compared with the mail provider's log. A release is
   `SELECT jobs.relay_release(<the epoch in jobs.relay_state>);` as the database superuser. _The reconciliation tool in
   the P12 design is not built._
2. **Access removed after the restore point** is back: check users disabled, staff deactivated, roles lowered, second
   factors reset and used recovery codes, and redo them.
3. **Money recorded after the restore point** is gone from the books: compare the day's receipts and bank records and
   enter what is missing.
4. **A purge** of audit records made after the restore point is undone: run it again.
5. Tell the people affected what period must be re-entered.

Remove the copy kept in the `aside` volume once the restored database is accepted: it is an unencrypted copy of
everything.

## 6. Losing the whole machine

Get a new server, do the first install (`SERVER_DEPLOYMENT.md`), put back `database.env`, `api.env` and
`recovery.env` from the password manager, then, instead of migrating an empty database:

```sh
bash infrastructure/server/recovery.sh restore
```

_Not proved here._ The hour includes obtaining the machine, so a second machine has to be ready beforehand. A single
server cannot take over by itself: the automatic failover the owner asked for needs a standby, which this file does not
set up.
