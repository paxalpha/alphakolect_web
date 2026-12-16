# P-24 closure plan: tenant isolation and the connection path

**Status:** a plan; **P14 fixes nothing.** Register action X-19 (`CROSS_PHASE_DECISIONS.md` §12.3 and the decision of §14.3, read at
`c0cd988`); scenario H-33. **Problem:** tenant isolation is proven on a **direct** database connection (`row-level-security.test.ts`,
`tenant-schema-guard.test.ts`, `isolation-matrix.test.ts`). The tenant context is `set_config('app.merchant_id', …, true)` inside one
transaction (`apps/api/src/platform/tenant.ts`), so its safety depends on the connection path never separating or reusing a
connection mid-transaction. **Owners:** P15 (the deployed connection path and role), P4 and P5 (the controls). **Blocks:** any claim
that the tenant boundary holds in the deployment.

**Plan versus evidence:** this file is a closure **PLAN**. There is **no closure EVIDENCE**: no deployment check and no run exist. P-24 is **OPEN**. The executable specifications (NP-0 to NP-5 and the gate TL-1 to TL-7) are in `EXECUTABLE_TESTS.md` §2.

## 1. The decision (provisional, the reviewer confirms): no pooler in the first release

**§14.3: no pooler in the first release.** The API connects **directly** to the database, which is the path the isolation tests already
run on. Consequences for this plan:

1. **The first release's evidence is the direct-connection suite plus a deployment check that asserts there is no pooler** (§2). A pooler
   is not tested because none is deployed; it is **asserted absent**, and asserting is a check, not a belief.
2. **Any later pooler is a gate**: it may not be introduced until the full suite of §4 has passed **in the mode that will be deployed**
   (session, transaction; **statement mode is refused outright**), on the exact head, and the deployment check is changed by a reviewed
   change at the same time. Until then adding one is a defect found by the check.
3. P-24 is **closed for the first release only when both** hold: **the direct-connection evidence is complete** (E-1 to E-4 green on the union of branches, with the new lanes' tables and endpoints in the matrices) **and the deployment check proves no pooler** (D-1 to D-6 passing in CI with the sabotage runs failing, and P15's PROD record). Either alone closes nothing. It **re-opens** the day a pooler is proposed.

## 2. The deployment check that asserts no pooler (design)

The check runs at API startup and as a read-only probe an operator runs in each environment. It asserts, with no secret in its output:

| # | Assertion | How |
|---|---|---|
| D-1 | **Session state survives between statements** on one client connection (a pooler in transaction or statement mode would not guarantee it): set a session-level custom setting (`set_config('alphakolect.probe', <random>, false)`), then read it back in a separate round trip | The probe value is returned unchanged |
| D-2 | **The backend process is stable**: `pg_backend_pid()` read on N separate sequential statements (outside a transaction) returns the same value | One distinct pid across N statements |
| D-3 | **The connection is to the database itself**: the configured host and port match the manifest's declared database endpoint, and the server reports itself as PostgreSQL directly (`SELECT version()`, and no admin-console answer such as a pooler's `SHOW POOLS` on the same endpoint) | The manifest P15 drafts names the endpoint; the check compares |
| D-4 | **The connected role is the manifest's role for this runtime** and cannot bypass RLS: `current_user`, `rolbypassrls` false, not superuser, **not the owner of any tenant table or function** | `pg_roles`, `pg_class.relowner`, `pg_proc.proowner` |
| D-5 | **RLS is enabled on every tenant table** in the deployed schema (as designed: the migrator owns the tables and is exempt, a P1 judgement call; the app role is not) | the same catalogue guard the tests use, run against the deployment |
| D-6 | **A missing tenant setting returns no rows**: a tenant-table select with no `set_config` returns zero rows (the probe uses a table with no data it can leak) | A read of the empty-setting case |

**Failure behaviour:** the API **refuses to start** (non-zero exit, a message naming the assertion and no credential) if D-1 to D-5
fail; D-6 failing is a critical finding. **Sabotage proof, in CI:** point the API at a pooler container in transaction mode and in
statement mode: D-1 or D-2 must fail; grant `BYPASSRLS` to the app role: D-4 must fail; disable RLS on one tenant table: D-5 must fail;
remove the empty-setting policy default: D-6 must fail.

## 3. What is checked now (direct connection), unchanged and still required

| # | Assertion | Existing or to write |
|---|---|---|
| E-1 | Every tenant endpoint with a foreign tenant's id answers 404, and a tenant endpoint with no fixture fails | `isolation-matrix.test.ts` (exists on `main`) |
| E-2 | Every table with a `merchant_id` column has RLS, `UNIQUE (merchant_id, id)` and composite keys | `tenant-schema-guard.test.ts`, `row-level-security.test.ts` (exist) |
| E-3 | Tenant data is reached only through repositories taking a `TenantContext` | `tenant-scope-guard.test.ts` (exists) |
| E-4 | The new lanes' tables and endpoints are in all three, on the **union** of branches | to run on the combined branch state |
| E-5 | D-1 to D-6 | to write (the owner's, P4/P5 and P15) |

## 4. The gate for any later pooler (not needed for the first release)

Before a pooler is allowed, in **the mode that will be deployed**, on the exact head, in CI with a pooler service container:

| # | Assertion |
|---|---|
| T-1 | **The context survives**: a transaction with several statements and a savepoint sees its tenant at every step |
| T-2 | **No leakage between tenants**: with a pool of one server connection and many clients, alternating and concurrent tenants never see each other's rows, and the setting is empty at the start of the next transaction on that server connection |
| T-3 | **A missing setting returns no rows** |
| T-4 | **The app role cannot bypass RLS and owns no tables** |
| T-5 | **The startup check fails closed** on `BYPASSRLS`, superuser, a table owned by the role, or RLS off |
| T-6 | **Statement mode is refused**: the API fails its probe or its first tenant request, and never answers with another tenant's data |
| T-7 | **Prepared statements and the mode agree** (the driver works under the deployed mode, or the setting that disables them is fixed in the deployment) |

with the same sabotage proofs as §2. The deployment check of §2 is **changed in the same reviewed change** so it asserts the new mode
rather than "no pooler", and the first release's "none" assertion is not left to rot.

## 5. What stays open, and closure evidence

| Item | Class |
|---|---|
| D-1 to D-6 in CI with the sabotage runs failing; E-1 to E-4 green on the union | **IMPL** |
| The same probes run read-only by an operator in each real environment, recorded by P15 | **PROD**, open until recorded. P14 never tests production |
| A managed database provider that places a pooler in front without the project's choice | Recorded as a residual risk until P15's environment runs D-1 to D-3 and they pass |

**Closure evidence:** P15's statement of the connection path (no pooler) and the manifest endpoint; the CI runs (read, exact head)
with D-1 to D-6 passing and the sabotage runs failing, run ids recorded; the startup check's source and its failing test; P15's PROD
record. Until these exist P-24 stays **open**, and no document may say tenant isolation holds in the deployment.
