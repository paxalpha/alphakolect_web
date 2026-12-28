# After a catastrophic recovery: customer removals that may be missing

For the operator, **between `recovery.sh restore` and `recovery.sh complete`**. The rest is in
[CONTINUOUS_RECOVERY.md](CONTINUOUS_RECOVERY.md) section 5. None of this has been done on a real server.

**The rule: when in doubt, the application stays closed.** Start no service, and never delete
`/var/lib/alphakolect-recovery/open`. A removal asked for after recording last worked may be in no record at all.

**`complete` asks every time.** It refuses without `--checked` and a sentence, also when the record reads `ok`, because
removals made in the last minutes before the loss may still be missing. It cannot judge the sentence: do steps 1 to 4
first.

## 1. Find the period in doubt

```sh
cd /opt/alphakolect-pilot/current
grep -E '^(begun|record-state|recorded-until)' /var/lib/alphakolect-recovery/open
```

The period starts two minutes before `recorded-until` and ends when the old system stopped serving. The two times are in
seconds; read one with `date -u -d @NUMBER`. With no `recorded-until` line, every recent removal is in doubt. No command
says when the old system stopped: take it from the incident's own notes.

## 2. Collect what survives

- **Proxy log, only if the old server's disk survived** (status 200 means the removal was done):

  ```sh
  zgrep -h 'POST .*/customers/[0-9a-f-]*/anonymisation 200 ' /var/log/nginx/alphakolect-pilot.access.log*
  ```

  Each line has its time. Add `| grep -o 'customers/[0-9a-f-]*' | cut -d/ -f2 >> ids.txt` for the ids alone. Check that
  the oldest line in the logs is older than the period; if not, they do not cover it.
- **Lists from the restore**, in `/var/backups/alphakolect-removals/`. These are applied by `complete` already.
- **Every business's owner.** Ask each in writing, by a channel outside AlphaKolect: "Which customers did you remove
  between these times, including any the screen had not yet shown as final?" Ask for the address of each customer's page
  or, failing that, the name.

**No command exists** to contact the businesses, to find a customer's id from a name, or to tell from the restored
database who was removed after the point restored to. If a name has to be turned into an id, stop and get the technical
lead; do not guess. A removal cannot be undone.

## 3. Decide

| What you know | Decision |
|---|---|
| The log or the owner's written answer says this customer was removed | Add the id to `ids.txt` |
| Every owner has answered "none", and nothing else suggests one | Go on, and record that |
| An owner has not answered, or an answer does not identify one customer | **Stay closed** |
| You cannot tell whether a removal was asked for | **Stay closed**; do not remove anyone on a guess |

One business that has not answered keeps the application closed for all: **no command reopens it for some businesses
only.**

## 4. Complete

`ids.txt` holds one customer id to a line. Say what was checked and by whom, with no customer's name:

```sh
bash infrastructure/server/recovery.sh complete --checked "what was checked, and by whom" --list ids.txt
```

With nobody to add, leave out `--list ids.txt`. It refuses while a listed customer still has details. If it reports
customers with money left, write down who will settle each, then run it again adding `--leave-with-money N`.

Then take a backup and start the services as CONTINUOUS_RECOVERY.md section 5 shows. **Send every business the sentence
`complete` prints after `PASS ON TO EVERY BUSINESS`**, and keep your evidence; `complete` notes what you typed in
`/var/lib/alphakolect-recovery/history`.

To look again for listed customers whose details are back, give a list written by the restore:

```sh
bash infrastructure/server/recovery.sh removals /var/backups/alphakolect-removals/known-TIME.txt
```

No line starting with `customer` means none of that list is back. It cannot check `ids.txt`, which is in another form,
and it says nothing about removals that are in no list.
