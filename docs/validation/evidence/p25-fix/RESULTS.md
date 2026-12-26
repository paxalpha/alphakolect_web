# P-25: the fix attempt on PR #24 (`fix/p25-lock-analysis`), read from CI

Draft PR [#24](https://github.com/paxalpha/alphakolect_web/pull/24), cut from `main` `031e4db`. Every row is a run read on its exact head; none was re-run.
Owner of the change: the lock-analysis owner's role (P5.5 guard), done here at the parent's order of 5 December 2026. **Not closed**: see the end.

## What each push showed

| Push (head) | Run | What it was | Result read |
|---|---|---|---|
| `a933a90` | `47492957452` | Diagnostics (a read with a listed function and no definition now fails naming it) and a temporary watcher | Red for two reasons unrelated to the test: lint (`no-console` in the watcher) and the secret scan (the two reviewed P9 fingerprints `main` lacks). No test result |
| `f7f0f12` | `47493207914` | Both fixed (watcher writes to stdout; the same two fingerprint lines as the lane branches) | **Green.** The watcher, on one connection: **4,409 reads, 0 unreadable** |
| `52280b6` | `47493864957` | Deterministic reproduction (database package), the regression test, the watcher on a new connection per read | Reproduction **passed** (database 911 of 911). Regression test **failed**, as intended: `expected [ 'audit_events_guard', …(147) ] to not include 'p25_other_file_7e6af4ea'`. Watcher: 3,267 reads, 0 unreadable |
| `0839df7` | `47697956485` | The watcher replaced by an experiment that makes the change itself | Experiment: **226 of 400 reads on a connection that had read before failed, 188 of 400 on a new connection**, each naming the function (`audit.p25_probe_<random>`). Regression test failed again, as intended |
| `a1a0864` | `47698538402` | **The fix**: the file reads a database of its own; experiment removed | **All three jobs green.** `transaction-classes.test.ts`: 16 tests passed (the regression test among them). Database 911; API 2101 passed, 4 skipped; concurrency 38 |

## What is shown, and what is not

**Shown**
1. **The mechanism, without timing.** A function dropped between the catalogue's listing and its definition lookup is listed with no definition. A `REPEATABLE READ` reader holds the listing's snapshot while another connection drops the function: `loadCatalog` fails naming it (`packages/db/test/lock-analysis-concurrent-ddl.test.ts`, passing in run `47493864957` and after).
2. **It does not depend on a cold connection.** My hypothesis (only a new connection's first read fails) was **wrong**: warm 226 of 400, cold 188 of 400, when a drop overlaps a read.
3. **The watcher's clean result meant a quiet database, not safety.** In run `47493864957` the other API files finished their function changes at 07:26:26 (`coverage.test.ts` 07:25:58, `purge-cli.test.ts` 07:26:18) and the watcher started at 07:26:29. `transaction-classes.test.ts` ran 07:25:55 to 07:26:00, **inside** the window in which `coverage.test.ts` and `purge-cli.test.ts` were creating and dropping `audit` functions.
4. **The regression test fails before the fix and passes after**, on the same assertion, in two runs and one run.

**Not shown**
- **No failing run has named the function.** The four real occurrences (PR #16 runs `46228214842`, `46232889157`; PR #15 run `46333979776`; PR #22 run `47417774581`) predate the diagnostics, so the cause "other test files drop functions in the shared database" is **classified from the mechanism, the experiment and the schedule overlap, not observed in a failing run**.
- **No rate after the fix.** The four occurrences came in about 160 CI runs on the lanes (rough; I cannot count the runs that never reached the test). A clean period of comparable size, with the diagnostics in place, is the only evidence of the rate; one green run is not.

**What the fix is not.** It does not skip a null definition (a null still fails, naming the function); it does not weaken or remove any lock-order requirement (the same schemas and functions are analysed, from migrations identical to the shared database's); it does not turn parallelism off (`maxWorkers` stays 4).

## Outstanding at the time of the fix attempt

1. The independent reviewer's reading of PR #24.
2. A clean period with the fix in `main`: the next CI runs on all lanes with no `lock-analysis.ts` failure, counted, and any occurrence added at once. If one appears, the diagnostic will name the function, and this classification is then tested for real.
3. The same read for the lock-order guard in `packages/db` (its own database, files run one at a time): no change was needed there, and none was made.

## Disposition recorded on 16 December 2026

[PR #24](https://github.com/paxalpha/alphakolect_web/pull/24) merged at `bc6d2f96b94083497c33be42c5c5f44946b6b829`. The [project lead's PR discussion comment](https://github.com/paxalpha/alphakolect_web/pull/24#issuecomment-7540494099) relayed the independent reviewer's approval at `826d6cff593775c4ff095b42921fa28e1f6399a0`. The inspected GitHub review submissions were empty. The [current observation record](../../PROBLEMS_LOG.md#p-25-observation-reconciliation-through-16-december-2026) has 53/50 qualifying attempts without a recurrence. The full closure package and combined catalogue remain under review.
