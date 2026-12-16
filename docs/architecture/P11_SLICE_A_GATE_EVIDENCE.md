# P11 Slice A gate evidence

**Disposition: blocked.** The six entry conditions in [P11 §31.3](P11_IMPLEMENTATION_PLAN.md#313-the-first-implementation-slice-and-its-entry-conditions) are cumulative. The [dependency pins](P11_DEPENDENCY_PINS.md) identify the 16 December 2026 snapshot. Slice A covers loan products and applications through rejection or cancellation. Real-money execution remains disabled.

| Gate | Evidence at the reconciliation snapshot | What closes the gate |
| --- | --- | --- |
| E-1 · Independent review | Draft [PR #15](https://github.com/paxalpha/alphakolect_web/pull/15) held the planning head `25fcd600597946cf6650931ae4c4e3d056d5a2ce`. The review still called for gate evidence and kept implementation blocked. | An independent verdict approving the exact reconciled plan. |
| E-2 · Project lead authorization | The current instruction authorizes plan reconciliation and explicitly keeps Slice A blocked. | Explicit authorization to start Slice A after the gate evidence has been reviewed. |
| E-3 · Owner sight of catalogue wording | Signed [Q14](../business/P11_OWNER_LOANS_INVESTMENTS.md#q14-the-permissions) accepts the staff grant model. P11 §33.3 records lead-proposed wording. The four Slice A descriptions below are ready to show the owner. | Record the owner's sight of the exact wording and any corrections. |
| E-4 · P10 suspension classification | The [pinned P10 suspension proposal](https://github.com/paxalpha/alphakolect_web/blob/93538aca7ef3c5420f7c49ba3be07cae895f4c47/docs/architecture/SUSPENSION_SEMANTICS.md) defines S3 and S4, with both refused during billing restriction. The operation matrix below applies those definitions to the §7.1 and §31.3 scope. | P10 approval of the classification and refusal behavior for each operation before adding policy metadata. |
| E-5 · Category 20 and P-25 | The current guard baseline passed 41/41 tests. The runtime inventory has no category 20 mapping for P11. The [P14 register](https://github.com/paxalpha/alphakolect_web/blob/079766aa084ab541326e2a7aef4da736268b3492/docs/validation/PROBLEMS_LOG.md) records 15/50 qualifying attempts through run `49180757932`, with no recurrence in that observation period. P-25 is open. | Confirm the category reservation against the selected base and record P14 closure or explicit risk acceptance from the responsible owner. Exercise the actual Slice A catalogue and footprints when implementation is authorized. |
| E-6 · Named implementation base | The ancestry and migration comparison below covers `main` and the full-app candidate. Neither has been named as the P11 implementation base. | Record the parent-designated SHA and dependency order, then verify a clean install and upgrade on that base before accepting Slice A. |

## E-3 · Proposed catalogue wording

| Permission | Wording for owner sight |
| --- | --- |
| `merchant.loans.read` | View loan products and loan applications you have access to. |
| `merchant.loans.manage` | Create, rename and archive loan products. |
| `merchant.loans.apply` | Record or cancel a loan application for a customer. |
| `merchant.loans.approve` | Reject a loan application. |

The `approve` identifier is reserved in the plan. Slice A exposes rejection only. Loan approval and any corresponding expansion to the description belong to Slice B.

## E-4 · Proposed suspension classification

All paths below are relative to `/v1/merchant`. The permission and resource scope apply independently of the billing restriction.

| Operation | Permission | Scope | P10 class |
| --- | --- | --- | --- |
| GET `/loan-products` | `merchant.loans.read` | Merchant-wide | S3 |
| POST `/loan-products` | `merchant.loans.manage` | Merchant-wide | S4 |
| PATCH `/loan-products/{productId}` | `merchant.loans.manage` | Merchant-wide, rename or archive | S4 |
| GET `/loan-applications` | `merchant.loans.read` | Permitted customer branches only | S3 |
| GET `/loan-applications/{applicationId}` | `merchant.loans.read` | Application customer's branch | S3 |
| POST `/loan-applications` | `merchant.loans.apply` | Customer's branch, idempotent create | S4 |
| POST `/loan-applications/{applicationId}/cancellation` | `merchant.loans.apply` | Application customer's branch | S4 |
| POST `/loan-applications/{applicationId}/rejection` | `merchant.loans.approve` | Application customer's branch, reason required | S4 |

The authorized implementation must exercise both normal and restricted behavior for each route, including branch and tenant scope, restricted reads, and refused writes leaving product and application state intact. Apply the audit contract independently.

## E-5 · Executable evidence and category inventory

- **Local run.** At commit `25fcd600597946cf6650931ae4c4e3d056d5a2ce` (tree `627bbbdd7c4c5cbbd4ee4e0daecf2a1f4822363c`), `pnpm --filter @alphakolect/db exec vitest run test/lock-order-guard.test.ts` passed **1 file, 41 tests** with disposable PostgreSQL 16 on loopback. The lock-analysis blob was `b013aa2ca72d2e0b261b9ff3fc35a31c9762a2e0` and the lock-plan blob was `72430fdf6a0055053befb0fc75c8d2db8ea381da`.
- **Inventory check.** The executable table map in `packages/db/test/support/lock-analysis.ts` on the tested tree ends with P9 at category 18. Static inspection of both guard catalogue files at the pinned P9, P10 billing, WAT, P12, P15 and full-app heads also found no category 20 mapping or executable P11 product/application footprints. The [cross-phase integration proposal §1](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md#1-dependencies-that-must-exist-before-a-caller-is-built) reserves 20 and 21 for P11. Slice A would register `loans.products` and `loans.applications` at category 20. The later loan table lies outside its inventory. The clean result covers the implemented catalogue.
- **Independent CI evidence.** [CI run 49655848547](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848547) succeeded for full-app head `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182`. Its guard catalogue differs from #15's starting catalogue (lock-analysis `f7b916f2f2e289cb97b22eece0cedcccb602de69`, lock-plan `41304c583003262e9eadf41e62bb7fda1dc64ac2`). Only P14 qualifies and enters attempts in its register. This reconciliation leaves the registered count at 15/50.

## E-6 · Ancestry and migration order

- `git merge-base` returned `cc6d387087a38961da72d3f2edb33f24bc16d32d` for the #15 starting head against both `main` and #43. In `git rev-list --left-right --count` with #15 on the left, the comparisons were `76 288` against `main` and `76 397` against #43. #15's three-dot diff against `main` contained six planning Markdown files.
- #15's starting tree contains 58 migration directories ending at `20261130000100_payments_gross_and_fee`. The 60-directory snapshots on `main` and #43 match in migration contents and shared contracts. They add `20261204000100_merchant_second_factor` followed by `20261207000100_second_factor_reset`. The separate WAT head includes `20261212000100_wat_calendar` next.
- The [cross-phase integration plan](https://github.com/paxalpha/alphakolect_web/blob/bc6d2f96b94083497c33be42c5c5f44946b6b829/docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md) requires dependencies to exist on the chosen integration base before dependent migrations apply. Once the parent names that base, confirm existing migration content and ordering, then test a fresh install and upgrade in that order. Slice A has no WAT or P6 arithmetic dependency. Slices B/C require their WAT and P6 prerequisites on the base; C additionally requires the P10 restriction state and P12/P15 runtime dependencies. This snapshot compares existing trees. The clean install and upgrade for the selected P11 base remain pending.
