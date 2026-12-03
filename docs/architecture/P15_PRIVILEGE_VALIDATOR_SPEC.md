# The effective-privilege validator: specification

**Status:** draft 1, for the independent reviewer. **Owner:** P15, with P9 (the bootstrap and today's `worker-role.sql`); **P14 runs it against deployed databases.** **Written:** 30 November 2026. **This is a specification. No script, query file or CI job exists, and nothing here has been run.** The catalogue queries in §V-4 are the *shape* the executable will take, written so the reviewer can judge what it asks the database; they are **not tested, not committed as code**, and are built only after the plan is approved.

**What it is.** One read-only program that connects to a database, reads the **effective** privileges of every identity from the system catalogue, and compares them with the manifest (`P15_PRIVILEGE_MANIFEST.md`). It fails on **any required privilege that is missing** and on **any privilege that is present but not in the manifest** (excess). It supersedes `packages/db/sql/checks/worker-role.sql`, which today checks attributes, memberships, table, view and sequence privileges, create rights and CONNECT for the worker alone, and **does not reject excess function privilege** [V: the script; also the parent's reading of P9's dependency contract, §6.1].

## V-1. Principles

1. **Read-only.** It issues only `SELECT` against `pg_catalog` and `information_schema`; it creates, grants and revokes nothing; it can run as the migrator or a read-only administrator (a database administrator account, never an application role).
2. **No secrets.** It prints role names, object names and privilege names. It never reads, prints or logs a password, a hash, a connection string or a row of business data.
3. **Effective, not direct, for real roles.** It computes what a role *can* do, following role membership, inheritance and PUBLIC (`has_function_privilege`, `has_table_privilege`, `has_column_privilege`, `has_schema_privilege`, `has_database_privilege`, `pg_has_role`), so no path hides a grant; direct ACL entries are also read, to report where a privilege comes from. **`PUBLIC` is a pseudo-role, not a role:** it cannot be passed to those functions as a login identity, cannot log in and is not listed in `pg_roles`; it is checked **by reading ACL entries whose grantee is OID 0** (V-4).
4. **Two-sided.** A missing required privilege is a failure; an extra privilege is a failure. A check that can only confirm sufficiency is not a check.
5. **Deterministic and complete.** Same database, same manifest, same output; stops at the end, not at the first failure; exit status non-zero if anything failed, so a CI job or a deploy step can use it.
6. **Fails closed on its own gaps.** A manifest row marked `MISSING` for an identity means equality **cannot be asserted** for that identity; the validator reports it as `INCOMPLETE`, not `PASS`, and exits non-zero in strict mode.
7. **The same program in every place:** CI (on a clean migrated database), each environment after bootstrap, migration and restore, and P14's verification of the deployed database.

## V-2. Inputs and identities

**Inputs:** the manifest; a connection to the database under check (administrator, read-only). **Optional:** the expected pooler setting (none, §V-7).

**Identities checked** (the manifest's M-1, login roles only): `alphakolect_migrator`, `alphakolect_app`, `alphakolect_worker`, `alphakolect_readonly`, `alphakolect_platform`, `alphakolect_operator`, `alphakolect_monitor`, `alphakolect_audit_purge` (the new ones once they exist; names of the operator, monitor and audit-purge roles are proposed), **any other role in the cluster that can log in** (an unlisted login role is itself a failure); and, separately, the **PUBLIC pseudo-role** by its ACL entries (grantee 0), which is **not** required to log in and is not one of the identities.

## V-3. What it asserts, by category

For every identity:

| # | Category | Required (missing = fail) | Excess (present but not in the manifest = fail) |
|---|---|---|---|
| 1 | **Existence and attributes** | the role exists, can log in; attributes as the manifest (NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS) | any dangerous attribute: superuser, create role, create database, replication, **BYPASSRLS** |
| 2 | **Membership** | none required | **any membership** in either direction, including built-in roles (`pg_read_all_data`, `pg_write_all_data`, `pg_monitor`, `pg_execute_server_program`, …) and membership in a role that itself holds privileges; checked with inheritance |
| 3 | **Ownership** | the migrator owns every schema, table, sequence and function | **any object owned by an application, worker, platform, operator, monitor or read-only role** |
| 4 | **Database and schema** | CONNECT on the database for each login role | **CREATE** on the database; **CREATE** on any schema; USAGE on a schema the manifest does not list for the role; TEMPORARY where not listed |
| 5 | **Tables, views, sequences** | the privileges the manifest lists (generated list, M-4) | any table, view, sequence or **materialized view** privilege not listed: SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, sequence USAGE/SELECT/UPDATE |
| 6 | **Columns** | column privileges the manifest lists | any **column** privilege not listed (including an UPDATE on one column), and a column the manifest says is revoked (the activity record's `ip` and `user_agent` for the read-only role) |
| 7 | **Function EXECUTE** | each function the manifest lists for the identity, matched by **schema, name and identity arguments** | **any function the identity can execute that the manifest does not list for it**, directly, through PUBLIC or through membership; **every overload** is its own function; a function with no manifest row is excess for everyone |
| 8 | **PUBLIC (pseudo-role)** | on every function the migrator created: no ACL entry with grantee 0 granting EXECUTE (the default `proacl IS NULL` **is** a PUBLIC grant and must be treated as one); no grantee-0 entry on any table, sequence, column, schema or on the database beyond the manifest | **any** grantee-0 ACL entry on a function (`pg_proc.proacl`), table or sequence (`pg_class.relacl`), column (`pg_attribute.attacl`), schema (`pg_namespace.nspacl`) or the database (`pg_database.datacl`); `pg_default_acl` entries with grantee 0 |
| 9 | **Default privileges** | `pg_default_acl` holds the migrator's `REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` effect | any default-privilege entry that would grant on a **future** object to a login role or PUBLIC |
| 10 | **Function properties** | owner migrator; `SECURITY DEFINER` where the manifest says so; **`search_path` pinned** on every definer function (`proconfig`); volatility as stated | a definer function without a pinned `search_path` (a privilege-escalation path); a function whose owner is not the migrator; a function the manifest lists as `invoker` that is `definer` |
| 11 | **Row security** | RLS enabled on every tenant table (the existing catalogue guard's list) | a table the manifest marks tenant-scoped with RLS disabled; the app role owning a table (which would bypass RLS) |
| 13 | **The scheduler allow-list table `jobs.task_catalog`** (register §16.2; P12 `18e2268` §20.5) | the table exists, is owned by the migrator, and its rows equal the manifest's list; every `destructive` row has a non-null bound per run and a stated gate | any login role with INSERT, UPDATE, DELETE or TRUNCATE on it; a destructive row whose bound, gate or counted-deletion flag is missing (P12's check constraint is **not** relied on: the validator reads the rows); a task in the table that is not in the manifest, or a manifest task missing from the table; a destructive row with no bound or no gate; `jobs.run_scheduled_task` containing a task reference not backed by a row |
| 14 | **Connection labels** (register §16) | `pg_stat_activity` sessions of each login role carry the `application_name` the manifest assigns | a session whose `application_name` belongs to another role's row, or no label; a login role with a session and no manifest row (the label is **not** a security control, `current_user` is) |
| 12 | **Connection limits** | `rolconnlimit` as the manifest proposes, once adopted | a role with no limit where one is required; limits that sum above `max_connections` (V-7) |

## V-4. The catalogue queries (illustrative; not code, not run)

The executable gathers, per identity `r` and per object, rows like the following, and compares them with the manifest as sets. Names are PostgreSQL catalogue names; the text is a specification of intent.

- **Roles and attributes:** `SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolconnlimit FROM pg_roles`, and every login role not named in the manifest.
- **Membership:** `pg_auth_members` joined to `pg_roles` for both directions, plus `pg_has_role(r, g, 'MEMBER')` for each built-in role `g`, to catch inheritance.
- **Function EXECUTE (the excess check the current script lacks):** for every function `p` in `pg_proc` joined to `pg_namespace` where the schema is not `pg_catalog`, `information_schema` or a toast/temp schema: compute `has_function_privilege(r, p.oid, 'EXECUTE')` for each **real login identity** `r`; key the function by `nspname || '.' || proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'`; compare with the manifest's M-3. **PUBLIC separately:** `SELECT ... FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0` (a null `proacl` means the default, which grants PUBLIC EXECUTE), and the same with `relacl`/`acldefault('r', ...)`, `nspacl`/`acldefault('n', ...)`, `datacl`/`acldefault('d', ...)` and `attacl` for tables, schemas, the database and columns.
- **Function properties:** `prosecdef`, `proowner::regrole`, `provolatile`, `proconfig` (the pinned `search_path`).
- **Tables and sequences:** `pg_class` (kinds `r`, `p`, `v`, `m`, `S`, `f`) with `has_table_privilege(r, c.oid, '<each privilege>')` and `has_sequence_privilege`.
- **Columns:** `pg_attribute` with `has_column_privilege(r, c.oid, a.attnum, '<each privilege>')`, to catch a column grant that a table-level test misses.
- **Schemas and database:** `has_schema_privilege(r, n.oid, 'USAGE'/'CREATE')` for each schema; `has_database_privilege(r, current_database(), 'CONNECT'/'CREATE'/'TEMPORARY')`.
- **Default privileges:** `pg_default_acl` (every row, decoded), compared with the one required entry.
- **Ownership:** `pg_class.relowner`, `pg_proc.proowner`, `pg_namespace.nspowner`.
- **RLS:** `pg_class.relrowsecurity` and `relforcerowsecurity` for the tenant tables.

**The manifest's side** is read from its machine-readable blocks (M-1 and M-3's pipe-delimited block, M-2's YAML) and, for tables and columns, from the generated file (M-4).

## V-5. Missing against excess: the comparison rule

For each identity and each category: `required = manifest set`, `actual = effective set from the catalogue`. **`required − actual` ⇒ a MISSING failure** (the runtime would fail in production). **`actual − required` ⇒ an EXCESS failure** (a privilege nobody approved). Both are listed by name with the category and the source of the actual privilege (direct, PUBLIC or inheritance). **Equality of both sets for every identity** is the final assertion: the **effective grants equal the approved ones**. An identity with any manifest row marked `MISSING` is reported `INCOMPLETE` (V-1 item 6): the validator will not say "equal" about a list it knows is incomplete.

## V-6. Output

A plain, line-oriented report: one line per finding, `FAIL|MISSING|<identity>|<category>|<object>` or `FAIL|EXCESS|…` or `INCOMPLETE|<identity>|<reason>`, and a final summary line with counts per identity and the verdict. **No secret appears.** A second, machine-readable form (JSON) carries the same findings for P14 and CI. Exit code `0` only when every identity passes and none is incomplete (strict mode); a non-strict mode exits `0` with `INCOMPLETE` allowed, **for use only while the manifest is being completed and never in a release gate**.

## V-7. Connection limits and the no-pooler assertions

The validator checks the **connection budget** (matrix §7.4): the sum of every role's `rolconnlimit` (and the pool maxima in the manifest) is below `max_connections` minus `superuser_reserved_connections`. It does **not** inspect the application's pool (that is the deploy check). **The no-pooler first release** is asserted by the **deployment check**, not the validator: the manifests contain no pooler service and the connection endpoints are the database's own (matrix §7.4); the validator contributes only that the identities connecting are the expected roles. A later pooler needs the full P-24 suite in its mode first.

## V-8. The equality assertion, and when it can be made

`effective = approved` is asserted only when **no row is `MISSING`** (matrix §4A.4). Until then the validator reports per identity **COMPLETE-PASS**, **COMPLETE-FAIL** or **INCOMPLETE**. For identities whose manifest rows are complete today (`alphakolect_worker`, the platform, operator and monitor roles' *table and schema* rights, PUBLIC, default privileges, memberships, attributes) it can already **detect excess**. For `alphakolect_app` and `alphakolect_readonly` an unlisted function is indistinguishable from "a function a later phase will list", so their excess check is **provisional** (it lists the unlisted functions as `UNLISTED`, not as `EXCESS`) until each owning phase supplies its rows.

## V-9. Modes

| Mode | Purpose | Used by |
|---|---|---|
| **check** | compare the live database with the manifest, as above | every environment after bootstrap, migration and restore; P14 on the deployed database |
| **dump** | write the database's effective catalogue in the manifest's own format | CI: build a clean migrated database, dump, and **diff against the manifest**; fails on any difference either way. This is the anti-drift control of manifest §M-0 and the generator of M-4 |
| **mutate-test** | (CI only, on a throwaway database) apply each mutation of matrix §7.2, run **check**, require it to fail with the right finding, revert | the validator's own test (V-10) |

## V-10. How the validator itself is tested (CI, on this pull request, on the exact head)

Each of the **ten mutations** of matrix §7.2 is applied to a clean, migrated, bootstrapped database, one at a time, and **check** must fail naming the cause; reverting must restore a pass. In addition: **a function added by a later migration and listed in no row** fails check (V-3 category 7); **a definer function created without a pinned `search_path`** fails (category 10); **a column-level UPDATE granted to the app role** fails (category 6); **a materialized view readable by the worker** fails (category 5); **a second login role created outside the manifest** fails (V-2); **`dump` mode on the migrated database equals the manifest** for the rows complete today and differs when a row is deleted from the manifest (the anti-drift test). **Added with the register's rulings:** a destructive allow-list row with no gate fails (category 13); a login role granted DML on the allow-list table fails; a session of `alphakolect_worker` labelled `alphakolect-api` fails (category 14). **PUBLIC tests:** granting EXECUTE on a function **to PUBLIC** fails check naming PUBLIC (category 8); granting the same EXECUTE **directly to one role** fails naming that role (category 7); creating a function without revoking the default (null `proacl`) fails category 8; a PUBLIC grant on a table, schema or the database fails; none of these requires PUBLIC to be a login role. A mutation that does not make the validator fail is a **finding, never an excuse to weaken the test**. Evidence is the CI run on the head SHA that contains the test.

## V-11. What it does not prove

That a function's *body* behaves correctly; that a granted function does not return more data than intended; that secrets are separated at runtime (plan §5 and the I2 job do that); that the application uses its role (the startup identity checks, matrix §7.5, do that); or that the deployed database is the one the manifest describes **unless** P14 runs it there. It proves the **privilege surface** is exactly the reviewed one, which is the claim the reviewer asked to make executable.

**This is still a specification.** No script, query file, CI job or migration exists for the validator; the manifest is checked against the migrations by job I3b, **also unbuilt**. Both are built only after the plan is approved.

## V-12. Dependencies and ownership

P9 owns `roles.sql` and `worker-role.sql` (the validator replaces the latter as a reviewed contract change, plan §17); each phase supplies its manifest rows and tests; **P15 owns the manifest, the validator and the CI jobs I3 and the dump comparison**; P14 verifies deployed identities; the reviewer approves the manifest's rows with each phase's plan. Nothing here is built, merged or run before the plan is approved.

## V-13. What remains before the validator exists, and its first slice

**Nothing is built.** What this specification still needs before it can be a program:

| # | Remaining item | Needs |
|---|---|---|
| 1 | A **machine-readable manifest file** (today: YAML and pipe-delimited blocks inside Markdown, plus the generated function inventory). A data file under `packages/db/` that the program reads, with the Markdown generated from or checked against it | reviewer approves the format |
| 2 | The **program**: read-only, categories 1 to 12, check, dump and mutate-test modes | authorization to implement |
| 3 | The **dump against manifest** job (I3b) and the **mutation tests** (I3, §V-10) | item 2 |
| 4 | The **table, sequence and column privileges** of every role: **MISSING by hand**; produced by dump mode from a migrated database and reviewed as a diff | item 2 |
| 5 | **Superseding `worker-role.sql`** (a P9-owned script) | P9 agrees, as a reviewed contract change |
| 6 | The **new roles** (`alphakolect_platform`, `alphakolect_core_jobs`, and the proposed operator, monitor and audit-purge roles) | the bootstrap change (P9 area) and the names confirmed where proposed |
| 7 | Rows for P10, P11 and P12 functions as they are migrated; the rows still MISSING (matrix §4A.4) | each owning lane |
| 8 | Categories 13 (`jobs.task_catalog`) and 14 (connection labels) | P12's migration; the per-runtime `application_name` change |
| 9 | The **deployed mode** run by P14 | a real non-production environment (stage S) |

### The first slice (S1): the privilege surface that exists today

**Scope.** For the roles that exist (`alphakolect_migrator`, `alphakolect_app`, `alphakolect_worker`, `alphakolect_readonly`) and `PUBLIC`, on the migrations in the integration base: role attributes (category 1), membership (2), ownership (3), database and schema privileges (4), tables, sequences and columns by dump (5, 6), function `EXECUTE` against the generated inventory (7), `PUBLIC` by ACL grantee 0 (8), default privileges (9), definer `search_path` and owner (10), row-level security on tenant tables (11). **No new role, no grant, no migration, no application code, no environment.** It runs only on disposable databases in GitHub Actions.

**What it adds beyond what exists.** `packages/db/test/function-grants.test.ts` already asserts function `EXECUTE` by grantee, effective `EXECUTE`, ownership and pinned `search_path` for module schemas [V, `ff472ea`]. S1 adds what that test does not: role attributes and membership for all four roles, `PUBLIC` on tables, schemas and the database, table, sequence and column privileges, default privileges, and a program that can later run against a database it did not create. It must **agree with the test's map** (a parity check), not become a second hand-kept list.

**Entry conditions (all of them).**
1. The reviewer approves the plan, the matrix, the manifest format and this specification for S1, and the project lead authorizes implementation.
2. The branch S1 is built on **contains P9's current migrations** (this branch's tree does not contain `ff472ea`; pull request CI merges the base, but a build needs the code). Whether to update this branch or to wait for P9 to merge is **the parent's decision**.
3. P9 agrees the validator runs beside `worker-role.sql` until it supersedes it.
4. The manifest's S1 rows are complete: functions from the generated inventory; tables and columns produced by dump mode **inside the slice** and reviewed as a diff before the check is made blocking.
5. No other lane is editing the grants during the slice, or the slice pins the base commit it was built against.

**Exit conditions.** On the exact head, in CI: check passes on a clean bootstrapped and migrated database; each S1 mutation (§V-10, those within categories 1 to 11) makes it fail with the right finding; the dump equals the manifest and differs when a row is removed; the parity check with `function-grants.test.ts` passes; no secret in any output. A failing hostile case is a finding, never weakened. **The lock-order guard is not part of S1** (P-25 stays open, and the validator does not rest on it).

**Not in S1:** the new roles, the scheduler table, connection labels, P10 to P12 functions, deployed-environment runs, and any claim that least privilege is achieved: S1 proves the privileges of the **four existing roles** on a CI database equal the reviewed manifest, and nothing more.
