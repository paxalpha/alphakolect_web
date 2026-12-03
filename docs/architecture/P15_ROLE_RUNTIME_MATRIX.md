# Role and runtime matrix

**Status:** draft 4, for the independent reviewer. **NOT COMPLETE** (§4A.4 lists what is missing); the role names `alphakolect_platform` and `alphakolect_core_jobs` are **decided** (register §19.3); `alphakolect_operator`, `alphakolect_monitor` and `alphakolect_audit_purge` are **proposed**. **Companion documents:** `P15_PRIVILEGE_MANIFEST.md` (the expected privilege manifest) and `P15_PRIVILEGE_VALIDATOR_SPEC.md` (the effective-privilege validator). **Owner:** P15, with P9 (cross-phase decisions D-02 and D-07, `CROSS_PHASE_DECISIONS.md` on `feat/p9-paystack` at `3965061`). **Written:** 28 November 2026. **Nothing here is implemented, granted or provisioned.** No lane grants EXECUTE to `alphakolect_worker`, and no lane adds a role, until this matrix is approved (D-07).

**What it is for.** One place that says which job runs in which runtime, which database role each runtime uses, what each role may execute or touch, which credentials each runtime receives, how roles are provisioned per environment, and how each statement is tested, rotated and revoked. P9, P12 and the other lanes revise their grants to it; P14 verifies deployed identities against it.

Marks as in the plan: **[V]** read in the code at the named commit; **[E]** an adopted decision; **[R]** recommendation; **[Q]** open question; **[U]** taken from another lane's plan and not re-read since the cross-phase decisions. The role names other than the four that exist are **not approved**.

## 1. Roles that exist today [V at `7a80448`]

| Role | Purpose | Attributes | Who uses it |
|---|---|---|---|
| `alphakolect_migrator` | owns every schema object; applies migrations | login, no superuser, no BYPASSRLS | the release step; the operator machine for the audit purge |
| `alphakolect_app` | the API | login, NOBYPASSRLS, never an owner; per-table grants; identity tables only through functions | the API |
| `alphakolect_worker` | the background worker | login only; no membership either way; **no table, view or sequence privilege; no create right** (checked by `worker-role.sql`) | the worker |
| `alphakolect_readonly` | reporting and support | login, SELECT by grant and policy; no access to `payments.provider_events` | people and, proposed, the monitor through a counts-only function |

**Role names, decided by the reviewer (register §19.3):** `alphakolect_worker` (the **payments** runtime: the Paystack API key only), `alphakolect_platform` (database, mail, storage), `alphakolect_core_jobs` (database only), and the API stays `alphakolect_app`. **Proposed, not confirmed:** `alphakolect_operator`, `alphakolect_monitor`, and `alphakolect_audit_purge` (§4A.10, this lane's proposal). `alphakolect_jobs` was P15's earlier suggestion and is withdrawn. **The platform runtime never runs `jobs.run_scheduled_task`.** None of the new roles exists yet.

## 2. Runtimes (D-02: one reviewed image, separately configured and separately identified)

| Runtime | Image target | Database role | Holds credentials for | More than one instance? |
|---|---|---|---|---|
| **API** | `api` | `alphakolect_app` | database (app role); token signing and MFA keys; SMTP only if the API still sends mail directly; Paystack secret key (verification) and webhook signing secret | yes |
| **Payments runtime** | `worker` with the payments duties enabled | `alphakolect_worker` | database (worker role); Paystack secret key; nothing else | yes for P9's tasks (lease-claimed). The D-01 limit (**one instance, stop-then-start, temporary, per workload**) applies to **P10's billing workload**, which runs in the **core jobs runtime** if PR-12 is adopted and otherwise here; it ends when P10 shows overlap safety in CI (claim races, duplicate delivery, retry after an interrupted run, termination mid-process, two attempts on one subscription and period) |
| **Core jobs runtime** (recommended; PR-12) | `worker` with the core-jobs duties | `alphakolect_core_jobs` (name decided, §19.3) | database (its role) **only**: no Paystack key, no mail, no storage, no API secret | **P10's billing workload: one instance, stop-then-start, temporary (D-01)**; the scheduler's tasks are lease-claimed |
| **Platform runtime** (relay, mail and storage; register §17.2) | `worker` with the relay and document duties | `alphakolect_platform` (name decided, §19.3) | database (its role); the mail credential; **the storage credential (document work)**; **no scheduled financial work** | yes, once P12 shows its relay dedupes |
| **Migrate step** | `migrate` | `alphakolect_migrator` | database (migrator); exists only during a release | no |
| **Operator (routine)** | a named person's machine or tool | `alphakolect_operator`, a **dedicated narrow role** (register §14.3; name **proposed**): exactly the functions of §4A.9, **no table privilege, no general customer-data access** | database (operator role) | no |
| **Migrations** | the release step | `alphakolect_migrator`, **for migrations only** (register §19.3) | database (migrator) | no |
| **Audit purge** (the P5 procedure on the designated operator machine, `AUDIT_PURGE.md`) | a named person on that machine | **`alphakolect_audit_purge`** (proposed, §4A.10): EXECUTE on P5's purge functions only; **not** the migrator and **not** the routine operator role | its own database URL, issued per procedure | no |
| **Monitor** | the monitoring tool | `alphakolect_monitor` (name proposed) with one counts-only function | its own token | n/a |

The two worker runtimes are **the same image started with different configuration**: a duty list selects which tasks run, and each process's own configuration schema (plan §5.3) refuses every credential outside its duty list. The image is shared; credentials and privileges are not.

## 3. Jobs by runtime (the registry of duties)

Each lane writes its own rows in `infrastructure/worker-duties.md`; this table is the starting content [V for P9; U for the other lanes].

| Duty | Lane | Runtime | Needs from the database | Needs outside |
|---|---|---|---|---|
| Wallet requests and claims, provider event processing, order sending and lookup, wallet reconciliation | P9 | Payments | the eleven `payments.*` functions in §4 | Paystack |
| Billing charges and decisions | P10 | **Core jobs runtime** (P10 asks for a database-only identity, not the payments runtime; D-01 single instance for now) | B1, B3, B4, B8, B11 to the core-jobs role (§4A.7, P10's signatures); **none granted until this matrix is approved** | none: a subscription payment is a book entry, billing needs no Paystack key |
| Investment maturity (due list, maturing one investment) | P11 (logic); P12 (scheduler) | **Core jobs runtime**, through P12's `jobs.run_scheduled_task`; **no login-role grant** (definer-only, §4A.6); the staff command `mature_now` is the API's | `investments.list_due_maturities` and `mature_investment` on the owner path; `mature_now` for the API role | none |
| Outbox relay and delivery | P12 | **Platform runtime** | J1 to J4, J10, J11 (§4A.5); internal functions have no grant | the mail provider |
| Scheduled tasks: retention purges, KYC checks, document and support housekeeping, the purge reminder | P12 | **Core jobs runtime** through `jobs.run_scheduled_task` (J5 to J7) | J5, J6, J7; internal functions have no grant | none |
| Document validation and erasure | P12 | **Platform runtime** (register §17.2: platform = relay, mail, storage); **gated: document features are off** | J8, J9 | the object store |
| Outflow and inflow policy decisions: decide an outflow, settle it, record an inflow (the KYC and limits policy) | P12 (owns the functions); P9 (calls them) | **Not a runtime duty.** Called by P9's own `SECURITY DEFINER` functions on the payment path (CF-15); no runtime executes them directly | **No runtime role holds EXECUTE** on `kyc.decide_outflow`, `kyc.settle_outflow` or `kyc.record_inflow`; they are executable only along the definer chain, migrator-owned, PUBLIC revoked | none |
| Redaction of finished stored provider events (plan §12) | P15 / P9 area | Payments (the table belongs to `payments`) unless the project lead decides otherwise (Q-L8) | one definer function | none |
| The monthly audit purge | P5 | **Neither.** The operator machine (`AUDIT_PURGE.md`) | `alphakolect_audit_purge` (proposed, §4A.10) instead of the migrator | none; P12 owns the reminder logic, P15 only the alert transport (D-10) |

## 4. What each role may execute or touch [V for the existing grants]

**`alphakolect_worker`** may execute exactly these **eleven** functions at P9 `ff472ea`, from `20261028000200_payments_functions`, `20261119000100_payments_provider_scoped_claims` and `20261130000100_payments_gross_and_fee` (the third adds `payments.refuse_event` and replaces the signatures of `record_event` and `record_finding`; full signatures in §4A.1). The eleven: `payments.request_wallets`, `claim_wallets`, `record_wallet_created`, `record_wallet_failed`, `claim_events`, `record_event`, `claim_orders`, `record_order`, `reconcile_wallets`, `record_finding`, `refuse_event`. Nothing else, and no table, view or sequence privilege. [V: `packages/db/test/function-grants.test.ts` at `ff472ea` lists the three changed or new functions as the worker's.]

**`alphakolect_app`** (payments only; its identity, tenancy, audit and other-domain grants are listed by the owning phases, not in this first draft): `payments.store_event`, `merchant_wallet`, `list_receipts`, `classify_receipt`, `request_platform_wallet`, `platform_list_wallets`, `platform_list_findings`, `platform_list_unmatched`, `resolve_finding`, `resolve_unmatched`. It has **no** privilege on `provider_events` or any other raw payments table (revoked in `…000100`). It cannot execute the worker's eleven.

**`alphakolect_readonly`**: SELECT on `live_wallets`, `provider_transactions`, `receipts`, `payment_orders`, `reconciliation_findings` by policy; **no grant on `provider_events`**.

**P12's three `kyc.*` limit functions (CF-15, `CROSS_PHASE_DECISIONS.md` §10.2):** the earlier draft of this matrix granted them directly to the payments runtime. **That row is removed.** P12's functions are `SECURITY DEFINER`, migrator-owned, with PUBLIC revoked, and are called from P9's own definer functions; the payments runtime calls P9's functions, which call them. **`alphakolect_worker` gets no direct EXECUTE on any `kyc.*` function**, nor do the API, the platform role or readonly. See §4A.3.

**`alphakolect_platform`** [proposal]: EXECUTE on the `jobs.*` relay functions P12 names and nothing in `payments` **and none of the three `kyc.*` functions above**; no table privilege; no create right. P12 supplies the list; this document records it when approved.

**The rule every row obeys:** a function is executable by a role only if this document lists it for that role. PUBLIC has no EXECUTE on any function the migrator creates (`database.sql` default privileges) [V].

## 4A. The function-level register (decision 8.2)

**The complete function-level list for what is migrated today is generated:** `P15_FUNCTION_INVENTORY_GENERATED.md` (193 functions of P1 to P9 at P9 `ff472ea`, each with its login-role grantees: 109 for `alphakolect_app`, 11 for `alphakolect_worker`, none for `alphakolect_readonly`, 73 owner only) [V: P9's tested grants map; CI run `47021788741` on that commit passed]. The tables below add purpose, data and lock detail for the payments functions and record the planned functions of P10 to P12.

**Lock footprints of the two changed findings functions** (P9 `packages/db/test/support/lock-plan.ts` at `ff472ea`): `payments.refuse_event` is class `operation`, planned `18:NKU, 18:W, +18`, writing `payments.provider_events`, `payments.reconciliation_findings` and `audit.audit_events`; `payments.record_finding` is class `operation`, planned `18:W, +18`, writing `payments.reconciliation_findings` and `audit.audit_events`. The database suite, including the lock-order guard in enforcing mode, passed on `ff472ea` (run `47021788741`; 41 guard tests). **Caveat P-25 stands:** the guard has an unexplained intermittent failure and is not treated as reliable evidence until it is understood.

**One row per function, with its full signature.** For every function: schema and name; the intended runtime; the database principal; the privilege required; the business purpose; the sensitive data it touches; whether it modifies state; why that runtime needs it; and how the privilege is tested. Signatures, behaviour and comments are **[V]** from `20261028000200_payments_functions` and `20261119000100_payments_provider_scoped_claims` at `7a80448`, which the parent confirms is an ancestor of the current P9 head `322135d` with documents-only differences (`CROSS_PHASE_DECISIONS.md` §8.5, [U] from the parent, not re-diffed here). Several were seen to be `SECURITY DEFINER` with a pinned `search_path` [V for those inspected; **[A] for the rest**: the check must verify it for all, as a row attribute]. **Privilege** is always `EXECUTE`; every function is `REVOKE`d from PUBLIC.

**Testing, for every row:** *positive*, the principal calls the function and gets the documented outcome (the existing P9 suites do this for the worker's functions; P15's job I3 repeats it from the release image); *negative*, every other principal is refused with SQLSTATE 42501 (§7.1); *effective-grants*, the per-role check of §7 lists the principal's effective EXECUTE set and it equals this table. **The negative and effective-grant halves are not yet built (§7).**

### 4A.1 The payments runtime: principal `alphakolect_worker`

| # | Function (schema.name(args)) | Purpose | Sensitive data | Modifies state | Why the payments runtime needs it |
|---|---|---|---|---|---|
| W1 | `payments.request_wallets(text)` | Request a wallet for every active business that has none; the alias is fixed per owner. Returns how many | business identity (alias source) | yes: inserts `live_wallets` rows | the worker's sweep (P9-8) |
| W2 | `payments.claim_wallets(integer, integer, text)` | Lease the wallets due for creation to this worker, for one provider; the token fences the lease | wallet and business ids | yes: lease columns | the worker creates the account at the provider |
| W3 | `payments.record_wallet_created(uuid, uuid, text, text, text, text)` | Record the account the provider created (or already had) | **account number and name, bank** | yes: sets the wallet active | the answer of W2's provider call |
| W4 | `payments.record_wallet_failed(uuid, uuid, text, integer)` | Record a refusal or unknown outcome; retry later with growing delay, `failed` after the maximum | error text from the provider (may carry detail) | yes: attempts, delay, state | the worker's retry path |
| W5 | `payments.claim_events(integer, integer, text)` | Lease the stored notifications due for checking, for one provider | **raw provider event bodies and headers** (payer details, A7) | yes: lease columns | the worker confirms each event with the provider |
| W6 | `payments.record_event(uuid, uuid, boolean, text, text, bigint, bigint, bigint, text, text, timestamp with time zone, integer)`: `p_event_id, p_lease_token, p_found, p_provider_tx_id, p_account_number, p_gross_amount_minor, p_provider_fee_minor, p_amount_minor, p_currency, p_status, p_occurred_at, p_max_attempts` (P9 `ff472ea`, migration `20261130000100`; the ten-argument form is dropped) | Record what the provider says the transaction is, with the gross and fee kept beside the amount the books credit, and **credit** a matching wallet's business once, keyed by the provider reference | **transaction amounts, gross and fee, account numbers; posts to the ledger** | **yes: ledger entries and receipts** | the only path by which a confirmed deposit becomes a credit. **The most sensitive function the worker holds** |
| W7 | `payments.claim_orders(integer, integer, text)` | Lease payment orders due; a `created` order becomes `unknown` as it is claimed, so a worker that dies after sending leaves it to be looked up, not sent twice | order amounts, destination references | yes: lease and state | the worker sends or looks up orders |
| W8 | `payments.record_order(uuid, uuid, text, text, text, text)` | Record what the provider said about an unfinished order; success posts the order's template once, keyed by the order | amounts; **posts to the ledger on success** | **yes: ledger entries** | the answer of W7's provider call. Payouts are off in production (E17) so no order is sent today |
| W9 | `payments.reconcile_wallets()` | Every active wallet with the balance of the account it mirrors (1100), for the reconciler | per-business balances | no (reads) | the reconciler compares them with Paystack's balance |
| W10 | `payments.record_finding(text, uuid, bigint, bigint, uuid, text)`: `p_scope, p_wallet_id, p_provider_minor, p_books_minor, p_event_id DEFAULT NULL, p_reason text DEFAULT NULL` (P9 `ff472ea`; the four-argument form is dropped; the reconciler still calls it with four) | Keep a difference between provider and books open for the platform team; **one open finding per event**, naming it, or per wallet and scope | balances; a reason code | yes: `reconciliation_findings` | the reconciler's output |
| W11 | `payments.refuse_event(uuid, uuid, text)`: `p_event_id, p_lease_token, p_reason` (**new**, P9 `ff472ea`) | An event whose answer cannot be recorded (for example an invalid fee): it stays pending, backs off, and its finding is opened or seen again; returns a text outcome (`not_found`, `duplicate` among them) | a reason code | yes: the event's attempts and delay; a finding | the worker's refusal path, so an invalid answer credits nothing |

**Also on this principal, proposed and not granted:** the event-redaction function (plan §12) [proposal]. **No `kyc.*` function** (§4A.3). **Nothing else.**

### 4A.2 The API: principal `alphakolect_app` (payments functions only)

The API's grants in identity, tenancy, audit, customers, ledger and other schemas belong to the phases that own them and are **not yet in this register** (§4A.4). For `payments`:

| # | Function | Purpose | Sensitive data | Modifies state | Why the API needs it |
|---|---|---|---|---|---|
| A1 | `payments.store_event(text, jsonb, text, text)` | Store a notification exactly as received, before acknowledging it; the reference is a lead only | **raw body and headers** (it writes them; the API cannot read them back) | yes: inserts a `provider_events` row | the webhook route, after the signature is checked (P9-15) |
| A2 | `payments.merchant_wallet(uuid)` | The business's wallet: account, name, bank, balance, "being set up" | account number, balance | no | `GET /v1/merchant/wallet` |
| A3 | `payments.list_receipts(uuid, boolean, integer, timestamptz, …)` | A page of money received, filtered by classified or not | amounts, payer references | no | the business's receipts screen |
| A4 | `payments.classify_receipt(uuid, uuid, uuid, text, text, text, text)` | Record what money received was for (Dr 2290 / Cr a business account) | amounts; **posts to the ledger**; client address and user agent passed for the audit | **yes** | the business classifies a receipt |
| A5 | `payments.request_platform_wallet(uuid, text, text, text, text)` | The super admin requests the Platform Live wallet (once) | platform identity | yes: one row | the platform wallet request (`platform.wallet.create`) |
| A6 | `payments.platform_list_wallets(uuid, integer, timestamptz, uuid, …)` | Every Live wallet with its balance | all businesses' account numbers and balances; **a sensitive read, audited** | no | the platform team's view |
| A7 | `payments.platform_list_findings(uuid, integer, boolean, …)` | Reconciliation differences | balances | no | the platform team's view |
| A8 | `payments.platform_list_unmatched(uuid, integer, …)` | Provider transactions nobody's books hold, and those under review | transaction details | no | the platform team's view |
| A9 | `payments.resolve_finding(uuid, uuid, text, text, text, text)` | A difference understood, with a note | note text | yes: closes a finding | a person resolves a finding |
| A10 | `payments.resolve_unmatched(uuid, uuid, text, uuid, text, text, text, text)` | Credit unmatched money to a business's active wallet, or mark it returned or dismissed | amounts; **posts to the ledger** | **yes** | a person resolves unmatched money |

Argument lists above are abbreviated where long; the check uses the full signature from `pg_proc`. The API has **no** privilege on any raw payments table (`REVOKE ALL … FROM alphakolect_app`, `…000100`) and **cannot execute W1–W11**.

### 4A.3 P12's three limit functions: no direct runtime grant (CF-15)

**Decision recorded (`CROSS_PHASE_DECISIONS.md` §10.2, adopted by the parent, confirmed by the reviewer's verdict):** privileges follow the real call chain. The payments runtime calls P9's definer functions; those call the three `kyc` functions. **No runtime role has EXECUTE on any `kyc` function.** The earlier draft of this document proposed direct grants to the payments runtime and a question (Q-M1) whether they were needed; the decision answers it and the rows are removed.

The signatures below are **those P12 gave**, as recorded in the register (§10.2) [U: stated by the parent from P12's plan, not re-read in this lane at the current P12 head]. The security context, owner and revoked-from-PUBLIC state are likewise [U] until the migration exists and the per-role check reads them.

| # | Function (schema.name(args)) | Owner | Security context | EXECUTE held by | Called by | Modifies state | Purpose |
|---|---|---|---|---|---|---|---|
| K1 | `kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text)` | `alphakolect_migrator` | `SECURITY DEFINER`, pinned `search_path` [U] | **the owner and the definer chain only; PUBLIC revoked; no login role** | P9's order-creation definer function (`payments.create_order`), inside the transaction that creates the order | yes: creates a reservation | Decide whether an outflow is allowed under the business's limits; on allow a reservation id and policy version, on deny a code and the limit's name; **fails closed** when the policy is unavailable |
| K2 | `kyc.settle_outflow(p_order_ref text, p_outcome text)` | `alphakolect_migrator` | `SECURITY DEFINER` [U] | owner and definer chain only; PUBLIC revoked | P9's order-completion definer function (`payments.record_order`) | yes: turns the reservation into use, or releases it; idempotent on the order reference | Settle the reservation when an order ends |
| K3 | `kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text)` | `alphakolect_migrator` | `SECURITY DEFINER` [U] | owner and definer chain only; PUBLIC revoked | P9's credit definer function (`payments.record_event`, W6) | yes: records the inflow; returns `ok` or `flagged`, never a refusal; idempotent on the event reference | Record a confirmed credit against inflow limits |

**Which P9 function calls which** is P9's to state in its dependency contract and the lock plan (CF-14 gives the footprints: `create_order` 18 then 22; `record_order` and order completion 18 then 22; `record_event` 12–15, 18, 22 and 27 when an exceeded limit enqueues). This matrix records the calls as P12 and the parent describe them; it does not assert them.

**Sensitive data:** the business's limits, tier, recent volume, amounts and the balance after a credit. **Why no runtime needs a direct grant:** a definer function runs with its owner's rights, so the runtime that calls the P9 function never needs to call the `kyc` function. Granting it anyway would let a compromised worker call the limit functions with arguments of its own choosing, outside P9's checks.

**Tests (all in CI, on the real functions, once the migrations exist):**
- **Positive:** the P9 operation that calls each function succeeds as the payments runtime: creating an order reaches K1, ending an order reaches K2, a confirmed credit reaches K3, and the reservation, the use and the inflow record are the expected rows.
- **Negative:** connected as `alphakolect_worker`, as `alphakolect_app`, as the platform role and as `alphakolect_readonly`, a **direct call to each of K1–K3 is refused with SQLSTATE 42501**, and `has_function_privilege` is false for each; PUBLIC has no EXECUTE.
- **Fail closed:** with the policy unreadable, K1 denies with `POLICY_UNAVAILABLE`, the order is not created, and K3's failure does not stop the credit being posted (P12's rule, [U]); P9 and P12 own those two tests.
- **Effective grants:** the per-role check (§7.2) lists no `kyc.*` function for any login role.


### 4A.4 What the register does not yet contain: the matrix is NOT complete

Each item has its own line and a visible state: **present** (a row with the nine facts), **proposed** (a row taken from another lane's plan, not yet a migration), or **MISSING** (no row; nobody has stated it). **Nothing MISSING is assumed.**

| # | Item | State | Where it stands | Owner who must supply it |
|---|---|---|---|---|
| 1 | P12's relay, delivery, scheduler, document and recipient entry points (J1 to J15) and internal functions | **proposed (§4A.5)**; read at P12 `e673465` and, for the task catalog, at `18e2268`; parameter lists fixed in each migration | `jobs.run_scheduled_task` and `kyc.run_scheduled` are the entry points; J5 to J7 sit with the **core jobs** role | P12 (confirm) |
| 2 | **P12's API-role functions** | **proposed names (§4A.11); identity arguments MISSING** | P12 `37cc7db` §20.7 | P12 |
| 3 | P12's scheduler allow-list | **proposed**: the table `jobs.task_catalog` (task, kind, destructive, bound, gate, restriction class, owner, enabled), rows changed only by reviewed migration, a test that the `CASE` arms and the rows agree both ways, destructive bounds and gates, counted deletions (§4A.5); the validator checks it (category 13) | P12 `18e2268` §20.5 [V] | P12 (confirm the rows) |
| 4 | **P10's billing functions** | **proposed, with signatures (§4A.7, B1 to B19)**; MISSING: `list_invoices` return columns, `platform_businesses` and `platform_preview` signatures; **two conflicts** (who executes `settle_merchant`; the scheduler path to the passes) | P10 `53833ac` | P10, P9, P12 |
| 5 | **The settled-share function** | **proposed, exact signature (§4A.7 B10, §4A.8 P-4):** `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint) RETURNS TABLE (outcome text, confirmed_minor bigint, settled_minor bigint, pending_minor bigint, held_minor bigint)`; planned, not built | P9's contract (read at `eeddff6`); register §17.2 says P10 uses this exact signature | P9, P10 |
| 6 | P11's maturity and verification functions | **proposed, five rows (§4A.6, I1 to I5)** from P11 `d9ad774`; `deferred_restricted` is a fifth outcome of `mature_investment`; `verify_balances` is S7, definer-only, mutating | P11 (§26.2, §28) [V] | P11, P12 |
| 7 | `payments.create_order` and the other P9 call paths | **present for the 24 payments functions at P9 `ff472ea` (§4A.1, §4A.2, §4A.8)**; the **hook** (D-04) and its call path **MISSING** | P9's contract | P9 |
| 8 | **`alphakolect_app` outside `payments`** | **present for everything migrated (P1 to P9): `P15_FUNCTION_INVENTORY_GENERATED.md`** (109 app functions with identity arguments and grants) [V]; the unbuilt P10 to P12 API functions are in §4A.7, §4A.6 and §4A.11; **purpose and data columns per function are not in the inventory** | P9 `ff472ea` | each owning phase |
| 9 | **`alphakolect_readonly`** | **functions: none** at P9 `ff472ea` [V, inventory]; payments tables present (§4A.9); **tables and columns of other schemas MISSING by hand, to be generated by the validator's dump** (spec §V-13) | P9, P15 | P15 (generation) |
| 10 | **`alphakolect_migrator`** | **owns every module function** [V: the grants test]; tables by dump (MISSING by hand) | P9 `ff472ea` | P15 |
| 11 | **The operator** | **present (§4A.9)**: O-1 to O-6; no migrator URL | register §14.3, §17.2, §19.3; P11 §29 | P15, P12, P11 |
| 12 | **The monitor** | **partly present**: P12 proposes `jobs.relay_health` (counts only) as its function (§4A.11); the **payments counts function is MISSING** | P12 `77f91f1`; P9 | P15 with P9 and P12 |
| 13 | **The event-redaction function** (plan §12) | **MISSING, proposal only** | | P15 with P9 |
| 14 | **P6's verification function** (`ledger.verify_projections`) | **MISSING**: signature not given; P12's catalog row is **disabled** until P6 confirms a counts-only definer entry | P12 `18e2268` §20.5 [V] | P6 |
| 15 | The WAT functions | **present (§4B)** | P10 | P10 (confirm) |
| 16 | P12's three `kyc` limit functions | **present (§4A.3)**; no direct grant | register §10.2 | P12 (confirm) |
| 17 | `jobs.enqueue_event` | **contract present (§4C)** | P12 `06840f2`, P10 `3cc3f91` | P12, P10, P9 |

**Until every MISSING item is filled, effective grants cannot be claimed to equal the approved ones.** Equality is the last assertion of the validator (spec §V-8) and cannot be made against a list that lacks the API's grants outside payments, the read-only role's other schemas, the billing signatures, P12's API functions, the monitor, the redaction function and P6's verification function. **This matrix is a draft, not complete, and nothing in it is a verified control.**

### 4A.5 P12's functions: entry points the platform runtime may call, and internal functions no login role may call

From P12's plan at `06840f2` §20.2 [V: read in this lane], **replacing the earlier version of this section** (which listed `kyc.recheck_usage` and similar as directly granted to the platform runtime: P12 revised that for decision X-06). All are `SECURITY DEFINER`, migrator-owned, fixed `search_path`, PUBLIC revoked [U: P12's statement; unverifiable until the migrations exist]. Parameter lists are P12's proposal, fixed in each function's first migration commit; names and schemas are final per P12. **The platform role's name is not approved** (`alphakolect_platform`); **the operator role** is the dedicated narrow role of §4A.9.

**P12's design (X-06):** the platform runtime reaches P12 **only** through entry points in the `jobs` schema. No runtime role receives EXECUTE on any function in `kyc`, `documents`, `support` or `notifications`, nor on `jobs.enqueue_event`. Each entry point calls internal functions from a **fixed allow-list written in the function body** (a static `CASE`, no dynamic SQL, no caller-supplied function name). The internal functions are executable by no login role.

**Entry points with a login-role grant** (the **platform** runtime's executable P12 set is J1 to J4 and J8 to J11; the **core jobs** runtime's is J5 to J7; the payments runtime's is **empty**):

| # | Function (schema.name(args)) | Principal | Modifies state | Purpose; data touched |
|---|---|---|---|---|
| J1 | `jobs.claim_events(p_limit integer, p_lease_seconds integer)` | platform role | yes (lease) | claim a due event; refuses while the relay is held or the epoch differs; event payloads without personal detail |
| J2 | `jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_deliveries jsonb)` | platform role | yes | create deliveries and mark the event dispatched, atomically; recipients |
| J3 | `jobs.claim_deliveries(p_limit integer, p_lease_seconds integer)` | platform role | yes (lease) | claim a due delivery; **recipient addresses** |
| J4 | `jobs.record_delivery_result(p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_provider_message_id text, p_error_code text)` | platform role | yes | accepted, rejected, unknown or dead; codes only |
| J5 | `jobs.claim_schedule(p_lease_seconds integer)` | `alphakolect_core_jobs` | yes (lease) | claim a due scheduled task |
| J6 | `jobs.record_schedule_run(p_task text, p_lease_token uuid, p_result text)` | `alphakolect_core_jobs` | yes | record a run and set the next |
| J7 | **`jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL) RETURNS TABLE (outcome text, subject_id uuid, processed integer)`** (P12 `e673465`; this supersedes its earlier three-argument form) | `alphakolect_core_jobs` (register §17.2: the relay and mail runtime executes no financial scheduled work) | yes | **the one entry point for scheduled work**: runs, from P12's allow-list, `jobs.purge_terminal`, `jobs.purge_dedupe_keys`, `documents.expire_uploads`, **`kyc.run_scheduled`**, `support.close_resolved`, `support.fan_out_announcement`, `jobs.purge_reminder_state`, **`investments.list_due_maturities` and `investments.mature_investment`** (P11), and **`loans.verify_balances`** per the register's ruling (§4A.6); an unknown task, or a token that is not the claimed lease, raises |
| J8 | `jobs.claim_document_work(p_kind text, p_lease_seconds integer)` | `alphakolect_platform` (relay, mail and storage; register §17.2) | yes (lease) | claim upload validation or erasure work by kind (`validate`, `erase`); document metadata |
| J9 | `jobs.record_document_work(p_kind text, p_document_id uuid, p_lease_token uuid, p_result jsonb)` | `alphakolect_platform` (it holds the storage credential and does the byte work) | yes | record the result; needs the **storage credential** for the byte work |
| J10 | `jobs.resolve_recipients(p_event_id uuid, p_lease_token uuid)` | platform role | no | identity ids and addresses for the permission a rule names, for the event's own business only |
| J11 | `jobs.relay_state()` | platform role; operator role | no | read the hold and the epoch |
| J12 | `jobs.relay_hold(p_reason text)`, `jobs.relay_release(p_epoch bigint)` | **operator role only** | yes | hold the relay after a restore and release it (plan §8.9) |
| J13 | `jobs.reconcile_after_restore(p_restored_to timestamptz, p_sent_keys jsonb)` | **operator role only** | yes | re-create dedupe keys and mark deliveries sent from the sent-key log |
| J14 | `jobs.relay_health()` | `alphakolect_app` (platform-staff route, `assert_authority`) | no | counts for the operations page |
| J15 | `jobs.requeue_delivery(p_delivery_id uuid)` | `alphakolect_app` (platform-staff route, `platform.notifications.operate`) | yes (audited) | re-queue a dead delivery |

**Internal functions: no login-role grant, called only by an entry point above (the matrix lists each as "none" and the validator fails if any login role can execute any):** `jobs.purge_terminal(p_batch integer)`, `jobs.purge_dedupe_keys(p_batch integer)`, `jobs.purge_reminder_state()`, `documents.expire_uploads(p_batch integer)`, `documents.claim_validation`, `documents.record_validation(p_document_id uuid, p_lease_token uuid, p_result jsonb)`, `documents.claim_erasure`, `documents.record_erased(p_document_id uuid, p_lease_token uuid)`, `notifications.resolve_recipients(p_event_id uuid)`, **`kyc.run_scheduled(p_task text, p_batch integer) RETURNS TABLE (task text, outcome text, processed integer)`** (P12's one KYC entry point), `kyc.recheck_usage(p_batch integer)` and `kyc.release_stale_reviews(p_batch integer)` (called only by `kyc.run_scheduled`), `support.close_resolved(p_batch integer)`, `support.fan_out_announcement(p_announcement_id uuid, p_batch integer)`, plus `jobs.enqueue_event` (§4C) and the three `kyc` limit functions (§4A.3).

**P12's one KYC scheduler entry point is `kyc.run_scheduled`** [V: P12 `e673465` §20.2a]: owned by the migrator, `SECURITY DEFINER`, fixed `search_path`, PUBLIC revoked; **its single caller is `jobs.run_scheduled_task`**; **grant path: none to any role** (`proacl` holds the owner only); allowed `p_task` values exactly `recheck_usage` and `release_stale_reviews`, by a static `CASE`; it returns only a task name, a coded outcome and a count (no merchant id, amount or name); lock categories 22 then 27 on a mismatch. This closes the X-06 item **in P12's plan**; the matrix records it as proposed until the migration exists.

**The scheduler allow-list is a table, which replaces this document's earlier statement that P12 had only a static `CASE`** [V: P12 `18e2268` §20.5, re-read]. `jobs.run_scheduled_task` runs only tasks that are rows of **`jobs.task_catalog`**, which changes **only by reviewed migration**; the call itself is a static `CASE` over the rows, and **a test fails if the `CASE` arms and the rows differ in either direction**. Columns: `task` (key), `internal_function`, `kind` (`read`, `state_change`, `destructive`), `destructive`, `max_per_run` (the dispatcher uses `least(p_batch, max_per_run)`), `gate`, `restriction_class`, `owner`, `enabled`. **Every destructive row states its bound, its selection predicate inside the internal function, a counted deletion in the run record (`jobs.record_schedule_run`) and its gate;** the migration's check constraint refuses a destructive row with none. Shared gates: a bound and a recorded count; rows chosen by the function from state and age, never by the caller; relay `running` where outbox or dedupe rows are touched (a restore in progress blocks it); the claimed schedule lease; `bound_reached` reruns by schedule, never by raising the bound; `enabled` changes only by migration. For `investments.mature_investment` the gate is that the id was returned by `list_due_maturities` under the same lease (recorded in `jobs.schedule_run_subjects`). **The validator checks the table (spec category 13).** The concern that one entry point can start every task remains, and the catalog's gates and bounds are the control; the rows are P12's to confirm.

**P12's API-role functions** (notification reads and mark-read, document upload request, completion and access issue, KYC requests, reviews and tier edits, support tickets, messages and announcements, `kyc.policy_status`) have **no names or signatures yet** (P12: "fixed in each migration commit"); they remain **MISSING** in §4A.4. **Read-only role:** per P12, no `jobs`, `notifications`, `documents`, `kyc` or `support` function or table (to be tested).

### 4A.6 P11's maturity and verification functions

From P11's plan `docs/architecture/P11_IMPLEMENTATION_PLAN.md`, last change `5137bdaee19f86333dedc5bd9a28dfde04b33588` (`feat/p11-loans-investments`, PR #15), §26.2, which P11 wrote as a hand-over to this matrix (P15 row 5, Q-M6) [V: read in this lane]. **`mature_investment` and `mature_now` have different callers and permission paths:** `mature_investment` is the **scheduler path** (no session, no permission check inside; reachable only through P12's definer scheduler function; it acts on any tenant's *due* investment by design and is harmless because it matures only investments already due, once); `mature_now` is the **staff path** (a session, `investments.approve` and branch scope checked in the database; acts only on the session's business). The scheduler cannot call `mature_now` and the API role cannot call `mature_investment`. All four: owner **the migrator**, `SECURITY DEFINER`, `search_path` pinned, PUBLIC revoked.

| # | Function | Signature | Returns | Principal (EXECUTE) | Caller | Data read | State changed | Lock categories | Positive test | Negative test |
|---|---|---|---|---|---|---|---|---|---|---|
| I1 | `investments.list_due_maturities` | `(p_limit integer DEFAULT 100)` | `TABLE(investment_id uuid)` | **none (definer-only)** | P12's definer scheduler function | `investments.investments` (`status`, `matures_on`, ids); names no merchant, customer or amount | none | none held | returns exactly the due, `active` investments, oldest first, within the limit | `alphakolect_app` and every worker role refused (42501); a not-yet-due investment is absent |
| I2 | `investments.mature_investment` | `(p_investment_id uuid)` | `TABLE(outcome text, entry_id uuid)`; `ok`, `already_matured`, `not_due`, `not_found`, **`deferred_restricted`** (P11 `d9ad774` §28.2: a restricted business's due investment stays `active`, no entry, no status change, no event, and is listed again after the lift; P12 treats it as a successful deferral) | **none (definer-only)** | P12's `jobs.run_scheduled_task`, one call per investment (P12 `e673465` §20.3 now lists it by name) | the investment; the customer's `2120` and `5300` projections; `util.wat_midnight(matures_on)`; amounts | investment `active → matured`; one `investment.interest` entry; one activity event (actor columns NULL) | **14:NKU**, **21:NKU** (`SKIP LOCKED`), then **23 `FOR SHARE` on the merchant's restriction state row** (register §16.2 item 4: system maturity is **S8**, a business-effect job that defers while the business is restricted; P11 states the footprint, P10's table lists it), then `+15`; **no 27** | matures once; a late run posts the same stored amount; a doubled run returns `already_matured`; boundary instants; **a restricted business's due investment is deferred, and a restriction committed first makes the maturity wait** | not callable by the API role, the worker roles or PUBLIC; `not_due` writes nothing; a foreign or missing id is `not_found`; a termination mid-run leaves it `active` |
| I3 | `investments.mature_now` | `(p_session_id uuid, p_investment_id uuid)` | same | **`alphakolect_app` only (direct)** | the API, for a staff member's request | the session, role and branch; then as I2 | as I2, the event naming the staff member | `2:S`, `A3:NKU`, then as I2 | a permitted staff member matures their own due investment | no permission: refused with the best-effort denied event; another business's investment: `not_found`; the scheduler path cannot reach it |
| I4 | `loans.verify_balances` | `()` | a coded run result and counts to the scheduler | **none (definer-only)**: not the operator, not any login role | P12's scheduler, through `jobs.run_scheduled_task('loans.verify_balances', lease, …)`, **at most one run per WAT day** | ledger projections; `loans.*` rows (each invariant in one statement, one snapshot, no projection locked) | **mutating (S7, continue while restricted):** one check per WAT day writes a run to `loans.balance_checks` and findings to `loans.balance_findings` (ids and amounts, no names), **capped at 1,000 per run with a final `truncated` row** (P11-17) | **no lock held; `+20` inserts last; no outbox (27)** | a deliberately broken projection and a corrupted loan `paid` each produce the named finding; a doubled run the same day writes nothing | `alphakolect_app`, every worker role and the operator role are refused (42501); it changes nothing outside the two tables |
| I5 | `loans.read_balance_checks` | `(p_limit integer DEFAULT 30, p_after date DEFAULT NULL)` | `TABLE(check_id uuid, check_date date, ran_at timestamptz, invariant text, differences integer)` | **`alphakolect_operator`** only (proposed name) | the operator | `loans.balance_checks` (counts per invariant; **no ids of businesses, customers or loans, no amounts**) | none (read-only) | none | a recorded check is read in pages | the app, worker roles and any other login role refused |
| I6 | `loans.read_balance_findings` | `(p_check_id uuid, p_limit integer DEFAULT 100, p_after uuid DEFAULT NULL)` | `TABLE(finding_ref uuid, invariant text)`: **an opaque random reference and the invariant code only** | **`alphakolect_operator`** only | the operator | `loans.balance_findings` | none | none | pages of references | any other login role refused; **a column-set assertion: no id or amount in the return type** |
| I7 | `loans.read_balance_finding_detail` | `(p_session_id uuid, p_finding_ref uuid)` | `TABLE(outcome text, invariant text, merchant_id uuid, customer_id uuid, loan_id uuid, expected_minor text, actual_minor text, found_at timestamptz)`; `outcome` `ok`, `forbidden`, `not_found` (other columns NULL unless `ok`) | **`alphakolect_app`** only, for a **platform-staff session** with the new permission **`platform.loans.audit`** (proposed; Super Admin grants; **the owner approves its wording** before it exists, and until then the function is not built) | `GET /v1/platform/loan-balance-findings/{findingRef}` (S9) | one finding row; **a sensitive read** `loans.balance_finding_read` recorded atomically for `ok`, a refusal as `denied` | the session prefix (`2:S`, `A3:NKU` at most); the audit row is the only write | the audit event | without the permission: `forbidden`; merchant, agent or customer session refused; **the operator cannot call it**; unknown reference `not_found` |

**What P11 states that this matrix adopts:** no P11 function is granted to `alphakolect_worker` or any worker role; P11 produces **no outbox event and takes no category 27**; no login role receives EXECUTE on I1 or I2, so the per-role check's "effective grants equal the approved ones" holds for them by their absence. The matrix's own test for definer-only functions is the one in the table: positive through the definer chain, negative direct.

**The four conflicts this lane found, and the register's rulings (§16.2, 30 November):**
1. **P12's allow-list and P11's functions: resolved.** P12 `18e2268` §20.5 has all three P11 tasks as rows of `jobs.task_catalog` (`list_due_maturities` and `mature_investment`, enabled "when P15's matrix lists it and P10's restriction table is published"; `verify_balances`, enabled once listed). **This matrix lists them (I1 to I5); P12 and P10 enable the rows.**
2. **`loans.verify_balances`: resolved in P11 `d9ad774` (§28.1, decision P11-16).** Scheduler-called and definer-only; S7; it **writes** `loans.balance_checks` and `loans.balance_findings`; the operator reads findings through `loans.read_balance_findings` (I5) and holds no EXECUTE on `verify_balances`. P12's catalog row at `18e2268` still reads "when P11 corrects its statement that it is operator-only and P15 lists it": **this matrix now lists it, so P12 can enable the row**.
3. **`requeue`: one path.** `jobs.requeue_delivery` is the API-role platform-staff function only (J15); it is **removed from the operator's list** (§4A.9).
4. **System maturity is S8:** it takes `FOR SHARE` on the restriction state row (category 23) after its category-21 locks and before any outbox enqueue; row I2 and the manifest carry it.

### 4A.7 P10's billing functions (replaces the earlier partial table)

From P10's hand-over table `docs/architecture/P10_BILLING_FUNCTION_TABLE.md`, last change `53833ac51191890fac720821cef06ed2eb633e77` (`feat/p10-billing-paystack`) [V: read in this lane]. **A plan: nothing is built, no grant is written.** Common to every row: schema `billing`; **owner the migrator; `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp`; `REVOKE ALL … FROM PUBLIC`.** "Owner path only" means **no login role** holds EXECUTE. Every row's tests are the standard triple (positive as the named principal or through the definer chain; every other login role refused, directly and through `SET ROLE`; effective grants equal this row), plus P10's own negative cases.

| # | Function (schema `billing`) and signature | Principal (EXECUTE) | Caller | Lock footprint (P10) | State changed, data read |
|---|---|---|---|---|---|
| B1 | `run_pass(p_limit integer) RETURNS integer` | `alphakolect_core_jobs` | the scheduler entry on core jobs | calls B2 per business | state; billing history, agent rows |
| B2 | `run_business(p_merchant_id uuid) RETURNS text` | **owner path only** | B1 | `19:NKU, +19, +27` | writes a period, moves `next_billing_on`, enqueues `billing.invoice.issued` |
| B3 | `sweep_pass(p_limit integer) RETURNS integer` | `alphakolect_core_jobs` | the scheduler entry | selects candidates unlocked, then B5 | state |
| B4 | `retry_held_pass(p_limit integer) RETURNS integer` (the hold retry; hourly) | `alphakolect_core_jobs` | the scheduler entry | B5 for due held invoices | state |
| B5 | `settle_merchant(p_merchant_id uuid, p_trigger text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)` | **owner path only** (**see conflict 1**) | B1, B3, B4, B6 | `14:NKU, 18:S, 19:S, 19:NKU, 19:NKU`, call `payments.check_settled_share`, `[23:NKU only to raise or lift]`, `+15`, `+27` | posts two ledger entries per invoice; raises or lifts a restriction; enqueues events |
| B6 | `pay_now(p_session_id uuid, p_idempotency_key text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)` | `alphakolect_app` | the API | `2:S, A3:NKU, 7:S, 12:NKU`, then B5's | as B5; idempotency record |
| B7 | `record_fault(p_merchant_id uuid, p_billing_on date, p_code text) RETURNS void` | **owner path only** | B5's caller after a rollback | `19:NKU, 19:NKU, +27` | counts a fault, may hold an invoice |
| B8 | `warn_pass(p_limit integer) RETURNS integer` (daily) | `alphakolect_core_jobs` | the scheduler entry | B9 per business | state |
| B9 | `warn_upcoming(p_merchant_id uuid) RETURNS text` | **owner path only** | B8 | `19:NKU, +27` | enqueues `billing.charge.upcoming` |
| B10 | `payments.check_settled_share` (P9's, not a `billing` function): `(p_merchant_id uuid, p_amount_minor bigint) RETURNS TABLE (outcome text, confirmed_minor bigint, settled_minor bigint, pending_minor bigint, held_minor bigint)` | **owner path only; no login role** | **only B5**, after the wallet row (18) and the billing row (19) are locked, merchant from the locked billing row | takes no new lock | read. Open: settlement source (P9-35), merchant derivation by the definer chain, lock order, four outcomes `ok`, `awaiting_settlement`, `insufficient`, `unknown`, no login-role EXECUTE |
| B11 | `verify_charges() RETURNS TABLE (finding text, merchant_id uuid, billing_on date)` (hourly) | `alphakolect_core_jobs` | the scheduler entry; read by B19 | none (read-only) | invoices and ledger entries |
| B12 | `reverse_charge(p_session_id uuid, p_merchant_id uuid, p_billing_on date, p_reason text, p_idempotency_key text) RETURNS text` | `alphakolect_app` | the API (Super Admin) | `A1:S, 12:NKU, 14:NKU, 18:S, 19:NKU, 19:NKU, +15, +27` | reverses two entries; holds the invoice |
| B13 | `release_hold(p_session_id uuid, p_merchant_id uuid, p_billing_on date, p_reason text) RETURNS text` | `alphakolect_app` | the API (Super Admin) | `A1:S, 19:NKU, 19:NKU, +27` | clears a hold |
| B14 | `set_enabled(p_session_id uuid, p_enabled boolean, p_vat_treatment jsonb) RETURNS text` | `alphakolect_app` | the API (Super Admin) | `A1:S, 19:NKU, 19:NKU, +19` | the switch and history |
| B15 | `record_release_approval(p_session_id uuid, p_condition text, p_evidence text) RETURNS text` | `alphakolect_app` | the API (Super Admin) | `A1:S, 19:NKU, +19` | an approval |
| B16 | `set_exemption(p_session_id uuid, p_merchant_id uuid, p_reason text) RETURNS text` and `lift_exemption(p_session_id uuid, p_merchant_id uuid) RETURNS text` | `alphakolect_app` | the API (Super Admin) | `A1:S, 19:NKU, 19:NKU, +19, +27` | exemption, waived invoices |
| B17 | `create_price_list(p_session_id uuid, p_starts_on date, p_tiers jsonb) RETURNS text`, `withdraw_price_list(p_session_id uuid, p_price_list_id uuid) RETURNS text`, `set_custom_price(p_session_id uuid, p_merchant_id uuid, p_price_minor bigint) RETURNS text` | `alphakolect_app` | the API (platform staff with the permission) | `A1:S, 19:NKU, +19` | prices |
| B18 | `merchant_subscription(p_session_id uuid) RETURNS jsonb` and `list_invoices(p_session_id uuid, p_limit integer, p_after date) RETURNS TABLE (...)` (**return columns MISSING**) | `alphakolect_app` | the API | read, no lock (sensitive-read audit once per page) | the caller's billing rows |
| B19 | `platform_status(p_session_id uuid) RETURNS jsonb`, `platform_businesses(...)`, `platform_preview(...)` (**arguments and returns of the last two MISSING**) | `alphakolect_app` | the API (platform staff, `platform.billing.read`) | `A1:S` | reads |

**Event producers** (each enqueues only its own types through `jobs.enqueue_event`, owner path, category 27 last): B2 `billing.invoice.issued`; B5 `billing.invoice.paid`, `billing.subscription.suspended`, `billing.subscription.restored`; B7 and B12 `billing.invoice.held`; B9 `billing.charge.upcoming`; B12 `billing.charge.reversed`; B16 `billing.invoice.waived`.

**Conflicts and open points (unresolved):**
1. **Who executes `settle_merchant`.** P10's table: owner path only; the core-jobs role executes the passes (B1, B3, B4) which call it. P9's contract (read at `d03d83e`, **not re-read at `becd9c4`**) says the core-jobs role calls `settle_merchant`. **The matrix follows P10's table (owner path only), the narrower grant.** P9 and P10 to align.
2. **How core jobs reaches B1, B3, B4, B8 and B11.** P10's table grants EXECUTE on them to the core-jobs role **and** says their caller is "the scheduler entry" (`jobs.run_scheduled_task`). If the scheduler calls them through the definer chain, the role needs **no** direct grant; P12's `jobs.task_catalog` (eleven rows) **does not list any billing task**. P10 asks P12 and P15 to list the five. Until they decide, the rows record P10's grants, and the manifest marks them proposed.

### 4A.8 P9 functions with no runtime grantee, and the other P9 call paths

From P9's dependency contract `docs/architecture/P9_DEPENDENCY_CONTRACT.md`, last change `9284bc63a5bd0a16f32e056bf8f908177e675eea` (the register's pin; an earlier path-level read was `540532b`), §16 (X-05) [V: read in this lane]. P9's contract listed **23** payments functions; at `ff472ea` there are **24** (the 21 of §4A.1 and §4A.2, with `refuse_event` added, and these three), all `SECURITY DEFINER`, PUBLIC revoked; P9 states the owner is the migrator **as an assumption** (not stated in the migration text it read).

| # | Function (schema.name(args)) | Principal | Caller | Why it has no grantee | Tests |
|---|---|---|---|---|---|
| P-1 | `payments.request_customer_wallets(text)` | **none** (no running process) | none | customer Live wallets are `not-authorized` until OPEN-12; enabling them takes a migration (P9-5) | the check **fails if any runtime role can execute it** |
| P-2 | `payments.create_order(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb)` | **none** | "definer functions and tests only"; **no caller exists in P9**; the hook P9 will define (D-04) is its only entry | payouts are off (P9-22) | the check fails if any runtime role can execute it; when the hook exists the positive test is the P9 operation that reaches it, which calls `kyc.decide_outflow` (lock `18`, then `22`) |
| P-3 | `payments.template_accounts(uuid, text, jsonb)` | **none** | P9's definer functions (internal helper; P9 did not trace each call site) | an internal `STABLE` helper | same |
| P-4 | `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint)` (**planned, not built**) | **none (no login role)** | `billing.settle_merchant` only, after locks 18 and 19 | proposed by P9 (contract section 18, read at `eeddff6`); see 4A.7 B10 | the check fails if any login role can execute it; positive: the four outcomes through `settle_merchant`; negative: the app, worker and PUBLIC refused |

**P9's Option B has changed rows (built on `feat/p9-paystack`, authorized for disposable databases only, register §19.3):** at `ff472ea`, `payments.record_event` takes gross and fee beside the credited amount (W6), `payments.record_finding` takes an event and a reason (W10), and `payments.refuse_event` is new (W11), with `payments.provider_transactions` gaining `gross_amount_minor` and `provider_fee_minor` and `payments.reconciliation_findings` gaining `provider_event_id`, `event_key` and `reason`. The migration is **not applied to any shared or live database** and is **not in this branch's tree**. `function-grants.test.ts` and `lock-plan.ts` are P9's.

**The other P9 call paths** the matrix does not yet list: the **hook** (D-04) through which P10 and P12 request a charge or a policy check, **to be defined by P9** (MISSING); the **settled-share** function (§4A.7 B10); and the calls `record_event` → `kyc.record_inflow` → `jobs.enqueue_event`, `create_order` → `kyc.decide_outflow`, `record_order` → `kyc.settle_outflow` on the definer chain (no grant needed at any link). P9 has not traced every call site (its own caveat).

### 4A.9 The migrator, the operator, the read-only role and the monitor

**Decision recorded (register §14.3, §15.3, provisional until the lanes give implementation-level contracts):** a **dedicated narrow operator role** for routine duties; **the migrator only for migrations and named administrative procedures**; a counts-only monitor function behind a narrow role. The role names `alphakolect_operator` and `alphakolect_monitor` are placeholders; **no name is approved**, like the platform role's.

**The operator: exactly these functions, and nothing else.**

| # | Function | Source | Purpose | Data touched |
|---|---|---|---|---|
| O-1 | `jobs.relay_state()` | P12 `06840f2` §20.2 [V] | read the relay hold and epoch | relay state only |
| O-2 | `jobs.relay_hold(p_reason text)` | P12 [V] | hold the relay after a restore | relay state |
| O-3 | `jobs.relay_release(p_epoch bigint)` | P12 [V] | release the relay | relay state |
| O-4 | `jobs.reconcile_after_restore(p_restored_to timestamptz, p_sent_keys jsonb)` | P12 [V] | re-create dedupe keys and mark deliveries sent from the sent-key log | dedupe keys (hashes) and delivery state; the sent-key log holds keys, not recipients |
| O-5 | `loans.read_balance_checks(p_limit integer DEFAULT 30, p_after date DEFAULT NULL)` | P11 `§29.1` (plan at `90d4558`) [V] | read the counts per invariant of each verification run | counts and codes only |
| O-6 | `loans.read_balance_findings(p_check_id uuid, p_limit integer DEFAULT 100, p_after uuid DEFAULT NULL)` | P11 `§29.9` [V] | list a run's findings | an opaque `finding_ref` and the invariant code only |

**`requeue`: one path (register ruling 16.2 item 3).** `jobs.requeue_delivery(p_delivery_id uuid)` is the **API role's** platform-staff function only (J15, audited, `platform.notifications.operate`); **it is not on the operator's list** unless P12 defines a separate operator function.

**The operator's exact list:** O-1 `jobs.relay_state`, O-2 `jobs.relay_hold`, O-3 `jobs.relay_release`, O-4 `jobs.reconcile_after_restore`, O-5 `loans.read_balance_checks`, O-6 `loans.read_balance_findings`. Nothing else: not `requeue`, not `verify_balances`, not `loans.read_balance_finding_detail`, not `ledger.verify_projections` (P12's catalog row is disabled until P6 confirms a counts-only definer entry; **MISSING**). The earlier caveat (PR-14, ids and amounts reaching the operator) is **resolved by P11's ruling** (§29.9, recommended; the project lead confirms): the operator gets counts, codes and an opaque reference, and detail goes through the platform-staff path (I7).

**What the operator does not have, stated as controls (each is a validator assertion):** **no general customer-data access.** `alphakolect_operator` is `NOBYPASSRLS`, owns no object, is a member of no role, and holds **no table, view or sequence privilege in any schema** and **no EXECUTE on any function other than O-1 to O-6**. Every function above is `SECURITY DEFINER` and returns relay state, hashes, counts or differences identified by ids, never customer rows, names, addresses or balances of a named person (P11 states "counts only, no names" for O-5; **P12 must state the same for O-4 and P6 for O-6**). It cannot read `provider_events`, activity entries, documents, or any tenant table. It cannot execute the audit purge (which uses the migrator, below), the worker's functions or the API's. An operator who needs customer data has none through this role by design.

**The migrator.** Owns every schema object and applies migrations; **it is used for migrations only** (register §19.3). It is not a superuser and has no BYPASSRLS (matrix §1). Function-level and table-level rows: **the migrator owns every function in §4A and every table; its rows are "owner" and carry no login-role grant**. The validator treats **ownership** as part of the manifest: the owner of every function and table must be the migrator, and no API, worker, platform, core-jobs, operator, monitor, audit-purge or read-only role may own an object. **This replaces the earlier statement that the audit purge runs as the migrator** (§4A.10).

**The read-only role (`alphakolect_readonly`): the full list.** *Tables (SELECT by grant and policy):* `payments.live_wallets`, `payments.provider_transactions`, `payments.receipts`, `payments.payment_orders`, `payments.reconciliation_findings` [V: payments migration, lines 292–297]. *Not readable:* `payments.provider_events` [V]; per P12 no table or function in `jobs`, `notifications`, `documents`, `kyc` or `support` [U]. *Other schemas (identity, tenancy, audit, customers, ledger, savings, loans, billing, …):* **the full list is MISSING in this document**; P1, P5 and later phases grant `readonly` SELECT on tables by policy ("reporting reads across tenants" per the P1 status) and the audit migration revokes the activity record's `ip` and `user_agent` columns [`TARGET_ARCHITECTURE` §19]. **The manifest's table section lists these by generation from the migrations (§M-4 of the manifest document) rather than by hand, so this gap closes mechanically, and the reviewer sees the generated list.** It has **no function EXECUTE** except any a later lane lists here (none today).

**The monitor.** A narrow login role `alphakolect_monitor` with **no table privilege** and EXECUTE on **one counts-only definer function** (name, signature and owner **MISSING**): it returns counts and ages of pending orders, events and wallets by state, open reconciliation findings, relay backlog and the worker heartbeat; **no ids of businesses, no amounts, no names**. P9 owns the payments counts, P12 the outbox counts; P15 owns the role and the manifest row. **Proposal only** until P9 and P12 agree it (plan §9.1 M4 and M5).

### 4A.10 The audit-purge identity (register §19.3: replaces the migrator on the operator machine)

The register asks for either a narrow migrator-owned audit-purge function or wrapper the operator role may execute, or a separate elevated identity with a stated scope. **Recommendation [R]: a separate identity, `alphakolect_audit_purge` (proposed name), not the routine operator role**, because the procedure deletes activity entries and exports personal data for the owner's copy, so it should not be reachable by whoever performs routine relay duties. **Scope:** a login role with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no membership, no ownership, **no table privilege**, and EXECUTE on exactly P5's purge functions: `audit.purge_candidates`, `audit.purge_lease`, `audit.reserve_purge_run`, `audit.renew_purge_run`, `audit.release_purge_run`, `audit.purge_expired_events`, `audit.request_purge_report`, `audit.cancel_purge_report_request`, `audit.begin_purge_export`, `audit.record_export_artifact`, `audit.discard_purge_export`, `audit.confirm_purge_report`, `audit.record_report_handover`, `audit.record_handover_written`, `audit.record_handover_failed`, `audit.record_handover_abandoned`, `audit.record_report_delivery`, `audit.record_report_copy_destroyed`, `audit.record_report_lost` [V: these nineteen names exist in the migrations; **which of them the CLI actually calls, their identity arguments, and whether any relies on being run by the migrator are NOT verified here** (a search found `SECURITY DEFINER` and no grant to another role)]. The password is issued for the procedure and rotated after it; the designated-machine rules of `AUDIT_PURGE.md` are unchanged.

**What this needs from others (it is not done by writing it here):** a P5-area forward migration that grants those functions to the new role; the P5 owner's confirmation that no function depends on `session_user`/ownership by the migrator; a reviewed change to `AUDIT_PURGE.md` (which today says to use the migrator credential and never the application or superuser credentials) and to `apps/api/scripts/audit-purge.ts` (it reads `DATABASE_MIGRATOR_URL`); and the project lead's acceptance of the role's name. **Until then the procedure remains as P5 documents it, and this is an open conflict between the register and the runbook.** Tests: positive, each function the procedure calls succeeds as the new role; negative, it cannot read any table, execute any other function or create anything, and the operator and migrator rows of the validator show no change; effective grants equal this list.

### 4A.11 P12's API-role functions: proposed names (P12 `77f91f1` §20.7)

P12 gives **proposed names**; **parameter lists are fixed in each migration commit and are MISSING**. All are `SECURITY DEFINER`, migrator-owned, PUBLIC revoked, take the session, re-validate it and call `assert_authority`, and are granted to **`alphakolect_app` only**, never to a worker, operator or core-jobs role.

| Family | Functions |
|---|---|
| Notifications | `notifications.list_notifications`, `unread_count`, `mark_read`, `mark_all_read`; `notifications.record_provider_event` (the email delivery webhook, after the API verified its signature) |
| Documents | `documents.request_upload`, `complete_upload`, `issue_access`, `get_document` |
| KYC, business | `kyc.policy_status`, `create_request`, `update_request`, `submit_request`, `withdraw_request` |
| KYC, platform | `kyc.list_requests`, `claim_request`, `approve_request`, `reject_request`, `request_information`, `list_tiers`, `set_tier`, `clear_flag` |
| Support, business | `support.open_ticket`, `add_message`, `list_tickets`, `get_ticket` |
| Support, platform | `support.list_staff_tickets`, `assign_ticket`, `set_status`, `add_internal_note`, `publish_announcement`, `update_announcement`, `list_announcements`, `set_faq`, `list_faqs` |
| Operations | `jobs.relay_health` (counts only; **P12 proposes it also as the monitor role's function**), `jobs.requeue_delivery` |

**Position on `jobs.relay_health` for the monitor [R]:** acceptable as one counts-only function granted to both `alphakolect_app` (its platform route) and `alphakolect_monitor`, **provided it returns counts only and takes no argument that selects a business**; the payments counts for the monitor are still MISSING.

## 4B. The WAT functions (P10 revision 9, CF-04, CF-15): no PUBLIC EXECUTE

**Corrected from P10's revision 9** (`docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md`, last changed at `655b16893d39346c1e32f3ab9ad65460bb50fd9c`, PR #14; §23.12 and §23.13 CF-15) [V: read in this lane by `git show`]. An earlier draft of this section described a conflict over PUBLIC EXECUTE and a possible exception list. **That description is stale and is withdrawn:** P10 withdrew its PUBLIC proposal, and this matrix keeps its rule that PUBLIC holds no EXECUTE on any function the migrator creates.

| Function (schema.name(args)) | Volatility | Security context | `search_path` | Reads tables or takes locks | EXECUTE |
|---|---|---|---|---|---|
| `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` | **`STABLE`** (not `IMMUTABLE`: the default `now()` is read at call time) | `SECURITY INVOKER` | pinned to `pg_catalog, pg_temp` | no table, no lock | **none to PUBLIC** (`REVOKE ALL … FROM PUBLIC`); no login role |
| `util.wat_midnight(p_date date) RETURNS timestamptz` | **`IMMUTABLE`** (the only one) | `SECURITY INVOKER` | pinned to `pg_catalog, pg_temp` | no table, no lock | **none to PUBLIC**; no login role |

**Explicit grants P10 lists: none.** P10's words (§23.13 CF-15): "Who needs them: nobody directly. Every caller in this plan is a `SECURITY DEFINER` function owned by the same migrator that owns" the two functions, so the definer's privileges apply and **no grant is required for billing**, and "P11's and P12's definer functions are the same". Any lane that needs an invoker-rights or application-role call (P10's example: a read the API role makes outside a definer function) **lists the role and the function in this matrix, and it is recorded as a reviewed exception**; P10 does not add the grant itself. **No such exception exists today.**

**Tests (P10's, plus the matrix's):** positive: the function is reached through a billing function (and through any P11 or P12 definer function that uses it); negative: `alphakolect_app` and the worker roles cannot call either function directly; per-role check: neither appears in any login role's effective EXECUTE set; and `has_function_privilege('public', …)` is false.

**One check this lane adds (not in P10's plan):** because the functions are `SECURITY INVOKER` and PUBLIC is revoked, **a column `DEFAULT`, a `CHECK` constraint, an index expression or a generated column that calls them runs with the *caller's* rights** and would fail for any role without EXECUTE. P10's guard test scans billing functions and migrations for inline time-zone expressions; the matrix asks that the same scan confirm **no table definition uses these two functions** (or else the using role is listed here as an explicit grant). Status: a request to P10, not yet confirmed.

**Register entries:** the two rows in the table above are these functions' entries (principal: none, definer chain only). That no login role holds EXECUTE on either is an assertion of the per-role check.

## 4C. The `jobs.enqueue_event` contract (replaces the earlier §4C, twice stale)

**Sources, re-read for this revision [V].** P12's plan `docs/architecture/P12_IMPLEMENTATION_PLAN.md`, last change `06840f2081152a331dbe3c93bd367c642c042f46` (`feat/p12-platform-services`, PR #16), §6.5 and §20.2; and P10's plan `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md`, last change `3cc3f91f1cc4658b6c978f3338f4906bf86ae669` (`feat/p10-billing-paystack`, PR #14), which states the **same** eight-argument signature (its X-01 and X-02 sections). Both are documents on other branches, **not in this tree**; the function exists in no tree. Nothing here is a grant, and no grant exists for any login role.

| Item | The contract |
|---|---|
| **Signature** | `jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)` |
| **Name and version** | the registry key is the pair (name, version); `p_event_name` carries the name **without** `.vN` (a name that ends in `.v<digits>` is rejected) and `p_schema_version` the integer; written `name.vN` in documents only |
| **Event id** | a **UUIDv7** assigned by the outbox as the primary key; never supplied by the producer; a forced duplicate insert (harness only) fails and changes nothing |
| **Owner and security** | owned by the migrator; `SECURITY DEFINER`; **fixed `search_path`**; plpgsql; `REVOKE ALL … FROM PUBLIC` |
| **Callers** | **the producing domains' own definer functions only**, as the last statement of their transaction: P10's billing functions, P12's own functions, and `kyc.record_inflow` (P9's `payments.record_event` reaches it only through that). **Not the worker, not the API, not any runtime role.** A worker pass that produces an event (P10's `billing.warn_upcoming`) calls P10's definer function, which enqueues inside it: the worker needs EXECUTE on `billing.warn_upcoming`, never on `jobs.enqueue_event` |
| **EXECUTE** | **none to any role**; the migrator-owned callers use the owner's implicit privilege; `proacl` holds the owner entry and nothing else |
| **Lock category** | **27**, always the last acquisition of a producer's transaction, after categories 18 to 26; within 27: `jobs.subject_sequences`, then `jobs.dedupe_keys`, then `jobs.outbox_events`; nothing in 28 |
| **Order of checks** | (1) validate name, version, envelope and payload fields; (2) the consistency checks; (3) look up `(p_event_name, p_schema_version, p_dedupe_key)`; (4) if seen: same canonical payload returns the first event; a different one raises; (5) only if new: check and advance the subject sequence, then insert |
| **Duplicate key, same payload** | nothing created; the first event's id returned with `outcome = 'duplicate'` |
| **Duplicate key, different payload (strict outbox, X-02)** | **raises the dedicated integrity error `JOBS_DEDUPE_PAYLOAD_CONFLICT`** (its own SQLSTATE, fixed in the migration) and **the producer's transaction rolls back**; "canonical payload" is the jsonb value (keys normalised) with `schema_version`, `subject_ref`, `sequence` and `occurred_on`. The earlier conflict-counter-and-no-error behaviour is **withdrawn** by P12 and is not in P12's current plan |
| **Tenant (X-03)** | `p_merchant_id`, the payload's `merchant_id` and the merchant in `p_subject_ref` must agree and the merchant must exist, and must equal `app.merchant_id` where an API tenant session is set. **This is a consistency check, not proof of entitlement:** each producer takes the merchant **from the locked subject row it is changing**, never from a request value (P12 states it for its own producers, P10 for its functions, P9 for `record_event`) |
| **Sequence (X-03)** | dense, per subject, in `jobs.subject_sequences(subject_ref text primary key, last_sequence integer)`: the function reads the row `FOR UPDATE` under the producer's own subject-row lock and requires `p_sequence = last_sequence + 1`; the first event of a subject is 1; a gap, a repeat or a regress raises; a retried committed step is a duplicate, not a repeat |
| **Other rejections (raise and roll back)** | unknown event name; unsupported or non-integer version; a missing, unknown or wrongly typed field; a merchant or subject mismatch; a sequence that is not the next |

**What remains to be confirmed (by P12, P10 and P9), not settled by either document:**
1. The SQLSTATE of `JOBS_DEDUPE_PAYLOAD_CONFLICT`, which P12 says is "fixed in the migration" (so unknown until it exists), and how each producer treats it.
2. For P9's path (`record_event` through `kyc.record_inflow`), how the merchant comes from a locked row when the worker pass has no API session, and which locked row the sequence rides on; P12 names the credited wallet row, **P9 has not yet stated it** [U].
3. Each P10 producer's list of permitted event names (the catalogue's "allowed producer"); P11 is **not** a producer until it states events.
4. Behaviour after `dedupe_ttl` expiry and after a restore (P12's §21, `jobs.reconcile_after_restore`, which P15's procedure §8.9 and the dedicated operator role must match).
5. That P12's §3 object table no longer reads as an API-role grant (the current §20.2 says none).

**Tests the matrix requires (CI, real functions).**
1. **Positive:** a producer definer function enqueues an event of its own type; the event, dedupe row, sequence row, clear `subject_ref` and `sequence` are as expected.
2. **Negative, direct call:** `alphakolect_worker`, `alphakolect_app`, `alphakolect_readonly`, the platform role, the operator role, the monitor role, a fresh role and PUBLIC each get `permission denied`, directly and through `SET ROLE`; `has_function_privilege` is false for each; `proacl` holds only the owner.
3. **Catalogue:** `prosecdef` true, `proowner` the migrator, `search_path` fixed, no PUBLIC entry.
4. **Strict duplicates:** same key and payload returns the first id and `duplicate`; same key and a different payload raises `JOBS_DEDUPE_PAYLOAD_CONFLICT` and leaves **no event, no dedupe row, no sequence advance and no producer state change**.
5. **Rejections:** an unknown name, an unsupported version, a name carrying `.vN`, a missing, unknown or wrongly typed field: each raises and rolls back.
6. **Tenant:** a producer acting for business A cannot enqueue for B, per producer.
7. **Sequence:** a gap, a repeat and a regress are each refused; the first event must be 1; a retry of a committed step is a duplicate.
8. **Lock order:** the guard shows category 27 last in every producer.
9. **Effective grants:** the per-role check lists no `jobs.enqueue_event` EXECUTE for any login role.

## 5. Credentials per runtime

Three worker runtimes plus the API (register §17.2, recommended; the project lead confirms): **payments** (Paystack only), **platform** (relay, mail and storage), **core jobs** (database only: billing, investment maturity, loan verification, retention purges, KYC scheduling). `alphakolect_platform` and `alphakolect_core_jobs` are decided names (register 19.3); the operator, monitor and audit-purge names are proposed. The **operator** has its own login and URL; **it is never given the migrator URL**.

| Credential | API | Payments | Core jobs | Platform | Migrate step | Operator | Monitor |
|---|---|---|---|---|---|---|---|
| App-role database URL | yes | **no** | **no** | **no** | no | no | no |
| Worker-role database URL | **no** (the API refuses it in production) | yes | **no** | **no** | no | no | no |
| Core-jobs-role database URL | no | no | yes | no | no | no | no |
| Platform-role database URL | no | no | no | yes | no | no | no |
| **Migrator URL** | no | no | no | no | **yes (a release only)** | **no** | no |
| Audit-purge database URL (proposed identity, §4A.10) | no | no | no | no | no | **no** (a separate identity, used only for the procedure) | no |
| Operator-role database URL | no | no | no | no | no | **yes (its own)** | no |
| Monitor-role database URL | no | no | no | no | no | no | yes |
| Token signing and MFA keys | yes | **no** | **no** | **no** | no | no | no |
| Paystack secret key | **yes, today, only as the HMAC key of the legacy `x-paystack-signature`** (§5.1) | **yes (the API key it calls Paystack with)** | **no** | **no** | no | no | no |
| Paystack webhook signing secret | **yes (verification only)** | **no** | no | no | no | no | no |
| SMTP / mail provider credential | yes if the API sends | no | **no** | yes | no | no | no |
| Email provider delivery-webhook secret | yes | no | no | no | no | no | no |
| Storage credential | yes (uploads, signed access) | no | **no** | yes (document work) | no | no | no |

**The audit purge does not use the migrator** (register §19.3): it runs as the proposed `alphakolect_audit_purge` identity (§4A.10) from the designated operator machine. **The migrator URL is for migrations only.** An emergency repair that truly needs the migrator is a separate, explicitly controlled path: approved per use, time-limited, run by a named person, recorded, with the migrator password rotated afterwards (plan §7.4). **No runtime and no routine operator role ever holds the migrator URL.**

**The core jobs runtime holds its database URL and nothing else:** no Paystack key, no mail or storage credential, no token-signing or MFA key, no other role's URL. **The platform runtime executes no financial scheduled work**: it relays, delivers and handles documents; the scheduler and every task that can start a ledger posting run in the core jobs runtime. The email provider's delivery-webhook secret is held by the API runtime only (P12 §20.4 item 10).

A cell marked **no** is a test (plan §13 jobs I2 and I4), not an intention. This table is the allowed-names list of plan §6.3 in prose.

### 5.1 What each process needs from Paystack (register §19.3 (e)): the least-privilege truth

**The code today [V: `paystack-provider.ts`, `verifyNotification`; the API's only provider call is `verifyNotification` in `modules/payments/service.ts`; the outbound `transfer` is in the worker's tasks]:**
- The **newer signature** (`Paystack-Signature`) is verified with the **webhook signing secret**: a verification-only secret that cannot call Paystack.
- The **legacy signature** (`x-paystack-signature`) is an HMAC of the body **with the secret key**. So while the code accepts it, **the API process holds the full secret key**, which can call Paystack: it is not a verification-only credential, and Paystack's legacy format offers no narrower one.
- The **payments worker** calls Paystack with the **secret key**; it verifies no notification, so it **does not need the signing secret**. P9's dependency contract still lists the payments runtime as holding the key **and** the webhook signing secret: **a conflict for P9 to correct** (`apps/api/src/worker.ts` builds the provider from the same config, so the signing secret is accepted but unused).

**Least-privilege target [R]:** the API gets a **verification-only interface** (a verifier built from the signing secret alone) and **does not receive the secret key**; the legacy header is accepted only if Paystack confirms the newer signature is not sent for dedicated-account notifications, in which case the legacy use is documented as **the one reason the API holds the secret key**. This is a **P9-area code change** (a split of the provider interface and the config), not made by this plan; until it is made, the table above states what the API actually holds. Whether the newer signature is always present is **unverified** (a question for Paystack, with P9's condition 7).

## 6. Provisioning per environment

1. `bootstrap.psql` creates and re-asserts the roles with fresh passwords per environment; the bootstrap strips every membership of `alphakolect_worker` (P9-27) and, when approved, of the platform role by the same rule.
2. Migrations grant functions to roles; they stop if a role is missing.
3. The role check (§7) runs after every bootstrap and migration, in every environment, and after every restore.
4. Each environment has its own passwords, keys and provider keys (plan §7.3). A managed database that cannot run `roles.sql` as written changes this section by a reviewed commit, not on the day.

## 7. The check: reject excess, not only confirm sufficiency (D-07)

**This is required work, not an existing control.** `worker-role.sql` today checks attributes, memberships, table/view/sequence privileges and create rights for the worker [V]. **It does not reject excess function privilege**: it does not list the functions the worker can execute, so an extra EXECUTE grant would pass it (finding HV-6 in the plan). P9's own dependency contract (item 7) says the same [U: stated by the parent, not re-read here]. Until the per-role check below is built and green in CI, **no statement in this document that a role holds only its listed functions is a verified control**; it is the intended state. The revised check, one parameterised script per role:

1. For the role, enumerate every function in every non-system schema whose EXECUTE the role holds (directly or through PUBLIC) and **compare the set to the list in §4**: a missing function is a failure, **an extra function is a failure**.
2. The same attribute, membership, table, sequence and create checks, per role.
3. For `alphakolect_app`, assert it cannot execute any function in the worker's list, and for the worker that it cannot execute the app's.
4. Print no secret; stop with the name of what is wrong.

Test strategy (CI, plan §13 job I3): bootstrap and migrate a clean database; the check passes; then **mutate** (grant one extra function, a PUBLIC execute, a membership, a table privilege, a create right, revoke one required function) and require the check to fail each time with the right reason. P14 verifies a deployed environment's actual grants against this document. Changes to `worker-role.sql` and `roles.sql` are P9-area edits and go to the P9 lane as a reviewed contract change (plan §17).

### 7.1 Negative tests this matrix implies

Each test runs in CI (plan §13 job I3) against a migrated database, as the role named, through `has_function_privilege` **and** by actually calling the function, and expects a refusal (SQLSTATE 42501). The rule is one sentence: **each role is denied every function outside its own row.**

| Role | Must be denied | Why it matters |
|---|---|---|
| `alphakolect_app` | all eleven of the worker's `payments.*` functions; **all three `kyc.*` functions**; every `jobs.*` function [U] | A flaw in the API must not fabricate a confirmed credit, decide a limit or release an outbox row |
| `alphakolect_worker` (payments runtime) | every `alphakolect_app` function in `payments`, identity, tenancy, audit and other schemas; every `jobs.*` function [U]; **every `kyc.*` function, all three included (CF-15)**; every function in a schema no row names | The strongest runtime role must hold only what it needs; a direct call to the limit functions would bypass P9's own checks |
| `alphakolect_platform` (name decided, §19.3) | every `payments.*` function; **all three `kyc.*` functions** [U]; every app function; every function in a schema no row names | The mail and notification runtime must never reach money or policy |
| `alphakolect_readonly` | every function not on its own short list, and every raw table it has no grant on (`provider_events`) | Reporting must not write or read raw provider text |
| PUBLIC | every function the migrator creates | Default privileges (`database.sql`) make EXECUTE opt-in |
| Every role | any create right in any schema or the database; any membership either way; any table, view or sequence privilege not in its row | Existing checks, applied per role |

Two further tests protect the matrix itself: **a function added by a later migration and granted to no row fails the check** (a lane cannot add a grant silently), and **the allowed list in the check is generated from or compared against this document's tables**, so the document and the database cannot drift apart unnoticed. A failed negative test is a finding (plan §21.9) and is never weakened.


### 7.2 Two-sided validation, stated plainly

**What exists today:** P9's `worker-role.sql` verifies the worker's attributes, memberships, table, view and sequence privileges, create rights and CONNECT. It **does not enumerate the functions the worker can execute and does not reject an excess one** [V in the script; the parent's reading of P9's dependency contract item 7 agrees, U]. So the **negative half for functions is work still to do, not a control**, and nothing in this document may be cited as proof of least privilege until it is built and green.

**Positive half: each role can do what it needs.** For every row of §4A, the principal can execute the function and obtain its documented outcome. Source: the existing P9 suites for W1–W11 and A1–A10 where they exist; P15's job I3 repeats a call per row from the release image. A row with no positive test is listed as such.

**Negative half: each role cannot do anything else.** The per-role check (§7) must reject, for each principal:
1. **an unrelated sensitive function**: any function in any schema not on its row, including functions other principals hold (§7.1);
2. **an unapproved schema privilege**: USAGE on a schema no row names, or CREATE on any schema or the database;
3. **table-mutation privilege**: any INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER on any table, and any sequence privilege, that a row does not grant (the worker and platform runtime have none);
4. **a broader privilege through inheritance**: any role membership in either direction, **including membership in a role that itself holds privileges**, and membership in built-in roles such as `pg_read_all_data`; the check reads **effective** privileges (`has_function_privilege`, `has_table_privilege`, which follow inheritance and PUBLIC), not only direct grants, so an inherited path cannot hide;
5. **default-privilege surprises**: `ALTER DEFAULT PRIVILEGES` entries that would grant a role anything on a future object; the check lists `pg_default_acl`;
6. **overloads**: every overload of a listed name is a separate function with its own row; an old overload left behind is excess privilege (the provider-scoped migration dropped the two-argument claims for this reason, `…20261119000100` lines 11–13 [V]).

**The final assertion:** the **effective grants equal the matrix**. The check computes, per principal, the exact set of functions it can execute and fails on any difference in either direction: a missing function and an extra one are both failures. A function created by a later migration and granted to no row fails the check, so a lane cannot add a grant silently.

**Who does what:** P9 owns the bootstrap and the script; **P15 owns this matrix, its runtime-to-role mapping and the CI job (I3) that runs the check with mutations**; P12 proposes the privileges of its own functions; **P14 verifies the deployed identities in each environment against the matrix, using the actual grants** (the same effective-grant query, run against the live database by someone other than the author). A failed negative test is a finding (plan §21.9) and is never weakened.

**The mutation tests (CI, plan §13 job I3).** On a clean, migrated, bootstrapped throwaway database the per-role check passes. Then each of the following mutations is applied **one at a time**, the check is run, and it **must fail** naming the cause; the mutation is then reverted and the check passes again. A check that cannot be made to fail is not a check, and a mutation that does not make it fail is a finding, never an excuse to weaken the test.

| # | Mutation | Must fail because |
|---|---|---|
| 1 | an **extra function** granted to each login role in turn (one function outside that role's row, including one from another role's row) | excess function privilege |
| 2 | **PUBLIC EXECUTE** granted on a function the migrator created (including a `kyc.*`, `jobs.*` and `util.wat_*` function) | PUBLIC holds EXECUTE |
| 3 | a **role membership** in either direction (a built-in such as `pg_read_all_data`, or a login role made member of another) | membership / inheritance |
| 4 | a **table privilege** (INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, or a sequence privilege) the row does not give | unapproved table or sequence privilege |
| 5 | a **schema create** right on any schema, or CREATE on the database | create right |
| 6 | **BYPASSRLS** (and, separately, SUPERUSER, CREATEROLE, CREATEDB, REPLICATION) on a role | wrong attribute |
| 7 | a **future default privilege** (`ALTER DEFAULT PRIVILEGES … GRANT EXECUTE` to a login role or PUBLIC) | an entry in `pg_default_acl` that would grant on a future object |
| 8 | a **required function REVOKED** from the role that needs it | a listed function the role lacks (the positive half) |
| 9 | a **new function** created by a later migration and granted to no row | an unlisted function is executable (or, for a role with no grant, the matrix lacks it) |
| 10 | a **table owned** by an API or worker login role | the role owns an object |

**Per-role negative calls** run alongside (matrix §7.1), including each runtime role calling every `kyc.*` and `jobs.enqueue_event` function directly and through `SET ROLE`.

### 7.3 Condition from P14 (H-33): the deployed runtime must hold the tenant boundary CI proved

P14's register (`CROSS_PHASE_PAIR_REGISTER.md` at P14's `feat/p14-validation`, scenario **H-33**) names a risk that sits at the border of this matrix and P15's runtime [U: read there by this lane at `8ce7f8b`]. P4's tenant isolation relies on the transaction-local setting `set_config('app.merchant_id', …, true)` (`apps/api/src/platform/tenant.ts`) and on `alphakolect_app` being subject to row-level security. P15 introduces a pooler, perhaps a managed Postgres and perhaps a different owning role. **This is a condition of this matrix and of the deployment:**

1. **The first release has no pooler (§7.4), so tenant RLS and the transaction-local setting are tested over direct connections, the deployed path.** A pooler is a later gate: before any pooler is deployed, the full P-24 tenant-isolation suite and `row-level-security.test.ts` must pass through it in its deployed mode, and **statement mode is refused** because it drops the transaction-local setting (P14 found direct-connection tests only and no pooler test, which is acceptable only while there is no pooler).
2. **A role-attribute mutation test:** grant `BYPASSRLS` to the app role in a CI database and require the startup check to refuse it.
3. **Startup identity check (the same control as plan H-F10):** at start each process confirms `current_user` is the role it expects and that the role **cannot bypass RLS and is not a table owner**; otherwise it refuses to start. The matrix names the expected role per runtime (§2).
4. A query with no tenant setting returns no rows (P4's behaviour; P14 re-runs it on the deployed path, and through any pooler before one is allowed).
5. Read replicas, if ever used, must carry the same policies; none is planned, and the per-role check runs against any replica before it takes traffic.
6. In each real environment P14 verifies, by the effective-grant query of §7.2 and a RLS attribute query, that the API's role is the only role in the API's configuration, has no `BYPASSRLS`, owns nothing and sees only its tenant.

This is added to the plan's hostile validation as row **H-B6** (§21.3), owned by P4/P5 for the controls and by P15 for the runtime.


### 7.4 The first release has no pooler; direct-connection assumptions; the startup identity checks

**Decision (register §14.3, provisional): no pooler in the first release.** Every process connects **directly** to the database. A pooler is a **later gate** that needs the full P-24 tenant-isolation suite run through it in its deployed mode first; **statement mode is refused outright** (it loses the transaction-local tenant setting). This replaces the earlier draft of this section, which assumed transaction pooling.

**Direct-connection assumptions, stated so they can be checked [V where read, A where not]:**
1. Each process owns an application-side pool (`pg.Pool`): `apps/api/src/platform/db.ts` creates **one pool of at most 10 connections per process** (`max: 10`), with `statement_timeout` 10 s and `idle_in_transaction_session_timeout` 10 s [V]. The worker uses the same `createDb`.
2. The tenant setting is `set_config('app.merchant_id', …, true)` (transaction-local); every `set_config` call found in `apps/api/src` and the migrations passes `true` [V by search]. A direct connection returned to the application pool carries no tenant between transactions because the setting ends at commit or rollback.
3. No session-level advisory lock is taken in application code (they appear only in tests) [V by search]; session-level `SET`, `LISTEN`/`NOTIFY` and temporary tables were **not searched** [A]; with direct connections they are not unsafe, but they are listed so that **adding a pooler later** cannot silently break them.
4. **A finding, and the ruling (register §16, connection labels):** `createDb` sets `application_name: 'alphakolect-api'` for **every** process, including the worker [V]. **Each runtime sets its own `application_name`**, so connections can be told apart in `pg_stat_activity` and in logs: proposed values `alphakolect-api`, `alphakolect-payments`, `alphakolect-core-jobs`, `alphakolect-platform`, `alphakolect-migrator`, `alphakolect-operator`, `alphakolect-monitor` [A: the strings are P15's proposal]. This is a P9-area change (`db.ts`, plan section 17 rule). **The validator checks it** (spec section V-3 category 14): every live session's `usename` and `application_name` must match one row of the manifest, and a session whose label belongs to another role is a finding. The label is **not** a security control (a client sets it); `current_user` is. It is for operations and for detecting a misconfigured runtime.

**Connection limits (a budget, not a measurement):** `max_connections` must exceed the sum of every process's pool maximum, plus the reserved superuser connections, plus operator, monitor and migration connections. With the **current** pool size, N API instances and M worker instances use up to **10 × (N + M)** connections; for example two API instances, one payments runtime and one platform runtime need up to 40, plus about 10 for the migrator, operator, monitor and administrators: a database allowing **at least 60** with `superuser_reserved_connections` set aside. **Per-role limits** (`ALTER ROLE … CONNECTION LIMIT`) are a proposal for `roles.sql` (a P9-area file): `alphakolect_app` 10 × the API instance count, `alphakolect_worker` 10, the platform role 10, the operator role 2, the monitor role 2, the migrator 5, so a runaway runtime cannot starve another. The figures are **illustrative [A]** until the deployment is sized; the rule that per-role limits sum below `max_connections` is the control, and the validator checks it (§V-7).

**Deployment configuration the first release must have, and the deployment check that asserts "no pooler":**
- The API's `DATABASE_URL` and the workers' URLs name the **database's own host and port**, over TLS with `verify-full`; no hostname or port of a pooler appears in any environment file, compose file or deploy manifest.
- The deploy manifest contains **no pooler service** (no pgbouncer, pgpool, RDS Proxy or vendor pooler endpoint). A CI step greps the production and staging manifests and fails if one appears; the production check also compares each URL's host and port to the database endpoint recorded in the manifest.
- A runtime **supplementary probe** (§7.5 item 7 below): inside one session, two consecutive transactions return the **same** `pg_backend_pid()`; a transaction-mode pooler may return different ones. **Probabilistic**, so it supplements the configuration check and never replaces it.
- A managed database's **built-in pooler endpoint must not be used** even if the vendor offers it; the manifest records the direct endpoint.
- Adding a pooler later is a reviewed change that names the mode, reruns P-24 through it, and updates this section.

### 7.5 The startup identity checks (every process, before it serves or claims anything)

Each process refuses to start, naming what is wrong and never a credential, unless **all** hold for its own connection:
1. `current_user` **and** `session_user` equal the role the runtime expects (API `alphakolect_app`; payments runtime `alphakolect_worker`; platform runtime its role once named; the operator and monitor tools theirs);
2. the role has **no `BYPASSRLS`** and is not a superuser;
3. the role **owns no object** (no row in `pg_class`, `pg_proc` or `pg_namespace` owned by it);
4. the role is a member of **no role**, and no role is a member of it;
5. the connection is **TLS** where the environment requires it;
6. for the API, the worker's connection string is absent (existing production rule); for a worker, the API's secrets are absent (plan §5.3);
7. **the no-pooler probe:** two consecutive transactions on one session return the same `pg_backend_pid()`, and a value set with `set_config(…, true)` in the first is unset in the second (the latter proves the setting is transaction-local on this path; the former is the supplementary no-pooler signal).

These checks are tested in CI with mutations (grant `BYPASSRLS`; make the role an owner; connect as the wrong role) and, for item 7, with a pooler container in each mode, where statement mode must fail. They are the same controls as plan H-F10 and H-B6.

## 8. Rotation and revocation

| Event | What happens | Proof |
|---|---|---|
| Routine rotation of one role | `ALTER ROLE … PASSWORD` by the bootstrap; new env file for that runtime only; restart that runtime; no other runtime touched | plan I4 drill |
| Suspected leak of the worker or platform credential | rotate that role first; stop the runtime; run the reconciliation and ledger projection checks; review the audit | plan §7.4 emergency page |
| A runtime is retired | `REVOKE` its functions, `ALTER ROLE … NOLOGIN`, remove its env file and secret entries; the check then expects the role locked | check variant |
| A duty moves from one runtime to another | a reviewed change to §3 and §4 first, then the grants, then the registry, in that order | review |

## 9. Open points: what the project lead must decide about the platform role, and what P15 still needs

The platform and core jobs role **names are decided** (register 19.3); no role exists yet. The decision list below records what is settled and what the project lead must still decide. Until then the matrix says `alphakolect_platform`.

### 9.1 The platform role: what the project lead decides

| # | Decision | Proposal in this matrix | Why it blocks |
|---|---|---|---|
| **PR-1** | ~~The role names~~ **Decided (register §19.3):** `alphakolect_platform` and `alphakolect_core_jobs`; operator, monitor and audit-purge names proposed | settled for platform and core jobs | the operator, monitor and audit-purge names |
| **PR-2** | **Credentials** the platform runtime holds | its database URL; `SMTP_URL`; **a storage credential** only if P12's document work stays in this runtime (P12's J8 and J9 say it does: "it holds the storage credential and does the byte work"); **no** Paystack key, **no** token-signing or MFA key, **no** worker-role or app-role URL | the credential table (§5) and the allowed-names list |
| **PR-3** | **Permitted functions** (platform role) | P12's relay and delivery entry points J1 to J4, J10 and J11 (§4A.5); J8 and J9 only until a documents role exists; **J5 to J7 move to `alphakolect_core_jobs` if PR-12 is adopted**; nothing in `payments`, `kyc`, `documents`, `support`, `notifications`, `billing`, `investments`, `loans` or `ledger`, and not `jobs.enqueue_event` | the validator's expected set |
| **PR-4** | **Prohibited functions and schemas** | every function not in PR-3; USAGE on no schema except `jobs` (and what the entry points need through definer rights); no table or sequence privilege anywhere; no create right | the validator's negative half |
| **PR-5** | **Image and process** | the same image as the payments runtime, started with the platform duty list and its own configuration schema (plan §5.3); separate env file, user and secret scope | whether it is a separate service and image tag |
| **PR-6** | **Environment variables** | its database URL, SMTP, storage (if PR-2), schedule and relay settings, `NODE_ENV`; and no variable from the API's or payments runtime's lists (the allowed-names file, plan §6.3) | the deploy name check |
| **PR-7** | **Startup identity checks** | §7.5, with its role name | the process refuses to start as the wrong role |
| **PR-8** | **Rotation** | its own password rotates with the bootstrap and a restart of that runtime only; the storage and SMTP credentials rotate independently (plan §7.4) | the rotation drill |
| **PR-9** | **Operator and monitor roles' names** | `alphakolect_operator`, `alphakolect_monitor` (§4A.9) | provisioning |
| **PR-10** | ~~`requeue` on the operator or the API role~~ **Resolved (register 16.2 item 3): the API role staff function only; not the operator** | settled | none |
| **PR-12** | **Three worker runtimes** (payments Paystack-only, platform relay, mail and storage, core jobs database-only), each its own role | **the register's recommendation (§17.2); the project lead confirms**; this matrix, the manifest, the validator specification and the plan adopt it | where P10's core-jobs passes and J5 to J7 live; the system has three worker runtimes plus the API |
| **PR-14** | ~~Whether the operator may read finding rows with ids and amounts~~ **Resolved in P11 §29.9 (recommended; the project lead confirms): counts, codes and an opaque reference only; detail by a platform-staff function** | settled pending confirmation | `platform.loans.audit` wording needs the owner |
| **PR-13** | ~~A separate documents runtime~~ **Decided in the register's recommendation (§17.2): three runtimes; document work stays in the platform runtime** | the project lead confirms; P12 had recommended a split if the mail runtime would otherwise hold the storage key | the platform role's credentials |
| **PR-11** | ~~`loans.verify_balances` path~~ **Resolved by ruling (16.2 item 2): scheduler-called; the operator reads findings** | settled; **the operator findings-read function is still MISSING**, and P11 and P12 plans still say operator | P12 or P11 to name the read function |

### 9.2 What P15 still needs from other lanes

| # | Need | From |
|---|---|---|
| Q-M3 | P12 names P11's functions in the scheduler allow-list and states how timing of destructive tasks is controlled | P12 |
| Q-M4 | Whether the **API keeps `SMTP_URL`** (sends directly after commit) or only enqueues | P12 / project lead |
| Q-M6 | P11 confirmed: no events, three maturity functions and `verify_balances` named (done in §26.2; P12 must accept) | P11, P12 |
| Q-M7 | P10's billing signatures, owner, security context, and which runtime runs each (§4A.7) | P10 |
| Q-M9 | The settled-share function's name, signature, owner and privilege path (B10) | P9 with P10 |
| Q-M10 | Whether system maturity is an S5 money-moving operation for the restriction lock (§4A.6 conflict 3) | P10, P4/P5, P11 |
| Q-M11 | P12's statement that O-4's inputs and outputs carry no recipient data, and P6's `ledger.verify_projections` signature | P12, P6 |

Other open points carried over: P12 must fix the exact parameter lists in its migration commits; the monitor's counts-only function (plan §9.1 M4, M5) needs a name and an owner.

### 9.3 P12's eleven runtime decisions (P12 `e673465` §20.4), with P15's position

P12 asks P15 to decide eleven things about the platform runtime identity and grants nothing until they are decided [V: read at `e673465`]. Each is the project lead's to confirm; **P15's position is a recommendation [R]**.

| # | P12's question | P15's position |
|---|---|---|
| 1 | The role's name; one role or a split of relay, delivery, documents and scheduler | **Decided in the register's recommendation (§17.2): three runtimes.** Relay, mail and storage in the platform role; the scheduler is in the **core jobs** role; names unapproved |
| 2 | Credentials per runtime | the mail key and the storage key on the **platform** runtime only (register §17.2: platform = relay, mail, storage); **nothing but the database URL on the core jobs runtime**; the Paystack key on the payments runtime only; **no API secret anywhere else**; the sent-key log sink is a logging pipeline **outside the database**; the credential table (§5) carries each |
| 3 | **Which runtime executes `jobs.run_scheduled_task`** (it can start P11's ledger-posting maturity chain through a definer chain and the retention purges) | **A database-only runtime that holds no mail, storage or Paystack credential: the `alphakolect_core_jobs` runtime** (also the recommended home of P10's billing tasks, which P10 itself asks to be database-only and not in the payments runtime). The mail runtime must **not** be able to start a ledger posting. This moves J5 to J7 from the platform role to `alphakolect_core_jobs` |
| 4 | The exact grant list | P12's list, **partitioned** by decisions 1 and 3: relay and delivery (J1 to J4, J10, J11); `alphakolect_core_jobs` (J5 to J7, plus P10's B1, B3, B4, B8 and B11); documents (J8, J9) when switched on. Nothing in `payments`, `ledger`, `kyc`, `support`, `documents`, `notifications`, `identity`, `tenancy` directly for any role |
| 5 | The operator role and the monitor | the dedicated operator role of §4A.9; **the monitor needs its own counts-only function**: P12's `jobs.relay_health` is the **API role's** platform-staff route (J14), and a monitoring tool must not reuse the API's function or role; P12 names a monitor function or accepts the one P15 proposes |
| 6 | Provisioning, rotation, and the startup identity check that refuses excess privilege | §6, §7.5, §8 of this matrix and the validator specification; the startup check is `current_user`, no `BYPASSRLS`, owns nothing, no membership, TLS; **the per-role excess check is the validator, not the process** |
| 7 | Egress | relay and delivery: the email provider only; documents: the object store only; `alphakolect_core_jobs`: the database only; payments: the database and `api.paystack.co`; the API: database, SMTP (if it still sends), Paystack for verification [A1: the host can filter egress] |
| 8 | Replicas and release order | P12's passes are safe with replicas (leases, unique keys); **P10's billing workload is the exception** (single instance, stop-then-start, temporary, D-01); alert on P12's lag counts |
| 9 | Restore and replay | plan §8.9; the sent-key log lines are **hashes only, outside the database**, kept **at least as long as the longest restore window** (the 35-day backup window, so a log retention of **not less than 40 days** [A], a figure for the owner's privacy policy to confirm) |
| 10 | The webhook secret for the email provider's delivery events | **the API runtime only** (§5) |
| 11 | Pooler | **none in the first release**; asserted by the deployment check (§7.4, job I3c) |

**Adopted in this matrix as the register recommends (§17.2; the project lead confirms; PR-12, PR-13):** the system has the API plus **three** worker runtimes (payments, platform, core jobs), all from one image with different configuration; document work stays in the platform runtime. The manifest uses the placeholders `alphakolect_platform` and `alphakolect_core_jobs`; **the validator cannot check a role that has no name**.
