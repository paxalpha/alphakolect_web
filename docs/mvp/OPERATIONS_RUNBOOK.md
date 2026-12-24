# AlphaKolect pilot: operations runbook (one machine)

**For:** the people running the controlled pilot on one Windows machine. **Covers the pilot gates** G1 (backups), G2 (the machine), G3 (reachable only here) and G9 (stopping, correcting, exporting) of `MVP_SPRINT.md` section 6. **The other gates are not covered here.** Nothing in this runbook moves money, calls a payment provider or deploys anything.

**Rules that hold everywhere:** never edit the database by hand, and above all never the ledger; never put a password or key in the repository, in a chat or in a command you paste somewhere else; never run `docker compose ... down -v` on the pilot machine (**`-v` deletes every record**).

All commands are PowerShell, run in the repository folder.

## 0. What is proved, and what only you can do

| Gate | Proved in GitHub Actions (`Operations` workflow, synthetic data) | Left to a person on the machine |
|---|---|---|
| G1 | backup is encrypted; restore into a second database and into a fresh empty one matches the source; refusals (non-empty target, wrong key, changed file, folder inside the repository) | make the key, schedule the task, copy backups off the machine, **rehearse a restore here** and record it |
| G2 | nothing | all of section 2 |
| G3 | compose publishes only on loopback; the database, mail catcher and built API listen only on loopback; the check fails for an open port; the check reads Windows' socket list | run the check here with the whole app running; firewall; no tunnels |
| G9 | one business's records export, encrypted, without another's | stop, contain, correct and export as below. **Some mistakes cannot be corrected in the product (section 4.3)** |

A green run proves the scripts on CI's copy. It does not prove anything about this machine.

**The right-hand column is operator work, not evidence:** disk encryption, accounts, where the secrets and the backup key are kept, the daily encrypted backup and its off-machine copy, a real restore rehearsal, the firewall and what is listening. Each counts as done only when a person has done it here and written down their name and the date. The database is reached directly: **never put a connection pooler in front of it** (finding P-24).

## 1. Backups and restore (G1)

### 1.1 The key (once)

Backups are encrypted with a passphrase kept in a file **outside the repository**. Make one:

```powershell
New-Item -ItemType Directory -Force C:\AlphaKolectKeys
```

```powershell
$b = New-Object byte[] 48; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Content -NoNewline -Encoding ascii C:\AlphaKolectKeys\backup.key
```

```powershell
setx ALPHAKOLECT_BACKUP_KEY_FILE C:\AlphaKolectKeys\backup.key
```

Open a new terminal afterwards. **Store a copy of the key somewhere that is not this machine and not beside the backups** (the owner's password manager, or a sealed printed copy). Without the key no backup can ever be read; with the key and a backup, anyone can read it.

**Also keep a protected copy of the secrets in `apps/api/.env`, above all `MFA_ENCRYPTION_KEY`.** They are not in the database backup. Without that key the administrators' second factors cannot be read after a rebuild, and they would have to be set up again. Keep this copy the same way as the backup key.

### 1.2 Take a backup

The database must be running (`docker compose -f infrastructure/compose.yaml up -d --wait`).

```powershell
node infrastructure/ops/backup.mjs --out D:\AlphaKolectBackups --keep 35
```

It writes `alphakolect-<time>.dump.enc` and a `.sha256` file, and removes backups beyond the newest 35. Role passwords are not in a backup.

### 1.3 Schedule it

Daily, at the end of the working day, with Windows Task Scheduler. Replace the two paths. The task runs only while you are signed in, so no Windows password is stored; Docker Desktop must be running.

```powershell
schtasks /Create /TN "AlphaKolect backup" /SC DAILY /ST 18:00 /TR "cmd /c cd /d C:\AlphaKolect\repo && node infrastructure\ops\backup.mjs --out D:\AlphaKolectBackups >> D:\AlphaKolectBackups\backup.log 2>&1"
```

Run it once now, and look at the log:

```powershell
schtasks /Run /TN "AlphaKolect backup"
```

**Every working day, someone looks** that a new file with today's date exists. Nothing alerts you if the task fails. A daily backup can lose up to a day of records, which is why the paper or existing record stays the master (G6). Take an extra backup before any update of the application.

### 1.4 Keep a copy off this machine

After the daily backup, copy the new `.dump.enc` **and** its `.sha256` to one place the project lead approves: an external drive kept elsewhere, or another machine or storage the lead approves. Copy only the encrypted files, never the key. Check the copy:

```powershell
certutil -hashfile E:\AlphaKolectBackups\<file>.dump.enc SHA256
```

The result must equal the value in the `.sha256` file. **No storage account, password or address for the copy is ever written into the repository.**

### 1.5 Rehearse a restore on this machine (before the first real record, then monthly)

1. Stop the API and the web app, so nothing writes.
2. Take a fingerprint, a backup, restore it beside the working database, and compare:

```powershell
node infrastructure/ops/fingerprint.mjs --database alphakolect --out C:\AlphaKolectWork\source.fp
```

```powershell
node infrastructure/ops/backup.mjs --out D:\AlphaKolectBackups
```

```powershell
node infrastructure/ops/restore.mjs --file D:\AlphaKolectBackups\<file>.dump.enc --database alphakolect_restore
```

```powershell
node infrastructure/ops/fingerprint.mjs --database alphakolect_restore --out C:\AlphaKolectWork\restored.fp
```

```powershell
node infrastructure/ops/fingerprint.mjs --compare C:\AlphaKolectWork\source.fp --with C:\AlphaKolectWork\restored.fp
```

3. It must say the databases match. Then remove the rehearsal database (check the name before pressing Enter):

```powershell
docker compose -f infrastructure/compose.yaml exec -T postgres dropdb -U alphakolect alphakolect_restore
```

4. Write down the date, who did it, the backup's name and the result. Better still, rehearse with a copy taken from the off-machine place.

### 1.6 After a lost or broken machine

1. A new machine that meets section 2, the repository **at the same commit that ran**, Docker Desktop and Node.
2. New `infrastructure/.env` passwords; the `apps/api/.env` secrets from your protected copy; the backup key file.
3. `docker compose -f infrastructure/compose.yaml up -d --wait` on an empty volume (this makes the roles and an empty database).
4. `node infrastructure/ops/restore.mjs --file <backup> --database alphakolect`. The script refuses a database that already holds tables.
5. Start the application, sign in, and check the last day's entries against the paper record. Enter again, through the product, what was lost since the backup.

## 2. The machine (G2): the owner does these

- [ ] Disk encryption is **on** for every drive that holds records, backups or keys. Check in an administrator terminal: `manage-bde -status` (BitLocker), or Settings, Privacy & security, Device encryption. Keep the recovery key off this machine.
- [ ] Each person has **their own** Windows account with a strong password or Windows Hello. No shared account. The Guest account is off.
- [ ] Only the people who run the system are administrators. **Anyone who can use Docker on this machine can read the whole database**, so give no one else access.
- [ ] The screen locks after 5 minutes without use and asks for the password again; people press `Win + L` when they step away.
- [ ] Windows updates and the antivirus are on.
- [ ] Remote Desktop, file sharing and remote-control tools are off, unless the project lead approves one in writing.
- [ ] The machine is kept where only those people can reach it; the backup drive is kept elsewhere.
- [ ] A written list says who has an account, and is checked when someone leaves.

## 3. Reachable only on this machine (G3)

- The compose file publishes the database and the mail catcher on `127.0.0.1` only.
- The API listens on every interface unless `HOST` names an address (the setting arrives with PR 27, `feat/p9-payments-off`). **Set `HOST=127.0.0.1` in `apps/api/.env`.** A private network is used only if the project lead approves it in writing, with the address named. The check below fails if the API is open to the network.
- Start the web app (it arrives with the sprint branch, `feat/mvp-sprint`, and is not on this branch) with its `start` script, which listens on `127.0.0.1` (`apps/web/server/main.mjs`, read at `096c0c0`). **Do not use its `dev` script** for the pilot: a development server is not limited to this machine.
- No tunnel (ngrok, cloudflared or similar), no port forwarding on the router, no proxy in front.
- As a second wall, keep Windows Firewall on with inbound connections blocked by default; do not click "Allow access" when Windows asks about Node or Docker.

With everything running, check:

```powershell
node infrastructure/ops/check-loopback.mjs --require 3000,4000,5436
```

It must end with "only this machine can reach the ports checked". It reads the compose file and the listening sockets and tries each port on the machine's other addresses. It does not test the router or the firewall. Run it after every update and every restart.

**Mail:** the local mail catcher delivers nothing outside. Sign-up and reset messages are read at `http://127.0.0.1:8025`, so only a person at this machine can complete them.

## 4. Stopping, correcting, exporting (G9)

### 4.1 Stop the application

1. Tell staff to stop entering records; they continue on paper.
2. Press `Ctrl+C` in the web app's terminal, then in the API's terminal (the API finishes its requests and closes).
3. Stop the database, **keeping the data**:

```powershell
docker compose -f infrastructure/compose.yaml stop
```

4. Start again with `up -d --wait`, then the API, then the web app, then the check of section 3.

If someone may be acting with rights they should not have, use the containment switch in `docs/operations/AUTHORIZATION_CONTAINMENT.md` as well, or simply stop the application.

### 4.2 Correct a wrong entry: only through the product

| Mistake | The product's own operation | Who |
|---|---|---|
| A collection recorded by mistake, **before** it is covered by an approved cash hand-in | **Cancel the collection**, with a reason (`POST /v1/merchant/collections/{collectionId}/cancellation`); the books are reversed by a new entry | staff with the remittance approval permission, for that branch |
| A **manual** journal entry that is wrong | **Reverse the entry** (`POST /v1/merchant/ledger/entries/{entryId}/reversal`): a new entry with every line swapped; then post the right one | staff allowed to post to the ledger |
| A customer's name, phone or other detail | edit the customer (`PATCH /v1/merchant/customers/{customerId}`) | staff with that permission |
| A customer who should not be used | deactivate (and reactivate) the customer | staff with that permission |

If the web app has no button for one of these, ask the technical lead to run that operation; do not work around it.

### 4.3 What the product cannot correct today

**No operation reverses any of these** (the list of API operations on `main` has none, and a manual journal reversal refuses entries that savings posted):

- a cash hand-in that has been **approved** (the customers are credited and fees taken at approval);
- a collection **after** it was approved;
- a **withdrawal** recorded wrongly;
- a transfer into **target savings** recorded wrongly.

**So, before approving a hand-in or recording a withdrawal, check the amounts and the customers against the paper.** If one of these is wrong anyway: stop using that customer's account, write the mistake down (who, when, the amounts, the references), keep the paper record as the truth (G6), and give it to the technical lead and the project lead. **Do not invent a correcting entry** (a second withdrawal is real cash on the books, and a manual journal entry would not fix the customer's savings), **and never change the database.** **Recommended and recorded:** the pilot may start with this gap, because the paper record stays the master (G6) and the check before approval is cheap, while a reversal operation is new money code that needs its own design and review. It takes effect only with the project lead's sign-off (section 5).

### 4.4 Export the pilot's records

One business's customers, savings and ledger records, as encrypted CSV files outside the repository. Reading only.

```powershell
node infrastructure/ops/export.mjs --list-businesses
```

```powershell
node infrastructure/ops/export.mjs --business <id> --out D:\AlphaKolectExports
```

To read one file, decrypt it to a folder on this encrypted disk, use it, and delete it:

```powershell
node infrastructure/ops/decrypt.mjs --file D:\AlphaKolectExports\export-<time>\savings.collections.csv.enc --out C:\AlphaKolectWork\collections.csv
```

The export holds personal data: who may see it, and for how long it is kept, is what the owner approves under G5. Sign-in data and the activity record are not exported; the product's reports (trial balance, account statements) remain the way to read the books. The complete record is the encrypted backup.

## 5. Before the first real record

Every line of `MVP_SPRINT.md` section 6 must be met and the project lead must say so. For this runbook's part: the key made and copied away; the task scheduled and seen to run; an off-machine copy checked; **a restore rehearsed on this machine and written down**; section 2 ticked; the check of section 3 passing with the application running; section 4.3 read and accepted by the project lead.

## 6. Decisions taken, with their reasons

| Decision | Reason |
|---|---|
| One encrypted backup a day, with a person checking it exists | The smallest thing that works on one machine; the paper record covers the hours between backups |
| Keep 35 backups | Five weeks, so a mistake found late can still be traced, at little disk cost |
| Restore only into an empty database | A restore can then never destroy records |
| Export leaves out sign-in data and the activity record | The export is for the pilot's business records; the full record stays in the encrypted backup |

## 7. Logs are written synchronously: an operator item (P-34)

The API and the payments worker write each log line to standard output **and wait for it to be written**, so that the last lines are not lost when they stop (finding P-34). The cost: if standard output is slow or blocked (the journal stalled, the disk full), the API waits too and can stop answering while its process still looks alive.

Operator work, not evidence. Each working day, with the backup check:

```bash
df -h /var/log                              # free space where the journal is kept
journalctl --disk-usage                     # how much the journal holds
curl -fsS -m 5 http://127.0.0.1:14000/v1/health
```

If the health check hangs or fails while `systemctl status alphakolect-pilot-api` says active, look at the disk and the journal first, free space, then restart the API. The server's older application shares this disk: do not delete its files or logs to make room.

**Revisit before scaling:** more users, more processes or busier logging make this wait matter more.

## 8. Support tickets: closing and deleting

Two daily tasks. `support.close_resolved` closes a ticket resolved more than 14 days ago. `support.purge_closed` **deletes** a ticket, with its messages, more than 24 months after it closed; the activity record stays. It is **switched off**. A ticket with an event not yet delivered, or with a message someone holds, waits for a later run, and a ticket on hold waits until the hold is lifted.

**Look first.** The platform team reads how many tickets and messages would be deleted now, and apart from them how many are on hold or waiting on a delivery: `GET /v1/platform/support/retention`. Counts only.

**Hold a ticket** under dispute or investigation before either task reaches it: `POST /v1/platform/support/tickets/{ticketId}/hold` with `{"held": true, "reason": "..."}`, and `false` to lift it. It needs `platform.support.manage`, is recorded with its reason in the platform's activity record, and is not shown to the business. The reason must not quote what a person wrote.

**The deletion ships switched off.** The scheduler never offers a disabled task. The automatic close deletes nothing and is on. Once every gate below is done, the database owner switches the deletion on; `false` stops it again.

```sql
UPDATE jobs.task_catalog SET enabled = true WHERE task = 'support.purge_closed';
```

**Gates before switching it on.**

| Gate | State |
|---|---|
| **A written retention policy**: how long a closed ticket is kept, who holds one under dispute or investigation, and when the hold is lifted | The hold is built; **the policy is not written** |
| A wrongly deleted ticket restored from a backup in rehearsal | Not done |
| Monitoring of the deletion: how many each run deleted, and an alert for a run that failed | Not built |
| Index build times at volume, `outbox_events_undelivered_subject_idx` first (writes wait for it) | Not measured |
| Stopping the task tried once | Not done |
