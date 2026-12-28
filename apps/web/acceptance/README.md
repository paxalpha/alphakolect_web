# Acceptance testing

Scenarios run in a real browser against a running preview, on invented data.

```
bash apps/web/acceptance/run.sh [area]
```

In CI, `.github/workflows/acceptance.yml` runs on a push to `accept/**` only, one job for each `*.spec.ts` here, each
with a dev container of its own. In a codespace, all areas share the one preview and its sign-up and sign-in limits
(10 sign-ups an hour, 30 sign-ins in 15 minutes): the harness waits when refused, so a run of every area can take long.

## Writing an area

Copy `harness.spec.ts` to `<area>.spec.ts` and branch from `accept/base` to `accept/<area>`.

- One `test` in the file, one `area(...)`, a business from `newBusiness` (never a seeded one).
- Each case is `run.scenario({ id, title, start, expected }, async (s) => ...)`: `s.check`, `s.money`, `s.shot`,
  `s.watch`. A scenario with no check is a FAULT. A FAULT is reported, never tuned away.
- End with `reconcile(run, business, id)` for each business, then `expect(run.faults()).toEqual([])`.
- Register anything that signs a person in with `secret(...)`. Sign in with `enter(...)`.
- No direct database access, except where a state cannot be made on screen (access I-05 repeats a removal with the
  recovery function, on the run's own customer), and nothing posted or audited is ever deleted: revoke or disable through the app.
