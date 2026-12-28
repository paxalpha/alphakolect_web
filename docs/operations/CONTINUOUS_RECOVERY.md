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

It also removes one customer's details before the chosen time and another's after it, deletes a ticket, and checks that
the restore lists exactly what came back, and that `complete` removes the details again before the application can start
(section 5). It rehearses each refusal, with the real unit files. The first removals there are made directly in the
database; the database tests compare the repeated removal with the product's own.

For the record of removals it also rehearses: everything the server held deleted, with one removal recorded and one not
yet; a stop between the write and the mark; a customer with money, with every balance and the trial balance equal
afterwards; a stale, unreachable and lost record; and neither of the server's keys able to delete, shorten or replace a
record in the stand-in store. **No real provider's Object Lock or key permissions are tried.**

It does **not** prove: the time for production's data size (the CI database is tiny), the speed of a real provider or
of the server's uplink, the time a person needs to notice and decide, or losing the whole machine (section 6 adds the
time to get another).

## 4. Setting it up (operator, _not proved here_)

Do this before the first real record.

1. Create a bucket with a provider **other than the server's**, private, with object versioning or an object lock of at
   least 30 days where offered, and a key that can reach only that bucket.
2. **A second bucket for the record of removals**, at the same provider or another, created **with Object Lock
   enabled** (which turns versioning on; most providers cannot add it later), private, and with **no default
   retention** (the recorder locks each record itself). Make a **second key** for it that may only list the bucket and
   its versions, read, write and set retention: **no `s3:DeleteObject`, no `s3:DeleteObjectVersion`, no
   `s3:BypassGovernanceRetention`, no lifecycle, policy or bucket settings**. The first key, the backups', gets **no
   right at all** in this bucket. Whoever holds the store's account can still do anything a compliance lock allows:
   keep that login off the server. If the provider offers no compliance-mode Object Lock, choose another provider.

   **Retention: 90 days** (`RECORD_RETENTION_DAYS`). A record matters while any backup still holds the details it
   names, and the backups kept are the last four full ones. Each record is the whole list, and is written again every
   30 days even when nothing changes, so the newest is always locked for at least 60 more. A lock cannot be shortened by
   anyone, so it is not set longer than needed. A lifecycle rule, set by the owner and not by the server, may delete
   objects under `removals/` after 180 days, and old versions under `alive/` after a day (without it the sign of life
   adds about 12 MB a year).

   Then make the settings and passphrase on the server, and type both sets of values into the file:

   ```sh
   cd /opt/alphakolect-pilot/current
   N=/opt/alphakolect-pilot/tools/node/bin/node
   $N infrastructure/server/make-secrets.mjs recovery --out /etc/alphakolect-pilot/recovery.env
   chmod 600 /etc/alphakolect-pilot/recovery.env   # root alone: the store's keys are in it
   ```

3. **Copy `RECOVERY_CIPHER_PASS` and both keys into the owner's password manager.** Without the passphrase no
   backup can ever be read, and the server that held it may be the thing that was lost.
4. Start the database with archiving, create the store's stanza, and take the first backup:

   ```sh
   bash infrastructure/server/recovery.sh up
   bash infrastructure/server/recovery.sh init
   bash infrastructure/server/recovery.sh backup full
   bash infrastructure/server/recovery.sh info
   ```

5. Take the base backup every night, confirm it is listed, and record removals every minute:

   ```sh
   cp infrastructure/server/systemd/later/alphakolect-pilot-recovery-backup.* /etc/systemd/system/
   cp infrastructure/server/systemd/later/alphakolect-pilot-removals.* /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now alphakolect-pilot-recovery-backup.timer alphakolect-pilot-removals.timer
   ```

   The monitor alerts when recording has not worked for 15 minutes. Then confirm that the lock holds, once, with the
   record's key and the provider's own tool: deleting a record's version must be refused. _Not proved here_ for any
   real provider. Nothing alerts yet when the backup unit
   fails: check `systemctl --failed`.
6. **Always start the database with `recovery.sh up`.** `docker compose up` with `compose.yaml` alone recreates it
   without archiving.
7. Rehearse a restore on a second machine with the real store, and time it, before the pilot and every quarter.

### Which store can hold the record

Read in each provider's own documentation on 27 December 2026. **None is tried.** The recorder needs, through the S3
interface: `x-amz-object-lock-*` in compliance mode on upload, the lock shown on `HEAD`, every version listed, and a
key that cannot delete.

| Store | Fits? | What its documentation says |
| ----- | ----- | --------------------------- |
| [Backblaze B2](https://www.backblaze.com/docs/cloud-storage-object-lock) | Yes, on paper | Compliance-mode Object Lock through its S3 interface. [Key capabilities](https://www.backblaze.com/docs/cloud-storage-application-key-capabilities) are granted one by one. It does not say that `HEAD` returns the lock: if it does not, the recorder refuses and nothing is marked |
| [Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html) | Yes, on paper | Compliance mode: no user, the account's root included, can delete or overwrite a locked version. Permissions are set in IAM |
| [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/) | **No** | The object-lock headers are not implemented; its bucket locks can be removed again, and a write key cannot be denied deletion |
| [Google Cloud Storage](https://docs.cloud.google.com/storage/docs/xml-api/reference-headers) | **No, as built** | It locks objects through its own `x-goog-object-lock-*` headers; the `x-amz-` ones the recorder sends are not listed |

**Cost** for a few megabytes: nothing at Backblaze B2 ([pricing](https://www.backblaze.com/cloud-storage/pricing):
the first 10 GB free, no minimum, and the uploads and listings used here not charged). Amazon charges per gigabyte and
per request, with no minimum for standard storage ([pricing](https://aws.amazon.com/s3/pricing/)); its price table
could not be read here, so take the figure from that page. The recorder makes about 11,000 small uploads a month.

**OWNER ONLY** (they need an account, a key or a payment method):

1. Open the account with the chosen provider (B2 unless there is a reason otherwise), with two-factor sign-in.
2. Create the record's bucket with Object Lock enabled, private, no default retention; and the backups' bucket.
3. Create the backups' key for the backups' bucket alone.
4. Create the record's key for the record's bucket alone, with only `listFiles`, `readFiles`, `writeFiles`,
   `readFileRetentions` and `writeFileRetentions` on B2: **not `deleteFiles`, not `bypassGovernance`**. This may need
   B2's command line or API rather than its web page.
5. Put both keys and `RECOVERY_CIPHER_PASS` in the password manager, and type them into `recovery.env` on the server.
6. After the first record: with the record's key, try to delete that record's version. It must be refused.

## 5. Restoring

A restore replaces the database. It first copies the current data directory aside. Stop everything that uses the
database, restore, complete the recovery, and only then start again:

```sh
systemctl stop alphakolect-pilot-recovery-backup.timer alphakolect-pilot-removals.timer alphakolect-pilot-backup.timer
systemctl stop alphakolect-pilot-web alphakolect-pilot-api          # and jobs, relay and worker, where installed
bash infrastructure/server/recovery.sh restore                       # the latest point the store has
bash infrastructure/server/recovery.sh restore --target "2026-12-24 09:30:00+00"   # or: just before a mistake
bash infrastructure/server/recovery.sh complete --checked "what was checked, and by whom"   # see below
bash infrastructure/server/recovery.sh backup full
systemctl start alphakolect-pilot-api alphakolect-pilot-web alphakolect-pilot-backup.timer
systemctl start alphakolect-pilot-recovery-backup.timer alphakolect-pilot-removals.timer
```

**What the script refuses**, each rehearsed:

| Refusal | What to do |
| --- | --- |
| The API, web, scheduler, relay, worker or a backup unit is not stopped, or its state cannot be read | Stop it |
| Application connections are open | Stop whatever holds them |
| Another `recovery.sh` is running | Wait for it |
| A recovery is already open | `complete` it; if its restore failed, or must be redone, `restore --again` |
| The database cannot be inspected | Start it (`recovery.sh up`). If it cannot run: `restore --emergency` |
| A backup while a recovery is open | `complete` first |

`--emergency` goes on **without proof** that no program outside the application's units is using the database, and the
removals may not be listed.

From the first restore until `complete` succeeds, the file `/var/lib/alphakolect-recovery/open` exists. **While it
exists, no unit that uses the database can start**, on this boot or after a reboot, and no backup is taken. Do not
delete it by hand. Each completion adds a line to `history` beside it.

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
5. **Removed personal details and deleted tickets are back** (rule 11.3): see below.
6. Tell the people affected what period must be re-entered.

Steps 1 to 3 need the application, so they follow `complete`.

### Removals that a restore undoes

"Remove personal details" on a customer (rule 11.3) and the deletion of a support ticket are undone by a restore to a
point before them, and the restored database does not know which. So `restore` lists them **first**, from the database
as it was, using ids only:

- it writes `before-<time>.txt` (customers already removed, and every ticket) and, after restoring,
  `redo-<time>.txt` (what came back), both in `/var/backups/alphakolect-removals/`;
- `complete` removes the listed customers' details again, while nobody can reach them, and records it in each business's
  activity record (`customer.anonymisation_repeated`).

**Money left.** A customer for whom the restored books still show money held or owed, or a collection waiting for
approval, loses their details all the same. The money and the books stay as they are, under the removed customer, and
**a person must settle it**. `complete` reports them on every run while anything is left, and stays closed until their
number is accepted: `complete --leave-with-money N`. It names each by id, on the screen, in `money-<time>.txt` beside
the other lists, and in the history; keep that file until every one is settled. **Nothing opens while any listed customer still has their details.**

For a `ticket` line: no release deletes a ticket yet. Once deletion by age is switched on, the daily task deletes it
again by itself, but a **hold** set after the restore point is lost: set holds again before starting the scheduler.

A detail removed by **editing** a customer (an email address cleared, say) also returns, and is not listed.

**The record in the store.** Which customers' details were removed (ids only) is also written to the record's own
bucket, encrypted with the backups' passphrase before it leaves the machine
(`postgres-recovery/removal-record.sh`). Every minute, if the list changed, a new object is written and locked, and
the store is asked to show the lock. **Only then is each removal in it marked as recorded, and only then does the
application call it final.** Every four minutes the recorder also leaves a sign of life there (the time, the newest
record and how many removals it holds), so that "nobody was removed" can be told from "nothing has been written for
hours". With nothing new, the minute's run asks the store for nothing.
Every run also asks the database for removals not yet marked, whatever the list says, so a stop between the write and
the mark is put right on the next run.

A restore reads **every version** of every record before it changes anything, **and stops if it cannot**. It then says
what the record is worth and when recording last worked: every removal shown as final before that time is in it.

| The record is | When | What opens the application |
| ------------- | ---- | -------------------------- |
| `ok` | records read, newest present, sign of life at most 15 minutes older than the recovery's start | `complete --checked "…"` |
| `missing` | no record, or no sign of life, or the newest one is not there | `complete --checked "…"` |
| `stale` | the last sign of life is more than 15 minutes older than the recovery's start | `complete --checked "…"` |
| `damaged` | something in the bucket is not a record, or was written over | `complete --checked "…"` |
| `unreadable` | the store cannot be reached or read: `restore` refuses, unless given `--without-record "why"` | `complete --checked "…"` |

**`complete` always requires `--checked`**, also when the record is `ok`: a removal asked for in the last minutes before a
loss may be in no record. Without a sentence of at least three words it changes nothing, prints the period in doubt and
names the procedure to follow (`REMOVALS_AFTER_CATASTROPHE.md`). The script cannot judge what the sentence says: it is
written to the history under the operator's responsibility.

`complete` always ends with a sentence to **pass on to the businesses**, also written to the history: the time after
which removals were not final, and that they should check any customer removed after it and remove them again if they
are back.

What was checked is written to the recovery's history. If the server died and the restore began more than 15 minutes
later, the record is `stale` by this measure: that is deliberate, since a removal could have been asked for after
recording stopped. Such a removal was never shown as final; ask the businesses, or tell them to ask again. Deleted
tickets are not in the record: no release deletes one.

**When the database as it was cannot be read and the store holds no record** (a server set up before this, or a first
restore attempt that did not list), the restore says `NOT LISTED`, and there is no list to work from:

1. Gather customer ids, one to a line, from whatever survives:
   - the proxy log, if the server survived (only answers of 200 mean done):
     `zgrep -h 'POST .*/customers/[0-9a-f-]*/anonymisation 200 ' /var/log/nginx/alphakolect-pilot.access.log* |
     grep -o 'customers/[0-9a-f-]*' | cut -d/ -f2 > ids.txt`
   - an earlier `before-<time>.txt`, which `--list` also accepts;
   - the business owners: tell each the period that was lost and ask whom they removed in it.
2. `bash infrastructure/server/recovery.sh complete --checked "what was checked, and by whom" --list ids.txt` (a file
   with no id in it is refused)
3. If nothing names anyone: `complete --checked "what was checked, and by whom"`. Put no customer's name in it.
   **The removed details then stay back, and nothing says whose they are**, until a business asks again.

On a new machine, restoring to a chosen time is safest in two steps: restore to the **latest** point first, then
`restore --again --target`. The second restore then also lists from the first.

Delete the lists once the recovery is complete.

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
