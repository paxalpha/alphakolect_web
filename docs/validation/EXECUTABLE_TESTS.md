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

> **Amended by §8.1 (the reviewer's fourth verdict):** the equality `amount_minor = gross - fee` is **not frozen** until Paystack confirms the fee incidence. GF-1 and GF-2 are the invariant to prove **once confirmed**; until then the migration carries only the validity checks, and FI-U1 to FI-U6 apply.

**Test file (proposed):** `packages/db/test/payments-gross-fee-net.test.ts`.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **GF-1** invariant | Insert and process verified deposits with (gross, fee) = (150000, 2250), (100, 0), (1, 0) | Stored net = gross − fee in every row; the entry credits the **net**; `provider_transactions` has all three values | this section | none |
| **GF-2** the CHECK | `INSERT` with gross 100, fee 30, net 69 | **Refused** (`amount_minor = gross_amount_minor - provider_fee_minor`) | this | none |
| **GF-3** missing fee gives no credit | A verified deposit whose fee is absent, null, negative, decimal, wrong type, unsafe, or greater than gross | **No ledger credit**; event pending; a finding opens at once (F-1) | `X_ACTION_TESTS.md` T-F1a | none |
| **GF-4** a stated zero | Fee 0 reported | **Rejected** until Paystack confirms the treatment (register §19.1): no credit, a finding, the event retryable. If Paystack later confirms zero, it is stored as a **value** 0, never as unknown, by a reviewed change | this | none |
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

---

## 8. Additions from the reviewer's fourth verdict (register §17, read at `dcf5a27`)

Same rules as §0: **plan only, evidence none**, names illustrative.

### 8.1 Gross, fee and net, with the fee incidence unconfirmed (replaces the constraint wording of §5)

**§17.1:** `gross - fee = net credited` holds **only if the provider deducts the fee from what is credited.** Who bears the fee and how Paystack
collects it is **not confirmed** (owner Q2, the provider's written reply). So **the table constraint `amount_minor = gross_amount_minor - provider_fee_minor`
is not frozen** until Paystack confirms. **GF-1 and GF-2 above are therefore conditional: read them as the invariant to be proven once the treatment is
confirmed, not as a constraint to add now.** Until then the migration carries **only the validity checks**: whole non-negative units, fee not above
gross, fully known or fully unknown. P9 defines **five distinct meanings** (the amount received in the provider transaction; the fee charged; the amount
settled to the merchant balance; the amount credited to the wallet; and who bears the fee, as a transaction attribute or a reference to a versioned fee
policy).

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **FI-U1** no frozen equality | The migration as authorized for the unconfirmed state | The catalogue holds **no** CHECK equating `amount_minor` with gross minus fee; it holds the validity checks (whole, non-negative, fee ≤ gross, both-or-neither null) | this section | none |
| **FI-U2** five meanings kept apart | A deposit processed under each of three scenarios the provider might confirm: (a) the fee is deducted from the credit; (b) the fee is added on top (the business pays it separately); (c) the platform bears it | Each of the five meanings is stored in its own place and **none is derived from another by assumption**; the credited amount equals what the recorded policy says, whichever policy applied | this | none |
| **FI-U3** who bears the fee | Each deposit records the incidence, either directly or by reference to a versioned policy | A statement can say who actually paid it; changing the policy later does **not** rewrite earlier deposits | this | none |
| **FI-U4** nothing from an assumption | The incidence is unknown (no confirmed policy) | No credit that **depends** on the incidence is posted as final: the deposit is held or posted with the incidence marked unknown, **never guessed** | this | none |
| **FI-U5** the equality, once confirmed | After Paystack confirms the treatment and the constraint is authorized | The constraint is added by a **later forward migration**, tested against existing rows (historical rows stay unknown and are exempt), duplicate delivery, retries and reconciliation, and **never alters a posted entry** (GF-5, GF-6 apply unchanged) | this | none |
| **FI-U6** sabotage | Add the equality constraint now; derive the fee as zero when absent | FI-U1 and the F-1 tests fail | this | none |

### 8.2 The reporting-lag item is a candidate residual and is never spendable

**§17.1:** `sum S + U + T = A` is a **reconciliation heuristic**: a residual inside the pending total is not thereby caused by those deposits. T stays
**non-spendable**, is described as a **candidate residual** (the candidate wallets and possible transactions are recorded, none claimed as matched), and
other provider-side adjustments are **named** so they cannot be absorbed into T. S rises **only when a report line matches**.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **RL-10** never spendable | T is positive for a wallet; a charge, withdrawal or payout is attempted against an amount that exists **only** as T | **Refused**; the settled-share result is not `ok` | this | none |
| **RL-11** candidates, not matches | A T item is opened | It lists the candidate wallets and possible transactions and **claims none as matched**; no ledger entry is posted for it | this | none |
| **RL-12** other adjustments are named | Provider-side adjustments occur (a fee correction, a reversal, a rounding difference, a chargeback) | Each is recorded under its own name and **cannot** be counted into T; a residual that fits several causes is reported as such | this | none |
| **RL-13** S moves only on a match | A settlement listing raises the provider's figure with no report line | **S does not rise**; it rises when a report line matches; the difference stays in T as a candidate | this | none |
| **RL-14** the heuristic is labelled | The reconciliation output | States that the identity is a heuristic and that a residual is not proof of cause | this | none |
| **RL-15** sabotage | Count T as spendable; let S rise on the listing alone | RL-10 and RL-13 fail | this | none |

### 8.3 Three runtimes: the relay and mail runtime cannot start a financial scheduled task

**Decided by the reviewer (register §19):** **payments** = `alphakolect_worker` (the Paystack API key only), **platform** = `alphakolect_platform` (database, mail, storage), **core jobs** = `alphakolect_core_jobs` (database only); the API stays `alphakolect_app`; the platform runtime **never runs `jobs.run_scheduled_task`**; `alphakolect_operator` and `alphakolect_monitor` are proposed names until confirmed. Core jobs covers (billing,
investment maturity, loan verification, retention purges, KYC scheduling). Billing needs no Paystack credential and must not share that boundary.

**Test file (proposed):** `packages/db/test/runtime-separation.test.ts`, plus the deployment check of §2 run per runtime.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **RT-1** platform cannot run financial tasks | Connect with the **platform** runtime's role and call `jobs.run_scheduled_task` for each financial task (billing pass, investment maturity, `loans.verify_balances`, retention purge, KYC scheduling) | **42501** for every one; nothing written | this section | none |
| **RT-2** core jobs can | The **core jobs** role runs each of those tasks | Succeeds; the run is recorded | this | none |
| **RT-3** payments cannot run billing | The payments (worker) role calls the billing passes | **42501**; the worker holds no EXECUTE on `billing.*` | this | none |
| **RT-4** no foreign credential | Start each runtime's configuration with **another runtime's** secret present (Paystack key in core jobs; mail or storage credential in payments) | The runtime **refuses to start** (or the config validator rejects it), naming the variable **by name, never the value** | this | none |
| **RT-5** the three are different identities | Compare the three runtimes' configured roles and URLs | Three distinct roles; no shared password; none equals the migrator or the operator | this | none |
| **RT-6** the task catalogue | `jobs.task_catalog` holds reviewed-migration rows; a CASE-versus-rows test | Every task in the catalogue is assigned to exactly one runtime; a financial task assigned to the platform runtime fails the test | this | none |
| **RT-7** sabotage | Grant the platform role EXECUTE on one financial task; let the platform runtime hold the Paystack key | RT-1 and RT-4 fail | this | none |

### 8.4 The operator does not hold the migrator credential

**§17.2:** the operator has **its own login and URL**; the migrator URL is never given to the operator; a named administrative procedure that truly needs
the migrator is a separately controlled path. P15 gives the operator a narrow role for routine duties (hold the relay, requeue, restore reconciliation)
and a **separate findings-read function** the operator cannot call directly.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **OP-1** not the migrator | Inspect the operator's role | It is a distinct role, **not** the migrator, with **no membership** in it and no `SET ROLE` to it (`SET ROLE alphakolect_migrator` is refused) | this section | none |
| **OP-2** no DDL | As the operator: `CREATE TABLE`, `ALTER`, `DROP`, `GRANT` | All refused (42501) | this | none |
| **OP-3** narrow EXECUTE | The operator's function list | Exactly the manifest's: hold the relay, requeue, restore reconciliation; **no** customer-data function; **no** EXECUTE on `loans.verify_balances` or on the findings-read function the operator may not call directly | this | none |
| **OP-4** the URL | The deployment check reads the operator runtime's **variable names** and each variable's role (by connecting and asking `current_user`, never printing a value) | The operator's URL resolves to the operator role; **no variable in the operator's environment holds the migrator's credential** (checked by connecting with each and refusing if any resolves to the migrator) | this | none |
| **OP-5** the controlled path | A named administrative procedure that needs the migrator | It is run by a **separate, audited path** (its own credential, issued per use), recorded in the audit | this | none |
| **OP-6** sabotage | Put the migrator URL in the operator's environment; grant the operator membership in the migrator | OP-1 and OP-4 fail | this | none |

### 8.5 `deferred_restricted` maturity

**§17.2:** `investments.mature_investment` has a fifth outcome, **`deferred_restricted`**, which P12 treats as a **successful deferral**: the investment
stays active and is listed again after the lift.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **DR-1** deferral | A due investment of a **restricted** business; the maturity task runs | Outcome `deferred_restricted`; the investment **stays active**; **no ledger entry**, no balance change | this section | none |
| **DR-2** a success, not a failure | The same run, read by P12's scheduler | The task run is recorded **succeeded with a deferral count**; **no retry storm**, no failure finding | this | none |
| **DR-3** after the lift | The restriction is lifted; the task runs again | The investment is listed again and **matures once** | this | none |
| **DR-4** the race | A suspension commits while a maturity run is in flight, both orders (as §4) | Either the maturity commits first and stands, or it sees the restriction and defers; **never half-matured** | this | none |
| **DR-5** idempotent after restart | A restart between deferral and lift; the task runs twice | One maturity (FI-1) | this | none |
| **DR-6** sabotage | Make maturity ignore the restriction; treat the deferral as a failure | DR-1 and DR-2 fail | this | none |

### 8.6 Every S5 operation takes the restriction lock (a validation row)

> **Updated by `S5_CLASSIFICATION_VERIFICATION.md`:** P10 has since re-derived its classification (§23.21) and P14 has read it against the code. SC-2's list is now rows 3 to 7 of that file, and SC-7 to SC-11 are added there. P-30 stays open.

**§15.2 and the integration plan §1:** "P10's classification table lists every existing S5 operation, and P14 verifies the list against the code; a
missed one is a hole in the restriction." **The list does not exist yet** (P10's revision 9 says "P10's own S5 operations: none" and gives category
examples only: payouts, transfers, wallet-funded payments, disbursements). **P14 therefore derives the candidate set from the code on `main` `031e4db`
and requires P10's list to account for every member.** The code-derived set of definer functions that call the ledger's posting core, or start a payment
order:

| Function | What it does | Closed phase |
|---|---|---|
| `savings.move_savings` | Cash withdrawals and transfers to and from target savings (the customer's money, moved by the business) | P8 |
| `savings.approve_remittance` | Confirms cash and credits the customer's savings, fees posted | P8 |
| `savings.record_collection` | Records a collection (cash with the agent) | P8 |
| `savings.cancel_collection` | Cancels a collection with a reversal | P8 |
| `ledger.post_manual_entry` | A manual journal entry | P6 |
| `ledger.reverse_entry` | A reversal | P6 |
| `payments.create_order` | Creates a payment order (a payout, off in this release) | P9 |
| `payments.record_order` | Records a payout's result | P9 |
| `payments.record_event` | Credits an inbound provider deposit (the worker) | P9 |
| `payments.classify_receipt` | Classifies money received | P9 |
| `payments.resolve_unmatched` | Resolves unmatched money | P9 |

(Found by reading the function bodies for calls to the posting functions and the order table: `ledger.post_entry`, `post_template`, `post_reversal` and their
`_locked` variants; `payments.template_accounts` and `ledger.create_account` appear in a text search but do not move money. **A search of this kind can miss a
function, so the test below is catalogue-driven, not this list.**) Which of these are S5 is **P10's classification to make** (by its definition: customer-visible
money movement initiated by the business or its customers); I do not decide it. The first row is the clearest candidate.

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **SC-1** complete classification | A catalogue query for every definer function that calls the posting core or inserts into a payment-order table, joined to P10's classification | **Every such function has a class**; one with none **fails** the test, naming it. A new posting function added by any lane must be classified in the same change | this section | none |
| **SC-2** every S5 takes the lock | For each function classified S5: hold `FOR UPDATE` on that business's restriction row in another connection, then call it | The call **blocks** (`wait_event_type = 'Lock'`); when the update commits as a **restriction**, the call is refused with no entry; when it commits as **no restriction**, the call completes | this | none |
| **SC-3** the order | For each S5 function, the locks taken are domain (18, 19, 20, 21), then the restriction row (23), then the outbox enqueue (27) | Ascending, and the share lock is held **before any posting** | this | none |
| **SC-4** the closed phases | The P8 functions (`move_savings` at least) are changed by a **forward migration** that adds the share-lock step | The earlier migrations are unchanged (forward-only); P8's tests stay green; a P8-specific test shows a withdrawal during a suspension is refused | this | none |
| **SC-5** the exception is stated | `billing.settle_merchant` is an **intentional S7 exception**: it does **not** take `FOR SHARE`; where it raises or lifts a restriction it takes `FOR UPDATE` after 19 | A test shows a charge is not blocked by an existing restriction, and that raising a restriction waits for any in-flight S5 operation | this | none |
| **SC-6** sabotage | Remove the share-lock step from `move_savings`; add an unclassified posting function | SC-2 and SC-1 fail | this | none |

Owner: P10 (classification and the lock rule), P4 and P5 (approval), P8 (the migration to its functions), P9, P11. Class: designed, not implemented.

---

## 9. P14's cross-checks of P9's Option B code (register §19.1, read at `274db89`)

**What is authorized:** the reviewer authorized the narrow Option B **code** on `feat/p9-paystack` (adapter validation, worker failure handling, the
additive migration, the database function and finding changes, tests), exercised only on disposable databases in GitHub Actions. **Not authorized:**
applying the migration anywhere shared or live, real Paystack calls, wallets, deposits, payouts, tunnels, webhook registration, merge or deployment.
F-9 and F-10 are not included. **No `amount_minor = gross - fee` constraint** (not frozen); **an explicit zero fee stays rejected** until Paystack
confirms; netting is a provisional policy.

**The evidence rule here:** two things are recorded apart. **"Seen passing"** is filled only from a CI run on the exact head that I **read** and that
passed as a whole. **"Evidence"** stays **none** until, as §0 requires, the check has also been **seen to fail under its sabotage**. A test title in a
diff is neither. A run that fails or is cancelled shows nothing.

### 9.1 The runs seen on P9's Option B heads (3 December 2026)

| P9 head | Run | Result | What it shows |
|---|---|---|---|
| `9c53092` | `47019502514`, attempt 1 | The "Format, lint, typecheck, test, build" job **cancelled** (secret scan and contract check passed) | Nothing about Option B |
| `d79c0ff` | `47020065532`, attempt 1 | The "Format, lint, typecheck, test, build" job **failed**: in `packages/db`, **12 of 937 tests failed** (2 of 49 files): `lock-order-guard.test.ts` "enforcing mode (R34): no finding at all" (1) and `payments-gross-fee.test.ts` (11, in "recording a deposit with its gross and fee"). Secret scan and contract check passed | **No row below is evidenced.** The failure is P9's to read; it is **not** the P-25 error. I did not diagnose it |
| `becd9c4` | `47020929131`, attempt 1 | The "Format, lint, typecheck, test, build" job **failed**. `packages/contracts` 105 and `packages/db` **938 of 938 passed** (49 files); the failures are in **`apps/api`**, among them `payments/fake-provider.test.ts` and nine or more in `payments/worker.test.ts` (the output I read was cut at ten lines). Secret scan and contract check passed | **No row is evidenced**: a failed run shows nothing under this rule, even where one package passed. The db-level checks may be sound on this head; they are not recorded as evidence until a head's whole run passes. I did not diagnose the API failures |
| `ff472ea` | `47021788741`, attempt 1 (merge of `ff472ea` into `main` `031e4db`) | **All three jobs green.** `packages/contracts` 105 passed (8 files); `packages/db` **938 passed (49 files)**; `apps/api` **2208 passed, 3 skipped (66 files)**; concurrency 38 (5 files) | See the column "Seen passing" in §9.2. **No sabotage run exists**, so no row meets §0's full evidence rule |
| `7e10da9` | `47224772069`, attempt 1 | The main job **failed**: 1 API test of 2211 (the existing worker SIGTERM test, P-34); database 938 passed. `git diff ff472ea 7e10da9 -- apps packages` is empty | Records nothing under the rule, since the whole run failed. The **same code** is what run `47021788741` on `ff472ea` saw pass; that remains the run the "Seen passing" column cites |

### 9.2 The cross-checks

The "P9 test that claims it" column names a test **title read in the code at `d79c0ff`** (`packages/db/test/payments-gross-fee.test.ts` unless stated);
it is a pointer for the reader, **not** a result.

| ID | What must be true | Sabotage that must fail it | P9 test that claims it | Plan | Seen passing: run `47021788741` on `ff472ea` | Evidence (pass **and** sabotage) |
|---|---|---|---|---|---|---|
| **OB-1** | A fee that is **missing, null, zero, negative, fractional, of the wrong type or unsafe** is refused by the adapter | Treat absent as zero | `apps/api/test/payments/paystack-provider.test.ts` (the replaced test); `fake-provider.test.ts` | this | **Passed:** `apps/api/test/payments/paystack-provider.test.ts` (65 tests, 3 skipped: by reading, the on-demand sandbox block) with its refused-fee cases (missing, null, zero, negative, fractional, wrong types, unsafe, above the payment); `fake-provider.test.ts` (21) | **none** |
| **OB-2** | A **fee above the gross**, and a **credit outside the range**, are refused | Drop the range check | the `credits nothing` cases ("a fee above the gross", "a credit of nothing", "a credit above the ceiling") | this | **Passed:** `paystack-provider.test.ts` (fee above or equal to the payment; gross out of range); `packages/db/test/payments-gross-fee.test.ts` (24) | **none** |
| **OB-3** | An invalid fee gives **no credit and no receipt** | Credit gross when the fee is unusable | "with … credits nothing, raises nothing, and tells the platform team once"; the worker test through the API suite | this | **Passed:** `payments-gross-fee.test.ts` (24); `apps/api/test/payments/worker.test.ts` (48), "…credits nothing, makes no receipt, and has one finding" | **none** |
| **OB-4** | The event stays **retryable** with **exactly one finding**; a **duplicate delivery** adds no second finding and no credit | Key findings by attempt; remove the one-finding key | the same cases; "two events with unusable answers have a finding each, each naming its own" | this | **Passed:** the same two files (delivered again: one finding; event stays `pending`) | **none** |
| **OB-5** | A **later valid answer credits once**, however often confirmed | Remove the idempotency | "a later usable answer credits once, however often the payment is confirmed" | this | **Passed:** `payments-gross-fee.test.ts`; `worker.test.ts` | **none** |
| **OB-6** | Another fee for the same credit is a **contradiction**: for a person, nothing more posted | Overwrite the stored fee | "another fee for the same credit is a contradiction…" | this | **Passed:** `payments-gross-fee.test.ts` | **none** |
| **OB-7** | **Historical rows keep gross and fee `NULL`**: nothing fabricated; their amount unchanged | Backfill from the net | "leaves the split of an older row unknown, and its amount as it was: nothing is derived"; "the same money confirmed again is a duplicate, and the older row is not filled in" | this | **Passed:** `payments-gross-fee.test.ts` ("the migration over money already recorded") | **none** |
| **OB-8** | The migration **touches no ledger entry, line or balance** | Make the migration post or rewrite | "touches no ledger entry, line or balance" | this | **Passed:** `payments-gross-fee.test.ts` ("touches no ledger entry, line or balance") | **none** |
| **OB-9** | New rows carry **both** values; the table refuses invalid ones | Allow one without the other | "keeps both beside the credit, and the books receive the credit"; "the table refuses …" | this | **Passed:** `payments-gross-fee.test.ts` (the table's refusals; both kept beside the credit) | **none** |
| **OB-10** | **No** CHECK equates `amount_minor` with gross minus fee | Add the constraint | **No title found that asserts its absence**: P14 requests one, or P14's FI-U1 catalogue check supplies it | this | **none.** I found no test asserting the constraint is absent; the migration's own comment says there is deliberately none (a reading, not a test) | **none** |
| **OB-11** | The **fake provider obeys the same contract** as the real adapter | Make the fake lenient | `fake-provider.test.ts` | this | **Passed:** `apps/api/test/payments/fake-provider.test.ts` (21) | **none** |
| **OB-12** | The old test that treated `null` and zero as equal is **replaced**, not supplemented | Restore it | `paystack-provider.test.ts` at `d79c0ff` (diff of `274db89..9c53092`) | this | **Passed:** `paystack-provider.test.ts`; the title "no fee is no fee" no longer occurs in it at `ff472ea` (reading) | **none** |
| **OB-13** | The new migration is forward-only: earlier migrations unchanged, and it is applied only to disposable databases | Edit an earlier migration | IO-5; the migration is `20261130000100_payments_gross_and_fee` | this | **none.** No run compares earlier migrations or upgrades a populated database for this purpose (IO-4, IO-5 not built) | **none** |
| **OB-14** | The grant inventory and lock plan name the new signatures; no new role gains a privilege | Grant `record_finding` to a runtime | `function-grants.test.ts`, `support/lock-plan.ts` changes | this | **Passed:** `packages/db/test/function-grants.test.ts` (7). `lock-order-guard.test.ts` (41) also passed but is **not relied on** while P-25 is open | **none** |
