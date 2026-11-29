# P-24 closure plan: tenant isolation through the pooler mode that is deployed

**Status:** a plan; **P14 fixes nothing.** Register action X-19 (`CROSS_PHASE_DECISIONS.md` §12.3, read at `0d0341f`); scenario H-33.
**Problem:** tenant isolation is proven on a direct database connection (`row-level-security.test.ts`, `tenant-schema-guard.test.ts`,
`isolation-matrix.test.ts`), not through the connection pooler mode the deployment will use, nor against the deployed role. The
tenant context is `set_config('app.merchant_id', …, true)` inside one transaction (`apps/api/src/platform/tenant.ts`), so its
safety depends on the pooler never separating or reusing the connection mid-transaction. **Owners:** P15 (the deployed pooler and
role), P4 and P5 (the controls). **Blocks:** any claim that the tenant boundary holds in the deployment; production readiness of
isolation.

## 1. Gate: the deployed mode must be stated

The plans I read do not state which pooler, if any, and which mode (session, transaction, statement) will be deployed, nor whether
Prisma's prepared statements are compatible with it. **P15 states it first**; the tests below then run **in that mode**, and in the
others as expected-to-fail controls, so the mode is not chosen by accident. **Statement mode is incompatible with the design** (a
transaction-local setting does not survive between statements) and must be shown refused, not merely avoided.

## 2. The tests (CI; a pooler service container configured as deployed)

| # | Assertion | How |
|---|---|---|
| T-1 | **The context survives the pooler.** Inside a transaction, every statement sees the tenant set at its start; a long transaction with several statements and a savepoint is not split | A request that performs several reads and writes under the deployed mode, asserting `current_setting('app.merchant_id')` at each step |
| T-2 | **No leakage between tenants.** With a pool of **one** server connection and many clients, alternating and concurrent requests of tenants A and B never see each other's rows, and the setting is **empty at the start of the next transaction** on the same server connection | The isolation matrix and the leak checks run with the pool size forced to 1 and to 2; a probe asserts `current_setting('app.merchant_id', true)` is null or empty at checkout |
| T-3 | **A missing setting returns no rows.** A tenant-table query with no setting (a code path that forgot `withTenant`) returns zero rows and writes none | As the app role, with no `set_config`, select and insert on every tenant table from the catalogue |
| T-4 | **The app role cannot bypass RLS and owns no tables.** `rolbypassrls` false, not superuser, not the owner of any tenant table or function | `pg_roles`, `pg_class.relowner`, `pg_proc.proowner` over the deployed schema |
| T-5 | **The startup check fails closed.** The API refuses to start, with a message naming the reason and no credential, when its connected role has `BYPASSRLS`, is a superuser or owns a tenant table, or when RLS is disabled on a tenant table | A startup assertion (the owner's to build); a test starts the API against a database where the role has been given `BYPASSRLS` and expects a non-zero exit |
| T-6 | **Statement mode is refused.** Under statement pooling the API either fails its startup probe or fails the first tenant request, and **never answers with another tenant's data** | A statement-mode pooler as a control |
| T-7 | **Prepared statements and the mode agree.** The driver's use of prepared statements works under the deployed mode, or is switched off by a setting the deployment fixes | A round trip of the full matrix under the deployed mode |

## 3. Sabotage proof (each must make a test fail)

1. Remove `withTenant` from one repository call: T-3 must show rows from no tenant, and the matrix must fail on that endpoint.
2. Set the setting at session level instead of transaction-local: T-2 must show residue.
3. Grant `BYPASSRLS` to the app role: T-4 and T-5 must fail.
4. Disable RLS on one tenant table: the schema guard and T-5 must fail.
5. Switch the pooler to statement mode: T-6 must fail.

## 4. What stays open

| Item | Class |
|---|---|
| T-1 to T-7 and the sabotage set in CI | **IMPL**, closes the CI half |
| The **deployed** environment: the same probes run read-only by an operator against the real pooler and role, result recorded by P15 | **PROD**, open until recorded. P14 never tests production |
| A managed database provider's pooler behaviour that differs from the container used in CI | Recorded as a residual risk until P15's environment runs the probes |

## 5. Closure evidence

1. P15's statement of the mode, the pooler and the role.
2. The CI runs (read, exact head) with T-1 to T-7 passing, and the five sabotage runs failing, run ids recorded.
3. The startup check's source and its failing test.
4. P15's PROD record.

Until 1 to 3 exist P-24 stays **open**, and no document may say tenant isolation holds in the deployment.
