# Release checklist: what must be shown, where it is, who signs

**How to use it.** Copy this file to `docs/release/records/VERSION.md` for each release and fill it in. A gate is met
only when its evidence exists **and** the named signer has written their name and the date. An empty box means **not
met**. Nobody signs their own work. Put no password, key or person's details in the record; say where they are kept.

**As of 26 December 2026 no gate is signed: there is no production server.**

**Signers.** _Owner_: the business owner of AlphaKolect. _Lead_: the project lead. _Reviewer_: the independent
reviewer, who did not write the code. _Operator_: the person who holds server access.

## One thing to settle first

The gates G1–G9 (`docs/mvp/MVP_SPRINT.md` section 6) were written for a pilot on one machine. **G3 says nothing is
exposed to the internet.** A hosted production cannot pass it as written. The lead has to restate G3 in writing (for
example: only the web server's ports 443 and 80 are public, on a reviewed setup) and the reviewer has to accept that.
This checklist does not change the gate.

| Restated G3 (text, or a link to it) | Lead, date | Reviewer, date |
| ----------------------------------- | ---------- | -------------- |
|                                     |            |                |

## The release

| Version | Commit (40 characters) | Built by (Releases run) | On staging since |
| ------- | ---------------------- | ----------------------- | ---------------- |
|         |                        |                         |                  |

## A. Every release

| Gate | Evidence | Where it is | Signs | Name, date |
| ---- | -------- | ----------- | ----- | ---------- |
| **G7** Tests pass on the exact commit | **CI**, **Web end to end**, **Operations**, **Releases** and **Upgrade rehearsal** all green on this commit. Cancelled or skipped is not a pass. Building a tag runs no tests, so check the commit's own runs. Rows marked "Missing" in `docs/release/ACCEPTANCE.md` are not covered | GitHub, Actions, filtered by the commit. Write the five run numbers here | Lead | |
| **G8** Independent review of the code that runs | The reviewer's verdict naming this commit, or the reviewed heads it contains and everything that changed since | The pull request comments; quote the verdict and commit here | Reviewer | |
| Staging used this release | Upgrade over data, rollback and forward again (`STAGING_INSTALL.md` step 20), then the journeys walked through | This record | Operator, Lead | |
| Migrations can be lived with | What `releases.sh install` said about the release before; an `unsafe` line means there is no way back but a newer release or a restore | This record | Lead | |
| What runs is what was reviewed | `releases.sh list` marks this version as current, with the same commit | Output copied here | Operator | |
| **G6** No money moves | `grep '^PAYMENT_PROVIDER=' /etc/alphakolect-pilot/api.env` shows `disabled`; `systemctl list-unit-files 'alphakolect*'` shows no payments worker; no payment key on the server | Output copied here | Operator, Lead | |
| Authority to install it | A written go-ahead for **this** release on **this** server | This record | Owner or Lead | |

## B. Before the first real record

Recheck any line when the server, the database or the people change.

| Gate | Evidence | Where it is | Signs | Name, date |
| ---- | -------- | ----------- | ----- | ---------- |
| **G1** Backups off the machine, restore rehearsed | A current encrypted backup held away from the server with its checksum matching; continuous recovery listing a base backup and recent log (`recovery.sh info`), or the managed database's latest restorable time; **a restore from the away copy onto a second machine**, compared and timed | This record: what was restored, when, the two times | Operator, Lead | |
| **G2** Encrypted disks, named people only | The provider shows disk encryption on; the list of server accounts, of `sudo` and `docker` group members and of people with the provider account, each with two-factor sign-in; the computers that reach the server are encrypted and lock | Names kept outside the repository; say where | Operator, Lead | |
| **G3** Only what should be reachable is | The restated gate above; the provider's firewall rules; `check-loopback.mjs` output; a try from another machine at ports 13000, 14000 and 15436 gets no answer | Output copied here | Operator, Lead | |
| **G4** Own accounts, second factor | Each person has their own sign-in; an administrator was asked for the second factor on this server; the CI tests for it (part of G7) | This record (no names of customers or staff) | Lead | |
| **G5** Personal data approved | The owner's written approval: what is recorded, who sees it, how long; the legal position, **including holding it outside Nigeria** | With the owner; write the date and where it is kept | Owner | |
| **G6** Paper stays the master | The lead's written statement, until they say otherwise | This record | Lead | |
| **G9** A way to stop | On staging: the application stopped and started; one business's records exported (`OPERATIONS_RUNBOOK.md` 4.4). What the product still cannot correct (4.3, as it stands for this commit) is read and accepted | This record | Lead; Owner accepts 4.3 | |

### Availability (the owner's condition of 12 October)

| Gate | Evidence | Where it is | Signs | Name, date |
| ---- | -------- | ----------- | ----- | ---------- |
| A standby takes over by itself | The database shows a standby; a takeover was forced and timed | This record | Operator, Owner | |
| At most 5 minutes lost | A restore to a chosen time was made on the real service; the newest restorable time was no more than 5 minutes old | This record | Operator, Owner | |
| Back within 1 hour | Timed: database restore, and a new application server from the release archive | This record | Operator, Owner | |
| Removals survive a restore (rule 11.3) | A restore rehearsal listed the removed personal details that came back, and `recovery.sh complete` removed them again before the application could start (`CONTINUOUS_RECOVERY.md` section 5). On a managed database that list needs its own tool | This record | Operator, Lead | |
| — or a written waiver | The owner waives the standby for a stated time, knowing a failed server then needs a person | The owner's signed text, with its end date | Owner | |

### Alerts, logs and keys

| Gate | Evidence | Where it is | Signs | Name, date |
| ---- | -------- | ----------- | ----- | ---------- |
| Alerts reach a person | The web service stopped for four minutes: alert and "resolved" arrived on the phones of the two on call. The monitor's timer stopped: the outside heartbeat paged them. `monitor.mjs --test-alert` printed `CONFIRMED` for each destination (`MONITORING.md`) | This record, with who is on call | Operator, Lead | |
| Audit and sign-in failures alert | Monitoring's rehearsal green (part of G7); the monitor is installed and watches the API | Operations run; `systemctl list-timers` | Lead | |
| Logs hold nothing about callers | Lines of the proxy's access log show no address and no user agent, and carry the request id; the **error** log was read, since it can name an address when a request fails; no error-tracking service is installed | What was seen, not the log lines | Operator | |
| Backups expire | Every copy is kept 35 days at most: database backups, the away copy's expiry rule, the server's own files; the `aside` copy left by any restore is deleted | The settings, copied here | Operator, Lead | |
| Keys can be found again | `MFA_ENCRYPTION_KEY`, the backup key and the recovery passphrase are in a password manager that two named people can open | Say where, never what | Operator, Owner | |
| Database reached directly | No pooler or proxy between API and database (P-24); the release check passed when the release was activated | This record | Operator | |
| Real mail arrives | A verification mail from this server reached an address you control | This record | Operator | |
| Purge ready | The designated purge machine of `AUDIT_PURGE.md` exists; monitoring names a due purge. The hardware rehearsal is done **before the first real report handover** | This record | Lead | |

## C. Further gates

| Gate | Evidence | Where it is | Signs | Name, date |
| ---- | -------- | ----------- | ----- | ---------- |
| The ledger is a business's **real books** | Period close built, reviewed and accepted (`docs/architecture/PERIOD_CLOSE_CONTRACT.md`). Its accounting choices have not been confirmed by an accountant | The pull request and the reviewer's verdict | Reviewer, Lead | |
| Moving off the old application | The checks of `CUTOVER.md`; the old application stays until the new books are accepted | `CUTOVER.md`, filled in | Owner, Lead | |
| Payments on | **Not covered.** Payments stay off; turning them on is its own decision with its own checks | | Owner | |

## After go-live

| How often | Check | Who |
| --------- | ----- | --- |
| Every working day | The newest backup file is today's; free disk; the API's health | Operator |
| Monthly | A restore from the away copy, timed; who has access | Operator, Lead |
| Every quarter | Recovery and takeover rehearsed on the real service | Operator, Lead |
