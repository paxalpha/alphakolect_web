# P-25 combined lock-catalogue evidence

**Status (16 December 2026).** The pinned WAT, settlement and platform-grants revisions passed a combined local catalogue check on a disposable PostgreSQL 16 database. Category 20 has no executable mapping or Slice A operations on that tree. The local tree is evidence for these three changes together. Combined acceptance on an approved integration tree and independent P-25 closure are still pending. The comparison uses `packages/db/test/support/lock-plan.ts` (classifications) and `packages/db/test/support/lock-analysis.ts` (category map and analysis). Each tested revision used analysis blob `f7b916f2f2e289cb97b22eece0cedcccb602de69`.

| Catalogue | Exact `lock-plan.ts` blob | Representative source and audited CI |
|---|---|---|
| Original | `41304c583003262e9eadf41e62bb7fda1dc64ac2` | `main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829` and full-app draft #43 at `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182`. [CI 49655848547](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848547) |
| WAT | `4cc3f51d3373374c66ca9644c8628a50abb2aa83` | Draft #31 at `65a86ed19ff323e9d6a86eb1d84ad64e3b5c26ce`. [CI 49008812845](https://github.com/paxalpha/alphakolect_web/actions/runs/49008812845) |
| Paystack settlement | `688e7fc0e011836f0faa96c92bb16188f5b8506e` | Draft #36 at `1669bf4aeb44c7dbf85d4fecb4fa0ca45ae292c3`. [CI 49180757932](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757932) |
| Platform grants | `f8f23bd2a35e04a02a00060f1c7655e629fb4da1` | Draft #51 at `6fb7986e47a1cd9d3b892bd55f44045220359a3d`. [CI 49697817706](https://github.com/paxalpha/alphakolect_web/actions/runs/49697817706) |

## What the compared catalogues cover

| Area | Verified in the pinned sources | Open coverage |
|---|---|---|
| P9 payment and accounting paths | The original class map covers `payments.claim_events`, `payments.record_event`, `payments.claim_orders` and `payments.record_finding`, and ledger paths including `ledger.post_entry_locked`, `ledger.post_reversal_locked` and `ledger.lock_projections`. Draft #36 adds `payments.paystack_open_settlements` as a reader and `payments.record_paystack_settlement` as `18:W`, writing `payments.provider_transactions` (migration `20261214000100_paystack_settlement_evidence`). | The #43 class map has neither settlement entry. Future P9 settled-share and P10 restriction interactions need implemented signatures, footprints and combined tests. |
| P10 WAT and billing | Draft #31 adds `util.wat_date` and `util.wat_midnight` as readers (migration `20261212000100_wat_calendar`). The audited #36 and #51 blobs have neither entry. | #43 still lacks both helpers. The executable catalogue comparison also lacks the planned P10 billing and restriction categories 19 and 23 and their operations. |
| P11 loan and investment paths | The cross-phase plan reserves 20 for P11 loans and 21 for investments. The executable category map on #43 has no entries for `loans.products`, `loans.applications` or `investments.investments`. The migration tree has no P11 schema implementation. | Category 20 coverage and the actual Slice A read/write footprints remain open. Later interactions among `loans.verify_balances`, `investments.mature_investment`, ledger posting and the category-23 restriction lock are still planning evidence. |
| Platform and P12/P15 runtime | The original map classifies `identity.set_platform_grants` and `identity.list_platform_staff`. Draft #51 adds `identity.edit_platform_grants` (`A1:S+NKU`, `9:W`, `+9`), `identity.read_platform_grant_catalogue` (`A1:S`, audit write) and reader `identity.editable_platform_permissions` (migration `20261216000100_platform_grant_editor`). The pinned P15 runtime matrix describes `jobs.run_scheduled_task` dispatching P11 balance checks and maturity. | #43 has none of the three #51 additions. The executable catalogue does not cover the planned P12/P15 dispatcher, KYC, outbox and restricted maturity chain as a combined runtime. Grants, caller restrictions and nested waits need verification against installed SQL. |

The DB guard in `packages/db/test/lock-order-guard.test.ts` loads `identity`, `tenancy`, `audit`, `util`, `ledger`, `customers`, `savings` and `payments` on #43. `apps/api/test/locks/transaction-classes.test.ts` loads its own six-schema set and runs against the isolated test catalogue. Neither schema list establishes coverage for future `billing`, `loans`, `investments`, `jobs`, `kyc` or `notifications` objects. The P10 billing and P12 planning heads use analysis blob `b013aa2ca72d2e0b261b9ff3fc35a31c9762a2e0` and plan blob `72430fdf6a0055053befb0fc75c8d2db8ea381da`; P15 uses the same analysis blob and plan blob `47903a184283f00252d3b3ff80161f14318a2c1b`. Those lane snapshots are separate from the successful post-fix CI trees.

## Combined local rehearsal

The detached candidate `8161241392c7ba9ba8c03990ba9a18261e9ba8a7` has tree `361dc3b349e1bec98f894262be1c28a1f8faac84`. It was assembled locally from full-app draft #43 at `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182`, followed by #31, #36 and #51 in the order and at the exact SHAs above. The candidate was never pushed. The combined `lock-plan.ts` blob is `a8eda4da815b08b2ed9e2098e03aa98e5b113a51`. The analysis blob is unchanged.

A fresh PostgreSQL 16.15 catalogue used the repository role and database bootstrap, then applied all 63 migration SQL files in order as the migrator. The final three migrations were `20261212000100_wat_calendar` (blob `5e8257bc7962e56f57ede8f50e1e1d98e16a8f79`), `20261214000100_paystack_settlement_evidence` (blob `a3725f477471070dd2f43eda6ae68b4e67d49a4d`), and `20261216000100_platform_grant_editor` (blob `b0f96130c0760cf1c5fff7261ff4c600ba44f879`). The installed catalogue had 205 functions and 205 classifications, with zero unmatched functions, missing definitions, or guard findings. Counts by schema were identity 50, tenancy 29, audit 29, util 9, ledger 23, customers 17, savings 22, and payments 26.

| Installed functions | Observed waiting footprint | Observed runtime execute grants |
|---|---|---|
| `util.wat_date`, `util.wat_midnight` | Empty for both | Neither API nor worker |
| `payments.paystack_open_settlements`, `payments.record_paystack_settlement` | Empty for the reader, `18:W` for the recorder | Worker only |
| `identity.editable_platform_permissions` | Empty | Neither API nor worker |
| `identity.read_platform_grant_catalogue`, `identity.edit_platform_grants` | `A1:S` for catalogue, `A1:S+NKU`, `9:W`, `+9` for editor | API role only |

All seven deny public execution. [P11's gate record](https://github.com/paxalpha/alphakolect_web/blob/91a4821734fe625e02c7520f6f47db1e443ef351/docs/architecture/P11_SLICE_A_GATE_EVIDENCE.md) still has no executable category 20 entries for `loans.products` or `loans.applications`, and the combined candidate adds no loan-product or application functions. There are no category-20 waits or privileges to validate on this tree. Before closing the combined gate, verify the implemented category and accounting treatment alongside the existing P9, P10, P12 and P15 interactions on an approved exact tree. This local check leaves the official P-25 observation count and the Slice A and WP-5/WP-6 gates unchanged.

The existing suites independently built fresh databases through the Prisma migration harness on the same tree. With locally installed Vitest 3.2.7 and Prisma 7.10.0, the DB suites passed 66/66 (lock-order guard 41/41, concurrent DDL 2/2, function grants 7/7 and WAT calendar 16/16). The API suites passed 37/37 (transaction classes 16/16, synthetic Paystack flow 13/13 and platform staff/grants 8/8). These are local results, and all Paystack test traffic used the synthetic provider.

## Exact-head documentation checks

On the pre-reconciliation #18 head `a6b0d4d88648b614de34fe06ea5b21b21325ddde`, [CI 49704320249](https://github.com/paxalpha/alphakolect_web/actions/runs/49704320249), [Web E2E 49704320174](https://github.com/paxalpha/alphakolect_web/actions/runs/49704320174) and [Operations 49704320203](https://github.com/paxalpha/alphakolect_web/actions/runs/49704320203) all completed successfully. The registered observation count retains its existing audit cutoff in the problem log.
