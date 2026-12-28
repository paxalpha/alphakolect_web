# Cutover from the old application to the new books

**Status:** a plan. **No step below has been run**, on any server. Each operator step is marked _not proved here_.

**The rule of this runbook:** the old application keeps running, unchanged and recoverable, until the new books have
been reconciled and the owner has accepted them in writing. Nothing here stops, edits, upgrades or deletes anything of
the old application. Retiring it is a later, separate decision.

## 0. What is being moved

**Treat the old system as holding real people's data** (28 December 2026). The earlier position, that everything in it is
test data (BR-1.1, BR-1.2; `TARGET_ARCHITECTURE.md` §25), is no longer relied on. Nothing is moved automatically: the
new books start empty, and real records are carried by hand as section 0a says.

**Count again before anything else** (operator, read-only, _not proved here_).
Row counts only; no record is shown:

```sh
sudo -u postgres psql -Atc "SELECT datname FROM pg_database WHERE NOT datistemplate"
sudo -u postgres psql -d <old database> -c "SELECT schemaname, relname, n_live_tup FROM pg_stat_user_tables ORDER BY n_live_tup DESC"
```

The owner states in writing which of these, if any, are real customers, loans, savings, investments or money.

There is **no import tool**. A manual journal entry can record a balance, but it cannot create a customer's loan with its
schedule, a savings account or an investment, and it cannot post to a control account. **Stop if a real loan or
investment is found:** this plan does not cover one.

## 0a. Real customers, and the files kept with them

1. **The database and the uploaded files are one set.** They are backed up in the same hour, kept together, and neither is
   deleted without the other. A file without its record cannot be traced to a person, and the reverse.
2. **Carried by hand, not copied.** Each real business signs up in the new system and enters its own customers, from its
   own papers. A savings balance is entered as an opening balance (section 3). Test records are not carried.
3. **Passwords are never carried.** Everyone sets a new one.
4. **Uploaded documents are not carried: the new system has nowhere to keep them.** They stay in the encrypted backup.
   Whoever still needs one asks its owner for it again.
5. **Checked by two people** against the business's papers: every customer once, with name, phone and balance, before
   the business starts. The owner signs the list. The list is not kept in this repository.
6. **How long the old set is kept, and when it is destroyed,** is the owner's decision with someone who knows the
   data-protection law that applies. Until then it is kept, encrypted, and used for nothing else.
7. **If the old server was ever broken into while it held this data,** the owner asks the same adviser whether the
   regulator or the people concerned must be told, and by when. Do this at once, not at the cutover.

## 1. Before a date is set: every line true

| # | Condition | How it is shown |
| - | --------- | --------------- |
| 1 | The production host exists, apart from the old server, with its own name and certificate | `SERVER_DEPLOYMENT.md` pre-flight |
| 2 | Staging has run the same release and the owner has used it | `RELEASES_AND_STAGING.md` |
| 3 | A restore **on the real host and store** met 5 minutes of loss and 1 hour to service, with the times written down | `CONTINUOUS_RECOVERY.md` |
| 4 | An alert was made to happen and **reached a person**, and so did the missing-heartbeat alert | `MONITORING.md` |
| 5 | A release was installed and rolled back on staging | `RELEASES_AND_STAGING.md` |
| 6 | The independent reviewer's gates for what is being switched on have passed | the review records |
| 7 | The old system has a backup that **has been restored** somewhere and opened (step 2) | the written record |
| 8 | The owner has written the acceptance criteria (step 6), named who reconciles, and named who can say "go back" | the written record |

## 2. Back up the old system (operator, _not proved here_)

Reading only. The old application keeps running.

```sh
umask 077
sudo mkdir -m 700 /root/alphaweb-before-cutover
sudo -u postgres pg_dump -Fc <old database> | sudo tee /root/alphaweb-before-cutover/database.dump >/dev/null
sudo -u postgres pg_dumpall --globals-only | sudo tee /root/alphaweb-before-cutover/roles.sql >/dev/null
sudo tar -czf /root/alphaweb-before-cutover/files.tar.gz -C <the folder above the application> <the application>
sudo tar -czf /root/alphaweb-before-cutover/uploads.tar.gz -C <the folder above the uploads> <the uploads>
sudo cp -a /etc/nginx /root/alphaweb-before-cutover/nginx
sudo sh -c 'cd /root/alphaweb-before-cutover && find . -type f ! -name SHA256SUMS -exec sha256sum {} + > SHA256SUMS'
```

The folder holds secrets and private data: **encrypt it, copy it off the server**, and keep the key apart from it. Then
restore the dump into an empty PostgreSQL that nothing else uses, count the tables again and compare with step 0. Count
the uploaded files in the archive and compare with the folder, without opening one. A backup that has not been restored
does not count.

The uploads may lie outside the application's own folder: look where the running application writes them, and take both.

## 3. Set up the new books (operator and owner, _not proved here_)

1. Deploy the accepted release with **payments and the background services as they were accepted on staging**. Payments
   stay disabled; no provider callback or webhook is pointed at the new system.
2. Register the business, its branches and its people. Each person sets their own password; none is copied.
3. Check the chart of accounts; add the business's own accounts.
4. If the owner declares opening balances: post each against an "Opening balances" account, dated the cutover date,
   each with a paper source (a bank statement, a passbook, a counted cash sheet). **Rehearse the exact list on staging
   first**: that every declared figure can be entered is _not proved here_.
   - **Customer savings:** use the opening savings balance command if the release has it
     (`OPENING_BALANCES.md` in `docs/architecture`; under review and not on `main` when this was written). That release
     already has the "Opening balances" account (code 3200) and refuses manual entries on customer savings. It covers
     savings only, and only a wallet with no history.
   - **Cash, bank and the business's other balances:** one manual entry each, narrative
     `Opening balance: <what>, from <which document>`. If the release has no "Opening balances" account, add one.
5. The "Opening balances" account must be explained to the last unit: what remains on it is the business's own funds.

## 4. The cutover day

1. Announce the time. From it, **new transactions are recorded in the new system**; the old one stays up for looking
   things up. If people must be kept from writing into the old one, that is done by telling them, not by changing it.
2. The public name of the old application keeps pointing where it does. People get the new system's own address.
3. Take a backup of the new database and confirm it (`CONTINUOUS_RECOVERY.md`), and note the time.

## 5. Reconciling, every working day until acceptance

Written down each day, with who checked:

- the trial balance balances;
- cash on the books equals the counted cash, and each bank account equals its statement;
- the day's collections, disbursements and repayments equal the field sheets or receipts;
- what each customer is owed or owes, sampled against their own paper record;
- the scheduler and every task show no failure, and no alert is open (`MONITORING.md`).

A difference is corrected by a **reversal and a new entry**, never by editing the database, and its cause is written down.

## 6. Acceptance

Recommended criteria (the owner sets the final ones): **one full month, including its month-end close**, with every
daily check done, no unexplained difference, the profit and loss and balance sheet read and agreed by the owner, one
restore rehearsal inside the period, and no open incident. The owner then writes that the new books are the business's
record. Only after that may anyone propose retiring the old application or moving its public name: a separate change
with its own approval. Keep the backup of step 2 as long as the law requires for business records.

## Going back (any time before acceptance)

Go back if: figures cannot be reconciled for two working days; data is lost beyond 5 minutes; the service cannot be
restored within 1 hour; or there is a security incident.

1. Say so, and record new transactions the old way again. The old application never stopped: nothing has to be restored.
2. Take the new system out of use (stop its web app) but **do not delete it or its backups**: it holds what was recorded
   since the cutover.
3. Print or save the new system's account statements and journal for that period, and re-enter by hand what the old
   records need. **There is no automatic way back** for data entered in the new system, so the longer it runs, the more
   there is to re-enter.

If the old application itself fails in this period, restore it from step 2 on its own server, as it was; that restore
is rehearsed only as far as step 2's trial restore.

## Known and not handled here

The old server's leaked credentials and tracked secrets (`RECOVERY_BASELINE.md`) are a containment job of their own. A
cutover does not fix them while the old application keeps running.
