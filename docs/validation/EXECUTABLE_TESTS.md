# Executable test definitions (specifications to be coded after approval)

**Status:** specifications, **not code and not run**. They are written as given/when/then with the concrete statements the test would
execute, so that an engineer can implement each without interpretation and a reviewer can judge whether it would fail when the control
is removed. P14 writes no test code until the plan is approved. Source: `CROSS_PHASE_DECISIONS.md` §14 and §15, read at `bfa338a`.

**Names are illustrative.** Object names written here that belong to another phase (`tenancy.restriction_state`, `payments.settled_share`,
`tenancy.apply_restriction`, `lift_restriction`, the column names `gross_amount_minor` and `provider_fee_minor` taken from §15.1) are the
semantics the reviewer described; the **owners' contracts fix the real names and signatures**, and the tests are adjusted to them. The
catalogue queries in §1.1 are schematic (parameters and filters to be completed when coded).

## 0. Plan versus evidence (read this first)

Every table below has two columns and they are never merged:

- **Plan** = this specification exists and where. A plan is **not** evidence that anything works.
- **Evidence** = a CI run, read on an exact head, in which the test **passed** on the unmodified tree **and failed** under its sabotage.
  Until both are recorded the Evidence cell says **none**.

**Today every Evidence cell in this file is "none".** The status words are used exactly: a **closure plan** says what would close a
problem; **closure evidence** is the record that it did. **A later passing run closes nothing**: a green run after a failure is not
a cause, a fix or a regression test.

CI conventions for all tests below: PostgreSQL 16 service, a fresh database per test cloned from a migrated template, synthetic data, fake
provider, no secret in any output, the failure message names the object that failed.

---

## 1. P-22: the privilege manifest against the live catalogue

**Artefacts (P15 produces, P14 validates).** (a) The **manifest**: roles, memberships, schemas, tables, columns, functions, ownership,
grants, default privileges, one row per role and function with signature, owner, caller, grant path, data read, state changed, lock
categories and tests. (b) The **effective-privilege validator** that compares the live database with the manifest and fails on any
**missing** required privilege **and any excess** one. The manifest is **not hand-kept**: it is checked against the migrations. P14's
test validates the manifest against the **effective database**.

**Test file (proposed):** `packages/db/test/privilege-manifest.test.ts`. Manifest at `packages/db/sql/manifest/privileges.json` (P15's).

### 1.1 The queries the validator runs (the executable core)

```sql
-- Q1 roles and attributes
SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
  FROM pg_roles WHERE rolname LIKE 'alphakolect_%';
-- Q2 memberships, both directions
SELECT m.rolname AS member, g.rolname AS granted
  FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member JOIN pg_roles g ON g.oid = am.roleid
 WHERE m.rolname LIKE 'alphakolect_%' OR g.rolname LIKE 'alphakolect_%';
-- Q3 function EXECUTE, including PUBLIC (grantee 0) and the owner default of a NULL ACL
SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args,
       coalesce(a.grantee, 0) AS grantee_oid, a.privilege_type
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  LEFT JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a ON true
 WHERE n.nspname = ANY ($1) AND p.prokind = 'f';
-- Q4 table and column privileges
SELECT n.nspname, c.relname, coalesce(a.grantee,0), a.privilege_type
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
 WHERE n.nspname = ANY ($1) AND c.relkind IN ('r','v','m','S','p');
-- Q5 schema and database create rights, ownership
SELECT nspname, has_schema_privilege(r.oid, nspname, 'CREATE') FROM pg_namespace, pg_roles r WHERE r.rolname LIKE 'alphakolect_%';
SELECT c.relname, r.rolname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname IN ('alphakolect_app','alphakolect_worker');
-- Q6 default privileges (what a function created later receives)
SELECT defaclrole::regrole, defaclnamespace::regnamespace, defaclobjtype, defaclacl FROM pg_default_acl;
```

### 1.2 The tests

| ID | Given / when | Then (must hold) | Plan | Evidence |
|---|---|---|---|---|
| **MV-0** baseline | A freshly bootstrapped, migrated database; run the validator against the manifest | Exit 0; every role's attributes, memberships, tables, columns, functions, ownership, grants and default privileges **equal** the manifest | this section | none |
| **MV-1** extra function grant | `GRANT EXECUTE ON FUNCTION <lane function> TO alphakolect_worker;` then validate | **Fails**, naming the function and role | this | none |
| **MV-2** PUBLIC grant | `GRANT EXECUTE ON FUNCTION <fn> TO PUBLIC;` | **Fails**, naming the function and `PUBLIC` | this | none |
| **MV-3** membership | `GRANT alphakolect_migrator TO alphakolect_worker;` (and the reverse) | **Fails**, naming the membership | this | none |
| **MV-4** table privilege | `GRANT SELECT ON <table> TO alphakolect_worker;` | **Fails**, naming the table | this | none |
| **MV-5** schema create | `GRANT CREATE ON SCHEMA <schema> TO alphakolect_app;` | **Fails**, naming the schema | this | none |
| **MV-6** BYPASSRLS | `ALTER ROLE alphakolect_app BYPASSRLS;` | **Fails**, naming the attribute | this | none |
| **MV-7** dangerous default privilege | `ALTER DEFAULT PRIVILEGES FOR ROLE alphakolect_migrator GRANT EXECUTE ON FUNCTIONS TO PUBLIC;` then `CREATE FUNCTION <lane schema>.t() ...` as the migrator | **Fails**, naming the default ACL and the new function | this | none |
| **MV-8** revoked required function | `REVOKE EXECUTE ON FUNCTION <required fn> FROM <the role that needs it>;` | **Fails** as **missing**, naming function and role | this | none |
| **MV-9** app owns a tenant table | `ALTER TABLE <tenant table> OWNER TO alphakolect_app;` | **Fails**, naming the table | this | none |
| **MV-10** new function missing its PUBLIC revoke | A migration-shaped `CREATE FUNCTION ...` with no `REVOKE ... FROM PUBLIC` (PostgreSQL grants `PUBLIC` EXECUTE by default) | **Fails** before any role uses it | this | none |
| **MV-11** manifest vs migrations | Edit the manifest to omit a function a migration creates (and the reverse) | **Fails** the drift check, naming the function | this | none |
| **MV-12** operator and monitor | Give the operator role a customer-data table privilege; give the monitor role anything beyond its counts function | **Fails**: no general customer-data access (§15.3) | this | none |
| **MV-13** output hygiene | Run MV-0 and capture output | Contains no password, key or connection string | this | none |

Closure of P-22 needs: the manifest complete (the reviewer found rows missing), MV-0 passing on an exact head, **each of MV-1 to MV-12
failing under its mutation** with run ids, and P15's read-only run in each real environment (PROD, open until recorded).

---

## 2. P-24: the no-pooler decision, and the gate for any later pooler

**Decision (§14.3, provisional):** no pooler in the first release. **Test files (proposed):** `apps/api/test/deployment/connection-path.test.ts`
and the same checks as the API's startup assertion.

### 2.1 The deployment check that asserts none (the executable core)

```ts
// run on one client connection, outside any transaction
const probe = randomUUID();
await c.query(`SELECT set_config('alphakolect.probe', $1, false)`, [probe]);     // session level
const back = (await c.query(`SELECT current_setting('alphakolect.probe', true) AS v`)).rows[0].v;
assert(back === probe);                                                          // D-1 session state survives
const pids = new Set();
for (let i = 0; i < 20; i++) pids.add((await c.query(`SELECT pg_backend_pid() AS p`)).rows[0].p);
assert(pids.size === 1);                                                         // D-2 one backend process
assert(`${cfg.host}:${cfg.port}` === manifest.database.endpoint);                // D-3 the declared endpoint
const r = (await c.query(`SELECT r.rolbypassrls, r.rolsuper,
   EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid AND relnamespace::regnamespace::text = ANY($1)) AS owns
   FROM pg_roles r WHERE r.rolname = current_user`, [tenantSchemas])).rows[0];
assert(!r.rolbypassrls && !r.rolsuper && !r.owns);                               // D-4 role cannot bypass RLS, owns nothing
assert(await rlsEnabledOnEveryTenantTable(c));                                   // D-5
assert((await c.query(`SELECT count(*) FROM <a tenant table>`)).rows[0].count === '0');   // D-6 no setting, no rows
```

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **NP-0** baseline | API connected directly | D-1 to D-6 pass; startup succeeds | this section | none |
| **NP-1** transaction-mode pooler | Point the API at a pooler container in transaction mode | D-1 or D-2 **fails**; the API **refuses to start**, naming the assertion | this | none |
| **NP-2** statement-mode pooler | The same in statement mode | **Fails**, and no tenant request is answered with another tenant's data | this | none |
| **NP-3** BYPASSRLS | `ALTER ROLE alphakolect_app BYPASSRLS` | D-4 fails; start refused | this | none |
| **NP-4** RLS off | `ALTER TABLE <tenant table> DISABLE ROW LEVEL SECURITY` | D-5 fails; start refused | this | none |
| **NP-5** no empty-setting policy | Remove the policy default so an unset setting matches rows | D-6 fails (critical finding) | this | none |

**Gate for any later pooler (the full P-24 suite, in the deployed mode, on the exact head):** TL-1 context survives a multi-statement
transaction with a savepoint; TL-2 with a pool of **one** server connection and many clients, alternating and concurrent tenants never
see each other's rows and the setting is empty at the start of the next transaction; TL-3 missing setting returns no rows; TL-4 app role
cannot bypass RLS and owns no tables; TL-5 startup check fails closed; TL-6 statement mode refused; TL-7 prepared statements and the mode
agree. The deployment check is changed in the same reviewed change from "no pooler" to the new mode. Evidence: none.

---

## 3. P-25: the lock analysis (plan, not evidence; the problem is OPEN)

**P-25 stays open until a demonstrated root cause, a fix and regression evidence. A later passing run closes nothing.** The rule that
`if (def == null) continue` is not a fix stands (`P25_CLOSURE_PLAN.md` §2).

**Test file (proposed):** `packages/db/test/lock-analysis-snapshot.test.ts`.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **LA-1** diagnostics | `loadCatalog` meets a row whose `pg_get_functiondef` is null | The test **still fails**, with the function's schema, name, arguments and OID, and the list of functions present at that moment | `P25_CLOSURE_PLAN.md` step 2 | none |
| **LA-2** deterministic reproduction | A copy of `FUNCTION_QUERY` with `pg_sleep(1)` evaluated before `pg_get_functiondef`; a second connection runs `CREATE FUNCTION audit.p25_probe()` then `DROP FUNCTION audit.p25_probe()` during the sleep | **Reproduces the null** (the same `TypeError`): the hypothesis is shown. If it does not, the hypothesis is rejected and the next candidate (parser, migration state) is tested | step 4 | none |
| **LA-3** regression | After the fix: the same interleaving | **No failure** and a dropped function is **reported**, never skipped; **and the test fails on the pre-fix tree** | step 7 | none |
| **LA-4** no silent skip | Sabotage: change the analysis to skip a null definition | LA-3 **fails** (a dropped function is no longer reported) | step 7 | none |
| **LA-5** combined function set | Run the guard on the union of branches with `SCHEMAS` extended (`billing`, `kyc`, `jobs`, `notifications`, `payments`, `loans`...) | Every function in every schema is analysed; the function count per schema is recorded | step 8 | none |
| **LA-6** rate before and after | A dispatch loop of N runs of the unchanged tree, then N runs after the fix | Failure counts recorded; **before** is a measurement, not a target for green | steps 3, 9 | none |

---

## 4. The S5 race: a suspension against an in-flight money move

**Decision (§15.2, recommended; P4, P5, P10 and the reviewer confirm):** a money-moving (S5) operation takes **`FOR SHARE`** on the
merchant's restriction state row, in **category 23**, **after** its own domain locks and **before** any outbox enqueue (27);
`tenancy.apply_restriction` and `lift_restriction` take **`FOR UPDATE`** on the same row. Ascending order for every S5 operation
(payments 18, loans 20, investments 21, billing 19 then 23). The authorization point is the moment the share lock is held. A recheck
alone does not close the race (check, a suspension commits, the money moves).

**Test file (proposed):** `packages/db/test/restriction-race.test.ts` (two real connections, a barrier built from advisory locks).

```sql
-- connection A (the S5 operation), inside its transaction, after its domain locks:
SELECT 1 FROM tenancy.restriction_state WHERE merchant_id = $1 FOR SHARE;      -- category 23
SELECT pg_advisory_lock(<barrier>);                                            -- hold here until released
-- ... the money move and its entry, then COMMIT
-- connection B (the suspension):
SELECT tenancy.apply_restriction($1, ...);       -- takes FOR UPDATE on the same row; must WAIT while A holds the share lock
```

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **SR-1** operation first | A holds the share lock and has not committed; B calls `apply_restriction` | B **waits** (`pg_stat_activity.wait_event_type = 'Lock'` for B); when A commits, A's move **is committed before** the restriction (its entry id/commit order precedes the restriction row's); then B commits | this section | none |
| **SR-2** suspension first | B has committed the restriction; A then starts the S5 operation | A takes the share lock after B, **sees the restriction** and is **refused**: no entry, no state change, no outbox row | this | none |
| **SR-3** simultaneous start | A and B released from a barrier together, 200 repetitions | Exactly **one of the two serial outcomes** every time; never "restricted and also moved after the restriction committed" | this | none |
| **SR-4** lift | `lift_restriction` (FOR UPDATE) against an in-flight S5 operation, both orders | An operation that started under the restriction stays refused; one that committed first is unaffected; no operation proceeds on a half-lifted state | this | none |
| **SR-5** order | An S5 operation acquires domain (18, 19, 20 or 21), then 23, then 27 (enqueue); a second chain starts at 27-bearing code first | No deadlock; the lock acquisition order observed (`pg_locks` sampled) is ascending. **Not asserted through the lock-order guard** while P-25 is open | this | none |
| **SR-6** the cost | `apply_restriction` with `lock_timeout` while an S5 operation is slow | The suspension **fails whole** with a retryable error, never half-applied; the audit shows the attempt | this | none |
| **SR-7** the lock-free read | `assert_authority`'s lock-free read approves a request, then a suspension commits, then the move runs (a hook between check and move) | The move is **refused at the share lock**, proving a pre-check alone is insufficient | this | none |
| **SR-8** sabotage | Replace `FOR SHARE` with no lock, then with `FOR KEY SHARE` | SR-1 (B does not wait) **and** SR-7 (the move succeeds after the suspension) **fail** | this | none |

Owners: P10 (states the exact row and the cost), P4 and P5 (approve the contract change), P14 (this validation). Class: designed, not implemented.

---

## 5. Gross, fee and net (option B, §15.1)

**Semantics to preserve:** `amount_minor` **keeps its meaning, the net credited**; existing records are not redefined; new columns
`gross_amount_minor` and `provider_fee_minor`; a fee the provider reported as zero is **a value**; a missing or null fee is an
**invalid answer**; **historical rows stay explicitly unknown** (both null, with a CHECK that a row is fully known or fully unknown);
all values whole non-negative minor units; fee greater than gross refused; the invariant `gross - fee = net credited`; the migration
**never alters a posted ledger entry**; recording gross and fee does not show the money has settled.

**Test file (proposed):** `packages/db/test/payments-gross-fee-net.test.ts`.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **GF-1** invariant | Insert and process verified deposits with (gross, fee) = (150000, 2250), (100, 0), (1, 0) | Stored net = gross − fee in every row; the entry credits the **net**; `provider_transactions` has all three values | this section | none |
| **GF-2** the CHECK | `INSERT` with gross 100, fee 30, net 69 | **Refused** (`amount_minor = gross_amount_minor - provider_fee_minor`) | this | none |
| **GF-3** missing fee gives no credit | A verified deposit whose fee is absent, null, negative, decimal, wrong type, unsafe, or greater than gross | **No ledger credit**; event pending; a finding opens at once (F-1) | `X_ACTION_TESTS.md` T-F1a | none |
| **GF-4** a stated zero | Fee 0 reported | Stored as a **value** 0 (not as unknown); accepted only as the written reply permits (T-F1b) | this | none |
| **GF-5** historical rows stay unknown | Seed rows before the migration; apply the migration | The historical rows have `gross_amount_minor IS NULL AND provider_fee_minor IS NULL`; **no invented values**; a CHECK refuses a row with exactly one of the two null | this | none |
| **GF-6** the ledger is never altered | Checksum `ledger.journal_entries`, `journal_lines` and `balance_projection` over the seeded rows before and after the migration | **Byte-identical**: the migration changed no posted entry | this | none |
| **GF-7** replay and retry | The same notification twice, concurrently and a day apart; a retried worker pass; a reconciliation run | One row, one credit, the same gross and fee; no second entry | this | none |
| **GF-8** not settlement | A recorded deposit | Its settlement state is a separate field; gross and fee do not mark it settled or available | this | none |
| **GF-9** sabotage | Drop the CHECK; let the worker derive fee as 0 when absent | GF-2 and GF-3 **fail** | this | none |

Owner: P9 (authorization of the migration is the reviewer's). Class: designed, not implemented; the code is not authorized.

---

## 6. The reporting-lag item T: its lifecycle

**Definition (§14.3, §15.3):** T is money Paystack has **settled** and that is **already attributed to a wallet**, awaiting its line in the
per-transaction report. Lifecycle: **`settled_unattributed` → `matched` → `resolved`**. It differs from **unmatched money U** (money in
the pool with no wallet). The reconciliation identity is **`sum S + U + T = A`** (settled shares, unmatched, reporting lag, provider
available balance). A recorded deposit is never placed in U.

**Test file (proposed):** `packages/db/test/reporting-lag.test.ts`.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **RL-1** opens | A settlement listing shows money settled to a wallet; the per-transaction report has no line for it | A T item opens in `settled_unattributed` with its amount, wallet and age | this section | none |
| **RL-2** match | The report line arrives with the same provider reference and amount | The item moves to `matched`, then `resolved`; the identity still holds | this | none |
| **RL-3** late report | The line arrives after the age bound | A **finding** was opened at the bound; the late match closes the item and the finding is marked resolved by the match, not deleted | this | none |
| **RL-4** conflicting amount | The line's amount differs from the item's | The item stays unresolved; a finding opens; **no ledger adjustment is made to match** | this | none |
| **RL-5** never arrives | No line within the bound | A finding; the item stays open and visible; never silently dropped | this | none |
| **RL-6** the identity | Random sequences of deposits, settlements, reports, reversals (property-based) | `sum S + U + T = A` holds after every step | this | none |
| **RL-7** not unmatched | A recorded, attributed deposit awaiting its report line | Counted in **T**, never in **U** | this | none |
| **RL-8** illegal moves | `resolved → settled_unattributed`; `matched` with no line | **Refused** | this | none |
| **RL-9** sabotage | Count T in U; adjust the ledger on a conflict | RL-7 and RL-4 **fail** | this | none |

Owner: P9. Class: designed, not implemented (the settlement source is undecided).

---

## 7. The settled-share definer chain

**Contract (§14.3, §15.2):** the function returning the settled share takes its subject from a **trusted, locked billing row inside a
definer chain**; **no login role holds EXECUTE**; only P10's one definer function calls it, passing the merchant it has locked (derived
from the locked billing row, never from a caller value); **the billing row is locked before the settled-share calculation**; results
`ok`, `awaiting_settlement`, `insufficient`, `unknown`; **`awaiting_settlement` and `unknown` are never spendable**; incomplete or
unavailable settlement information returns `awaiting_settlement` or `unknown`, never spendable funds from uncertainty.

**Test file (proposed):** `packages/db/test/settled-share-chain.test.ts`.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **SS-1** roles cannot call | As `alphakolect_app` and as `alphakolect_worker`: `SELECT payments.settled_share(...)` | **42501 permission denied**; `PUBLIC` has no EXECUTE | this section | none |
| **SS-2** only the definer chain | P10's charge function runs | It calls the settled-share function and the call succeeds; the catalogue shows exactly one caller | this | none |
| **SS-3** subject from the locked row | Call P10's function with a business id that differs from the locked billing row's, or via a signature that offers none | The merchant used is the **locked row's**; a caller value is ignored or the signature has no such parameter | this | none |
| **SS-4** lock order | A concurrent update of the same billing row while the calculation runs | The billing row lock is taken **before** the calculation: the concurrent update waits until the charge transaction ends | this | none |
| **SS-5** outcomes | Settled ≥ charge; settled < charge but confirmed ≥ charge; settled and confirmed < charge; settlement information incomplete or provider unavailable | `ok`; `awaiting_settlement`; `insufficient`; `unknown` respectively | this | none |
| **SS-6** never spendable | For every outcome other than `ok`, run the charge | **No ledger entry, no restriction**, the business is not suspended on `awaiting_settlement` or `unknown` | this | none |
| **SS-7** fail closed | Force an exception inside the calculation | The charge does not proceed (`unknown`, never `ok`) | this | none |
| **SS-8** sabotage | Grant EXECUTE to the app role; make `unknown` return `ok`; take the merchant from an argument | SS-1, SS-6 and SS-3 **fail** | this | none |

Owners: P9 (the function and its figure), P10 (the one caller), P15 (grants, via the manifest). Class: designed, not implemented.
