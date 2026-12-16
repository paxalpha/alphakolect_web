# P-22 closure plan: the role check must reject excess privilege

**Status:** a plan; **P14 fixes nothing.** Register action X-05 and X-18 (`CROSS_PHASE_DECISIONS.md` §12.3, read at `0d0341f`); D-07 and
CF-15. **Problem:** `packages/db/sql/checks/worker-role.sql` checks the worker role only, for attributes, memberships, table
privileges, create rights and connect; it does **not** enumerate `EXECUTE` on functions, and checks no other role. **Owners:** P15
(the role and runtime matrix; the operator run), P9 (the worker role check), each domain phase (its own grants). **Blocks:** approval of
roles and privileges; any claim that effective grants equal approved ones; scenarios H-25, H-35, H-04.

**Plan versus evidence:** this file is a closure **PLAN**. There is **no closure EVIDENCE**: no manifest, no validator and no run exist. P-22 is **OPEN**. The executable specifications (MV-0 to MV-13) are in `EXECUTABLE_TESTS.md` §1.

## 1. What closure means

A check that **rejects** excess and missing privilege per role, **proven by mutation**: for every kind of excess below, a
deliberate break is applied to a fresh database and the check must **fail**, naming the object; and for the baseline the check must
**pass**. A check that has never been seen to fail proves nothing.

## 2. Preconditions

1. **The manifest exists and is complete.** P15 drafts the grant manifest (decisions §14.3): **one row per role and function**, with
   the signature, owner, caller, grant path, data read, state changed, lock categories and tests. **That manifest is the thing the
   check compares the live catalogue with.** It covers every role (`alphakolect_app`, `alphakolect_worker` (payments), `alphakolect_platform`, `alphakolect_core_jobs`, `alphakolect_readonly`,
   `alphakolect_migrator`, the dedicated narrow operator role, the counts-only monitor role, any scheduler or relay role) and every
   function (P9 payments, P10 billing and WAT, P11 maturity, P12 `jobs.*`, `kyc.*` and its one scheduler entry point,
   `notifications.*`, and the audit and identity functions already on `main`). The reviewer found rows missing; **until they are filled
   the check has nothing complete to compare against**.
2. **The manifest in a form a test can read** (a data file P15 produces, or a table in the document with a fixed format that a test
   parses), next to the migrations, not free prose. Who converts it is P15's; P14 does not write it.

## 3. The check (design)

Per role in the manifest, compared **exactly** (not "includes"), read from the catalogs:

| # | Compared | Source |
|---|---|---|
| 1 | Attributes: login, no superuser, no create role, no create database, no replication, **no `BYPASSRLS`** | `pg_roles` |
| 2 | Memberships, in both directions | `pg_auth_members` |
| 3 | Table, view, sequence and column privileges | `aclexplode` over `relacl` and column ACLs |
| 4 | **Function `EXECUTE`, including `PUBLIC`** | `aclexplode` over `pg_proc.proacl` (a function with a null ACL is the owner-and-`PUBLIC` default: counted as `PUBLIC` EXECUTE) |
| 5 | Create rights on schemas and the database; ownership of any object | `pg_namespace`, `pg_database`, owners |
| 6 | **Future default privileges**: what a function or table created later by the migrator receives | `pg_default_acl` for each owner role |
| 7 | **Missing** privilege: every function a role needs is executable by it | the manifest |
| 8 | Three-way drift: **manifest**, migrations and bootstrap, **live catalogue** (the manifest is the reference; a function or privilege in the catalogue and not in the manifest fails, as does the reverse) | the three sources |

**`PUBLIC` is a pseudo-role (register §19.3 d):** it is checked as ACL entries whose **grantee is 0** on functions, tables, schemas and the database, never as a role that logs in; real roles are checked by effective privilege; tests catch both a `PUBLIC` grant and a direct role grant.

## 4. The mutation tests (each must FAIL the check)

Run in CI against the live catalogue of a migrated database. One fresh database per mutation, cloned from a migrated template so it is fast; the baseline run on the unmodified
template must pass first (the control).

| # | Mutation applied (as superuser) | The check must fail naming |
|---|---|---|
| M-1 | `GRANT EXECUTE ON FUNCTION <a lane function> TO alphakolect_worker` (an **extra function grant**) | the function and the role |
| M-2 | `GRANT EXECUTE ON FUNCTION <a function> TO PUBLIC` (a **`PUBLIC` grant**) | the function, "PUBLIC" |
| M-3 | `GRANT alphakolect_migrator TO alphakolect_worker`, and the reverse (a **membership**) | the membership |
| M-4 | `GRANT SELECT ON <a table> TO alphakolect_worker` (a **table privilege**) | the table |
| M-5 | `GRANT CREATE ON SCHEMA <schema> TO alphakolect_app` (**schema create**) | the schema |
| M-6 | `ALTER ROLE alphakolect_app BYPASSRLS` | the attribute |
| M-7 | `ALTER DEFAULT PRIVILEGES FOR ROLE alphakolect_migrator GRANT EXECUTE ON FUNCTIONS TO PUBLIC`, then create a new function as the migrator (a **future default privilege**) | the default ACL and the new function |
| M-8 | `REVOKE EXECUTE ON FUNCTION <a required function> FROM <the role that needs it>` (a **revoked required function**) | "missing", the function and role |
| M-9 | Make `alphakolect_app` the owner of a tenant table | the ownership |
| M-10 | A new function added by a later migration with **no** `REVOKE ... FROM PUBLIC` (PostgreSQL's default gives `PUBLIC` EXECUTE) | the function: the check must catch the omission **before** any role uses it |

M-10 is the one most likely to occur in practice: three lanes add functions in parallel, and the default is to grant `PUBLIC`.

## 5. Where it runs, and what stays open

| Where | Evidence class |
|---|---|
| CI, on a freshly bootstrapped and migrated database, baseline plus M-1 to M-10 | **IMPL** |
| Each real environment, as a **read-only** catalogue query run by an operator, result recorded by P15 | **PROD**, open until the record exists. P14 never connects to production and never holds its credentials |
| Identity binding (each runtime's connection resolves to its intended role) | CI: start each runtime with its configured credentials and ask `current_user`; **PROD**: P15's environment |

## 6. Closure evidence

1. The manifest, complete and machine-readable, with its commit (read from the pin register).
2. The check's source and the CI run (read, on the exact head) where the baseline **passes**.
3. Ten mutation runs, one per M-1 to M-10, each of which **fails** the check, run ids recorded, the failure message naming the object, and no secret in the output.
4. P14's independent read: I try, in a scratch database, two mutations the owner did not list, and the check must fail them too.
5. The PROD run recorded by P15 for each environment (open until then).

Until 1 to 3 exist P-22 stays **open**, and no document may say that effective grants equal approved grants.
