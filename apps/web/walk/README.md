# The walk

One business's ordinary day, then every screen as each kind of person, photographed at 1366, 768 and 390 wide. It is
for a person to look at: a green run means the steps could be done, not that the screens are good.

## Run it on a release candidate

From a checkout of `walk/p14-web`:

```
bash apps/web/walk/run-on.sh <branch, tag or commit>
```

It needs `git` and a signed-in `gh`. It fails if the run fails, any step did not work (`problems.txt`) or any release
check found a fault (`release.txt`). The commit must include the billing work of pull request 121 or later.

`release.txt` holds each thing the release must do, `PASS` or `FAULT`; `reconciliation.txt` the money figures that
must agree to the kobo. Both are also in the run's log.

## Reading the result

- `<screen>-<width>.png` and `text/<screen>.txt`: what was shown.
- `problems.txt`: steps that could not be done. `seed-refused.txt`: set-up calls the server refused.
- `figures.json`: the figures from the API, to compare with the screens. `day.txt`: counts noted on the way.
- `widths.txt`: pages and tables wider than the window. `console.txt`, `refused.txt`: browser errors and refusals.

All data is invented. The overdue and unwarned invoices are written into the throwaway database as the browser tests
do it, so their periods overlap the invoice issued the same day.
