# P-25 closure plan: the intermittent lock-analysis failure

**Status (16 December 2026).** The fix in [PR #24](https://github.com/paxalpha/alphakolect_web/pull/24) merged into `main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829` on 9 December at 04:37:55 UTC. P14 records **53/50 qualifying attempts without a P-25 recurrence**. P-25 remains open for independent review of the complete closure evidence and [combined lock-catalogue verification](P25_LOCK_CATALOGUE_EVIDENCE.md). The lock-analysis owner owns the fix; P14 validates closure. CF-14 and scenarios H-34, H-06 and H-30 still require combined evidence.

**Rules that hold throughout:** both failures are kept; a successful re-run is separate evidence, not a fix; **no re-run merely to
obtain green**; the test is not weakened or skipped; parallelism is not switched off before the mechanism is known; **the lock
requirement is never silently downgraded**: every function's waiting footprint remains checked against the plan, by this method
or by a replacement the reviewer accepts in writing.

The [root-cause experiment and regression record](evidence/p25-fix/RESULTS.md) show the failure mechanism and the regression failing on runs `47493864957` and `47697956485`, then passing after isolation on `47698538402`. The fix preserves the existing checks and still fails with a named diagnostic if a listed function has no definition. The four historical intermittent failures predate that diagnostic, so their exact function remains unknown.

The [project lead relayed the independent reviewer's approval](https://github.com/paxalpha/alphakolect_web/pull/24#issuecomment-7540494099) at `826d6cff593775c4ff095b42921fa28e1f6399a0`, with no blocking findings. No formal submission was found in the [PR #24 review records](https://api.github.com/repos/paxalpha/alphakolect_web/pulls/24/reviews). That recorded verdict applies to the fix; acceptance of the complete P14 closure package remains pending.

## 1. A concrete lead found by reading (not a cause)

The lock analysis reads the functions of six schemas (`identity`, `tenancy`, `audit`, `util`, `ledger`, `customers`) from the
catalog of the single database the API tests share (`global-setup.ts` provides one `ownerDatabaseUrl` to all API test files, which
run with up to 4 workers). **Other API tests create and drop functions in one of those schemas, `audit`, in that same database**:

| File and line | What it does |
|---|---|
| `apps/api/test/support/audit.ts:53` and `:63` | helper: `CREATE FUNCTION audit.${name}()` for a failing trigger, then `DROP TRIGGER` and `DROP FUNCTION audit.${name}()` |
| `apps/api/test/audit/purge-cli.test.ts:124`, `:383`, `:395` | `CREATE OR REPLACE FUNCTION audit.purge_lease()`; `CREATE FUNCTION audit.${fn}()` and later `DROP FUNCTION audit.${fn}()` |
| `apps/api/test/audit/guards.test.ts:690` to `:736` and `no-secrets-sweep.test.ts:434` to `:460` | create and drop **their own schemas** (not in the analysed list) |

If a function in `audit` is dropped between the analysis query's scan of `pg_proc` and its call to `pg_get_functiondef`, that call
can see a function that is gone. This is **consistent with** the failure; it does not establish it (the failing function was never
named in the log). It gives the investigation a first, checkable hypothesis.

## 2. Steps, in the reviewer's order, with the evidence each produces

This section preserves the investigation plan. The experiment and CI results above supersede its prospective language. The [current observation log](PROBLEMS_LOG.md#p-25-observation-reconciliation-through-16-december-2026) supplies the post-fix count under the established rule.

**Explicit rule: `if (def == null) continue` (or any equivalent that skips, defaults or swallows a null definition) is NOT an
acceptable fix.** A null definition means a function that the catalogue lists could not be read; skipping it **hides a real function**
from the lock analysis, so a function with a bad footprint would pass unseen. That is a downgrade of the lock requirement, and it is
refused whatever the failure rate afterwards. A null must either be **explained** (the function is gone, and the analysis reads a
consistent snapshot so it never meets it) or be **reported as a failure naming the function**.

| # | Step | Evidence kept |
|---|---|---|
| 1 | **Preserve all three old failures.** Each failed log's excerpt and the run metadata, committed under `docs/validation/evidence/p25-lock-analysis/` (`occurrence-1.txt`, `occurrence-2.txt`, `occurrence-3.txt`, `run-metadata.txt`; done; the hosted logs expire). Any later occurrence is added the same way | Run ids `46228214842` attempt 1 (PR #16, head `f2f28b5`), `46232889157` attempt 1 (PR #16, head `1c1d6df`) and `46333979776` attempt 1 (PR #15, head `5cbf27c`), each with the stack |
| 2 | **Improve the diagnostics so the exact function is named.** A diagnostic-only change (the owner's, reviewed): `loadCatalog` fails, instead of with a bare `TypeError`, with the function's schema, name, argument list and OID whenever `def` is null, and lists the functions present in the same schemas at that moment. The test still **fails**; it now says which function | The next occurrence names the function; if it is an `audit.*` test function, the lead in §1 is confirmed |
| 3 | **Measure the rate before any fix**: a dispatch loop of the unchanged tree, a stated number of runs (for example 50), counting failures; **not** to obtain green but to know "three failures in how many" | Count and run ids |
| 4 | **Reproduce deterministically**, not by waiting. A test that runs a copy of `FUNCTION_QUERY` with a controlled delay between the catalogue scan and the definition call (a `pg_sleep` column evaluated first), while a second connection drops a function in an analysed schema during the delay | A test that fails on demand in CI with the same `TypeError`. **If the mechanism does not reproduce, the hypothesis is rejected** and the next candidate is taken |
| 5 | **Classify the cause**: *parser* (a catalogue row can lack a definition and the analysis assumes it cannot), *migration state* (a migration under test altering a function in scope), or *fixture* (a test creating and dropping functions in scope: §1) | A root-cause paragraph with the reproduction's run id |
| 6 | **Fix the cause**, in a reviewed change: for *fixture*, make the analysis read a database no other test writes to (a template taken after migration, or a dedicated database for the guard), or exclude test-created objects by a rule that cannot hide a migration-defined function; for *parser*, report an unreadable function as a named failure. **Not `if (def == null) continue`** (the rule above) | The change |
| 7 | **Add the regression test**: the reproduction of step 4 becomes permanent, failing before the fix and passing after, plus a test that a function dropped mid-analysis is **reported**, never silently skipped | Test name; the SHA where it fails and the SHA where it passes, both runs read |
| 8 | **Run on the combined function set.** The guard's schema list and footprints change when P9 (payments, nested footprints), P10 (`billing`), P12 (`kyc`, `jobs`, `notifications`) and P11 add functions; run the fixed guard over the union (integration strategy, option 3), with `SCHEMAS` extended and the count of functions by schema recorded, so **no function is outside the analysis** | The union run id and the per-schema counts |
| 9 | **Measure the rate after the fix**: the same number of runs as step 3, same method | Count and run ids |
| 10 | **Close** only when 2 to 9 are recorded and P14 has read them, **or** the owner records in writing, with reasoning, that the risk is accepted | The closure note in `PROBLEMS_LOG.md` |

## 3. If the live-catalog method is to be replaced

Only with the reviewer's written acceptance, and only with an **equivalence proof** so the lock requirement is not downgraded:
the replacement (for example reading function definitions from the migration files) must, on a quiet database, yield **the same
set of functions and the same computed footprint for every function** as the live-catalog method, and the comparison is itself a
CI test that fails if they diverge. A replacement that checks fewer functions, or fewer kinds of lock, is a downgrade and is refused.

## 4. What P14 does meanwhile

P14 cites the lock-order guard as evidence in **no** register row (H-34, H-06, H-30 stay class 3 or lower); records any further
occurrence in `PROBLEMS_LOG.md` with run id, head and excerpt; and does not re-run a job to turn it green.
