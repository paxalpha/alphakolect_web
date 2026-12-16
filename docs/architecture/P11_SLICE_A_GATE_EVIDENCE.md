# P11 Slice A gate evidence

**Disposition: blocked.** The six entry conditions in [P11 §31.3](P11_IMPLEMENTATION_PLAN.md#313-the-first-implementation-slice-and-its-entry-conditions) are cumulative. The [dependency pins](P11_DEPENDENCY_PINS.md) identify the 16 December 2026 snapshot. Slice A covers loan products and applications through rejection or cancellation. Real-money execution remains disabled.

| Gate | Evidence at the reconciliation snapshot | What closes the gate |
| --- | --- | --- |
| E-1 · Independent review | Draft [PR #15](https://github.com/paxalpha/alphakolect_web/pull/15) held the pre-update planning head `beac8739a938c3af87ecee4d50194dcbdc13a79b`. Its checks passed; independent plan acceptance and disposition of findings are outstanding. | Record the independent verdict and disposition of findings for the exact reconciled plan. |
| E-2 · Project lead authorization | The current instruction authorizes plan reconciliation and explicitly keeps Slice A blocked. | Explicit authorization to start Slice A after the gate evidence has been reviewed. |
| E-3 · Owner review of catalogue wording | **Satisfied for the Slice A design.** The owner approved all four descriptions below and chose `merchant.loans.reject` for rejection only. Signed [Q14](../business/P11_OWNER_LOANS_INVESTMENTS.md#q14-the-permissions) supplies the staff grant model. | Decision recorded below. The implementation must verify each permission independently after authorization. |
| E-4 · P10 suspension classification | **Satisfied for the Slice A design.** The eight classifications below are approved under the [pinned P10 suspension semantics](https://github.com/paxalpha/alphakolect_web/blob/93538aca7ef3c5420f7c49ba3be07cae895f4c47/docs/architecture/SUSPENSION_SEMANTICS.md). S3 and S4 are both refused during billing restriction. | Decision recorded below. Enforcement and refusal behavior require executable verification after implementation is authorized. |
| E-5a · Category 20 design and P-25 | The project lead approved the two-stage sequence. The [P14 register](https://github.com/paxalpha/alphakolect_web/blob/6225a7dc6ad10b2c97af049995637f5c74483c09/docs/validation/PROBLEMS_LOG.md) records 53/50 qualifying attempts without a recurrence. The accepted [local rehearsal](https://github.com/paxalpha/alphakolect_web/blob/6225a7dc6ad10b2c97af049995637f5c74483c09/docs/validation/P25_LOCK_CATALOGUE_EVIDENCE.md#combined-local-rehearsal) covers WAT, settlement and platform grants. P-25 remains open. | Independently approve the category 20 design against the approved-base catalogue and independently review P-25. Record closure or explicit risk acceptance from the responsible owner before implementation. |
| E-6 · Named implementation base | Propose `main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829`, with the ancestry, migration order and recovery plan below. | Approve the exact base and dependency order, resolve the billing-restriction runtime dependency, and record clean install, upgrade and recovery evidence on the approved candidate. |

## Scope for future authorization

Slice A covers loan product creation, reads, rename and archive (product financial terms remain immutable), and loan application creation, reads, lists, cancellation and rejection. It includes tenant relationships and isolation, RLS, composite foreign keys and constraints, protected writes, permissions, audit, contracts, applicable idempotency, and migration, recovery and regression evidence. Loan approval fixing terms, interest calculation or posting, repayment schedules or processing, disbursement, reversals, write-offs, investment funding or redemption, wallet or bank payouts and live-wallet transactions lie outside this slice.

Documentation checks on pre-update head `beac8739a938c3af87ecee4d50194dcbdc13a79b` passed [CI 49701299358](https://github.com/paxalpha/alphakolect_web/actions/runs/49701299358), [Chromium E2E 49701299463](https://github.com/paxalpha/alphakolect_web/actions/runs/49701299463) and [Operations 49701299454](https://github.com/paxalpha/alphakolect_web/actions/runs/49701299454). Documentation review, implementation authorization and acceptance, combined integration acceptance, and production readiness each require their own evidence and decision.

## E-3 · Approved Slice A catalogue wording

| Permission | Approved wording |
| --- | --- |
| `merchant.loans.read` | View loan products and loan applications you have access to. |
| `merchant.loans.manage` | Create, rename and archive loan products. |
| `merchant.loans.apply` | Record or cancel a loan application for a customer. |
| `merchant.loans.reject` | Reject a loan application. |

The owner approved these four descriptions for Slice A and selected the rejection-specific identifier. `merchant.loans.reject` authorizes only rejection of an application in the customer's permitted branch, with a required reason. Loan approval that fixes terms belongs to Slice B under its own proposed authority. The E-3 approval covers the permission design.

## E-4 · Approved Slice A suspension classification

The eight Slice A classifications and their billing-restriction refusal behavior are approved. All paths below are relative to `/v1/merchant`. The permission and resource scope apply independently of the billing restriction. Approval covers the policy for these operations only.

| Operation | Permission | Scope | P10 class |
| --- | --- | --- | --- |
| GET `/loan-products` | `merchant.loans.read` | Merchant-wide | S3 |
| POST `/loan-products` | `merchant.loans.manage` | Merchant-wide | S4 |
| PATCH `/loan-products/{productId}` | `merchant.loans.manage` | Merchant-wide, rename or archive | S4 |
| GET `/loan-applications` | `merchant.loans.read` | Permitted customer branches only | S3 |
| GET `/loan-applications/{applicationId}` | `merchant.loans.read` | Application customer's branch | S3 |
| POST `/loan-applications` | `merchant.loans.apply` | Customer's branch, idempotent create | S4 |
| POST `/loan-applications/{applicationId}/cancellation` | `merchant.loans.apply` | Application customer's branch | S4 |
| POST `/loan-applications/{applicationId}/rejection` | `merchant.loans.reject` | Application customer's branch, reason required | S4 |

The authorized implementation must exercise both normal and restricted behavior for each route, including branch and tenant scope, restricted reads, and refused writes leaving product and application state intact. Apply the audit contract independently.

## E-5 · Category 20 design and executable verification

- **E-5a · Before implementation.** Record independent approval of the proposed resource and operation footprints for `loans.products` and `loans.applications`, lock order and expected waits against the selected base, runtime and definer privilege boundaries, and the Slice A accounting boundary. Verify the relevant existing combined catalogue on the approved base. Independently review the P-25 package and record closure or explicit owner risk acceptance. Approval of the two-stage sequence leaves this design and risk disposition pending. E-2 still requires explicit implementation authorization after the entry conditions are satisfied.
- **E-5b · Before Slice A acceptance.** On the exact future implementation PR head, verify the installed category 20 table mappings and functions, function classifications, runtime grants, public-execution denial, and expected waits with the existing catalogue. Run the combined database lock-order guard and API transaction-class checks, with focused concurrency, tenant and branch scope, audit atomicity and accounting-boundary regressions. Record the tested checkout, catalogue and workflow results. These executable checks apply to implementation acceptance after authorization.

### E-5a design for independent review

**Scope and evidence.** Reserve category 20 for `loans.products` and `loans.applications` in Slice A. The reservation comes from the [cross-phase plan](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md#1-dependencies-that-must-exist-before-a-caller-is-built). The proposed waits below apply P5's [L1–L6 lock rules](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/architecture/P5_IMPLEMENTATION_PLAN.md) and use the [existing savings, authority and idempotency footprints](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/packages/db/test/support/lock-plan.ts) as comparisons. The [P14 rehearsal](https://github.com/paxalpha/alphakolect_web/blob/6225a7dc6ad10b2c97af049995637f5c74483c09/docs/validation/P25_LOCK_CATALOGUE_EVIDENCE.md#combined-local-rehearsal) contains no executable category 20 coverage. The implementation base still needs approval under E-6.

#### Lock order and expected waits

`S` means `FOR SHARE`, `NKU` means `FOR NO KEY UPDATE`, and `+20` means a contested insert. For writes, take merchant `2:S`, actor membership `A3:NKU`, applicable role `7:S`, and branch rows `8:S` where the customer scope requires them. At category 12, take the application creation claim when using the existing idempotency protocol. Then take customer `16:S` for customer-bound writes, followed by the necessary category 20 rows. Resolve row identities without locks, acquire rows in ascending category and primary-key order with the established sorted helpers where needed, then re-check authority, customer branch and operation preconditions under the full footprint. Nested definer helpers reassert already-held rows with `NOWAIT`. Contested inserts follow acquisition of the full footprint.

| Operation | Proposed waits after the authority prefix | Contention and re-check |
|---|---|---|
| List products, list applications, read application | No waiting row locks | Validate the merchant session and read permission. Apply the customer's branch scope within the application query and enforce the approved S3 refusal during billing restriction. |
| Create product | `+20` on the active merchant/name key | Concurrent use of the same active name resolves at the unique index. |
| Rename or archive product | Product `20:NKU` | Re-check the product under its row lock. Rename may also wait on the target active-name key. Archive competes with the product share lock held by new applications. |
| Create application | Claim `12:NKU`, customer `16:S`, product `20:S`, then `+20` | Re-check customer eligibility, scope, product status and requested bounds. Same-key retries reuse the original result under the existing claim protocol. The one-pending-per-customer index arbitrates different keys. |
| Cancel or reject application | Customer `16:S`, application `20:NKU` | Serialize competing terminal actions and re-check `pending`. Record the required rejection reason. Neither action writes or locks the product row. |

The proposed category 12 path follows the [existing idempotency contract](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/packages/db/prisma/migrations/20261023000200_ledger_posting/migration.sql). Claim creation and release use their own transactions. Inside the write, re-check the fingerprint and current permission, complete the held claim atomically with application creation and its audit event, and apply the same authorization and scope to a replay. Test the lost-response and concurrent-duplicate cases under E-5b.

The reviewer should confirm the active-name key wait for rename, including its interaction with concurrent create and archive. A held product row alone does not establish that a unique-index wait is safe. Require an explicit contention model and two-connection evidence. Also verify P5 L2 for composite FKs, including that parent key changes or deletes cannot introduce unplanned waits. Verify any restriction-state waits against the approved base under E-5 and bring any required footprint change back for review.

#### Grants and accounting boundaries

- **Authority.** Give `alphakolect_app` execute only on the approved merchant-session entry functions. Migrator-owned definers pin their search path to `pg_catalog, pg_temp`, use schema-qualified references, and check the database permission and tenant context. Application operations enforce the customer's current branch. RLS and composite tenant keys protect both tables. Runtime roles have no direct table grants, `PUBLIC` has no execute, and inner helpers have no runtime execute grants. Slice A adds no agent, customer, platform, worker or operator execution path. The four E-3 permissions above define the approved capability boundary.
- **Accounting.** Product terms, including `charge_minor`, and requested amounts are stored data. Creation, cancellation and rejection produce domain state and atomic audit records only, with the idempotency record where required. They never lock or update ledger projections, post a journal entry, move wallet or savings balances, charge a fee, recognize interest, enqueue a financial event or call a provider. Preserve the required reason in the application record and keep free-text notes and reasons out of audit payloads under §7.3.
- **Disposition.** The independent reviewer still needs to approve this design against the named base. P-25 remains open at 53/50, and approved-base catalogue verification and risk disposition remain pending. Installed grants, functions and actual waits remain E-5b evidence. Slice A and WP-5/WP-6 remain blocked, with real-money execution disabled.

### Existing evidence

- **Local run.** At commit `25fcd600597946cf6650931ae4c4e3d056d5a2ce` (tree `627bbbdd7c4c5cbbd4ee4e0daecf2a1f4822363c`), `pnpm --filter @alphakolect/db exec vitest run test/lock-order-guard.test.ts` passed **1 file, 41 tests** with disposable PostgreSQL 16 on loopback. The lock-analysis blob was `b013aa2ca72d2e0b261b9ff3fc35a31c9762a2e0` and the lock-plan blob was `72430fdf6a0055053befb0fc75c8d2db8ea381da`.
- **Inventory check.** The executable table map in `packages/db/test/support/lock-analysis.ts` on the tested tree ends with P9 at category 18. Static inspection of both guard catalogue files at the pinned P9, P10 billing, WAT, P12, P15 and full-app heads also found no category 20 mapping or executable P11 product/application footprints. The [cross-phase integration proposal §1](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md#1-dependencies-that-must-exist-before-a-caller-is-built) reserves 20 and 21 for P11. Slice A would register `loans.products` and `loans.applications` at category 20. The later loan table lies outside its inventory. The clean result covers the implemented catalogue.
- **Independent CI evidence.** [CI run 49655848547](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848547) succeeded for full-app head `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182`. Its guard catalogue differs from #15's starting catalogue (lock-analysis `f7b916f2f2e289cb97b22eece0cedcccb602de69`, lock-plan `41304c583003262e9eadf41e62bb7fda1dc64ac2`). P14 has counted it among the 53 qualifying attempts. Draft #51's platform-grants catalogue is a separate tested revision. The full-app tree has no combined proof with WAT, settlement and platform grants together, and the P11 footprints remain to be verified.

## E-6 · Ancestry and migration order

### Proposed base for review

Propose [`main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829`](https://github.com/paxalpha/alphakolect_web/commit/bc6d2f96b94083497c33be42c5c5f44946b6b829), tree `c2f4e81de55aff73662537062b8cb173c0d77292`, as the Slice A starting point. It contains the merged P-25 isolation fix from #24 and the established identity, session authority, permission, audit and customer foundations. The full-app draft #43 at `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` descends from this main commit by 109 commits. The two trees have the same migration tree (`b7ff5dca704e7ab90a11a598bcc2cba2f4375253`), lock guard catalogue, shared contracts and API source. Choose main so Slice A can be reviewed independently of draft #43. The local combined rehearsal remains supporting evidence under E-5a.

The pre-proposal #15 head `b7cd0c0380c7fb20c1666675fe7f363bd2e84e7f` shares common ancestor `cc6d387087a38961da72d3f2edb33f24bc16d32d` with both trees. With #15 on the left, the ahead/behind counts are `85 288` against main and `85 397` against #43. The proposed future implementation branch would start at the approved exact base after authorization. #15 remains the planning PR.

Both candidates lack an installed P10 billing-restriction enforcement path for the approved S3/S4 behavior. The approval in E-4 fixes the policy. Before approving the implementation base, confirm the P10 enforcement dependency and the order in which it will land. If its runtime must land first, re-pin to the exact successor SHA and recheck the combined catalogue, ancestry and migration sequence. Category 20 design verification and independent P-25 disposition remain E-5a requirements.

### Migration and recovery plan

1. **Establish the baseline.** Bootstrap roles and the empty database with the repository harness, then deploy the 60 existing migrations as `alphakolect_migrator` through `20261207000100_second_factor_reset`. They include the P5 permission catalogue and session authority, P6 idempotency and ledger foundations, and P7 customer tables and functions. Run the fresh install on a disposable PostgreSQL database. For the upgrade path, seed a separate baseline with synthetic tenant, branch, customer, audit and ledger data before applying any proposed changes.
2. **Apply dependencies before callers.** Once the base and P10 dependency order are approved, append the Slice A migrations after the final upstream migration. First add the product and application structures, composite keys, constraints, immutable terms and RLS, with direct runtime table access denied from creation. Then install the approved permission descriptions and audit catalogue entries before the session-bound functions that use them. Apply the narrow execute grants and verify the associated category 20 catalogue and guards on the exact implementation head. Check fresh install and upgrade for equivalent schema and grants, preserved baseline data, refusal behavior and unchanged balances and journals. Choose migration timestamps after review of the approved upstream tree.
3. **Rehearse recovery on synthetic data.** Before the upgrade, take an encrypted baseline backup and fingerprint it. Restore into a separate empty database and compare fingerprints using the [existing backup and restore rehearsal](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/mvp/OPERATIONS_RUNBOOK.md#15-rehearse-a-restore-on-this-machine-before-the-first-real-record-then-monthly). Inject a migration failure on the disposable upgrade database, stop application writes, and inspect migration history and catalogue state before retrying or restoring. Verify that the baseline app still works with the additive schema. Once new Slice A records exist, preserve them through app rollback and a reviewed forward repair where possible. If restore is required, retain the affected database for reconciliation and explicitly account for writes made after the backup before switching. Verify restored migration history, grants, audit records and ledger fingerprints before recording recovery as passed.

This is an E-6 proposal. Approval of the base, dependency placement, and rehearsal evidence remain outstanding. No migration, recovery or deployment was performed for this proposal.

### Earlier comparisons

- `git merge-base` returned `cc6d387087a38961da72d3f2edb33f24bc16d32d` for the #15 starting head against both `main` and #43. In `git rev-list --left-right --count` with #15 on the left, the comparisons were `76 288` against `main` and `76 397` against #43. #15's three-dot diff against `main` contained six planning Markdown files.
- At pre-update head `beac8739a938c3af87ecee4d50194dcbdc13a79b` the common ancestor was unchanged and the corresponding counts were `79 288` and `79 397`. The [dependency pins](P11_DEPENDENCY_PINS.md) distinguish GitHub's reported PR base from the live `main` ref and CI's actual merge checkout.
- #15's starting tree contains 58 migration directories ending at `20261130000100_payments_gross_and_fee`. The 60-directory snapshots on `main` and #43 match in migration contents and shared contracts. They add `20261204000100_merchant_second_factor` followed by `20261207000100_second_factor_reset`. The separate WAT head includes `20261212000100_wat_calendar` next.
- The [cross-phase integration plan](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md) requires dependencies to exist on the chosen integration base before dependent migrations apply. Once the parent names that base, confirm existing migration content and ordering, then test a fresh install and upgrade in that order. Slice A has no WAT or P6 arithmetic dependency. Slices B/C require their WAT and P6 prerequisites on the base; C additionally requires the P10 restriction state and P12/P15 runtime dependencies. This snapshot compares existing trees. The clean install and upgrade for the selected P11 base remain pending.
