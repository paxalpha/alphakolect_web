# Integration-order validation

**Status:** a specification (no code, no run). **Source:** `docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md` at `origin/feat/p9-paystack` `dcf5a27`
(§1 dependencies that must exist before a caller is built; §2 waves; §3 the parent-owned integration branch). **Plan versus evidence:** this file is the
**plan** for the validation; **there is no evidence**. Nothing here authorizes a migration, a merge or the integration branch; the branch is the parent's
(decision D-11) and "created at the start of wave 1".

## 1. What is validated

The integration plan fixes an order: **an object a caller needs must exist before the caller is built, applied and tested.** The failure it guards against
is a clean install that applies a caller's migration before the migration that creates what it calls, or a lane that works only because of the order in
which it happened to be merged. A migration "out of this order is a defect, not a conflict to resolve at merge time" (decisions §4).

**Two properties, both tested on the integrated result (the union), never lane by lane:**

1. **Clean install:** an empty database, every migration of every integrated lane applied in the filename order, ends with all objects present and
   every caller's dependencies satisfied **at the moment each caller is created and first run**.
2. **Upgrade:** the database at the last release (`main`'s migrations applied, populated by fixtures) takes the union's new migrations forward without error
   and without altering any earlier migration or posted entry.

## 2. The dependency table, as tests

Rows are the integration plan's §1 table. "Must precede" names what is checked. A function body in PL/pgSQL is **not** tracked by PostgreSQL's dependency
catalogue, so a caller can be created before its callee and fail only when it runs: **the check is therefore by execution (the first call) and by a static
table of declared dependencies**, not by `pg_depend` alone.

| # | Object (owner) | Callers | Must precede | Test |
|---|---|---|---|---|
| 1 | `util.wat_date`, `util.wat_midnight` (P10, step 0a, **its first migration**) | P9 deposit date, P10, P11, P12 | Every migration that creates a function referencing them; the first run of each | **IO-1, IO-2, IO-3** |
| 2 | Shared money arithmetic and the range rule (P6) | P9, P10, P11 | Any migration using a rounding or ceiling rule | IO-2, **and the three-place range test of `X_ACTION_TESTS.md` §1** |
| 3 | Lock category map 18 to 28 in the guard (P12, P10, P11, P9) | Every lane with a lock | Every migration that declares a lock footprint above 18 | **IO-6** |
| 4 | `jobs.enqueue_event` and the outbox (P12) | P10 events, P9 `record_inflow` via the limit hook | Every producer function; the producers' first call | **IO-1, IO-2, IO-3**, and `X_ACTION_TESTS.md` T-X1 to T-X3 |
| 5 | The restriction state row, `apply_restriction`, `lift_restriction`, the `assert_authority` change (P10 builds; P4 and P5 approve) | Every S5 operation, P11 maturity, P12 | Every function that takes the share lock | IO-2, IO-3, **SR-1 to SR-8** |
| 6 | `payments.check_settled_share` and the settlement source (P9) | P10 `settle_merchant` | `billing.settle_merchant` | IO-2, IO-3, **SS-1 to SS-8** |
| 7 | The fee correction and the gross and fee columns (P9) | Statements, reconciliation, P10 | Any reader of those columns | IO-2, GF tests, FI-U tests |
| 8 | P6 chart and templates for the loan charge and billing | P10, P11 | Any posting that uses the new accounts or templates | **IO-7** |
| 9 | The role matrix, manifest and validator (P15 with P9 and P14) | Every grant | Any migration that grants or creates a function | **MV-0 to MV-13** (a function granted but missing from the manifest fails) |
| 10 | The limit hook in payments order creation (P9 owns; P12 supplies the functions) | P12 KYC limits | `kyc.*` callers | IO-2, IO-3, H-35 |

## 3. The tests

**Test file (proposed):** `packages/db/test/integration-order.test.ts`, run on the integration branch's head when the parent creates it, and on each lane's head
for the rows it owns. Pins are read from the pin register, never copied.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **IO-1** clean install | An empty PostgreSQL 16; apply **every** migration of the union in filename order, then the role bootstrap and the manifest check | Exit 0; every object in §2's "Object" column exists; the functions of every lane are present; no migration needed to be applied twice | this section | none |
| **IO-2** callers after callees | A table of declared dependencies (caller migration, callee object), kept beside the migrations | For every row, the migration creating the callee sorts **before** the migration creating the caller; a caller whose callee is created later **fails** the test naming both | this | none |
| **IO-3** first call | After IO-1, call each caller once with synthetic data in a minimal state (a business, a customer, an event) | Each runs without "function does not exist" or "relation does not exist"; a missing callee fails the call and the test | this | none |
| **IO-4** upgrade | A database migrated to `main`'s head and populated by the fixtures (a posted collection, a remittance, a deposit); apply the union's later migrations | Applies cleanly; `ledger.journal_entries`, `journal_lines` and `balance_projection` are **byte-identical** for the existing rows (the GF-6 checksum); the existing tests pass | this | none |
| **IO-5** forward-only | Compare every migration present on `main` with the same path on the union | **Unchanged** (a hash per file): no lane edited an earlier migration | this | none |
| **IO-6** the category map first | Read the guard's category map; read every declared footprint in the union | Every category used (18 to 28) is **in the map**, and the map's change precedes the first migration that uses a category above 18; **the guard is not evidence until P-25 is closed**, so IO-6 also runs the dynamic ordering test (SR-5) | this | none |
| **IO-7** chart before posting | For each posting template introduced by P10 or P11, the account it posts to exists in the P6 chart **at the time the template's migration runs**, for a ledger opened before and after the migration | A template posting to a missing account fails; P6 owns the chart (D-06) | this | none |
| **IO-8** order violated | **Sabotage:** rename a caller's migration so it sorts before its callee's (the WAT functions, then the outbox) | IO-2 and IO-1 **fail**, naming the pair | this | none |
| **IO-9** no hidden order | Apply the union's migrations in **two different valid orders** (any order that respects IO-2's table, for lanes that declare independence: P10 and P11, P12's tables and P11's) | Both produce the **same catalogue** (a diff of function signatures, grants and constraints is empty): independent lanes do not depend on the order between them | this | none |
| **IO-10** the waves | Wave 0 objects (WAT functions, money arithmetic, the category map, the manifest skeleton) merged before wave 1 (outbox, restriction record, fee correction) before wave 2 (billing, loans, settlement); checked by the integrated SHAs the parent records | The recorded SHA order matches the plan; a wave-2 head without its wave-0 and wave-1 SHAs in its ancestry fails the check | this | none |

## 4. Who does what, and what is not validated here

- **The parent** creates the integration branch (D-11) at the start of wave 1 and records every integrated SHA. **P14 never creates it**, and runs IO-1 to
  IO-10 on it **only after** the parent has.
- **Each lane** owns its migrations' order and the declared-dependency table rows for what it adds; a missed row is a P14 finding routed to the lane.
- **Not validated here:** that a migration is correct (each lane's tests), that production applies in the same order (P15's runbook; a PROD item), and
  that any wave is approved (the reviewer's and the lead's decision).

## 5. Evidence and closure

Closure evidence is the CI run on the integration branch head (exact SHA, read) in which IO-1 to IO-7 and IO-9 pass, **and** IO-8 fails under its sabotage,
with the integrated SHAs listed. Until that exists, **the integration order is a plan**, and no document says the lanes integrate cleanly.
