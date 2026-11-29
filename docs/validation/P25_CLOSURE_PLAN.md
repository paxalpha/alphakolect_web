# P-25 closure plan: the intermittent lock-analysis failure

**Status:** a plan for the owner of the lock analysis; **P14 fixes nothing.** Action X-17 in the register (`CROSS_PHASE_DECISIONS.md`
§12.3, read at `0d0341f`). **State:** recurring, unexplained (two occurrences, see `PROBLEMS_LOG.md`). **Owner:** the owner of the lock
analysis (P5.5 lock-order guard; last edited in P9 `426fc43`); P14 validates the closure. **Blocks:** any use of the lock-order guard as
evidence; CF-14 (lock-dependent migrations and the payment hooks); scenarios H-34, H-06, H-30.

**Rules that hold throughout:** both failures are kept; a successful re-run is separate evidence, not a fix; **no re-run merely to
obtain green**; the test is not weakened or skipped; parallelism is not switched off before the mechanism is known; **the lock
requirement is never silently downgraded**: every function's waiting footprint remains checked against the plan, by this method
or by a replacement the reviewer accepts in writing.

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

## 2. Steps, in order, with the evidence each produces

| # | Step | Evidence kept |
|---|---|---|
| 1 | **Preserve the original failing evidence**: the two failed logs' excerpts and the run metadata, committed under `docs/validation/evidence/p25-lock-analysis/` (done by P14 in this commit series; logs expire) | Run ids `46228214842` a1 and `46232889157` a1, with the stack |
| 2 | **Name the exact null path.** A diagnostic-only change (the owner's, reviewed) makes `loadCatalog` fail with the function's schema, name, arguments and OID when `def` is null, instead of a bare `TypeError`. The test still fails; it now says which function | The next occurrence names the function; if it is an `audit.*` test function, the lead in §1 is confirmed |
| 3 | **Reproduce deterministically**, not by waiting. A test that runs a copy of `FUNCTION_QUERY` with a controlled delay between the catalog scan and the definition call (a `pg_sleep` column evaluated before `pg_get_functiondef`), while a second connection drops a function in an analysed schema during the delay | A test that fails on demand, in CI, with the same `TypeError`. **If the mechanism does not reproduce, the hypothesis is rejected** and the next candidate is taken, not assumed |
| 4 | **Classify the cause**: *parser* (the analysis assumes `def` is never null and a catalog row can lack one), *migration state* (a migration under test altering a function in scope), or *fixture* (a test creating and dropping functions in scope: §1) | A one-paragraph root-cause statement with the run id of the reproduction |
| 5 | **Fix by the cause**, in a reviewed change: for *fixture*, make the analysis read a database no other test writes to (a template copy taken after migration, or a dedicated database created for the guard), or exclude test-created objects by a rule that cannot hide a real function; for *parser*, handle a catalog row with no definition as an explicit, reported failure naming the function. **A bare `if (def == null) continue` is not a fix**: it would hide a real change in the catalog | The change, reviewed |
| 6 | **Add the regression test**: the deterministic reproduction of step 3 becomes a permanent test that fails before the fix and passes after, plus a test that a function dropped mid-analysis is **reported**, never silently skipped | Test name, the SHA where it fails (before) and passes (after), both CI run ids read |
| 7 | **Run on the combined branch state.** The guard's schema list and footprints change when P9 (payments, nested footprints), P10 (`billing`), P12 (`kyc`, `jobs`, `notifications`) and P11 add functions; run the fixed guard over the union (integration strategy, option 3), and extend `SCHEMAS` to them | The union run id, with the function count by schema |
| 8 | **Measure the base rate**: before the fix, a dispatch loop of the unchanged `main` tree to count failures; after the fix, the same number of runs with zero failures (a stated number, e.g. 50, so "two failures in how many" is known) | Two counts, run ids |
| 9 | **Close** only when 2 to 8 are recorded and P14 has read them, **or** the owner records in writing, with reasoning, that the risk is accepted | The closure note in `PROBLEMS_LOG.md` |

## 3. If the live-catalog method is to be replaced

Only with the reviewer's written acceptance, and only with an **equivalence proof** so the lock requirement is not downgraded:
the replacement (for example reading function definitions from the migration files) must, on a quiet database, yield **the same
set of functions and the same computed footprint for every function** as the live-catalog method, and the comparison is itself a
CI test that fails if they diverge. A replacement that checks fewer functions, or fewer kinds of lock, is a downgrade and is refused.

## 4. What P14 does meanwhile

P14 cites the lock-order guard as evidence in **no** register row (H-34, H-06, H-30 stay class 3 or lower); records any further
occurrence in `PROBLEMS_LOG.md` with run id, head and excerpt; and does not re-run a job to turn it green.
