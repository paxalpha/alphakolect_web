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
    function_execute: J1-J4 and J8-J11 (M-3, runtime=platform: relay, mail and storage); not J5-J7 (core jobs); no financial scheduled work (register 17.2)
    used_by: [platform runtime]
  - name: "alphakolect_core_jobs"
    status: does not exist yet; name DECIDED (register 19.3)
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none
    function_execute: P12 J5-J7 and P10 B1, B3, B4, B8, B11 (M-3, runtime=core jobs; the grant of the P10 passes is proposed, matrix 4A.7 conflict 2); nothing else
    credentials_held: its database URL only (no Paystack, mail, storage, token or MFA key)
    application_name: alphakolect-core-jobs
    used_by: [core jobs runtime: billing tasks, the scheduler]
  - name: "alphakolect_operator"
    status: does not exist yet; name PROPOSED (register 19.3)
    attributes_required: same as alphakolect_worker
    owns: nothing
    table_privileges: none (no general customer-data access)
    function_execute: exactly jobs.relay_state, jobs.relay_hold, jobs.relay_release, jobs.reconcile_after_restore, loans.read_balance_checks and loans.read_balance_findings; not requeue, not verify_balances, not loans.read_balance_finding_detail, not ledger.verify_projections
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
    function_execute: one counts-only function (M-3, name MISSING)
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
investments.list_due_maturities|investments.list_due_maturities(p_limit)|read|false|500|read-only, ids only|S8|P11|false until P15 lists it (now listed)
investments.mature_investment|investments.mature_investment(p_investment_id)|state_change|false|one id per call, 100 per lease|id returned by list_due under the same lease; schedule lease held|S8 (FOR SHARE on restriction row, category 23)|P11|false until listed and P10's restriction table is published
loans.verify_balances|loans.verify_balances()|state_change|false|one call per run, one run per WAT day, findings capped at 1000|schedule lease held; no projection locked; counts only in P12's record|S7|P11|false until every dependency is approved
```

## M-3. Functions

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
K1|kyc.decide_outflow|p_merchant_id uuid,p_operation_class text,p_amount_minor bigint,p_order_ref text|migrator|definer|none|payments.create_order|owner path only|limits,volume|creates reservation|22 (+18 before)|PT-D|NT-ALL,EG|proposed U|register 10.2
K2|kyc.settle_outflow|p_order_ref text,p_outcome text|migrator|definer|none|payments.record_order|owner path only|reservation|settles or releases|22 after 18|PT-D|NT-ALL,EG|proposed U|register 10.2
K3|kyc.record_inflow|p_merchant_id uuid,p_amount_minor bigint,p_balance_after_minor bigint,p_event_ref text|migrator|definer|none|payments.record_event|owner path only|amounts,balance after|records inflow;may enqueue (27)|22 then 27|PT-D|NT-ALL,EG|proposed U|register 10.2
U1|util.wat_date|p_at timestamptz DEFAULT now()|migrator|invoker,stable,search_path=pg_catalog;pg_temp|none|any definer caller|owner path only|none|none|none|PT-D|NT-ALL,EG|proposed V|P10_IMPLEMENTATION_PLAN_REV9@3cc3f91 s23.12-23.13
U2|util.wat_midnight|p_date date|migrator|invoker,immutable,search_path=pg_catalog;pg_temp|none|any definer caller|owner path only|none|none|none|PT-D|NT-ALL,EG|proposed V|P10_IMPLEMENTATION_PLAN_REV9@3cc3f91 s23.12-23.13
E1|jobs.enqueue_event|p_event_name text,p_schema_version integer,p_merchant_id uuid,p_subject_ref text,p_sequence integer,p_dedupe_key text,p_occurred_on date,p_payload jsonb|migrator|definer|none|producers' definer functions only|owner path only|subject sequences,dedupe keys|insert outbox event,dedupe key,sequence|27 last (subject_sequences,dedupe_keys,outbox_events)|PT-D|NT-ALL,EG|proposed V (contract)|P12_IMPLEMENTATION_PLAN@06840f2 s6.5
J1|jobs.claim_events|p_limit integer,p_lease_seconds integer|migrator|definer|alphakolect_platform|platform runtime|direct|event payloads|lease|27 (skip locked)|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
J2|jobs.record_event_dispatched|p_event_id uuid,p_lease_token uuid,p_deliveries jsonb|migrator|definer|alphakolect_platform|platform runtime|direct|recipients|deliveries,event state|27 then 28|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
J3|jobs.claim_deliveries|p_limit integer,p_lease_seconds integer|migrator|definer|alphakolect_platform|platform runtime|direct|recipient addresses|lease|28 (skip locked)|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
J4|jobs.record_delivery_result|p_delivery_id uuid,p_lease_token uuid,p_outcome text,p_provider_message_id text,p_error_code text|migrator|definer|alphakolect_platform|platform runtime|direct|codes only|delivery state|28|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
J5|jobs.claim_schedule|p_lease_seconds integer|migrator|definer|alphakolect_core_jobs|core jobs runtime|direct|schedule rows|lease|26 (skip locked)|PT-R|NT-OTH,EG|proposed U|P12@e673465 s20.2; register 17.2
J6|jobs.record_schedule_run|p_task text,p_lease_token uuid,p_result text|migrator|definer|alphakolect_core_jobs|core jobs runtime|direct|schedule rows|next_run_at,counted deletions|26|PT-R|NT-OTH,EG|proposed U|P12@e673465 s20.2; register 17.2
J7|jobs.run_scheduled_task|p_task text,p_lease_token uuid,p_batch integer DEFAULT 100,p_subject_id uuid DEFAULT NULL|migrator|definer|alphakolect_core_jobs|core jobs runtime after claim_schedule|direct|jobs.task_catalog rows|per task (retention deletes counted; may start a ledger posting through P11's definer chain)|per task|PT-R|NT-OTH,EG|proposed U|P12@18e2268 s20.5; register 17.2
J8|jobs.claim_document_work|p_kind text,p_lease_seconds integer|migrator|definer|alphakolect_platform (relay, mail and storage; register 17.2)|platform runtime (document work gated: documents off)|direct|document metadata|lease|24 (skip locked)|PT-R|NT-OTH,EG|proposed U|P12@e673465 s20.2
J9|jobs.record_document_work|p_kind text,p_document_id uuid,p_lease_token uuid,p_result jsonb|migrator|definer|alphakolect_platform (holds the storage credential)|platform runtime (gated)|direct|validation result|document state|24|PT-R|NT-OTH,EG|proposed U|P12@e673465 s20.2
J10|jobs.resolve_recipients|p_event_id uuid,p_lease_token uuid|migrator|definer|alphakolect_platform|platform runtime|direct|identity ids,addresses of the event's business|none|none|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
J11|jobs.relay_state||migrator|definer|alphakolect_platform,alphakolect_operator|platform runtime,operator|direct|hold,epoch|none|26 (for share)|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
O2|jobs.relay_hold|p_reason text|migrator|definer|alphakolect_operator|operator|direct|relay state|hold|26|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
O3|jobs.relay_release|p_epoch bigint|migrator|definer|alphakolect_operator|operator|direct|relay state|release|26|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
O4|jobs.reconcile_after_restore|p_restored_to timestamptz,p_sent_keys jsonb|migrator|definer|alphakolect_operator|operator|direct|dedupe keys (hashes),delivery state|dedupe keys,delivery state|26,27,28|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
J14|jobs.relay_health||migrator|definer|alphakolect_app,alphakolect_monitor|API platform-staff route; monitoring tool|direct|counts only|none|none|PT-R|NT-OTH,EG|proposed U; monitor grant proposed by P12 and accepted if counts only|P12@37cc7db s20.7
J15|jobs.requeue_delivery|p_delivery_id uuid|migrator|definer|alphakolect_app|API platform-staff route|direct|delivery row|requeue (audited)|28|PT-R|NT-OTH,EG|proposed U|P12@06840f2 s20.2
X1|jobs.purge_terminal|p_batch integer|migrator|definer|none|jobs.run_scheduled_task|owner path only|terminal rows|deletes terminal rows|27,28|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X2|jobs.purge_dedupe_keys|p_batch integer|migrator|definer|none|jobs.run_scheduled_task|owner path only|dedupe keys|deletes past dedupe_ttl|27|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X3|jobs.purge_reminder_state||migrator|definer|none|jobs.run_scheduled_task|owner path only|purge request rows (P5)|none|none|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X4|documents.expire_uploads|p_batch integer|migrator|definer|none|jobs.run_scheduled_task|owner path only|upload rows|expires|24|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X5|documents.claim_validation|p_limit integer,p_lease_seconds integer|migrator|definer|none|jobs.claim_document_work|owner path only|document metadata|lease|24|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X6|documents.record_validation|p_document_id uuid,p_lease_token uuid,p_result jsonb|migrator|definer|none|jobs.record_document_work|owner path only|result|document state|24|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X7|documents.claim_erasure|p_limit integer,p_lease_seconds integer|migrator|definer|none|jobs.claim_document_work|owner path only|document metadata|lease|24|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X8|documents.record_erased|p_document_id uuid,p_lease_token uuid|migrator|definer|none|jobs.record_document_work|owner path only|document row|marks erased|24|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X9|notifications.resolve_recipients|p_event_id uuid|migrator|definer|none|jobs.resolve_recipients|owner path only|recipients of the event's business|none|none|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X10|kyc.recheck_usage|p_batch integer|migrator|definer|none|kyc.run_scheduled only|owner path only|usage rows|alerts only|22,27 on mismatch|PT-D|NT-ALL,EG|proposed U|P12@e673465 s20.2a
X11|kyc.release_stale_reviews|p_batch integer|migrator|definer|none|kyc.run_scheduled only|owner path only|review rows|returns review to queue|22|PT-D|NT-ALL,EG|proposed U|P12@e673465 s20.2a
X14|kyc.run_scheduled|p_task text,p_batch integer|migrator|definer|none|jobs.run_scheduled_task only|owner path only (proacl owner only)|usage,reservations,requests (aggregates)|release_stale_reviews: returns review; recheck_usage: none|22 then 27 on mismatch|PT-D|NT-ALL,EG|proposed U|P12@e673465 s20.2a
X12|support.close_resolved|p_batch integer|migrator|definer|none|jobs.run_scheduled_task|owner path only|ticket rows|closes tickets|25|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
X13|support.fan_out_announcement|p_announcement_id uuid,p_batch integer|migrator|definer|none|jobs.run_scheduled_task|owner path only|announcement|enqueues events|25 then 27|PT-D|NT-ALL,EG|proposed U|P12@06840f2 s20.2
I1|investments.list_due_maturities|p_limit integer DEFAULT 100|migrator|definer|none|jobs.run_scheduled_task (named in P12 s20.3)|owner path only|investment ids|none|none|PT-D|NT-ALL,EG|proposed U|P11@99f42a4 s26.2; P12@e673465 s20.3
I2|investments.mature_investment|p_investment_id uuid|migrator|definer|none|jobs.run_scheduled_task (task_catalog row; id must come from list_due_maturities under the same lease)|owner path only|investment,projections,amounts|matures one investment,posts interest; outcomes ok,already_matured,not_due,not_found,deferred_restricted|14,21,23 (FOR SHARE restriction row; S8),+15 (no 27)|PT-D|NT-ALL,EG|proposed U|P11@d9ad774 s26.2,s28.2; P12@18e2268 s20.5
I3|investments.mature_now|p_session_id uuid,p_investment_id uuid|migrator|definer|alphakolect_app|API staff command|direct|session,role,branch;as I2|as I2|2,A3,14,21,+15|PT-R|NT-OTH,EG|proposed U|P11@5137bda s26.2
I4|loans.verify_balances||migrator|definer|none|jobs.run_scheduled_task (S7; definer-only)|owner path only|projections,loan rows (one statement per invariant, no projection locked)|MUTATING: one check per WAT day: loans.balance_checks run and loans.balance_findings rows (cap 1000 + truncated)|none held;+20 last;no 27|PT-D|NT-ALL,EG|proposed U|P11@90d4558 s29.1
I5|loans.read_balance_checks|p_limit integer DEFAULT 30,p_after date DEFAULT NULL|migrator|definer,read-only|alphakolect_operator|operator|direct|balance_checks counts per invariant (no ids, no amounts)|none|none|PT-R|NT-OTH,EG|proposed U|P11@90d4558 s29.1
I6|loans.read_balance_findings|p_check_id uuid,p_limit integer DEFAULT 100,p_after uuid DEFAULT NULL|migrator|definer,read-only|alphakolect_operator|operator|direct|returns finding_ref and invariant code only|none|none|PT-R|NT-OTH,EG|proposed U|P11@90d4558 s29.9
I7|loans.read_balance_finding_detail|p_session_id uuid,p_finding_ref uuid|migrator|definer|alphakolect_app|API platform-staff session with platform.loans.audit (proposed permission)|direct|one finding with ids and amounts;sensitive read|audit event loans.balance_finding_read|none|PT-R|NT-OTH,EG|proposed U; permission wording needs the owner|P11@90d4558 s29.9
B1|billing.run_pass|p_limit integer|migrator|definer|alphakolect_core_jobs|scheduler entry (conflict: direct or definer chain)|direct (proposed)|billing history,agent rows|state|calls B2|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B2|billing.run_business|p_merchant_id uuid|migrator|definer|none|B1|owner path only|business row|period,next_billing_on,enqueue|19:NKU,+19,+27|PT-D|NT-ALL,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B3|billing.sweep_pass|p_limit integer|migrator|definer|alphakolect_core_jobs|scheduler entry|direct (proposed)|candidates|state|selects then B5|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B4|billing.retry_held_pass|p_limit integer|migrator|definer|alphakolect_core_jobs|scheduler entry (hourly)|direct (proposed)|held invoices|state|calls B5|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B5|billing.settle_merchant|p_merchant_id uuid,p_trigger text|migrator|definer|none|B1,B3,B4,B6 (P9 contract disagrees)|owner path only|both ledgers,settled share|posts,pays,restriction,events|14,18,19,19,19,[23],+15,+27|PT-D|NT-ALL,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B6|billing.pay_now|p_session_id uuid,p_idempotency_key text|migrator|definer|alphakolect_app|API|direct|session,business|as B5,idempotency|2,A3,7,12 then B5|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B7|billing.record_fault|p_merchant_id uuid,p_billing_on date,p_code text|migrator|definer|none|B5 caller after rollback|owner path only|invoice|fault,hold|19,19,+27|PT-D|NT-ALL,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B8|billing.warn_pass|p_limit integer|migrator|definer|alphakolect_core_jobs|scheduler entry (daily)|direct (proposed)|businesses|state|calls B9|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B9|billing.warn_upcoming|p_merchant_id uuid|migrator|definer|none|B8|owner path only|business row|enqueue|19,+27|PT-D|NT-ALL,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B10|payments.check_settled_share|p_merchant_id uuid,p_amount_minor bigint RETURNS TABLE(outcome text,confirmed_minor bigint,settled_minor bigint,pending_minor bigint,held_minor bigint)|migrator|definer,read-only|none|billing.settle_merchant only, after locks 18 then 19, merchant from the locked billing row|owner path only|L,S,P,D of one business|none|takes no new lock|PT-D|NT-ALL,EG|proposed (planned); settlement source undecided|P9@d03d83e s18; P10 table
B11|billing.verify_charges||migrator|definer|alphakolect_core_jobs|scheduler entry (hourly); platform status|direct (proposed)|invoices,ledger entries|none|none|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B12|billing.reverse_charge|p_session_id uuid,p_merchant_id uuid,p_billing_on date,p_reason text,p_idempotency_key text|migrator|definer|alphakolect_app|API super admin|direct|two entries|reverses,holds|A1,12,14,18,19,19,+15,+27|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B13|billing.release_hold|p_session_id uuid,p_merchant_id uuid,p_billing_on date,p_reason text|migrator|definer|alphakolect_app|API super admin|direct|invoice|clears hold|A1,19,19,+27|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B14|billing.set_enabled|p_session_id uuid,p_enabled boolean,p_vat_treatment jsonb|migrator|definer|alphakolect_app|API super admin|direct|switch|switch,history|A1,19,19,+19|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B15|billing.record_release_approval|p_session_id uuid,p_condition text,p_evidence text|migrator|definer|alphakolect_app|API super admin|direct|approval|approval|A1,19,+19|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B16a|billing.set_exemption|p_session_id uuid,p_merchant_id uuid,p_reason text|migrator|definer|alphakolect_app|API super admin|direct|exemption|exemption,waivers|A1,19,19,+19,+27|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B16b|billing.lift_exemption|p_session_id uuid,p_merchant_id uuid|migrator|definer|alphakolect_app|API super admin|direct|exemption|exemption|A1,19,19,+19,+27|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B17a|billing.create_price_list|p_session_id uuid,p_starts_on date,p_tiers jsonb|migrator|definer|alphakolect_app|API platform staff|direct|prices|prices|A1,19,+19|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B17b|billing.withdraw_price_list|p_session_id uuid,p_price_list_id uuid|migrator|definer|alphakolect_app|API platform staff|direct|prices|prices|A1,19,+19|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B17c|billing.set_custom_price|p_session_id uuid,p_merchant_id uuid,p_price_minor bigint|migrator|definer|alphakolect_app|API platform staff|direct|prices|prices|A1,19,+19|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B18a|billing.merchant_subscription|p_session_id uuid|migrator|definer|alphakolect_app|API|direct|the caller's billing rows|audit (sensitive read)|none|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B18b|billing.list_invoices|p_session_id uuid,p_limit integer,p_after date|migrator|definer|alphakolect_app|API|direct|the caller's invoices (return columns MISSING)|audit|none|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B19a|billing.platform_status|p_session_id uuid|migrator|definer|alphakolect_app|API platform.billing.read|direct|status|none|A1|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B19b|billing.platform_businesses|MISSING|migrator|definer|alphakolect_app|API platform.billing.read|direct|businesses|none|A1|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
B19c|billing.platform_preview|MISSING|migrator|definer|alphakolect_app|API platform.billing.read|direct|preview|none|A1|PT-R|NT-OTH,EG|proposed (P10 plan)|P10_BILLING_FUNCTION_TABLE@53833ac
M1|<monitor counts-only function> (name MISSING)|MISSING|migrator|definer|alphakolect_monitor|monitoring tool|direct|counts and ages only|none|none|PT-R|NT-OTH,EG|MISSING proposal|plan 9.1
R1|payments.<event redaction> (name MISSING)|MISSING|migrator|definer|alphakolect_worker|payments runtime|direct|raw events (to redact)|redacts finished events|MISSING|PT-R|NT-OTH,EG|MISSING proposal|plan 12
PA1|notifications.list_notifications|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA2|notifications.unread_count|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA3|notifications.mark_read|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA4|notifications.mark_all_read|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA5|notifications.record_provider_event|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA6|documents.request_upload|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA7|documents.complete_upload|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA8|documents.issue_access|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA9|documents.get_document|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA10|kyc.policy_status|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA11|kyc.create_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA12|kyc.update_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA13|kyc.submit_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA14|kyc.withdraw_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA15|kyc.list_requests|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA16|kyc.claim_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA17|kyc.approve_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA18|kyc.reject_request|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA19|kyc.request_information|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA20|kyc.list_tiers|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA21|kyc.set_tier|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA22|kyc.clear_flag|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA23|support.open_ticket|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA24|support.add_message|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA25|support.list_tickets|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA26|support.get_ticket|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA27|support.list_staff_tickets|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA28|support.assign_ticket|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA29|support.set_status|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA30|support.add_internal_note|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA31|support.publish_announcement|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA32|support.update_announcement|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA33|support.list_announcements|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA34|support.set_faq|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
PA35|support.list_faqs|MISSING (fixed in its migration commit)|migrator|definer|alphakolect_app|API (session, assert_authority)|direct|per function|per function|P12 lock plan (not read)|PT-R|NT-OTH,EG|proposed name|P12@37cc7db s20.7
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
