# Cross-phase decision register, P9 to P15

**Prepared:** 28 November 2026, by the parent session, after the independent reviewer's cross-phase verdict (conditional acceptance: plans may enter formal review; cross-phase architecture not approved; implementation and production not authorized).

**What this is.** The reviewer found real conflicts between the seven plans. Each phase could pass its own review and still produce an incompatible system. This register records one decision per conflict so the seven lanes revise against the same rules instead of seven interpretations.

**Status of every decision below: ADOPTED AS RECOMMENDED, subject to the reviewer's confirmation and the project lead's right to overturn.** The project lead's standing instruction is to take the recommended option and record it. Nothing here authorizes implementation, a merge, a deployment, a provider call or live money.

**Evidence tags.** [V] verified by the parent this session from the repository or GitHub. [R] reviewer's reasoning, taken as given. [U] taken from a lane's report and not re-read.

**Three kinds of ownership (reviewer, adopted as a project rule).** Domain ownership (who defines and implements a capability), integration ownership (who establishes the contract another phase consumes) and operational ownership (who runs, secures, monitors and recovers it). They may belong to different phases; each must be named.

## 1. Ownership principle (project-wide)

| Concern | Owner |
|---|---|
| Business rules | the phase owning the business domain |
| Domain database objects | the phase owning the domain |
| Shared database primitives | their foundational owner (chart of accounts and shared templates: P6) |
| API operation semantics | the phase owning the operation |
| Outbox and delivery infrastructure | P12 |
| Worker runtime, credentials and deployment | P15 |
| Domain event production | the producing domain |
| Settlement and provider-balance semantics | P9 |
| Cross-phase validation | P14 |

A phase that needs a change to something it does not own **submits it to the owner as a reviewed contract change**. It does not edit the owner's object in its own migration.

## 2. Decisions

### D-01 Worker concurrency

**Decision.** There is no universal "exactly one worker" rule. Concurrency safety is established at the level of the job and of the business operation: atomic claim, defined lease and expiry where needed, idempotent handling of duplicate delivery, one logical result per billing period and subscription, atomic financial posting, safe retry after an interrupted or uncertain run.
**Temporary precaution.** Until P10 demonstrates its own overlap safety, P15 may deploy the **billing workload** as one instance with stop-then-start releases. This is an operational limit on one workload, not the architecture.
**P10 must demonstrate** (in CI, against database state, not process exit codes): different workers claiming different jobs; two workers competing for one job; duplicate delivery; retry after an interrupted run; termination mid-process; two attempts on the same subscription and period; rollback and recovery.
**Owners.** P9 the claim and payment-processing guarantees. P10 billing idempotency. P15 runtime concurrency settings and deploy order. P14 the cross-phase concurrency scenarios.

### D-02 Worker identities

**Decision.** One reviewed worker image, separately configured runtime instances with separately scoped identities and credentials. The image is shared; credentials and database privileges are not. P15's proposal of a *payments* runtime (Paystack key) and a *platform* runtime (mail and storage credentials) is **approved as a principle**. The role name `alphakolect_jobs` and its implementation are **not** approved until the role matrix of D-07 exists.
**Work.** P9, P12 and P15 agree, in one document owned by P15: which jobs belong to which runtime; which database objects and functions each role may use; which credentials each runtime receives; how roles are provisioned in every environment; how they are tested; how credentials are rotated and revoked. P12 then revises its relay grants to the agreed identity. P9's role check is revised to validate the agreed roles.

### D-03 Billing notifications

**Decision.** Three layers. **P10** owns what a billing event *means*: identity, type, subject, period, time, state, versioning. **P12** owns persistence, retry and delivery of any event, and the shared template engine. **P15** owns the runtime that executes delivery. P10 reviews billing-specific message content; P12 does not invent billing language and P10 does not build a transport.
**Work.** P10 and P12 write one **event registry** (producer, consumers, payload version, deduplication identity, delivery policy, owner) with event names agreed in both plans, using a versioned naming convention. Neither plan is final until the names match.

### D-04 Payment order creation and the credit path

**Decision (critical).** **P9 exclusively owns** payment order creation, provider transaction state, webhook handling, payment confirmation and financial credit posting. P10 and P12 integrate **through reviewed contracts** and do not edit `payments.create_order` or the credit path in their own migrations.
**Policy checks.** P12 may own the KYC and limits policy. Enforcement stays in the backend payment operation, never in the client. The P9/P12 contract must state: what is evaluated, for which business and operation, which limits apply, whether a result can go stale, how a changed policy affects an in-progress operation, and what happens when the policy is unavailable (fail closed).
**P10.** Billing asks P9's interface for a charge and owns only billing eligibility. The reservation change P10 proposed (its P10-14) becomes a contract request to P9.
**P12.** Its step 12 (the limit call inside `create_order`, `record_inflow`) becomes a P9-owned hook defined in the contract; P12 builds the policy side only, against a contract double, until P9 publishes the hook.

### D-05 The suspension extension (`x-while-suspended`)

**Decision.** The extension's mechanical requirement stays (the registry will not build without a classification), but it is **not approved as written** until its meaning is fixed: **explicit classification per operation, fail closed when absent, and the extension never implies "permitted while suspended".**
**Owner.** P10 owns subscription-driven suspension and writes the semantics; the authoritative suspension state is the tenancy status P4 already owns. P10's plan must settle: whether suspension is business-wide, subscription-wide or per operation; whether it applies to API requests, jobs or both; the default when the extension is absent; what a suspended business may still read; what happens to a job queued before suspension; whether it applies at once or at the next operation boundary; how in-flight operations end.
**Work.** P10 publishes a classification table by operation category. P11, P12 and P13 then classify their own operations against it. Until then no lane adds the extension to its operations.

### D-06 Chart of accounts and templates

**Decision.** **P6 owns** the canonical chart and the shared templates. P10 and P11 own their domains' accounting requirements and posting logic. Each submits chart and template additions to P6's foundation by forward migration, reviewed against P6's rules. The reviewer must check for each addition: it does not already exist; identifiers are unique; classification is consistent; debit and credit direction is documented; the template has a stated purpose; reversals are covered; migration order is fixed; nothing existing depends on the old structure. The VAT account and the payout-fee templates are not convenience seed rows: their accounting meaning must be stated before they are accepted. **The migration order is fixed by the parent in the dependency graph (section 4) before any is written.**

### D-07 Database privileges and the worker-role check

**Decision.** One **role and privilege matrix**, written first (owner P15, with P9), then grants, bootstrap and tests aligned to it. Each domain phase owns the grants for its own functions; P12 owns those for outbox and relay; P15 owns the runtime-to-role mapping; P14 verifies deployed identities against actual grants. The check in `worker-role.sql` must reject excess privilege per role, not only confirm sufficiency. No lane grants execute to `alphakolect_worker` in its plan until the matrix exists.

### D-08 Settlement-aware reconciliation (P9-35) and account 1100

**Decision (critical).** P9 owns P9-35 and the definition of business account 1100. Three records must not be conflated: the provider's transaction record, AlphaKolect's ledger, and the provider's settled or available balance. A payment notification is not proof of availability, and the ledger is never adjusted merely to match a balance.
**P9 documents before P10 builds on it:** what 1100 represents; which events raise and lower it; what happens before settlement and how a delay is shown; how provider differences are detected and resolved; how reversals and refunds appear; which component is authoritative for each balance.
**Scope of the gate.** Only P10 work that **posts to, relies on or changes 1100** is gated. Billing design and implementation that does not depend on settlement semantics continues. P10 must name this dependency and must not infer the account's meaning from its number.

### D-09 Money primitives

**Decision.** One canonical backend implementation of financial arithmetic: integer minor units for NGN, rounding and validation centralised, currency and precision explicit. The client formats for display only and never supplies an amount the API trusts for posting. P14's inventory confirms whether a shared package already exists before any lane adds another; **owner: the existing owner found by that inventory, otherwise P6 (ADR-11 is the ledger's)**. P13 uses presentation-only formatting.

### D-10 Outbox restore and replay

**Decision.** Safe at-least-once with durable deduplication, not a promise of exactly-once. P12 owns durable event and delivery deduplication and states where it happens and how long its state lives. P15 owns the restore and replay procedure and never blindly replays pending rows. P14 validates duplicate-delivery after a restore. Purge reminders: P12 owns the logic and policy, P15 only the transport.

### D-11 Integration strategy

**Decision.** A **parent-owned temporary integration branch**, created only when the first implementation units are ready, from `main`, merging reviewed phase heads in the dependency order of section 4, recording every integrated SHA. Phase branches and PR bases are not changed. It is for integration testing only and **authorizes no merge, deploy or provider action**. Not needed to approve documents; not created now.

## 3. Consolidated dependency matrix (review baseline, not yet an approved source of truth)

| Dependency | Producer | Consumer | Class | Resolution |
|---|---|---|---|---|
| Paystack payment contract | P9 | P10 | implementation-required | pin a reviewed P9 contract SHA |
| Worker foundation (claim, loop, role bootstrap) | P9 | P10, P11, P12, P15 | implementation-required | D-01, D-02, D-07 |
| Billing domain and its events | P10 | P12, P13, P14 | implementation-required | D-03; stable API and event contracts |
| Loan and investment domain | P11 | P13, P14 | implementation-required | stable API and accounting contracts |
| Outbox and relay | P12 | P10, P11, P15 | implementation-required | D-03, D-10 |
| KYC and limits policy | P12 | P9, P10, P11 | implementation-required where enforced | D-04 contract |
| Frontend API contracts | P9 to P12 | P13 | implementation-required | consume approved contracts only |
| Runtime and deployment | P15 | P9 to P14 | implementation-required | D-01, D-02, D-07 |
| Chart and shared templates | P6 | P9, P10, P11 | implementation-required | D-06 |
| Settlement reconciliation, account 1100 | P9 | P10 | implementation-required for affected postings | D-08 |
| Money primitives | to be confirmed (P14 inventory) | P9 to P13 | implementation-required | D-09 |
| Suspension policy | P10 (semantics), P4 (state) | P9 to P13 | implementation-required | D-05 |
| Role and privilege matrix | P15 with P9 | P9 to P15 | implementation-required | D-07 |
| Validation strategy | P14 | P5 to P15 | planning and validation | consolidated evidence |

Two items were gaps in the lanes' own reports and are now registered: **suspension policy ownership** and **money-primitive ownership**.

## 4. Order (proposal; the reviewer is asked to confirm)

Integration and migration order, only where a real dependency exists: P9 (payments, worker, role bootstrap) first; P6 chart and template additions next (D-06), so P10 and P11 post against an approved foundation; then P10 and P11 (independent of each other once the chart is fixed); then P12 (its step 12 waits for the P9 hook); then P13 (consumes only contracts on `main` after each owner merges); P14 and P15 validate and run the result. A migration written out of this order is a defect, not a conflict to resolve at merge time.

P11, P12 and P13 are cut from `main` (`031e4db`) and lack P9-Paystack. They keep planning on `main`; steps that need the reshaped worker or Paystack-era contracts wait, as their own plans state.

## 5. Dependency pin policy

A pin is a **reviewed, intentional baseline**, never merely the newest SHA. Each pin records: upstream phase; exact commit; the document, contract or path relied on; planning-only or implementation-required; what would invalidate it; how a downstream lane is told of a change. Stale pins found: P10 cites `ee42e1d` while its head is `a87efbf`; other lanes cite older heads of each other. Each lane re-pins in a commit saying so, after the decisions above, and **only to a head the reviewer has seen**.

## 6. Work orders to the lanes (plan revisions only; no code)

- **P9:** publish a dependency contract (what downstream may rely on, each item with a SHA and a status: `available`, `available-with-constraints`, `planned`, `unresolved`, `not-authorized`); mark P9-35 `unresolved`; define account 1100 (D-08); state the payment-order hook for P10 and P12 (D-04); contribute to the role matrix (D-02, D-07).
- **P10:** reconcile concurrency claims (D-01) and prove them in the plan's tests; own billing event semantics (D-03); stop modifying the credit path (D-04); write the suspension semantics (D-05); route chart and template additions to P6 (D-06); gate postings to 1100 (D-08); define idempotency per subscription and period.
- **P11:** route chart and template additions through P6 (D-06); idempotent maturity under restart; no disbursement while payouts are off; classify operations after P10 publishes D-05; no grants to `alphakolect_worker` until D-07.
- **P12:** drop the plan to edit `create_order` (D-04); revise relay grants to the agreed identity (D-02, D-07); own durable deduplication (D-10); event registry with P10 (D-03); do not own other lanes' business rules.
- **P13:** presentation-only money (D-09); document stale-contract behaviour and the mapping of UI states to backend states (pending, failed, suspended, completed); never treat a screen as the source of truth for a ledger credit.
- **P14:** cover P5 to P15; verify the matrix of boundaries the reviewer listed; inventory money primitives (D-09); verify deployed identities against grants (D-07); assign findings to owners, fix none.
- **P15:** write the role and runtime matrix (D-02, D-07); billing precaution (D-01); restore and replay procedure (D-10); keep cutover and production gated.

## 7. Blockers are not all the same kind

| Kind | Item | Effect |
|---|---|---|
| Architectural | the conflicts above | block approval of the affected plans |
| Technical | P9-35 | blocks P10 postings to 1100 only |
| Compliance | Paystack's written reply (condition 3) | blocks identity collection and wallet creation only |
| Operational authorization | D2a, D2b, D2c | block the named operational tests; none is authorized |
| Security | TransactPay key revocation | outstanding remediation by the owner |
| Release | custody confirmation | blocks live-money readiness only |

P12's email and document design, and P11's loan accounting and lifecycle, proceed without waiting for Paystack. **P9 is a financial-integration dependency, not a development lock.** The hostile-validation rows have not all been read by the parent; completeness is for the reviewer, who judges each high-risk row on trigger, path, invariant, evidence tied to the exact SHA, and whether the test would fail if the control were removed.

## 8. Second reviewer assessment (29 November 2026)

The reviewer's verdict on the revised plans: **conditional, not ready for sign-off; substantial progress; no implementation authorization.** The remaining gaps are integration contracts, privilege boundaries and ownership of financial operations. A decision being made, a plan reflecting it, the contract being precise, and the control being demonstrated are four different things; this register claims only the first two for most items.

| Decision | Status | Remaining requirement |
|---|---|---|
| D-01 concurrency | plan resolved | inspect P10's concurrency test bodies when built |
| D-02 identities | open | P12's three kyc functions into P15's matrix, with exact names |
| D-03 notifications | partially resolved | one canonical event registry (section 8.1) |
| D-04 payment path | plan resolved | confirm P12 holds no conflicting `create_order` edit |
| D-05 suspension | open | O-1 below |
| D-06 accounting | partially resolved | P11 and P6 alignment |
| D-07 privileges | open | per-role excess-privilege rejection (section 8.2) |
| D-08 settlement | open | O-3 below; P9-35 unresolved |
| D-09 money | needs confirmation | P14 inventory names the owner |
| D-10 outbox restore | needs evidence | dedupe and recovery tests |
| D-11 integration branch | deferred | when the first implementation units exist |

Findings: **CF-01** event registry naming and content mismatch; **CF-02** P12's three kyc functions absent from the role matrix; **CF-03** intermittent `transaction-classes.test.ts` failure. A green re-run is not a root-cause analysis.
### 8.1 Canonical event registry (CF-01)

**One convention project-wide: `<domain>.<subject>.<event>.vN`**, lower case, dot separated, version in the name. P10's names such as `billing.invoice_issued.v1` do not follow it; they are renamed in P10's registry (illustration only: `billing.invoice.issued.v1`; P10 and P12 agree the final names). P12 does not copy names across without checking structure, and records every mismatch as a question to P10; it never renames silently.

**Required fields for every event:** canonical name; producer; consumer; subject; trigger (the exact domain condition); schema version; **event id** (identifies one instance); **deduplication key** (identifies the logical effect that must not happen twice; stable across retries and re-deliveries; a new delivery attempt never creates a new one); delivery policy and retry behaviour; retention; owner of contract changes. Event id and deduplication key are separate fields.

**Ownership.** P10 owns billing meaning and production; P12 the registry, outbox, relay and delivery; P15 the runtime; P14 validates the producer-consumer contract.

**Contract tests required (assert delivery and deduplication state):** a valid event; an unknown name; a duplicate event id; a duplicate deduplication key; an unsupported version; a missing required field; an event delivered out of order; a relay restart after persistence; a delivery timeout after the consumer already processed it; a restored outbox holding already-delivered records.
### 8.2 Role matrix and least privilege (CF-02, D-02, D-07)

P12 gives the **exact schema-qualified names** of the three kyc functions the payments runtime must execute (not a phrase such as "kyc functions"). For every function in the matrix P15 states: schema and name; intended runtime; database principal; required privilege; business purpose; whether it touches sensitive data; whether it modifies state; why that runtime needs it; how the privilege is tested. P15 does not mark the matrix complete while any is missing, and the platform role stays unapproved until the parent approves the whole role and credential model.

**Validation has two halves.** Positive: each role can execute what it needs. Negative: unrelated sensitive functions are not executable; no unapproved schema or table-mutation privilege; no broader privilege through inheritance; effective grants equal the documented matrix. P9 owns the bootstrap and the check, P15 the runtime-to-role mapping, P12 proposes its functions' privileges, P14 verifies deployed identities. P9's present check does not reject excess function privilege; that is **work still to do, not a control**.
### 8.3 O-1 Where suspension state lives (decision)

**Decision (parent, recommended option; for the reviewer's confirmation).** There is **one authoritative business restriction state**, in the tenancy domain that already owns the merchant's status (P4: `tenancy.set_merchant_status`), evaluated through the authorization path P5 owns (`tenancy.assert_authority`) and enforced by every domain through that path. **No domain keeps a contradictory copy.** A restriction is a record, not one universal Boolean: restriction id, business, **type** (billing, compliance, identity, risk, administrative, security), **scope** (which operation categories), status (active, lifted, expired), effective time, expiry, issuing authority (domain), audit reference.
Origin is distinct from state: P10 originates *billing* restrictions (its billing lifecycle fact `suspended` is the cause; the restriction record is the state); compliance, identity and risk restrictions have their own origin authorities. A restricted business may still be allowed to read history, download statements, contact support, finish an identity review and receive system notices, as the operation-category table states. Default: an operation with no classification is **refused** (fail closed). Operations already queued are re-checked when they run, at the next operation boundary; in-flight transactions complete.
**Work.** P10 aligns `SUSPENSION_SEMANTICS.md` to this; P5/P4 owners' functions are modified only by reviewed forward migration. Other lanes classify their operations after P10 publishes the aligned table.
### 8.4 O-2 Internal transfers and "financial credit posting" (decision)

**Decision.** P9 owns **external provider-originated credits** (a confirmed Paystack deposit) and the order and payout path, not every credit entry in the books. Classification:

| Operation | Class | Owner of the operation |
|---|---|---|
| Paystack deposit confirmed and credited | external payment credit | P9 |
| Internal transfer between two shares (the subscription book entry) | internal ledger transfer | the originating domain (P10), through the shared posting primitive |
| Loan disbursement, investment maturity | domain financial posting | P11 |
| Billing charge against an internal wallet | billing internal posting | P10 |
| Payout to an external bank account | external payout | P9 |

The shared ledger posting core and its accounting invariants are P6's; every domain posts through it with balanced entries; no domain adds a second posting mechanism. P9's ownership contract defines "financial credit posting" as the external class only. P10's request R3 is answered on this basis; P9 confirms it in its dependency contract.
### 8.5 O-3 Account 1100 (decision) and O-4 the P9 baseline

**O-3.** Account 1100 **keeps its current single-account definition, provisionally**, until P9-35 is resolved. It is not split without an accounting rationale and a migration plan. P9 supplies: the exact accounting definition and classification; debit and credit rules; the provider transaction lifecycle and the settlement lifecycle, mapped; reconciliation rules; reversal and refund treatment; **worked example journal entries for each state**; a comparison of one account with explicit settlement state against a separate "received, pending settlement" account, with the effect on P10 and other consumers. P10 keeps every posting to or reliance on 1100 gated until that contract is approved.

**O-4.** Verified by the parent from the repository on 29 November 2026 **[V]**: `7a80448` **is an ancestor** of P9's head `322135d`; 28 commits lie between; the diff between them touches **documents only** (no code, migration or test). `7a80448` is therefore a historical baseline whose code is unchanged in the current head; **`322135d` is the current review target**. A prior review of a historical SHA is not review of the current head; the reviewer reads the added documents (dependency contract, hostile validation, role-matrix rows). P9 records the ancestry, the commits since, any superseded decisions and the current dependency pins in its contract.
### 8.6 CF-03 Intermittent test failure (root cause unconfirmed)

**INTERMITTENT TEST FAILURE, ROOT CAUSE UNCONFIRMED.** PR #16, workflow run 46228214842: attempt 1 on head `f2f28b5` failed in `apps/api/test/locks/transaction-classes.test.ts` with `TypeError: Cannot read properties of null (reading 'indexOf')` at `packages/db/test/support/lock-analysis.ts:452` (a function definition read as null); attempt 2 passed. The change was documents only. **Suspected, not established:** another test altering a function in the shared test database. Other explanations stay open: test-order dependence, cleanup racing the analysis, a setup or migration race, stale cached metadata, a fixture assuming a function exists.
**Owner:** the owner of the lock analysis, assigned by P14. **Investigation, in order:** does the function exist before the test starts; does any test drop, replace or recreate it; do tests share the database concurrently; does it fail alone or only in the full suite; does serial execution change the result. **The test is not weakened, skipped or re-run to green, and parallelism is not switched off before the mechanism is known.** P14 does not call the suite reliable until this is understood or its risk is accepted by the owner.

## 9. Fresh cross-lane consistency pass (parent, 29 November 2026)

The reviewer asked for a search beyond the known conflicts. Read at the heads of PRs #13 to #19 **[V from the branches]**: lock categories, route prefixes, time and calendar assumptions, the suspension assumption, and the owner rules. Three conflicts found; none is a general rewrite.

| # | Conflict | Lanes | Decision |
|---|---|---|---|
| X-1 | **Lock order.** P12's limit functions lock a usage row `FOR UPDATE` **inside P9's order-creation transaction** (P12 plan D7, section 4.5), but P12 declares no lock category; the project's lock-order guard knows categories 1 to 19 (payments 18, billing 19) and P11 takes 20 and 21 | P12, P9, P10, P11 | Section 9.1 |
| X-2 | **Business calendar.** P10 and P12 use the West Africa date (WAT, UTC+1) for billing dates and limit windows; P11 assumption A3 says there is no business time zone and uses the database `current_date` for due dates | P10, P11, P12 | Section 9.2 |
| X-3 | **Suspension coverage.** P11 assumption A7 expects "the central suspension middleware covers any registered endpoint without per-module code"; decision D-05 says the opposite: every operation is classified explicitly and an unclassified one is refused | P10, P11 | P11 withdraws A7 and classifies its operations when P10's table is approved |
### 9.1 X-1 Lock categories

**Decision.** The project's lock-order guard stays the authority. Categories are: 18 payments, 19 billing, **20 loans, 21 investments (P11)**, and **22 limits and usage (P12, proposed)**. A transaction takes its locks in ascending category: an order is created holding payments (18) and then the usage row (22). P12 declares category 22 in its plan, states every transaction that takes it and the categories already held when it does, and confirms with the guard against the tips of the P9, P10 and P11 branches before any build (the check P11 already plans as its A2). P12's relay, delivery and document functions are claim-style (`SKIP LOCKED`, one row) and state that they take no category in a business transaction. P9's order-creation hook states the category order it expects.

### 9.2 X-2 The business calendar

**Decision (recommended; for the reviewer).** **One platform business calendar: West Africa Time (Africa/Lagos, UTC+1, no daylight saving), computed in the database.** P10's billing dates and P12's limit windows already assume it. P11 aligns: a due date, a maturity date and a repayment cutoff are WAT calendar dates taken by one shared database function, not the server's `current_date`, and its tests cross the midnight boundary (23:30 UTC is the next WAT day). The savings cycle (P8, `current_date`) is **not changed by this register**: any difference between P8's and the new calendar is recorded by P14 as a finding for the owner of P8. If the project lead prefers another rule, it is decided once, here, for all lanes.
### 9.3 Owner rules touched by the revisions

P10's operation category S11 (notices, support, KYC submission, invoice documents, announcements) **widens what the owner approved in Q13** (a billing-suspended business sees the subscription page, invoices and wallet details only). Under the standing rule, **the owner decides, and nothing is inferred**: P10 prepares an owner form in `docs/business/` for this, with the narrow option (the suspension notice only) as the default until the owner answers. The same applies to any other lane revision that changes an approved rule; P14's traceability map lists them.
### 9.4 Who builds the restriction record (O-1, completed)

P10's semantics place the restriction record in the tenancy domain and evaluation in P5's `assert_authority`. Those are closed earlier phases whose owners are not running. **Decision.** The record, the apply and lift functions and the `assert_authority` change are **built by the P10 lane as reviewed forward migrations**, with the P4 and P5 rules re-read first; they are not a second restriction mechanism and not a P10-private table. Their approval is part of the reviewer's verdict on P10, and P14 verifies that no domain reads billing's own state for authorization.

### 9.5 Reviewer's conditions on X-1 to X-3, and two questions kept open (29 November 2026)

**Closure evidence required.** X-1: category 22 is defined in the authoritative lock-order registry, not locally; every branch uses the same definition; P12's functions take locks in ascending order against 18 to 21; no deadlock or inconsistent restriction decision under concurrent requests. X-2: one named database function gives the WAT date; due dates, billing periods and suspension dates all call it; the midnight boundary is tested with **controlled timestamps**, never the machine's date; P8's exception stays documented, unchanged. X-3: each of P11's operations is classified (blocked or not by each restriction type; read-only or financially consequential; whether it creates, changes or reverses an obligation; whether the restriction is checked **before any state change**) and has an executable test. Central policy does not remove each domain's duty to enforce.

**Kept open, not decided.** (a) *May a subscription draw on money that has not settled?* This is a product and accounting decision. P9's worked entries show arithmetic only, not policy. To decide it: does the ledger share mean confirmed entitlement or settled funds; can a subscription take effect before the deposit settles; what happens if the deposit is reversed, refunded or never settles; can the same balance be spent through another operation; how does reconciliation tell pending from settled. P9 and P10 answer these in their documents as options with consequences; none is adopted. (b) *S11 (notices, support, identity review for a billing-restricted business).* Stays **out of force** until the owner answers. The record must show the approved Q13 scope, S11's definition and reason, the owner's explicit answer, and a test that S11 cannot affect policy evaluation before approval; a category present in a migration or registry is not active.

**Evidence kinds in the final package.** Plan and documentation (what a lane intends); cross-lane contract (whether others may depend on it); executable tests (whether the behaviour is shown); CI result (whether the revision passes its configured checks). They are reported separately, and none stands in for another.

### 9.6 X-2 completed: the WAT function does not exist yet, and ADR-11 already fixes the zone

Read on the branches **[V]**: ADR-11 already states "all dates are WAT (Africa/Lagos)"; P10 writes the expression inline (`(now() AT TIME ZONE 'Africa/Lagos')::date`); P11 now calls "the platform's one shared function", and **no lane defines it**; P12 uses WAT dates without naming a function; `main` has only inline uses (P8's notices format times in Lagos time, its cycle days use `current_date`). So P11's earlier "no business time zone" was wrong about the ADR, and the "one function" is, today, nothing.
**Decision.** One named, `STABLE` database function taking an optional timestamp (default `now()`), returning the WAT calendar date, so tests pass controlled instants. **P10 creates it first, by forward migration (it needs it for the charge date); P11 and P12 call it and write none of their own.** P10's plan names it (name proposed by P10 and recorded here) and lists the migration; P11 and P12 cite that name and that migration as an implementation-required dependency (class b), with a boundary test each (23:59:59 and 00:00:00 WAT, and the UTC instants either side). A lane that writes an inline `AT TIME ZONE` expression for a business date is a defect.

## 10. Reviewer's verdict on the package (29 November 2026): corrections required, no sign-off

The reviewer read `CROSS_PHASE_REVIEW_PACKAGE.md` at `7511faa`, verified CI on all seven baseline heads and the package head (all green; P12 only on attempt 2), and read the lock plan, the role check and the event registry in the code and documents. **Architecture sign-off: not granted. Implementation-wide approval: not granted.** Phase classes: P9 C, P10 C, P11 B/C, P12 C, P13 B, P14 B/D, P15 C/D; none is A. P13 and the unaffected parts of P11 and P10 may continue.

| ID | Finding | Lanes | Blocks |
|---|---|---|---|
| CF-13 | P10 and P15 heads descend from P9 `7a80448`, **not** from `ae3e7cf`: each is 49 commits behind (**[V] by the parent**: merge-base `7a80448`; P10 109 ahead, P15 41 ahead). The 49 commits are documents only; the current P9 contracts are not in their trees. Stale pins elsewhere: P12 says P9's contract and P11's plan and P15's matrix do not exist; P11's lock review cites an older P12 head; P14's pins are old | P9, P10, P11, P12, P14, P15 | reliance on current P9 contracts |
| CF-14 | Lock categories disagree: **23 is claimed twice** (P10 restriction rows, P12 documents); P9's actual lock plan (`lock-plan.ts` at `ae3e7cf`) gives `payments.create_order` only `+18`, so the nested footprints P12 expects (`18 -> 22 -> 26`) are not declared by the owner of those functions; P10's footprint omits the outbox enqueue; P12's category 26 says P11 producers enqueue though P11 has no event plan | P9, P10, P11, P12 | lock-dependent migrations, the payment hooks |
| CF-15 | KYC privilege: P12's functions are `SECURITY DEFINER`, migrator-owned, `PUBLIC` revoked, and called from P9's own definer functions, so the payments runtime needs no direct EXECUTE; P15's matrix lists direct grants to `alphakolect_worker`. The matrix is also incomplete (P12 `jobs.*`, P10 billing, P11 maturity, `alphakolect_app` beyond payments, readonly, migrator, operator). P10 proposes `PUBLIC` EXECUTE on the WAT functions against P15's rule that `PUBLIC` holds none | P9, P10, P12, P15 | role and privilege approval |
| CF-16 | Event contract incomplete: producer `subject_ref` and `sequence` per event; exact payload types, nullability, required against optional; rejection of unknown producer fields at enqueue against ignoring them at the consumer; P11's event scope; producer EXECUTE on `jobs.enqueue_event`. **Names are closed**: the P10 registry at `048936d` and `3cec97d` is the same blob | P10, P11, P12, P15 | event integration |
| CF-17 | Unsettled deposit then reversed: **P9 and P10 describe different accounting** (P9: the subscription stays posted and 1100 may go negative as a receivable; P10: 1100 stays non-negative and a person reverses the charge and reopens the invoice). P6's non-negative rule is not reconciled with P9's version | P6, P9, P10 | funding a subscription from unsettled money |
| CF-18 | P12's suspension summary overstates what a restricted business may do (history, support, identity review) while S11b is unanswered; P11 classifies mixed `POST /repayments` as S5, which would stop a suspended business recording cash it already received | P10, P11, P12 | restricted-business access, repayments |
| CF-19 | P10 implements changes to P4 and P5 objects; the ownership boundary and the approval of those contract changes are not explicit | P10 | the restriction record, authorization migrations |

**P-25 ruling.** Both failures are retained; successful re-runs are separate evidence; P-25 stays recurring and unexplained; **no further re-runs merely to obtain green**; the lock-analysis guard is not treated as reliable evidence until P-25 is resolved or its risk is accepted by its owner. (The parent made one re-run of run 46232889157 on 29 November before this ruling; it is recorded here.) **CF-04 (the WAT functions): B, approved with conditions**: P10 implements; the migration is reviewed and present on the integration base before any dependent migration; P11 and P12 write none of their own; a clean install applies it first; boundary tests run against the real functions; P8's savings cycle is unchanged unless its owner approves.
### 10.1 CF-14 decision: one authoritative lock category map

**Decision (parent, recommended; the reviewer confirms).** The map below is the single source until the guard's own map is edited by reviewed change; a lane may not claim a number outside it. Where P10 and P12 collided on 23, **P10 keeps 23** (it is the last category a billing charge reaches) and **P12 renumbers upward**.

| Category | Tables | Owner |
|---|---|---|
| 18 | payments | P9 |
| 19 | billing | P10 |
| 20, 21 | loans, investments | P11 |
| 22 | limits and policy (`kyc.*`) | P12 |
| 23 | restriction rows (tenancy) | P10 |
| 24 | documents | P12 |
| 25 | support | P12 |
| 26 | schedules and relay state | P12 |
| 27 | outbox ingress and dedupe keys: **the highest any producer reaches; every producer enqueues last** | P12 |
| 28 | delivery side (`notifications.*`) | P12 |

**Nested footprints are declared by the owner of the calling function.** P9 states, in its dependency contract and later in `lock-plan.ts`, the footprints of `payments.create_order` (18 then 22), `record_order` and the order completion (18 then 22, the reservation settle), and `record_event` (12 to 15, 18, then 22, then 27 when an exceeded inflow limit enqueues). P10 states a charge as `14, 18, 19, 23, 27` where it raises a restriction and enqueues. P11 states whether it enqueues anything at all; if it does not, P12 removes P11 from the producer list. Category numbers are not a substitute for the guard passing on the branch tips, and the guard is not evidence until P-25 is understood.
### 10.2 CF-15 decision: privileges follow the real call chain

**Decision.** The payments runtime calls P9's definer functions; those call `kyc.decide_outflow`, `kyc.settle_outflow` and `kyc.record_inflow`. **The payments runtime gets no direct EXECUTE on any `kyc` function**; the three are executable only by the owner path the matrix names, with `PUBLIC` revoked. P15 removes the direct rows, states the signatures P12 gave (`decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text)`, `settle_outflow(p_order_ref text, p_outcome text)`, `record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text)`), the security context and the owner. Tests: the positive test runs the P9 operation that calls them; the negative test proves the worker and the API role cannot call them directly. **The WAT functions follow P15's rule**: no `PUBLIC`; P10 lists explicit grants to the roles that need them, or P15's matrix records a reviewed exception. The matrix is incomplete until it lists P12 `jobs.*`, P10's billing functions, P11's maturity function, the API role beyond payments, the read-only role, the migrator and the operator; until then no claim that effective grants equal the approved ones.

### 10.3 CF-16 decision: the full event envelope

P10 and P12 agree, for **every** billing event, in one shared table: `subject_ref` and `sequence` as supplied by the producer; payload field names **and exact types, nullability, required or optional**; unknown producer fields rejected at enqueue, unknown fields ignored by consumers; accepted versions; the producer function that calls `jobs.enqueue_event` and its EXECUTE. P12's test that wrong types are rejected can only be written once the types exist. P11 states either "no P12 events yet" (and P12 deletes P11 from its producer list) or lists its events with their lock footprint.
### 10.4 CF-17 interim planning default

**Decision for planning (the reviewer, with the ledger owner and the project lead, decides the policy).** P9 and P10 stop describing different outcomes. Both documents state the **same three alternatives** with their ledger consequences: (1) the subscription stays posted and the business owes AlphaKolect (1100 would go negative; **conflicts with P6's non-negative invariant unless P6 approves**); (2) the subscription is reversed and the invoice reopens; (3) a subscription **cannot** draw on unsettled money. **Until a decision is made, the planning default is alternative 3**: nothing is built that funds a subscription from money P9 has not marked settled, because it needs no negative balance and no automatic reversal. P10's hostile rows are corrected to say what the charge does on each alternative, not that "the charge stands".

### 10.5 CF-18 and CF-19

**CF-18.** P12's suspension summary is reworded to what is in force (the Q13 scope and S11a, the suspension and restore notices) and says S11b is **not** in force until the owner answers. P11 proposes, as a **recommendation for the reviewer**, splitting `POST /repayments` by source into cash received and recorded (S6, inbound money) and savings-funded repayment (S5); until ruled, the strict S5 stands and the plan says it is a safe refusal that may not be the right business rule.
**CF-19.** P10's plan states the boundary: tenancy remains the authoritative domain for restriction records; P5 remains the owner of authorization enforcement; P10 supplies billing semantics and builds the changes **as reviewed forward migrations under the project lead's assignment** (the parent's decision of section 9.4), lists the P4 and P5 rules and tests it will re-read, and asks the reviewer to approve each contract change to those objects separately. Pins: each lane records in a commit which P9 contract revision it relies on and says plainly that it is not in its own tree; the branch structure does not change and nothing is rebased automatically.

## 11. Reviewer's preliminary verdict on the seven current heads (30 November 2026)

The reviewer retrieved the seven PRs. **Cross-phase plans: not approved as a set; CI successful on all seven current heads; all seven draft.** P9 is now at `c94848f` (the commit that added `CROSS_PHASE_HEAD_UPDATE.md`), P9 is 64 commits ahead of `7a80448` and the interval changes **documents only**: P10 and P15 are not missing P9 code, but their **documents must be reconciled with the current P9 contracts**; no rebase and no restructuring. Verdicts: P9, P10, P11, P12, P14, P15 conditional; P13 plan only. Production readiness and real-money authorization: not granted.

**A targeted pass, not a rewrite**, in five priorities:
1. **Financial flow (P9).** Three separate operations, not one generic transfer: (a) *external customer funding* through the customer's dedicated account (the only one that invokes Paystack; the Paystack fee belongs here); (b) *internal customer wallet to Ajo or merchant destination* (ledger only; no provider call; no provider fee); (c) *internal business wallet to the platform* (the subscription; ledger only). For (a) the books show: gross sent, Paystack's actual fee from the provider response, net credited, whether the fee was deducted or added, who bears it, and the settlement state. No fee is assumed; nothing is credited from an assumption.
2. **P10 and P15.** P15's matrix still says P10 proposes `PUBLIC` EXECUTE on the WAT functions (stale: P10 revision 9 grants none) and describes both as `IMMUTABLE` (`util.wat_date` is `STABLE`; only `util.wat_midnight` is `IMMUTABLE`). One exact `jobs.enqueue_event` contract: signature, owner, intended caller, EXECUTE grant, lock category and order, whether it can enqueue for another tenant, duplicate-id and duplicate-key behaviour, and the test that a billing function can enqueue while the worker cannot call it directly. Complete the matrix rows (P12 `jobs.*`, P10 billing, WAT access model, P11 maturity, API role, read-only role, migrator, operator, monitor).
3. **P11.** Keep the repayment split; the **suspension treatment of a staff-recorded cash repayment is an owner question, not P11's to decide**: it needs an owner form, and Q4 stays unanswered.
4. **P14.** P-25 stays open (no re-runs for green); P-22 (the check does not reject excess function grants) and P-24 (tenant isolation not proven through the pooler mode actually deployed) stay visible; the business-rules wording that describes wallet-to-wallet movement as if money moved between provider accounts must be reconciled with the real model, which **the owner confirms**.
5. **Pins.** Documents are pinned by path and the commit that last changed them; refresh stale pins in P10, P13, P14, P15 and the register without restructuring any branch.

**Not yet confirmed:** that a real provider-level transfer between two Paystack dedicated accounts exists or is free (it is not claimed anywhere); that the customer can bear the dedicated-account fee in this flow. Both wait for Paystack's written reply. If the reply does not settle it, the owner may send this exact follow-up: *can a customer-assigned dedicated account and a merchant-assigned one under the same integration transfer funds directly between each other; if so is it free, does the receiving account incur the standard fee, and is it recorded as a new inflow; if not, should the customer-to-merchant movement be an internal ledger allocation after the customer's funding?* It is drafted for the owner in `docs/business/`, **not sent**.

## 12. Reviewer's way-forward (30 November 2026, second assessment)

**Verdict: conditional; the plans are not approved as one implementable system; do not start implementation across the seven lanes; no broad rewrite.** The reviewer independently confirmed all seven heads and their three successful jobs each (the attempt count is not visible to the reviewer; the parent's reading of the lane reports is first attempts). The remaining risk is two lanes implementing different readings of one database function, ledger rule or security boundary. Verified by the parent on the branches **[V]**: P10 still states `jobs.enqueue_event` with four arguments while its own envelope needs more; P12 states eight arguments and, for a repeated key with a different payload, a conflict counter and no error; P15's section 4C still analyses P12's older head `7c5c4f4`; P14's wallet-wording document says the P9 owner form "is being created" (it exists and is unanswered).
### 12.1 Decisions on the outbox contract (X-01, X-02, X-03; provisional, for the reviewer)

**X-01.** P12's eight-argument function is the single contract: `jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)`. The registry key is the pair (name, version), written `name.vN` in documents; a version is **never encoded twice** (in the name and in the argument). P10 accepts it in its plan and removes its four- and six-argument descriptions.
**X-02 (strict transactional outbox).** Same key and same canonical payload: return the first event, `outcome = 'duplicate'`. **Same key, different canonical payload: raise a dedicated integrity error**, and the producer's transaction rolls back. Unknown event name, unsupported version, missing or wrongly typed field, wrong merchant or subject: raise. A rejected enqueue rolls back the producer's state change; an event is never silently dropped while its business change commits. P12's conflict-counter behaviour is withdrawn; if the lane wants it kept, it must show how a producer can safely commit a state change whose event was discarded.
**X-03.** Matching three caller-supplied values (`p_merchant_id`, the payload's merchant, the merchant in `subject_ref`) is a consistency check, **not proof of entitlement**. The producer takes the merchant from the **locked subject row** it is changing, never from a request value, and the plan says so for each producer. The per-subject sequence is allocated or verified by one stated rule (the function reads the subject's last sequence under the producer's own row lock and requires the next one); a non-negative integer alone is not proof of order. Tests: a producer acting for business A cannot enqueue for B; a gap, a repeat and a regress in the sequence are refused.
### 12.2 Decisions on scheduled work and money arithmetic

**X-06.** `kyc.recheck_usage` and `kyc.release_stale_reviews` are run through a **narrow definer-owned scheduler entry point** that calls the function; no runtime role receives direct EXECUTE on the `kyc` schema. The same pattern is asked of every scheduler and relay function: name the entry point, its owner, its caller and its grant.
**X-07.** Orchestration belongs to P12's scheduler, which calls **narrow definer entry points that P11 and P6 provide**; P11 owns the financial logic and the correctness of its functions (who decides an instalment is due, who owns the maturity calculation, who posts it, which runtime triggers it, which lock categories it takes, how a late or doubled run is absorbed). P11 names the maturity function (schema, signature, owner, security context) and P15 adds it. Until P11 states event producers, P12 keeps P11 off the producer list.
**X-16.** **P6 owns shared arithmetic and rounding**: one SQL function set and one TypeScript module; P2 keeps the wire format; P13 stays presentation-only. One range rule across provider parser, TypeScript validation and SQL: today P9's `kobo()` accepts 18 digits and the wire contract 19; the lanes align to the wire contract as the reference and test it in all three places. P10's price, VAT and fee arithmetic and P11's interest and instalments do not start on a private rounding rule.
### 12.3 Action register (the single list; the lanes do not copy the descriptions)

| ID | Work | Owner | Closure condition |
|---|---|---|---|
| X-01..03 | One outbox contract, strict duplicate policy, tenant binding and sequence | P10, P12, P9 | one signature, tests listed |
| X-04 | Replace P15 section 4C with P12's current contract; add the function rows | P15 | matches P12's head |
| X-05 | Every role and function row (P12 `jobs.*` and documents, P10 billing, P11 maturity, API role, read-only role, migrator, operator, monitor, `payments.create_order`) | P9, P10, P11, P12, P15 | effective grants equal the matrix, mutation tests |
| X-06, X-07 | Scheduler entry points; P11 and P12 orchestration | P11, P12, P15 | named functions and callers |
| X-08, X-09, X-10 | Settlement design (P9-35); a **per-business settled-share figure** with its source and lag; the late-reversal policy. P10 returns `awaiting_settlement`, never a suspension, for confirmed-but-unsettled money. Three amounts kept apart: confirmed ledger share, settled share, provider available balance | P9, P10, P6 | approved source, worked entries, tests |
| X-11 | P10's restriction analysis: it says `assert_authority` "gains one input" yet "signature unchanged"; state the exact signature or overload, the 49 call sites, the race | P10, then P4/P5 review | exact contract |
| X-12..15 | Owner answers: Q4; S11; cash repayment while suspended; wallet-flow confirmation | owner | written answers |
| X-16 | Money arithmetic and range rule | P6, P2, P9, P10, P11 | one contract, range tests |
| X-17..19 | P-25, P-22, P-24 | P14, P15, P9 | root cause; mutation tests; pooler-mode proof |
| X-20 | Path-level pins refreshed from `git log` of each path | all | no stale pin; each says present or absent in the branch |
| X-21 | Paystack and release gates stay explicit | P9, P15 | written evidence |

P9 also adds two tests the reviewer found missing: **O4** an internal ledger movement never calls the Paystack adapter; **O5** a missing, invalid or inconsistent provider fee never produces a credit (gross, fee, net checked).

**Proposed implementation order (nothing authorized):** shared contracts first (P6 arithmetic, P9 settlement, P4/P5 restriction, P15 roles, the outbox contract); then P12 outbox and P9 settlement; then P10; then P11; then the rest of P12; then P15; then P13 against merged contracts; then P14 combined validation. Work that depends on no open decision may start earlier inside its lane once its plan is approved. Still separate and unauthorized: D2a to D2c, any tunnel or signing secret, wallet creation, real deposits, payouts, deployment, live provider operation, identity collection, any assumption of Paystack custody or legal approval, TransactPay closure.

## 13. A code finding in the accepted P9 adapter: a missing fee is read as zero (30 November 2026)

**[V by the parent, read in code]** `apps/api/src/integrations/payments/paystack-provider.ts` (at `origin/feat/p9-paystack`, line 291): `const fee = data.fees === null || data.fees === undefined ? 0n : kobo(data.fees, 'The fee')`. A provider answer with **no fee** is therefore treated as a fee of zero, and the deposit would be credited at the **gross** amount. This contradicts the rule that the credit is the amount less the fee Paystack names (P9-14) and the reviewer's test O5 (a missing, invalid or inconsistent fee must never produce a credit). It was found by the P9 lane while writing the O5 tests, **not** by the earlier reviews that accepted this code.
**Effect today:** none on money: wallet creation and payouts are off and no live deposit exists. **Effect if left:** a confirmed deposit whose answer lacks the fee is credited in full while Paystack's balance receives less, a permanent difference the reconciler would show.
**Proposed correction (a code change; NOT made):** a missing or null fee on a successful transaction is an invalid answer: nothing is credited, the transaction goes to review, and a test proves it (O5). Whether a genuine zero fee must be sent explicitly by Paystack is a question for the written reply. **No code is changed until the reviewer authorizes this one correction**, as the reviewer has authorized no implementation; the finding is recorded against the exact head so it is not lost.

## 14. Reviewer's third verdict (30 November 2026): conditional approval of the direction, one last targeted round

All seven heads verified by the reviewer (run per head, three jobs each). P9's PR head is `239cef9`, not `9284bc6`: **updates list both the reviewed baseline and the actual PR head, each with its own CI record** (parent checked on `239cef9`: 3 of 3 green). Lane classes: P9, P10, P12, P13 conditional; P11 strong progress; P14 good closure design (evidence outstanding); **P15 not ready for security sign-off**. The reviewer proposes this as **the last architecture-reconciliation round**, after which one consolidated verdict and controlled, independently testable implementation slices, without waiting for every unrelated owner decision.

**Settled by the lanes (reviewer's reading):** the eight-argument outbox contract in P10 and P12 with the strict duplicate policy and the trusted-subject and dense-sequence rules; P10's restriction signature (no new argument, no overload, new outcome `restricted`); the P11/P12 scheduler split; P11's Q4-independent first slice; P14's closure plans. **Still blocking plan approval:** the fee defect; P9's settlement source and settled-share interface; late-reversal accounting; P15's incomplete matrix; the KYC scheduler entry point; P11's maturity functions missing from P15; P-25, P-22, P-24 evidence; stale pins (P11 section 25.4, P12 22.2, P13 section 20, P14's pin file, P15 4A and 4C).
### 14.1 F-1 the missing-fee defect: ruling and the narrow correction (not made)

Confirmed by the reviewer and read again by the parent **[V]**: the adapter reads a missing or null `fees` as `0n` (`paystack-provider.ts:291`), omits `feeMinor` when the fee is zero (`:305`), and the worker then computes the credit as `amount - (feeMinor ?? 0n)` (`worker-tasks.ts:183`): **the same ambiguity is in the credit path, not only in the parser.** The test `no fee is no fee` (`paystack-provider.test.ts:223 to 225`) asserts that `fees: null` and `fees: 0` give the same result; **it encodes the defect and is replaced, not supplemented.** Ruling: critical; **the earlier P9 adapter acceptance is conditional on this correction**; deposits, wallets and payouts stay off.
**Scope of the correction (a plan; no code until authorized):** the adapter distinguishes a provider-confirmed zero (`fees: 0`, if Paystack's contract permits it) from an absent or null fee, which is an incomplete answer: no credit. The fee is **required** on a verified deposit (or an equivalent that keeps "said zero" apart from "said nothing"). Invalid: absent, null, negative, decimal, wrong type, unsafe number, greater than the gross, wrong currency. Worker: **not** `NOT_FOUND` (Paystack knows the money) and **not** a silent discard; the event stays pending and retries, and an explicit **finding opens at once** for an invalid fee instead of waiting for the attempt threshold; no ledger credit; a person or controlled reconciliation resolves it. Tests (CI): each invalid case yields no credit and a finding; an explicit zero is accepted only if the written reply permits it; the replaced test; the fake provider keeps the same distinction. It does not expand into other payment changes.

### 14.2 F-2 found by the parent: the books store only the net amount

**[V]** `payments.provider_transactions` has one amount column, `amount_minor` (the net credited), with no gross and no fee column; the worker passes only the net to `payments.record_event`. The owner-facing model (section 11) says the funding books show **gross, fee, net, who bears it and the settlement state**, and a settlement report from Paystack lists gross and fees: neither a statement nor a report match can be produced from a net-only row. **Decision (recommended; for the reviewer):** the correction plan states two options and recommends the second: (A) the narrow fix only; (B) the narrow fix **plus a forward migration** adding `gross_minor` and `fee_minor` to `payments.provider_transactions` with a check that `amount_minor = gross_minor - fee_minor`, so the fee is recorded as the provider stated it. Both need the reviewer's authorization; (B) is a schema change and goes through the same plan review as any migration.
### 14.3 Decisions for the last round (provisional; reviewer confirms)

**Settled-share interface (P9 and P10).** The function returning `(L, S, P, D)` takes its subject from a **trusted, locked billing row in a definer chain**: no login role holds EXECUTE; only P10's definer function (the owner path) calls it, passing the merchant it has locked; a caller cannot name an arbitrary business, and a test proves the API role and the worker role cannot call it. It is not a general balance query. P9 and P10 state the exact signature, owner and privilege path together. Results: `ok`, `awaiting_settlement` (wait; never suspend), `insufficient`, `unknown` (fail closed, never sufficient). **An internal charge calls no provider, and that does not permit spending unsettled money**; P10's document says both everywhere, with the planning default (no drawing on unsettled money).
**Reporting-lag item.** Reconciliation names a fourth item beside the settled share and unmatched money: **T**, money Paystack has settled that the per-transaction report has not yet listed. `sum S + U + T = A`, with T shown as an amount with an age bound and its own finding when older than the bound; it is never placed in U, because a recorded deposit is not unmatched. The settlement source stays undecided: a settlement listing cross-checked against the pool's available balance is recommended; **T+1 is an expectation, not proof**.
**Restriction race (O-1).** The authorization check is the point at which an operation is permitted; a request that passed before the restriction committed may finish. **Operations that move money (category S5) recheck the restriction inside their own transaction after their existing locks, with no new lock category.** P4 and P5 and the project lead accept this explicitly, or revise it.
**Pooler.** **No pooler in the first release** (direct connections; the isolation tests already run that way), and the deployment check asserts none; any later pooler is a gate that needs the full P-24 suite in its deployed mode first; statement mode is refused outright.
**Operator and monitor.** A **dedicated narrow operator role** for routine duties (hold the relay, requeue, restore reconciliation); the migrator only for migrations and named administrative procedures; a counts-only monitor function behind a narrow role. **Machine-readable manifest.** P15 drafts the grant manifest (one row per role and function: signature, owner, caller, grant path, data read, state changed, lock categories, tests) as a document; P14 compares it with the live catalogue. **Pins.** The generated `CROSS_PHASE_PIN_REGISTER.md` is the register; lanes cite it and re-read what changed.
### 14.4 Final-review checklist, per lane (the single list the lanes answer against)

| Lane | To be shown |
|---|---|
| P9 | the fee correction plan and options A and B; the settlement source, `T` and the settled-share function with owner and privilege path; the late-reversal alternatives; the complete function list with callers; O4 and O5 tests; D2 gates unchanged |
| P10 | the settled-share consumption and `awaiting_settlement`; consistency of the "no drawing on unsettled money" default everywhere; the restriction race and S5 recheck; P4 and P5 approvals asked; owner decision S11 isolated; build steps split |
| P11 | maturity functions in P12's allow-list and P15's matrix; Q4 isolated; cash-repayment default stated; pins fresh; arithmetic on P6's rule |
| P12 | scheduler allow-list names P11's functions; one KYC scheduler entry point with owner, signature, caller; identity collection structurally off; pins fresh |
| P13 | pins fresh by path; implementation boundaries; nothing speculative |
| P14 | closure evidence plans for P-25, P-22, P-24; stale wording fixed; combined invariant checks listed; pins fresh |
| P15 | one complete function-level matrix and the manifest; platform role decision list; operator and monitor; pooler statement; stale 4A and 4C replaced; maturity and KYC rows; startup identity checks |

**Not authorized by this round or by any plan approval:** D2a, D2b, D2c; any tunnel or signing secret; wallet creation; a real deposit; a payout; deployment or cutover; live provider operation; identity collection; any assumption of Paystack custody or legal approval; the fee correction's **code** until the reviewer (and the project lead) authorize it.

## 15. Reviewer's response to section 14's provisional decisions (30 November 2026)

Direction agreed (gross and fee persistence, dedicated operator role, generated pin register); **every decision stays provisional until the lanes give implementation-level contracts and tests.** Non-negotiable: (1) P9 keeps gross, fee and net as distinct auditable values; (2) P10's restriction and settled-share integration have explicit transaction, identity and locking contracts; (3) P15 and P14 turn least privilege into executable database validation. The next deliverable is a **fourth consolidated cross-phase review**: one dependency graph, one conflict register, one implementation sequence, seven plan verdicts. These are recommendations; they authorize no migration, real-funds test, tunnel, wallet, deposit, payout, merge or deployment.
### 15.1 Option B: the semantics the P9 plan must preserve

Option B (the narrow fix plus an additive migration) is recommended. **`amount_minor` keeps its present meaning (the net credited); existing financial records are not redefined.** New columns `gross_amount_minor` and `provider_fee_minor`. A fee the provider reported as zero is a value; a missing or null fee is an invalid answer. **Historical rows are not given invented gross or fee values: they stay explicitly unknown** (null with a stated meaning, and a check that a row is either fully known or fully unknown). All values are whole non-negative minor units; a fee greater than the gross is refused; a fee that fails validation means no credit. The invariant for a verified deposit: `gross - fee = net credited`. The migration is tested against existing rows, duplicate webhook delivery, retries and reconciliation and **never alters a posted ledger entry**. Recording gross and fee improves the audit trail; it does not show the money has settled or is available: settlement is its own state.
### 15.2 Two decisions the reviewer will not accept as phrased

**S5 restriction recheck (replaces the wording of 14.3).** A recheck alone does not close the race (check, then a suspension commits, then the money moves). **Decision (recommended; P4, P5, P10 and the reviewer confirm): a money-moving (S5) operation takes `FOR SHARE` on the merchant's restriction state row, in category 23, after its own domain locks and before any outbox enqueue (27); `tenancy.apply_restriction` and `lift_restriction` take `FOR UPDATE` on the same row.** An operation that committed before the suspension makes the suspension wait; an operation that starts after sees the restriction. Ascending order holds for every S5 operation (payments 18, loans 20, investments 21, billing 19 then 23). The authorization point is therefore the moment the share lock is held, not an earlier request check. P10 states the exact row, the interaction with `assert_authority`'s lock-free read, and the cost (a suspension waits for in-flight money moves).
**Settled-share access.** The contract names: the one P10 function that calls it; how the billing subject is identified; how merchant ownership is derived (from the locked billing row, never from a caller value); which row is locked **before** the settled-share calculation; which role can execute each function in the chain; behaviour when settlement information is incomplete or unavailable: it returns `awaiting_settlement` or `unknown`, **never spendable funds from uncertainty**.
### 15.3 Reporting-lag lifecycle, validator, pins

**Reporting-lag item T.** A lifecycle: **`settled_unattributed` then `matched` then `resolved`**. P9 states: when it opens; how it is matched to a per-transaction report line; what happens when the report arrives late, with a conflicting amount, or never (a bound, then a finding); how it enters `sum S + U + T = A`; and how it differs from unmatched money U (U: money in the pool with no wallet; T: money known settled and already attributed to a wallet, awaiting the report line).
**Privilege control.** P15 produces **two artefacts**: the expected manifest (roles, memberships, schemas, tables, columns, functions, ownership, grants, default privileges) and an **effective-privilege validator** that compares the live database with it and fails on any missing required privilege **and** any excess one (PUBLIC, membership, dangerous attributes, schema create, table and column rights, function EXECUTE, default privileges, ownership; migrator, operator, API, worker, read-only and monitor identities). The manifest is not a hand-kept table: it is checked against the migrations, and P14 validates it against the effective database. **No pooler in the first release** is documented with its direct-connection assumptions, connection limits and deployment configuration. **Operator**: exact functions listed; no general customer-data access.
**Pin register.** Full SHA, exact path and last-change commit, planning-only or implementation-required, what change invalidates the pin and **which lane re-reviews it**. **Provenance is not compatibility approval**: a last-change commit does not show the content fits the current architecture; the reviewer still reads the dependency contract. The generated file states this.

### 15.4 Acceptance gates before the plans are called complete

1. All seven lane reports received, each with its exact head, the files changed, the dependencies reviewed, any unresolved conflict with another lane, whether the change is documentation-only or code-bearing, and the tests and evidence needed for acceptance. 2. Cross-phase contracts reconciled (P9/P10 settlement and billing; P10 with P4/P5 restrictions; P11/P12 scheduling; P12/P15 outbox and runtime). 3. Security architecture reconciled (P15's matrix and manifest agree with the function contracts; P14's P-22 and P-24 use them). 4. Pin register validated. 5. The reviewer's consolidated fourth verdict, approving or rejecting each plan. 6. Only then code-bearing work, in small independently testable commits. **P-25 stays open until a demonstrated root cause, a fix and regression evidence; a later passing run closes nothing.** The four owner decisions and Paystack's reply stay open with the conservative defaults; an internal ledger movement is never described as a free Paystack account-to-account transfer.

## 16. Final-round reports (30 November 2026) and the parent's rulings

All seven lanes reported documents only, each head with 3 of 3 CI green and no re-runs. **Owner answers (30 November 2026, Mayowa Edward Fadahunsi):** P11 Q4 clarification "I go with your suggestions" = the loan charge is taken from the customer's **Collection wallet** (resolved: the form's own suggestion); the P12 form, ten answers "I go with your suggestions" (resolved, each question states its suggestion); the P13 form, the suggested options (P13 reports its question 6 still open). **Not resolved:** P11's cash-repayment-while-suspended form ("I go with what you recommend best", but the form marks no option as recommended: nothing is inferred, the strict refusal stands); P10's S11 form and P9's wallet-flow form, both blank.
**Found by the lanes beyond the orders.** P9 (by reading the code): **F-4** a fee equal to the gross gives a net of zero, `payments.record_event` raises and nothing catches it, so the event is re-claimed with no backoff and no finding (a net above the 10^13 kobo ceiling does the same); **F-5** at most one open `event` finding can exist system-wide and it names no event; **F-6** `FakeProvider` has no fee, so no fee defect can be caught through it; **F-7** two hostile rows overclaimed existing fee tests; **F-8** `record_event` posts with the server's `current_date`, not the WAT date. P15: every runtime labels its database connection `alphakolect-api`, so API and worker cannot be told apart in `pg_stat_activity`; one scheduler entry point can trigger any task, including a destructive one; four cross-lane conflicts (section 16.2).
### 16.1 Rulings on P9's findings (recommended; the reviewer confirms)

F-4 belongs to the fee correction: **a net below one kobo or above the table's ceiling is an invalid answer like an invalid fee: no credit, the event backs off, and a finding opens at once.** F-5 is proposed as a structural change in P9's plan (one finding per event, naming it). F-6: the fake provider gains the same required-fee distinction. F-7: corrected. **F-8: the ledger entry date for a deposit is the WAT date from `util.wat_date`** (decision X-2); P9 states it as a later code change with a boundary test.
**Settled-share lock order (P9 and P10 conflict).** P10 locks the wallet (18) before its billing row (19), so the merchant is not yet proven against a locked billing row when P9's calculation would run. **Ruling:** P10 takes its locks in ascending order, **wallet (18), then billing row (19), and only then calls `payments.check_settled_share`**, passing the merchant from the locked billing row; P9's function re-checks that the merchant owns the wallet row it already holds `FOR SHARE`. The function is never called before both locks are held. P9 and P10 write the same sentence.

### 16.2 Rulings on the four conflicts P15 found (F15)

1. **P12's scheduler allow-list names P11's maturity functions:** P12's current plan names `investments.list_due_maturities` (reviewed by the parent); `investments.mature_investment` must be listed by name in the same table (P12 confirms).
2. **`loans.verify_balances`:** P11 has it operator-only, P12 scheduler-called. **Ruling:** scheduler-called through `jobs.run_scheduled_task` (P12 orchestrates, P11 owns the logic); the operator role may read its findings but does not run it; P11 corrects its plan.
3. **`requeue`:** the register has it as an operator duty, P12 as an API-role platform-staff function (`platform.notifications.operate`). **Ruling:** one path, the API-role staff function, audited; **P15 removes it from the operator's list** unless P12 defines a separate operator function.
4. **System maturity and the restriction lock:** a maturing investment moves money for a business's customers: it is a business-effect job (category S8, defer while restricted) and its transaction takes `FOR SHARE` on the restriction row (category 23) after its category-21 locks, before any outbox enqueue. P11 states the footprint (21, then 23); P10's table lists it.
**Destructive scheduled tasks.** `jobs.run_scheduled_task` runs only tasks listed in an allow-list table that changes by reviewed migration; each row states whether it is destructive, its bound per run, and what gates a destructive run; retention purges are bounded and counted, and the audit purge stays an operator command. P12 writes the rows; P15's validator checks the table.
**Connection labels.** Each runtime sets its own `application_name` (API, payments runtime, platform runtime, migrator, operator, monitor); P15 adds this to the plan and the validator.

## 17. Reviewer's fourth verdict (30 November 2026): conditional architectural acceptance

The reviewer verified all seven reported baselines and the current PR #13 head `5b15a50`: three checks green on each exact SHA. **Conditional architectural acceptance; not blanket approval; no implementation, migration, provider operation or merge authorized.** Classes: P9 conditional (not implementation-ready); P10 conditional, substantial progress; P11 strong, conditional; P12 conditional, direction accepted; P13 conditional, safe foundation work only; P14 plan accepted, closure evidence outstanding; **P15 not approved for security sign-off**. Gates: all lanes corrected; P9/P10 contracts agree; P10/P4/P5 agree on the restriction authority and lock; P11/P12 agree on scheduler ownership and outcomes; P12/P15 agree on the runtime and privilege path; P15's matrix and manifest hold real function contracts; P14's closures have owners and evidence conditions; then one fresh consolidated review of the resulting exact heads.
### 17.1 P9: fee incidence, the reporting-lag item, and two decisions

**Fee incidence (reviewer's most important amendment).** `gross - fee = net credited` holds only if the provider deducts the fee from what is credited. Who bears the fee and how Paystack collects it is **not confirmed** (owner Q2, the provider's written reply). **Decision (recommended):** Option B stays the direction, with the canonical column names `gross_amount_minor` and `provider_fee_minor`, but **the table constraint `amount_minor = gross_amount_minor - provider_fee_minor` is not frozen until Paystack confirms the treatment.** P9 defines five distinct meanings: the amount received in the provider transaction; the fee charged; the amount settled to the merchant balance; the amount credited to the wallet; and who bears the fee, stored as a transaction attribute or as a reference to a versioned fee policy, so the books can say who actually paid it. Until confirmed the migration carries only the validity checks (whole non-negative units, fee not above gross, fully known or fully unknown).
**Reporting-lag item T.** `sum S + U + T = A` is a **reconciliation heuristic**: a residual inside the pending total is not thereby caused by those deposits. T stays **non-spendable**, is described as a **candidate residual** (the candidate wallets and possible transactions recorded, none claimed as matched), and other provider-side adjustments are named so they cannot be absorbed into T. The rule that S rises only when a report line matches stays.
**F-8.** Which instant gives the WAT date: **recommended: the provider's paid time (the business fact), falling back to the confirmation time only when the provider supplies none, the fallback recorded**; P9 states it and the boundary test. **Range ceiling:** the 10^13 kobo ceiling is accepted by **P6 as part of the shared money-range rule**, not decided inside P9.
**Late reversal** stays an open decision for the owner, P6 and the reviewer; no automatic negative balance or automatic reversal is introduced by assumption.
### 17.2 P10, P11, P12, P15 rulings

**P10: `billing.settle_merchant` and the restriction lock.** P10 lists no S5 operation of its own, yet `settle_merchant` moves money between the business and the platform. **Decision:** subscription settlement is an **intentional S7 exception** (an obligation to the platform; it is how a restriction ends), so it is not blocked by, and does not take `FOR SHARE` on, the restriction row; where it **raises or lifts** a restriction it takes `FOR UPDATE` on that row (category 23) after 19, which serializes it with any S5 operation. P10 writes this, with the reason and the test.
**Settled-share signature.** P10 uses P9's exact signature, `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint)` and P9's return columns, outcomes, owner and privilege path everywhere; every earlier description (including any `RETURNS text`) is removed; P15 repeats it.
**Runtimes.** P9's dependency contract still lets `alphakolect_worker` run the billing passes; the reviewer agrees with P10 and P15 that billing needs no Paystack credential and must not share that boundary. **Decision (recommended; the project lead confirms): three runtimes: payments (Paystack only), platform (relay, mail, storage), and core jobs (database only; billing, investment maturity, loan verification, retention purges, KYC scheduling).** The relay and mail runtime cannot start a financial scheduled task. P9, P12 and P15 update their tables to the same three.
**P11 and P12 scheduler.** `loans.verify_balances` is scheduler-called, writes `loans.balance_checks` and `loans.balance_findings`, and is **S7**; P12's catalog row is a **mutating** task and P15 lists the definer-only scheduler path and a **separate operator findings-read function**; the operator has no EXECUTE on it. `investments.mature_investment` has a fifth outcome, **`deferred_restricted`**, which P12 treats as a successful deferral (the investment stays active and is listed again after the lift). P15 replaces its statement that P12 has only a static CASE: P12's `jobs.task_catalog` holds reviewed-migration rows, a CASE-versus-rows test, destructive bounds and gates, and a recorded deletion count.
**P15 credentials.** The operator has **its own login and URL**; the migrator URL is never given to the operator; a named administrative procedure that truly needs the migrator is a separately controlled path. P15 moves `jobs.run_scheduled_task` (J5 to J7) to the core-jobs runtime. **P11 and P6:** P6 confirms accounts 2100 and 4300 and the `charge.loan_application` template for a charge taken at disbursement; the loan charge stays gated on that confirmation.
**P14.** The P-25 closure plan says two occurrences: update to three. P-26 (Q4) and P-28 (P12, P13 forms) are re-read against the current lane heads and corrected; P-27 (cash repayment) stays open.

## 18. Fifth-round reports and rulings (30 November 2026)

New findings: **F-9** (P9, by reading the adapter) a missing or unusable provider time silently becomes "now" with no record, and it feeds the deposit date: it is an invalid answer, no silent default; **F-10** (P9) no P9 operation is classified under the suspension rule yet; a deposit credit is inbound money and is never blocked by a restriction, waiting on P10's table; **P-30** (P14) eleven definer functions on `main` post to the ledger or create a payment order while P10's S5 inventory listed seven: P10 has now classified all eleven and published one billing function table (PR #14 section 23.20), and P14 verifies the list against the code; **PR-14** (P15) the operator's findings read returned merchant, customer and loan ids with amounts: **ruling: counts, codes and an opaque finding reference only; detail through the platform-staff path** (P11 revision 15 changes the return shape). The fee plan (P9) no longer freezes `amount_minor = gross - fee`: the migration carries validity checks only, with five meanings defined, a fee-bearer policy reference recommended for later, and `gross_amount_minor` and `provider_fee_minor` as the only new columns.
The decision that the fee-fix **code** needs the project lead's authorization stands, as does every prohibition in section 14.4.

## 19. Reviewer's fifth verdict (30 November 2026): two positive decisions and the correction order

Verified by the reviewer: three of three checks on all seven reported heads and on `f698c27`; no executable test for any new control exists yet. **Conditional approval; corrections required.** **Decided by the reviewer:** (1) the three-runtime architecture, with roles **`alphakolect_worker` (payments: Paystack API key only), `alphakolect_platform` (database, mail, storage) and `alphakolect_core_jobs` (database only)**; the API stays `alphakolect_app`; the platform runtime never runs `jobs.run_scheduled_task`; `alphakolect_operator` and `alphakolect_monitor` are proposed names until confirmed. (2) **P9 Option B is approved and its narrow code implementation is authorized on `feat/p9-paystack`** (project lead: delegated through this verdict and the standing instruction to take the recommended option): adapter validation, worker failure handling, the additive migration, the database function and finding changes, and the tests, **exercised only on disposable databases in GitHub Actions**. Not authorized: applying the migration to any shared or live database, real Paystack calls, wallets, deposits, payouts, tunnels, webhook registration, merge, deployment. **F-9 and F-10 are not included.**

### 19.1 Option B: exact scope

`gross_amount_minor` and `provider_fee_minor` are new, historical rows keep both **NULL** (nothing fabricated, no ledger entry touched), new rows carry both, validity ranges apply, **no `amount_minor = gross - fee` constraint** (not frozen), no claim that fee bearer or incidence is confirmed, **an explicit zero fee stays rejected until Paystack confirms**, and netting stays a provisional policy, not a confirmed Paystack rule. Tests required: missing, null, zero (rejected), negative, fractional, wrong type, unsafe value; fee above gross; credit outside range; invalid fee gives no credit and no receipt; the event stays retryable with **one** finding; duplicate delivery gives no duplicate finding or credit; a later valid answer credits once; historical rows unchanged; the fake provider obeys the same contract; the test that treats null and zero as equal is **replaced**.
### 19.2 The S5 inventory is not yet correct (P10), K9 stays deferred

The reviewer read the P8 SQL: `savings.record_collection` (an agent session; posts `collection.cash_recorded` against the agent cash and suspense accounts; no customer wallet share moves) looks like **S6 inbound cash bookkeeping**, not S5; `savings.cancel_collection` reverses that entry before approval (a correction, not a customer-money movement); `savings.approve_remittance` credits the customer's savings balance (S5 defensible, to be explained); `payments.classify_receipt` is marked S4 while the semantics file puts receipts under S6. Accepted: `savings.move_savings` S5; `ledger.post_manual_entry` and `ledger.reverse_entry` S5 conservatively pending P6; `payments.create_order` S5 when payouts are enabled; `payments.record_order` S7; `payments.record_event` S6; `payments.resolve_unmatched` S9; `billing.settle_merchant` S7. **P10 re-derives each classification from the function body with the evidence, P14 verifies it against the code, P-30 stays open.** Note for P10: the owner's Q13 blocks agents entirely, so an agent's `record_collection` is refused under a billing restriction whatever its label; the label decides only the lock, so say which rule applies.
**K1 to K9 (reviewer's position; domain owners still approve):** K1 to K3 accept in principle (P4: ownership, lifecycle, RLS, backfill; definer-only issuing-authority path, no caller-supplied authority); K4 accept (same signature, outcomes and precedence kept, all call sites tested); K5 accept (unclassified permissions fail closed); K6 in principle (P3 and P4 approve); K7 in principle once the S5 list is corrected, both race directions are tested and P-25 is resolved; K8 accept; **K9 deferred**.

### 19.3 Further corrections the reviewer ordered (P12, P11, P15, P14, parent)

**P12:** `loans.verify_balances` is represented three ways: the schedule row disabled, the catalog row mutating S7, and absent from the dispatcher list in section 20.2. One representation: the exact dispatcher list, the static CASE arm and the `jobs.task_catalog` row agree in both directions; the nightly schedule is enabled when its dependencies are approved; the run record is counts only; finding detail stays in P11's protected functions. **P11 and P15:** P11 revision 15 specifies `loans.read_balance_checks`, `loans.read_balance_findings` (opaque `finding_ref` and invariant code only) and `loans.read_balance_finding_detail` (platform staff, a dedicated permission, audited as sensitive); P15 still has the older shape (M-1, M-3 I5) and lacks the two functions and the `platform.loans.audit` permission: update against P11 `3993566`; the permission wording needs the owner's approval. P11 also labels revisions 12 to 15 as 1 December 2026 while the head update is 30 November: correct the dates or explain.
**P15:** (a) the matrix and manifest still say the migrator runs the audit purge from the operator machine: replace it with a **narrow migrator-owned audit-purge function or wrapper the operator role may execute**, or define a separate elevated identity and its scope; the migrator is for migrations only; (b) B10 still says P9 and P10 disagree on the settled-share return type: update to the agreed structured signature and list the open items accurately (source, merchant derivation, lock order, four outcomes, no login-role EXECUTE); (c) the manifest's task-catalog section lists names only, not the expected `internal_function`, `kind`, `destructive`, `max_per_run`, `gate`, `restriction_class`, `owner` and `enabled`, and lists `loans.verify_balances` twice; (d) the validator treats `PUBLIC` as an ordinary role: **PUBLIC is a pseudo-role: check the ACL entries where the grantee is 0** on functions, tables, schemas and the database, use effective-privilege checks for real roles, do not require PUBLIC to log in, and add tests that catch a PUBLIC grant and a direct role grant; (e) credentials: P9's contract says the payments runtime holds the Paystack key and webhook signing secret, P15 says the API holds both: the API needs only what verifies a webhook signature (a **verification-only interface**; if Paystack's legacy format needs the secret key for the HMAC, document that use), the payments worker needs the API key and not the signing secret; (f) role names per section 19.
**P14:** the P-25 closure plan's opening says three occurrences but its preservation list names only the first two runs: preserve all three (runs 46228214842, 46232889157, 46333979776); P-22, P-24, P-25 stay open; P-30 stays open until the classification register is corrected and the code-derived test checks it.
**Parent (done in this round):** the integration plan said the P9 migration carries the incidence constraint after Paystack confirms; it now says Option B adds the validity-checked columns before the reply and any policy-specific constraint only after Paystack confirms and the reviewer approves; the pin register is a **provenance index** (it drops the generic Type column and links each lane's own classification; invalidation event and re-review owner live in the relying lane's table). P9 removes its stale statement that the merchant must come from the caller's session or order and never from an argument, and P10 removes its corresponding "unresolved difference" text.
