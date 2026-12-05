# The expected privilege manifest

**Status:** draft 1, for the independent reviewer. **Owner:** P15. **Written:** 30 November 2026. **Companion documents:** `P15_ROLE_RUNTIME_MATRIX.md` (the reasoning) and `P15_PRIVILEGE_VALIDATOR_SPEC.md` (the executable check that compares a live database with this manifest). **Documentation only: no migration, grant, role or script exists.** The manifest is **not complete** (matrix §4A.4); wherever a row is missing it says MISSING rather than guessing, and **the validator cannot assert that effective grants equal this manifest until every MISSING row is filled.**

Marks: **[V]** read in a document or file by this lane; **[U]** stated by another lane and not independently verified; **MISSING** not stated by anyone yet; `<…>` a role name that is **not approved**.

## M-0. What the manifest is, and why it cannot be a hand-kept table

The manifest is the single reviewed statement of **who may do what** in the database: roles and their attributes, memberships, schemas, tables and columns, functions and their ownership and grants, and default privileges. It exists so that least privilege is **checkable by a program** instead of by reading prose. Two checks keep it honest, and **neither relies on a person remembering to update a table**:

1. **Manifest against the migrations (so the manifest cannot drift from the code).** In CI, on every pull request, a job applies the bootstrap and **all migrations** to a clean PostgreSQL 16, **generates the catalogue** of that database in the manifest's own format (the validator in "dump" mode, §V-9), and **fails if the generated catalogue differs from the manifest in either direction**. A migration that adds a function, a grant or a role without the matching manifest change fails the build; a manifest row with no matching migration also fails. The manifest change is part of the same pull request as the migration and is reviewed with it.
2. **Manifest against the live database (so a real environment cannot drift from the manifest).** The validator (read-only, no secrets) is run after every bootstrap, migration and restore in every environment, and by **P14** against the deployed database; it fails on any missing required privilege **and** any excess one (§V-5).

Some sections of the manifest are **generated, not hand-written**: M-4 (tables and columns) is produced from the migrations by the dump mode and reviewed as a diff, because hand-listing every table of every phase is exactly the table that would drift. M-3 (functions) is hand-written **per function** by its owning phase (the row carries the owning lane and source pin) and is checked against the generated catalogue by check 1, so a hand-written row that disagrees with the code is caught by CI, not by a reviewer's memory.

**What the manifest cannot prove:** that the *behaviour* inside a function is right, that a definer function does not leak data, or that a correct grant is the intended one. It proves the database holds **exactly** the privileges written here.

## M-1. Roles and attributes

One entry per role. Every login role is `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, `LOGIN` (`roles.sql` [V]); `INHERIT` is the PostgreSQL default and the validator checks effective privileges, so inheritance cannot hide a grant. `connection_limit` is a **proposal [A]**: `roles.sql` does not set one today.

```yaml
roles:
  - name: alphakolect_migrator
    status: exists [V roles.sql]
    login: true
    attributes_required: [NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS]
    memberships: none
    owns: every schema object (schemas, tables, functions, sequences) created by migrations
    schema_create: yes (CREATE on the database, public, and each module schema, for migrations)
    connection_limit: proposed 5
    used_by: [release step: migrations ONLY (register 19.3); the audit purge no longer uses it]
  - name: alphakolect_app
    status: exists [V]
    login: true
    attributes_required: [NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS]
    memberships: none
    owns: nothing
    schema_create: none
    connection_limit: proposed 10 x API instances
    used_by: [API]
  - name: alphakolect_worker
    status: exists [V]
    login: true
    attributes_required: [NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS]
    memberships: none (either direction; stripped by the bootstrap on every run, P9-27)
    owns: nothing
    schema_create: none
    table_privileges: none (no table, view or sequence privilege anywhere)
    connection_limit: proposed 10
    used_by: [payments runtime]
  - name: alphakolect_readonly
    status: exists [V]
    login: true
    attributes_required: [NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS]
    memberships: none
    owns: nothing
    schema_create: none
    function_execute: none today
    used_by: [reporting and support people]
  - name: "alphakolect_platform"
    status: does not exist yet; name DECIDED (register 19.3)
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none
    function_execute: P12 J-02 to J-09 (relay, mail and storage); never jobs.run_scheduled_task or the scheduler functions; no financial scheduled work (register 17.2, 19)
    used_by: [platform runtime]
  - name: "alphakolect_core_jobs"
    status: does not exist yet; name DECIDED (register 19.3)
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none
    function_execute: P12 J-10 to J-12 and P10 rows 1 to 8 (generated file); nothing else
    credentials_held: its database URL only (no Paystack, mail, storage, token or MFA key)
    application_name: alphakolect-core-jobs
    used_by: [core jobs runtime: billing tasks, the scheduler]
  - name: "alphakolect_operator"
    status: does not exist yet; name PROPOSED (register 19.3)
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none (no general customer-data access)
    function_execute: exactly P12 J-07, J-16, J-17, J-18 (relay_state, relay_hold, relay_release, reconcile_after_restore) and loans.read_balance_checks, loans.read_balance_findings; not requeue, not verify_balances, not loans.read_balance_finding_detail, not ledger.verify_projections
    credentials_held: its own database URL only; never the migrator URL (register 17.2)
    connection_limit: proposed 2
    used_by: [named operator, routine relay and verification duties]
  - name: "alphakolect_audit_purge"
    status: does not exist yet; name PROPOSED by P15 (matrix 4A.10); replaces the migrator for the audit purge; needs a P5-area grant migration and runbook change
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none
    function_execute: exactly the P5 purge functions of M-3 (AP rows)
    application_name: alphakolect-audit-purge
    used_by: [a named person on the designated operator machine, for the purge procedure only]
  - name: "alphakolect_monitor"
    status: does not exist yet; name PROPOSED (register 19.3)
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none
    function_execute: P12 J-19 jobs.relay_health (counts and ages only); a payments counts function is still MISSING
    connection_limit: proposed 2
    used_by: [monitoring tool]
application_names:
  rule: every live session's usename and application_name match one row; the label is not a security control, current_user is
  expected: {alphakolect_app: alphakolect-api, alphakolect_worker: alphakolect-payments, 'alphakolect_core_jobs': alphakolect-core-jobs, 'alphakolect_platform': alphakolect-platform, alphakolect_migrator: alphakolect-migrator, 'alphakolect_operator': alphakolect-operator, 'alphakolect_monitor': alphakolect-monitor, alphakolect_audit_purge: alphakolect-audit-purge}
public:
  function_execute: none on any function the migrator creates
  schema_usage: none on any module schema
  database_create: none
```

## M-2. Memberships, schemas and default privileges

```yaml
memberships:
  rule: no login role is a member of any role (including built-in roles such as pg_read_all_data, pg_write_all_data, pg_monitor), and no role is a member of a login role
schemas:
  # one PostgreSQL schema per module (TARGET_ARCHITECTURE section 19); owner is the migrator
  owner: alphakolect_migrator
  usage_by_login_roles: MISSING in full; generated by the dump mode (M-4). Known: alphakolect_worker has no schema USAGE it does not need (definer functions run with owner rights); create: none for any login role
scheduled_task_allowlist:
  rule: jobs.run_scheduled_task runs only tasks listed in an allow-list TABLE that changes by reviewed migration (register 16.2); P12 supplies the table name and rows
  table: jobs.task_catalog (P12 18e2268 s20.5)
  required_columns: [task, internal_function, kind, destructive, max_per_run, gate, restriction_class, owner, enabled]
  checks: no login role holds INSERT/UPDATE/DELETE/TRUNCATE on the table; owner is the migrator; every row with destructive=true has a non-null bound and gate; the row set equals this manifest's list
  status: P12 18e2268: the table exists in the plan; the dispatcher is a static CASE over its rows and a test fails if arms and rows differ either way (P12 owns that test; the validator checks the table against this manifest)
default_privileges:
  rule: pg_default_acl holds only the migrator's entry REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC (database.sql [V]); no entry grants anything on a future object to any login role or PUBLIC
  required_entries:
    - for_role: alphakolect_migrator, object_type: functions, grantee: PUBLIC, privilege: EXECUTE, effect: revoked
```

**Expected rows of `jobs.task_catalog`** (P12 plan at `37cc7db`, read at `77f91f1` for the table values [V]; eleven tasks, each named identically by the dispatcher, the `CASE` and the table; `ledger.verify_projections` is **not a task**; `loans.verify_balances` appears **once**). The validator compares these values; the kyc task keys' exact spelling is P12's to confirm.

```psv
task|internal_function|kind|destructive|max_per_run|gate|restriction_class|owner|enabled
jobs.purge_terminal|jobs.purge_terminal(p_batch)|destructive|true|5000 rows per table|terminal rows older than D11 only; relay running; counted deletions|none|P12|true
jobs.purge_dedupe_keys|jobs.purge_dedupe_keys(p_batch)|destructive|true|5000 rows|only keys older than dedupe_ttl (default 400 days); relay running; counted|none|P12|true
documents.expire_uploads|documents.expire_uploads(p_batch)|destructive|true|500 rows|pending_upload or uploaded rows older than 1 hour, never available; expired only after object deletion confirmed; counted|none|P12|false until documents exist
kyc.run_scheduled:recheck_usage|kyc.recheck_usage(p_batch)|read|false|500 businesses per run, one per call|none needed (alerts only)|none|P12|false until KYC exists
kyc.run_scheduled:release_stale_reviews|kyc.release_stale_reviews(p_batch)|state_change|false|500 reviews|reviews idle over 24 h only; never decides one|none|P12|false until KYC exists
support.close_resolved|support.close_resolved(p_batch)|state_change|false|1000 tickets|resolved for 14 WAT days; never reopens|none|P12|false until support exists
support.fan_out_announcement|support.fan_out_announcement(p_announcement_id,p_batch)|state_change|false|500 businesses per call|announcement published and unexpired; one event per business|none|P12|false until announcements exist
jobs.purge_reminder_state|jobs.purge_reminder_state()|read|false|one row set|reads P5 purge request and handover rows; edits nothing|none|P12|true
investments.list_due_maturities|investments.list_due_maturities(p_limit)|read|false|500|read-only, ids only|S8 (P12; P11 says one business restriction must not suppress the listing, M-5)|P11|false until P15 lists it (now listed)
investments.mature_investment|investments.mature_investment(p_investment_id)|state_change|false|one id per call, 100 per lease|id returned by list_due under the same lease; schedule lease held|S8 (FOR SHARE on restriction row, category 23)|P11|false until listed and P10's restriction table is published
loans.verify_balances|loans.verify_balances()|state_change|false|one call per run, one run per WAT day, findings capped at 1000|schedule lease held; no projection locked; counts only in P12's record|S7|P11|false until every dependency is approved
```

## M-3. Functions

**Planned functions of P10 (27) and P12 (73) are in `P15_PLANNED_FUNCTIONS_GENERATED.md`**, generated from the owning lanes' own tables; the hand-written rows they replace have been removed from the block below. The block keeps payments detail, P9's no-grantee functions, `check_settled_share`, the WAT functions, P11's rows, the monitor and redaction placeholders and the audit-purge rows.

**Functions that exist today (P1 to P9) are in `P15_FUNCTION_INVENTORY_GENERATED.md`** (generated from P9's tested grants map at `ff472ea`; 193 functions, with login-role grantees; `alphakolect_readonly` executes none; the migrator owns all). That file is the manifest's function section for what is migrated; the rows below add detail for payments and hold the **planned** functions of P10 to P12 and the roles that do not exist yet.


**One row per function and principal.** Fields, in the order of the pipe-delimited block: `id | schema.name | identity arguments | owner | security | login-role principal(s) with EXECUTE | caller | grant path | data read | state changed | lock categories | positive test | negative test | status | source (path @ last-change commit)`.

**Owner** is `alphakolect_migrator` for every function (P9 states this as an assumption for its 23 [U]; the validator makes it a fact). **Security** is `DEFINER` with a pinned `search_path` unless stated. **Principal `none`** means **no login role holds EXECUTE; only the owner path (a definer function owned by the migrator) can call it.** `PUBLIC` holds no EXECUTE on any row.

**Test codes:** `PT-R` positive: the named role calls it and gets the documented outcome; `PT-D` positive through the definer chain: the calling P-function succeeds and the effect is correct; `NT-ALL` negative: every login role (app, worker, readonly, platform, operator, monitor, a fresh role) and PUBLIC is refused (42501) directly and through `SET ROLE`; `NT-OTH` negative: every login role **except** the named principal is refused; `EG` the effective-grants assertion lists exactly the named principal(s).

```psv
id|function|identity_args|owner|security|principals|caller|grant_path|data_read|state_changed|lock_categories|positive|negative|status|source
W1|payments.request_wallets|text|migrator|definer|alphakolect_worker|payments runtime sweep|direct|business identity (alias source)|insert live_wallets|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
W2|payments.claim_wallets|integer,integer,text|migrator|definer|alphakolect_worker|payments runtime|direct|wallet,business ids|lease columns|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|provider_scoped_claims@c5a6688
W3|payments.record_wallet_created|uuid,uuid,text,text,text,text|migrator|definer|alphakolect_worker|payments runtime|direct|account number,name,bank|wallet active|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
W4|payments.record_wallet_failed|uuid,uuid,text,integer|migrator|definer|alphakolect_worker|payments runtime|direct|provider error text|attempts,delay,state|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
W5|payments.claim_events|integer,integer,text|migrator|definer|alphakolect_worker|payments runtime|direct|raw event bodies,headers|lease columns|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|provider_scoped_claims@c5a6688
W6|payments.record_event|p_event_id uuid,p_lease_token uuid,p_found boolean,p_provider_tx_id text,p_account_number text,p_gross_amount_minor bigint,p_provider_fee_minor bigint,p_amount_minor bigint,p_currency text,p_status text,p_occurred_at timestamp with time zone,p_max_attempts integer|migrator|definer|alphakolect_worker|payments runtime|direct|amounts,gross,fee,account numbers|ledger entries,receipts,gross and fee columns|12-15,18,22,27 (22 and 27 planned; P9 lock plan not re-read)|PT-R|NT-OTH,EG|exists V on P9 branch (not applied to any live database)|P9@ff472ea 20261130000100_payments_gross_and_fee
W7|payments.claim_orders|integer,integer,text|migrator|definer|alphakolect_worker|payments runtime|direct|order amounts,destinations|lease,state|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|provider_scoped_claims@c5a6688
W8|payments.record_order|uuid,uuid,text,text,text,text|migrator|definer|alphakolect_worker|payments runtime|direct|amounts|ledger entries on success|18,22 (P9 contract section 9)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
W9|payments.reconcile_wallets||migrator|definer,stable|alphakolect_worker|payments runtime reconciler|direct|per-business balances|none|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
W10|payments.record_finding|p_scope text,p_wallet_id uuid,p_provider_minor bigint,p_books_minor bigint,p_event_id uuid DEFAULT NULL,p_reason text DEFAULT NULL|migrator|definer|alphakolect_worker|payments runtime reconciler|direct|balances,reason code|reconciliation_findings,audit_events|18:W,+18 (lock-plan.ts)|PT-R|NT-OTH,EG|exists V on P9 branch; guard passed run 47021788741 (P-25 caveat)|P9@ff472ea989169bbe43d9641c2219a6de79e50f47
W11|payments.refuse_event|p_event_id uuid,p_lease_token uuid,p_reason text|migrator|definer|alphakolect_worker|payments runtime|direct|event row,reason code|provider_events,reconciliation_findings,audit_events|18:NKU,18:W,+18 (lock-plan.ts, class operation)|PT-R|NT-OTH,EG|exists V on P9 branch; guard passed run 47021788741 (P-25 caveat)|P9@ff472ea989169bbe43d9641c2219a6de79e50f47
A1|payments.store_event|text,jsonb,text,text|migrator|definer|alphakolect_app|API webhook handler|direct|writes raw body,headers|insert provider_events|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
A2|payments.merchant_wallet|uuid|migrator|definer,stable|alphakolect_app|API|direct|account,balance|none|none|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
A3|payments.list_receipts|uuid,boolean,integer,timestamptz,uuid|migrator|definer|alphakolect_app|API|direct|amounts,payer references|none|none|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
A4|payments.classify_receipt|uuid,uuid,uuid,text,text,text,text|migrator|definer|alphakolect_app|API|direct|amounts;ip,user agent for audit|ledger entry|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
A5|payments.request_platform_wallet|uuid,text,text,text,text|migrator|definer|alphakolect_app|API super admin|direct|platform identity|insert one row|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
A6|payments.platform_list_wallets|MISSING full list|migrator|definer|alphakolect_app|API platform staff|direct|all businesses' wallets,balances (audited sensitive read)|audit event|none|PT-R|NT-OTH,EG|exists V; args MISSING|payments_functions@426fc43
A7|payments.platform_list_findings|MISSING full list|migrator|definer|alphakolect_app|API platform staff|direct|balances|audit event|none|PT-R|NT-OTH,EG|exists V; args MISSING|payments_functions@426fc43
A8|payments.platform_list_unmatched|MISSING full list|migrator|definer|alphakolect_app|API platform staff|direct|transaction details|audit event|none|PT-R|NT-OTH,EG|exists V; args MISSING|payments_functions@426fc43
A9|payments.resolve_finding|uuid,uuid,text,text,text,text|migrator|definer|alphakolect_app|API platform staff|direct|note text|close finding|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
A10|payments.resolve_unmatched|uuid,uuid,text,uuid,text,text,text,text|migrator|definer|alphakolect_app|API platform staff|direct|amounts|ledger entries|P9 lock plan (not read)|PT-R|NT-OTH,EG|exists V|payments_functions@426fc43
P1|payments.request_customer_wallets|text|migrator|definer|none|no one (not-authorized until OPEN-12)|none|-|-|-|-|NT-ALL,EG|exists V per P9 contract 16|P9_DEPENDENCY_CONTRACT@9284bc6
P2|payments.create_order|uuid,uuid,jsonb,bigint,text,text,uuid,text,jsonb|migrator|definer|none|definer functions and tests only; the P9 hook (MISSING) will be the entry|none|order details|insert payment_orders|18 then 22, +18 last (P9 contract section 9)|PT-D when the hook exists|NT-ALL,EG|exists V; hook MISSING|P9_DEPENDENCY_CONTRACT@9284bc6
P3|payments.template_accounts|uuid,text,jsonb|migrator|definer,stable|none|P9 definer functions (call sites not traced)|none|ledger accounts|none|none|PT-D|NT-ALL,EG|exists V per P9 contract 16|P9_DEPENDENCY_CONTRACT@9284bc6
U1|util.wat_date|p_at timestamptz DEFAULT now()|migrator|invoker,stable,search_path=pg_catalog;pg_temp|none|any definer caller|owner path only|none|none|none|PT-D|NT-ALL,EG|proposed V|P10_IMPLEMENTATION_PLAN_REV9@3cc3f91 s23.12-23.13
U2|util.wat_midnight|p_date date|migrator|invoker,immutable,search_path=pg_catalog;pg_temp|none|any definer caller|owner path only|none|none|none|PT-D|NT-ALL,EG|proposed V|P10_IMPLEMENTATION_PLAN_REV9@3cc3f91 s23.12-23.13
I1|investments.list_due_maturities|p_limit integer DEFAULT 100|migrator|definer|none|jobs.run_scheduled_task (named in P12 s20.3)|owner path only|investment ids|none|none|PT-D|NT-ALL,EG|proposed U|P11@99f42a4 s26.2; P12@e673465 s20.3
I2|investments.mature_investment|p_investment_id uuid|migrator|definer|none|jobs.run_scheduled_task (task_catalog row; id must come from list_due_maturities under the same lease)|owner path only|investment,projections,amounts|matures one investment,posts interest; outcomes ok,already_matured,not_due,not_found,deferred_restricted|14,21,23 (FOR SHARE restriction row; S8),+15 (no 27)|PT-D|NT-ALL,EG|proposed U|P11@d9ad774 s26.2,s28.2; P12@18e2268 s20.5
I3|investments.mature_now|p_session_id uuid,p_investment_id uuid|migrator|definer|alphakolect_app|API staff command|direct|session,role,branch;as I2|as I2|2,A3,14,21,23 (FOR SHARE restriction row),+15|PT-R;a restricted business is refused (S5) with no entry|NT-OTH,EG|proposed U|P11@5137bda s26.2
I4|loans.verify_balances||migrator|definer|none|jobs.run_scheduled_task (S7; definer-only)|owner path only|projections,loan rows (one statement per invariant, no projection locked)|returns TABLE(check_id uuid,invariant text,differences integer); MUTATING: one check per WAT day: loans.balance_checks run and loans.balance_findings rows (cap 1000 + truncated)|none held;+20 last;no 27|PT-D|NT-ALL,EG|proposed U|P11@90d4558 s29.1
I5|loans.read_balance_checks|p_limit integer DEFAULT 30,p_after date DEFAULT NULL|migrator|definer,read-only|alphakolect_operator|operator|direct|balance_checks counts per invariant (no ids, no amounts)|none|none|PT-R|NT-OTH,EG|proposed U|P11@90d4558 s29.1
I6|loans.read_balance_findings|p_check_id uuid,p_limit integer DEFAULT 100,p_after uuid DEFAULT NULL|migrator|definer,read-only|alphakolect_operator|operator|direct|returns finding_ref and invariant code only|none|none|PT-R|NT-OTH,EG|proposed U|P11@90d4558 s29.9
I7|loans.read_balance_finding_detail|p_session_id uuid,p_finding_ref uuid|migrator|definer|alphakolect_app|API platform-staff session with platform.loans.audit (proposed permission)|direct|one finding with ids and amounts;sensitive read|audit event loans.balance_finding_read|2,A3 at most (P5 session prefix)|PT-R|NT-OTH,EG|proposed U; permission wording needs the owner|P11@90d4558 s29.9
B10|payments.check_settled_share|p_merchant_id uuid,p_amount_minor bigint RETURNS TABLE(outcome text,confirmed_minor bigint,settled_minor bigint,pending_minor bigint,held_minor bigint)|migrator|definer,read-only|none|billing.settle_merchant only, after locks 18 then 19, merchant from the locked billing row|owner path only|L,S,P,D of one business|none|takes no new lock|PT-D|NT-ALL,EG|proposed (planned); settlement source undecided|P9@d03d83e s18; P10 table
M1|<monitor counts-only function> (name MISSING)|MISSING|migrator|definer|alphakolect_monitor|monitoring tool|direct|counts and ages only|none|none|PT-R|NT-OTH,EG|MISSING proposal|plan 9.1
R1|payments.<event redaction> (name MISSING)|MISSING|migrator|definer|alphakolect_worker|payments runtime|direct|raw events (to redact)|redacts finished events|MISSING|PT-R|NT-OTH,EG|MISSING proposal|plan 12
AP1|audit.purge_candidates|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP2|audit.purge_lease|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP3|audit.reserve_purge_run|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP4|audit.renew_purge_run|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP5|audit.release_purge_run|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP6|audit.purge_expired_events|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP7|audit.request_purge_report|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP8|audit.cancel_purge_report_request|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP9|audit.begin_purge_export|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP10|audit.record_export_artifact|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP11|audit.discard_purge_export|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP12|audit.confirm_purge_report|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP13|audit.record_report_handover|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP14|audit.record_handover_written|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP15|audit.record_handover_failed|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP16|audit.record_handover_abandoned|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP17|audit.record_report_delivery|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP18|audit.record_report_copy_destroyed|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
AP19|audit.record_report_lost|MISSING (read from the migration when generated)|migrator|definer|alphakolect_audit_purge (proposed)|purge procedure on the designated machine|direct (new grant, P5 area)|activity entries (personal data) where the function exports them|per function|P5 lock plan (not read)|PT-R|NT-OTH,EG|names V in migrations; grant PROPOSED|packages/db/prisma/migrations (P5 retention)
```

**Functions listed in no row are not permitted to any login role.** The validator fails on any function in a non-system schema that has no row, and on any manifest function that does not exist in the catalogue (once its status is no longer `proposed`/`MISSING`). Rows marked `proposed` or `MISSING` describe intent; they become checked rows when their migration exists.

**Still absent from M-3 (matrix §4A.4):** P12's API-role functions; `alphakolect_app` functions outside `payments` and the rows above (identity, tenancy, audit, customers, ledger, savings, loans, billing session functions with types); P6's `ledger.verify_projections` and the shared posting core; the hook of P9 (D-04). Each is MISSING, not assumed.

## M-4. Tables and columns: generated from the migrations

Tables, sequences, columns and their privileges are **not hand-listed**: they are produced by the validator's dump mode from a database built by the migrations (§V-9), reviewed as a diff in every pull request, and stored beside this file as `P15_PRIVILEGE_MANIFEST.generated.md` **when the first implementation unit exists** (not before; nothing is generated now).

**Rules the generated section is held to, whatever it contains [E from existing facts]:**
- `alphakolect_worker`, `alphakolect_platform`, `alphakolect_operator` and `alphakolect_monitor` hold **no privilege on any table, view or sequence**, and **no column privilege**.
- `alphakolect_app` has no privilege on the raw payments tables (`provider_events`, `live_wallets`, `provider_transactions`, `receipts`, `payment_orders`, `reconciliation_findings`) [V: `REVOKE ALL … FROM alphakolect_app`, payments migration `…000100`]; its per-table grants in other schemas are as each phase's migrations give them, and it **cannot UPDATE or DELETE** journal entries, journal lines or activity entries (ledger and audit migrations) [V per `TARGET_ARCHITECTURE` §19].
- `alphakolect_readonly` may SELECT `payments.live_wallets`, `provider_transactions`, `receipts`, `payment_orders` and `reconciliation_findings` and **nothing in** `payments.provider_events` [V]; it cannot read the activity record's `ip` and `user_agent` columns [`TARGET_ARCHITECTURE` §19; **column-level revoke to be confirmed in the generated list**]; for P12's schemas it holds nothing [U].
- Every table in a tenant schema has row-level security enabled and the app role is never an owner (the existing RLS catalogue guard, P1 [V per the map]).
- **Ownership:** every schema, table, sequence and function is owned by `alphakolect_migrator`.

## M-5. Status

Complete rows: the 23 payments functions' names and grants (with some argument lists abbreviated in §4A and marked here), the three `kyc` limit functions, `jobs.enqueue_event`, the WAT functions, and P11's four functions: all as **proposals or [V]** per the `status` field. **Not complete:** every item in matrix §4A.4 marked MISSING. The manifest therefore **cannot yet be used to assert that effective grants equal the approved ones.** It can already detect **excess** privilege for the identities whose lists are complete today: `alphakolect_worker`, the platform, operator and monitor roles (an extra EXECUTE, any table, view, sequence or column privilege, a membership, a create right, a dangerous attribute, PUBLIC execute, a default privilege). For `alphakolect_app` and `alphakolect_readonly` an unlisted function cannot yet be told from one a later phase will list, so those are reported `UNLISTED`, not `EXCESS`, until each owning phase supplies its rows (validator spec §V-8).
