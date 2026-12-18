# D0 · Shared billing-restriction enforcement

**Status: proposed for P10, P4 and P5 owner review.** D0 settles the interface and ownership before coding. The proposed signatures, grants, migration sequence and implementation base require written approval. A later implementation requires independent review and explicit project-lead authorization. P-25 remains open at 53/50 qualifying attempts. Slice A and P14 WP-5/WP-6 remain blocked. Real-money execution stays disabled.

## Exact base candidate

Start the future dependency PR from [`main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829`](https://github.com/paxalpha/alphakolect_web/commit/bc6d2f96b94083497c33be42c5c5f44946b6b829), subject to project-lead approval. Its Git tree is `c2f4e81de55aff73662537062b8cb173c0d77292` and its 60-migration tree is `b7ff5dca704e7ab90a11a598bcc2cba2f4375253`, ending at `20261207000100_second_factor_reset`. It includes the merged P-25 isolation fix, `identity.session_authority`, `tenancy.assert_authority` and the existing lock plan and analysis blobs `41304c583003262e9eadf41e62bb7fda1dc64ac2` and `f7b916f2f2e289cb97b22eece0cedcccb602de69`. The restriction tables, writers and evaluator are absent from its executable sources.

The design inputs are [P10 #14 at `93538aca7ef3c5420f7c49ba3be07cae895f4c47`](https://github.com/paxalpha/alphakolect_web/tree/93538aca7ef3c5420f7c49ba3be07cae895f4c47), P4 tenancy at `a219a1ef380ad52bc4c791be510b3b032c67d298`, and P5 authorization and audit at `e88720ec33f24a9fcd227bbc12483babb72dd874`. The existing [P11 E-6 record](https://github.com/paxalpha/alphakolect_web/blob/bd952035f2bd9386f61c1573c58926483ce33942/docs/architecture/P11_SLICE_A_GATE_EVIDENCE.md#p10p4p5-s3s4-enforcement-dependency) describes the downstream requirement. The dependency starts from the selected foundation plus a reviewed forward migration sequence. The planning branches supply design evidence. The exact successor for P11 will be determined after the dependency is accepted and authorized to land.

## Ownership and state

| Owner | Proposed accountability |
| --- | --- |
| P10 billing | Own which billing causes and operation categories restrict a merchant, which trusted billing transition issues or lifts a restriction, and the billing-specific HTTP response. Use synthetic events for the dependency rehearsal. |
| P4 tenancy, with the merchant-signup owner | Own `tenancy.restrictions`, the one-row-per-merchant `tenancy.restriction_state`, category 23, lifecycle writers and the backfill and signup invariant. Preserve the existing tenant lifecycle and sessions. |
| P5 authority and audit | Own the permission category, read/write admission, refusal precedence, runtime grants, audit catalogue and lock enforcement. Verify parity among the API, registry and protected database calls. |
| P11 | Consume the accepted contract for the eight E-4 operations after E-6 and all other entry gates close. |

`tenancy.restrictions` records the restriction ID, merchant, type, issuing authority, blocked scope, effective and lifecycle timestamps, transition references and audit IDs. Billing restrictions remain active until explicitly lifted. The design reserves expiry for separately approved types. The billing path preserves records and decisions for other restriction types. `tenancy.restriction_state` has a merchant primary key, a monotonic `version` and a summary of blocked categories across active restrictions. Backfill it for existing merchants and create it in the merchant-creation transaction before enforcement becomes available. Tenancy state drives authorization. A billing lifecycle flag records cause and moves in the same transaction when a billing transition supplies one.

## Proposed interfaces

The following SQL signatures are review proposals. The evaluator serves both admission paths. The operation's permission and classification come from server-owned catalogue data. Protected functions bind a known operation and permission. Request inputs cannot select a category, merchant or issuing authority to broaden access.

| Function | Proposed contract |
| --- | --- |
| `tenancy.apply_restriction(p_merchant_id uuid, p_source_ref uuid, p_expected_version bigint)` | Return an outcome, restriction ID and resulting version. The initial path is billing-only. Its owning definer derives the merchant, authority and scope from an approved billing transition. Apply at most one active billing restriction per merchant. |
| `tenancy.lift_restriction(p_merchant_id uuid, p_restriction_id uuid, p_source_ref uuid, p_expected_version bigint)` | Return the same fields. Lift only the named billing restriction for the same merchant and authority. A stale request cannot lift a later restriction. |
| `tenancy.is_category_blocked(p_merchant_id uuid, p_category text) RETURNS boolean` | A stable internal evaluator that reads the summary without a row lock. Resolve recognized categories against the authoritative state. An unknown category or missing state yields a denial. An unclassified operation is refused during restriction. |
| `tenancy.assert_authority(p_session_id uuid, p_permission text) RETURNS text` | Keep the existing signature and authority rechecks. For catalogued permissions, preserve outcome precedence `unauthenticated`, `forbidden`, `restricted`, then `ok`. Resolve the category from the permission catalogue and apply the evaluator before returning `ok`. S4 entry points refuse every non-`ok` outcome before the first protected mutation. |
| `tenancy.check_read_authority(p_session_id uuid, p_permission text) RETURNS text` | Proposed S3 companion. Use lock-free session authority and the same evaluator, with the same outcome precedence. Protected readers evaluate authorization and read tenant- and branch-scoped data within a single statement snapshot. The route wrapper translates a refused outcome and returns no protected rows. |

### D0-01 · Shared S3 read path for P4/P5 approval

Propose `tenancy.check_read_authority` as an internal S3 adapter. It resolves the current session, tenant, role permissions and branch through `identity.session_authority`, whose permission resolution is shared with the S4 path. After session and permission checks, it uses the same permission-to-category lookup and `tenancy.is_category_blocked` decision as `tenancy.assert_authority`. The two entry paths differ in lock acquisition, with one restriction policy. S3 takes no authority or category 23 row locks and never calls the write-time lock recheck.

Each exposed S3 database function binds its reviewed permission, obtains the decision and reads its tenant- and branch-scoped data in **one PostgreSQL statement snapshot**. The proposed contract returns a distinct authorization outcome even for an empty successful list. A refusal returns no resource rows. The API calls that protected function and maps its outcome. The registry declares the matching operation class. A separate API preflight has no authority to release data from a later query. Only the reviewed resource functions have app execute grants, and direct calls to them must enforce the same decision.

Acceptance must prove `unauthenticated`, `forbidden`, `restricted` and `ok` precedence, the distinction between an empty result and a refusal, tenant and branch scope, and refusal of unclassified operations during restriction. In two sessions, pause a protected read after its statement snapshot is established and commit the restriction. That read may complete under TA-12. A fresh protected statement started after the commit must refuse. Also prove that a protected read can make its decision while the category 23 writer lock is held and that API, database and registry results agree. The exact resource-function inventory and refusal envelope still need owner approval.

### D0-02 and D0-03 · Trusted source binding and replay for P10/P4/P5 approval

Propose a durable P10-owned transition record as the source of authority. Its immutable binding records the issuing authority, source reference, merchant, billing restriction type, apply/lift action, approved category scope, expected version and, on lift, the exact restriction ID. A trusted billing path establishes the record. The synthetic issuer exists only in the isolated test harness. The source UUID is a lookup reference. Current eligibility applies to fresh transitions only.

The authorized outer definer resolves and locks the source by its trusted issuer and reference, without filtering by current eligibility. It uses the reviewed billing-domain footprint before taking the bound merchant's category 23 state lock, with all earlier authority and merchant locks already acquired. The tenancy writer revalidates the source via the reviewed internal caller path under the held locks, without new waits. The caller graph must name the owner and allowed entry points. App, worker, operator and public direct execution remains denied.

Under the held locks, use this order for apply and lift:

1. Validate the immutable source binding against the request, including its original expected version. Refuse a missing, invalid or mismatched source before returning any result.
2. Look up the durable result keyed by `(issuing_authority, source_ref)`. Return an identical committed result even if the source has completed and the current state version has advanced. A replay adds no mutation or success audit.
3. For a fresh transition, require current source eligibility and compare the bound expected version with the current state version. Refuse a stale request or duplicate active billing restriction. A lift addresses only its bound restriction ID. Recompute the summary from the remaining active restrictions so lifting billing preserves unrelated restrictions. Commit the restriction record, summary, issuing lifecycle fact where applicable, durable result and success audit together. A failed audit write rolls back the transition.

Acceptance must exercise a lost-response retry after the version advances, conflicting merchant/action/target reuse, a missing or ineligible source, stale fresh requests, concurrent apply and lift, and audit rollback. Verify that lifting billing leaves another active restriction effective and that direct function calls cannot manufacture a trusted source. P10/P4/P5 still need to approve the source table, its eligible states, the trusted caller graph, the outcome signatures and the final lock footprint.

### Registry, refusals and grants

- Match each protected registry operation’s classification to the bound permission. Before enabling enforcement, inventory affected readers and writers, backfill their reviewed classifications and prove parity. Reject an unknown or mismatched operation at registration or admission. A new category needs explicit review before it can be available during restriction.
- Preserve existing session and permission refusals. For an otherwise authorized merchant owner or staff member, propose translating a database billing restriction to the planned `402 SUBSCRIPTION_SUSPENDED` outcome with no protected resource data. P10/P5 must agree the exact response schema and whether the restricted-only foundation ships a minimal envelope. Any amount-owed or wallet details remain gated on their approved P10 reads. Preserve tenant and branch scope and current refusal behavior for other audiences. Billing exceptions apply only to billing restrictions.
- Own internal helpers through the migrator's definer context, pin the search path, qualify references and revoke public execution. App, worker, operator and readonly roles get no direct restriction table access or direct execute on lifecycle writers, the evaluator or internal admission routines. Grant app execute only to reviewed session-bound resource entry points. Inventory the allowed definer callers of apply/lift. Migrator ownership alone cannot distinguish two same-owner callers, so the caller inventory and direct-call denial tests are required review evidence. A synthetic issuer runs only in the isolated test harness.

## Lock order and timing

1. The issuing definer entry point takes the existing authority and merchant locks at their established category positions. If a later approved billing caller also holds billing-domain rows, acquire them at category 19. Acquire the merchant's `tenancy.restriction_state` row at category 23 with `FOR NO KEY UPDATE` before changing any restriction state. Within one category, use the established sorted, deduplicated acquisition rule. Nested writers reassert already-held locks with `NOWAIT` and take no new waiting locks. Record any contested index insert in the guard footprint. The prerequisite adds no financial posting or outbox caller.
2. S4 keeps its existing authority and resource lock order. The restriction read inside `assert_authority` takes no category 23 row lock. The protected function checks after acquiring its footprint and before writing. An operation admitted before the restriction commits may complete. A check after the commit must refuse. Run both cases with two connections at the supported `READ COMMITTED` isolation level.
3. S3 uses one protected read statement and a lock-free decision in the same snapshot. Establish the snapshot before or after restriction commit in separate two-connection cases and verify the expected admission or refusal. Show that holding the category 23 writer lock does not block this read on that row. A later operation checks again. The stronger S5 permit-point lock is outside this prerequisite.

## Landing order and acceptance

1. Obtain P10/P4/P5 approval of the interface, owner-bound writers, registry inventory, lock model and migration ownership. The project lead names the exact base and separately authorizes the dependency implementation. Keep its implementation PR separate from P11.
2. Apply existing migrations, then add tenant-owned tables, RLS and deny-by-default privileges, backfill state, and enforce the merchant-creation invariant. Add the lifecycle and audit catalogue and guarded issuer path after their state dependencies. Apply permission-category data and shared evaluation before enabling the protected read/write paths and matching registry metadata. Use an ordered, reviewed cutover so restriction activation cannot precede coverage of affected operations.
3. On the exact dependency PR head, prove apply/lift isolation, idempotency and audit rollback; all authority outcomes and unknown-operation refusal; direct app-role function refusal under active restriction; API/database/registry parity; the S3/S4 timing cases; and app, worker, operator and public grant denial. Verify unchanged ledger balances and journals, the combined lock catalogue and CI, Chromium E2E and Operations. Separately record fresh install, seeded upgrade, interrupted migration and restore, and application rollback preserving committed restriction and audit records. Record database version, tested commit and tree, migrations and catalogue hashes, and workflow outcomes.
4. Keep the dependency PR draft and unmerged pending independent acceptance and separate landing authorization. After landing, re-pin P11 to the verified successor, recheck ancestry, migration order, combined catalogue and recovery, then return to P11's open gates. This work includes no P11 routes, charges, provider operations, wallets, transfers, payouts, production migration or deployment.

## D0 owner-decision record

The independent verdict on `3730cce08323555949048f76296aa55215efd4cc` accepts the brief for owner review. All eight decisions remain pending. For each decision, record the named owner, date, reviewed SHA, and link to the written response. Record whether the proposal is approved, rejected, needs further investigation, or is deferred. Include the replacement decision when rejected and the blocking follow-up when deferred or under investigation.

| ID | Decision owners | Written decision needed | Status |
| --- | --- | --- | --- |
| D0-01 | P4/P5, with P10 for the billing response | Approve the single-statement S3 entry point, exact SQL result shape distinguishing empty success from refusal, protected-reader inventory, and API refusal envelope. | Pending |
| D0-02 | P10/P4/P5 | Approve immutable source binding, eligible source states, apply/lift signatures, and how the trusted billing issuer proves the merchant and transition. | Pending |
| D0-03 | P10/P4/P5 | Confirm the order: validate the immutable binding, return an identical committed result, then require current eligibility and version only for a fresh transition. Define conflict and stale-request outcomes. | Pending |
| D0-04 | P4/P10 | Approve how the summary represents all active restrictions, preserves other restrictions on billing lift, and detects and reconciles drift. | Pending |
| D0-05 | P10/P5 | Approve the protected-operation inventory, S4 authority integration and refusal precedence, unclassified-operation denial, and which scheduled-job checks are included or deferred. | Pending |
| D0-06 | P10/P4/P5 | P10 approves the billing issuer and its permitted callers. P4 approves tenancy lifecycle writers and state ownership. P5 approves authority, grants, definer boundaries, and direct-call denial. | Pending |
| D0-07 | P4/P5/P10 | Approve exact lock modes and footprints through category 23, index contention, backfill and signup invariants, and cutover after enforcement coverage is complete. | Pending |
| D0-08 | Project lead and independent reviewer | Confirm migration ownership and dependency landing order, review the reconciled contract, and record project-lead approval of the exact implementation base. Record authorization to code separately. | Pending |

### Delegated owner direction

The owner representative delegated selection of the recommended decisions in writing on 18 December 2026, following review of `5be6b128880658b757ea53949ac89b876637f228`. The selections below fix the owner-side policy and give the technical owners a concrete proposal to review. The written-response table records their actual dispositions when received. Independent design acceptance and project-lead authorization remain separate.

| ID | Owner direction and recommended design for review |
| --- | --- |
| D0-01 | Keep the protected S3 read and decision in one statement snapshot. Recommend one typed envelope per call with `outcome` and `items`: success always carries the collection, including `[]` for no matches, and a refusal carries `null`. Select a minimal `402 SUBSCRIPTION_SUSPENDED` response for an otherwise authorized owner or staff member under a billing restriction. The foundation omits balances, invoices, and wallet details from that response. P4/P5 still verify the result shape, reader inventory and scope enforcement. |
| D0-02, D0-03 | Select the trusted P10 transition as the sole billing source. Use synthetic transitions for the dependency. Require immutable source binding and the exact lift target, then replay a matching committed result before checking fresh eligibility or version. Refuse conflicting source reuse. The technical owners still settle the actual eligible states, signatures and caller graph. |
| D0-04 | Recompute the blocked-category union from every remaining active restriction in the same transaction as apply or lift. Lifting billing preserves unrelated restrictions. Require drift detection and a reviewed reconciliation path before cutover. |
| D0-05 | Keep affected reads, writes and jobs under the same policy. Before activation, inventory and classify all reachable operations. An affected scheduled job must enforce its category at the agreed job and business-step boundaries or stay disabled. Defer new billing jobs and preserve existing approved category distinctions. |
| D0-06, D0-07 | Keep lifecycle writers internal, require an explicit trusted caller graph and direct-call denial tests, and retain the proposed lower-category locks before the category 23 writer lock. Keep S3 free of row-lock waits. Activate enforcement only after backfill, signup, coverage and grant checks pass. P4/P5/P10 still verify the exact footprints and contention behavior. |
| D0-08 | Retain `bc6d2f96b94083497c33be42c5c5f44946b6b829` as the recommended dependency base candidate. Use a separate dependency PR after technical reconciliation, second independent review and explicit project-lead approval of the exact base and coding scope. |

### Written responses

Add a row per responding owner when a decision needs multiple sign-offs. Record only dispositions supported by a written response.

| ID | Responding owner | Reviewed SHA | Disposition | Decision date | Written response | Replacement or blocker |
| --- | --- | --- | --- | --- | --- | --- |
| D0-01 | — | — | Pending | — | — | — |
| D0-02 | — | — | Pending | — | — | — |
| D0-03 | — | — | Pending | — | — | — |
| D0-04 | — | — | Pending | — | — | — |
| D0-05 | — | — | Pending | — | — | — |
| D0-06 | — | — | Pending | — | — | — |
| D0-07 | — | — | Pending | — | — | — |
| D0-08 | — | — | Pending | — | — | — |

Design sources are the [P10 compatibility analysis](https://github.com/paxalpha/alphakolect_web/blob/93538aca7ef3c5420f7c49ba3be07cae895f4c47/docs/architecture/P10_RESTRICTION_COMPATIBILITY.md), [P10 suspension semantics](https://github.com/paxalpha/alphakolect_web/blob/93538aca7ef3c5420f7c49ba3be07cae895f4c47/docs/architecture/SUSPENSION_SEMANTICS.md), and [P10 rev 9](https://github.com/paxalpha/alphakolect_web/blob/93538aca7ef3c5420f7c49ba3be07cae895f4c47/docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md). The existing lock shapes follow the [P5 authority migration](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/packages/db/prisma/migrations/20261013000600_assert_authority/migration.sql).
