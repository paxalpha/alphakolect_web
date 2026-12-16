# P13 completion and port register

**Status updated 2026-12-16.** P13 is open. The release scope and audience decisions are in [plan revision 8](P13_IMPLEMENTATION_PLAN.md#release-scope-and-audience-decisions-revision-8). This register distinguishes functionality on `main`, draft branch evidence, and acceptance of the combined application. Paths shown as **pending** describe intended workflows. Use [the OpenAPI contract](https://github.com/paxalpha/alphakolect_web/blob/b515aa2d271e83c6abbdd5e891688d04f607e152/packages/contracts/openapi/v1.json) and each branch's operation manifest for the authority on methods, grants and schemas. The source baseline for current routes is `main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829`. The dated repository reconciliation below is a historical snapshot.

## Module, route and API coverage

| Module and area | Current route and evidence | API authority and remaining work |
|---|---|---|
| P13.1 public site and foundation | Next.js base, shared components, merchant layout, proxy and security headers on `main`. The root is the signed-in merchant home. | Public marketing routes, shell separation and legacy visual parity are pending. Pricing data depends on P10 G3. Verify route guards, headers and error states across public, merchant and platform. |
| P13.2 sign-in and onboarding | `/signup`, `/verify-email`, `/login`, `/login/{select,enrol,code}`, `/forgot-password`, `/reset-password`, `/set-password`, `/accept-invitation` on `main`. Merchant flows have existing sign-in and onboarding specs. | `/v1/auth/*` identity, membership selection, token flow and MFA. Complete the platform audience, signed-in settings/password change, audience isolation, permission revocation and browser acceptance. |
| P13.3 merchant home and settings | `/` shows business identity. `/setup` groups onboarding controls. #42 adds `/settings` for profile read and rename. | Merchant profile GET/PATCH and separate grants are covered by #42. Dashboard aggregates need the P6/P8 and reporting contract in plan G2. Verify each business-scoped metric against the API. |
| P13.3 branches and roles | Branch create and role bootstrap at `/setup`. #35 proposes `/branches` and `/branches/[branchId]`. | Merchant `branches`, `roles`, `permissions` and role-permission endpoints. Review #35 listing/edit/archive and branch-grant refusals. Finish the role administration screen and verify all supported role lifecycle operations. |
| P13.3 staff | Invitations at `/setup`. #37 adds `/staff` with staff and agent memberships, invitations, role/branch assignment and lifecycle. | Merchant `invitations` and `members`, plus auth invitation acceptance. Prove revoked invites cannot grant or restore membership, role, branch or merchant session on replay. Determine why identity password setup can still complete and document the intended boundary. |
| P13.3 agents | #38 adds `/agents` and `/agents/[membershipId]` on #37. | Merchant `members`, `collections`, `remittances`. Rerun agent history isolation and shared lifecycle on the reconciled base. Unified last-active requires G5's reviewed definition and API. Agent recording is tracked under P13.5. |
| P13.3 platform core and audit | Implemented in draft. #47 adds owner-only merchant audit. #49 adds platform sign-in and MFA, businesses and members, tenant lifecycle and platform audit. #50 adds the staff directory, grant visibility, zero-grant creation and staff lifecycle. | [Exact-head evidence and review dispositions](#platform-tenant-and-staff-administration) |
| P13.4 ledger | #33 proposes `/ledger`, `/ledger/accounts/[accountId]`, `/ledger/entries/[entryId]`, `/ledger/reports`. #34 adds account management, reversal controls and `/ledger/entries/new`. | Merchant `ledger/accounts`, statements, entries/reversals and financial reports. Reverify read/manage/post composition, refused direct actions, posting and reversal retries, and amounts and report parity on the combined tree. |
| P13.4 customers | `/customers`, `/customers/new`, `/customers/[customerId]` on `main`. #39 adds edit, branch and agent assignment, lifecycle and owner-only anonymisation. | Merchant `customers` and its lifecycle, assignments and anonymisation operations. Verify non-zero-balance refusal, scrubbed data across cached and historical views, redacted audit and retained financial linkage. Reconcile customer app invitation requirements against the contract. |
| P13.5 savings and packages | `/setup` and customer detail support package setup, enrolment and savings history. #40 adds package administration at `/setup`. | Merchant `packages`, customer `enrolment`, `savings` and `savings/movements`. Preserve existing enrolments and immutable contribution/fee terms. Confirm the permitted custom fee ceiling and fixed/flexible first-contribution rules with the owner and P8. |
| P13.5 collections and remittances | `/agent`, `/collections` and `/remittances` on `main`. #41 adds collection filters, cancellation and a retry-safe recording flow. Existing browser journey covers synthetic approval and savings update. | Agent `collections` and `customers` with separate bearer auth. Merchant `collections`, cancellation and `remittances`. Confirm the agent release audience. Prove post-approval cancellation refusal, reason retention, retry behaviour and unchanged savings/ledger state after refusal. Reconcile remittance rejection and partial handling with P8 operations before promising extra states or actions. |
| P13.5 targets and withdrawals | Customer detail shows savings. Target management and withdrawal journey acceptance are pending. | Customer-scoped merchant `target-goal`, `target-transfers` and `withdrawals`. Validate target and synthetic withdrawal workflows against P8, with real-money execution disabled. Record the accepted UI treatment for each mutation. |
| P13.6 payment evidence | #36 is backend evidence. Merchant wallet/receipt and platform findings views are pending. | Approved P9 consumption of merchant wallet/receipts and platform payment reads. Confirm provider settlement visibility and timing, custody and spendability separately. Read-only synthetic views require an approved manifest and pinned contract. Live wallet/payout execution remains deferred. |
| P13.7 billing | Pricing, merchant subscriptions/invoices and platform billing are pending. | P10 [#12](https://github.com/paxalpha/alphakolect_web/pull/12), [#14](https://github.com/paxalpha/alphakolect_web/pull/14) and WAT calendar foundation [#31](https://github.com/paxalpha/alphakolect_web/pull/31). Need approved prices, invoice and subscription reads, grace/suspension contract and tests of server enforcement. The calendar slice alone supplies no web billing operation. |
| P13.8 loans and investments | Application, product, schedule, repayment history and maturity screens are pending. | P11 [#15](https://github.com/paxalpha/alphakolect_web/pull/15). Need reviewed products, applications, decisions and ledger/custody contracts, including which operations execute safely with synthetic data. |
| P13.9 platform services | Verification, limits, support, FAQ, documents, announcements and notifications are pending. | P12 [#16](https://github.com/paxalpha/alphakolect_web/pull/16). Need reviewed operations with lifecycle, permissions, audit and privacy contracts. |
| P13.10 acceptance | Individual checks exist. Combined application acceptance is pending. | Reconcile every legacy page and accepted new route. Capture integrated P13 evidence for P14 and P15, owner preview, independent verdict and phase closure. |

## Draft evidence and integration dependencies

These checks passed for the recorded heads. Recheck on the actual integration base after any shared route, permission, manifest, contract or migration changes. PR #32 is regression evidence for the synthetic savings journey. PR #36 is a P9 input. PR #29 is historical integration evidence.

| PR | Scope | Exact PR head | Base | Passing workflows |
|---|---|---|---|---|
| [#32](https://github.com/paxalpha/alphakolect_web/pull/32) | Payments-disabled savings verification | `975d083ed5d356e0cb7428367f2616049b95c64f` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856444) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856342) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856314) |
| [#33](https://github.com/paxalpha/alphakolect_web/pull/33) | Ledger reads | `e63ed47478dc8427036ebfd08b8458322d39a408` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916237) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916209) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916116) |
| [#34](https://github.com/paxalpha/alphakolect_web/pull/34) | Ledger writes and permission composition | `776c507d17ea2c1564fb06e1c91455e955d1a02f` | #33 | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675173) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675104) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675144) |
| [#35](https://github.com/paxalpha/alphakolect_web/pull/35) | Branch lifecycle | `ba38cdf0fc2f3f544bf120df45917c9be70bee03` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274978) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274873) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274918) |
| [#36](https://github.com/paxalpha/alphakolect_web/pull/36) | P9 synthetic settlement reconciliation | `1669bf4aeb44c7dbf85d4fecb4fa0ca45ae292c3` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757932) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757943) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757938) |
| [#37](https://github.com/paxalpha/alphakolect_web/pull/37) | Staff lifecycle | `0ee568e8d97a836c2c0c6d1dc49d316f806ebe33` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49183979245) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49183979246) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49183979196) |
| [#38](https://github.com/paxalpha/alphakolect_web/pull/38) | Agent directory and activity | `ca5844b85ddfd91e9d4785e4201d50cc870c5fa8` | #37 | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49186030390) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49186030380) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49186030381) |
| [#39](https://github.com/paxalpha/alphakolect_web/pull/39) | Customer lifecycle | `895f45848de21ba5957992603258804765ea922a` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49187763215) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49187763204) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49187763188) |
| [#40](https://github.com/paxalpha/alphakolect_web/pull/40) | Savings packages | `16750d0800166b4c51ff3f0060a5a09bf28c634b` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49190474222) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49190474108) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49190474135) |
| [#41](https://github.com/paxalpha/alphakolect_web/pull/41) | Collections and agent desk | `62b77af48e89dbdd9cc51e8fd59f8e8cb21f1bbd` | main | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49192299179) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49192299233) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49192299260) |

Review #33 before #34 and #37 before #38. Reconcile each stacked candidate after its base is accepted and rerun all checks. Review #35, #39, #40 and #41 against the intended combined base, including any conflicts in the shell, navigation, operation manifest, setup and customer views. Acceptance of P9–P12 consumer modules requires reviewed contract versions on that base. An integration candidate requires separate approval to merge or deploy.

## Legacy page disposition

The inventory contains all 67 `src/app/**/page.tsx` files plus one stale local snapshot, under `legacy/current-system/`. **Implemented**, **Replaced**, **Partial** and **Draft** describe the available route or candidate. Each requires parity review, exact-head previews and recorded owner feedback where applicable. **Pending**, **Gated** and **Excluded** record why a page has no accepted port. The module table identifies the corresponding API dependency and evidence.

| Legacy file | State | Route or disposition |
|---|---|---|
| `local_edit/page.tsx` | Excluded | Stale local edit snapshot under plan §2.2. |
| `src/app/(auth)/change-password/page.tsx` | Pending | Merchant settings password change. Use the authenticated password-change contract. |
| `src/app/(auth)/collaborator/change-password/page.tsx` | Pending | Shared password-change flow for merchant staff. |
| `src/app/(auth)/collaborator/forgot-password/page.tsx` | Replaced | Shared `/forgot-password`. |
| `src/app/(auth)/collaborator/login/page.tsx` | Replaced | Shared `/login` and `/login/select`. |
| `src/app/(auth)/collaborator/verify-otp/page.tsx` | Replaced | Merchant MFA at `/login/code` and `/login/enrol`. Check audience parity. |
| `src/app/(auth)/forgot-password/page.tsx` | Replaced | `/forgot-password` and `/reset-password`. |
| `src/app/(auth)/login/page.tsx` | Replaced | `/login` and `/login/select`. |
| `src/app/(auth)/signup/page.tsx` | Replaced | `/signup` and `/verify-email`. |
| `src/app/(auth)/verify-otp/page.tsx` | Replaced | `/login/code` for MFA and `/verify-email` for email verification. Confirm legacy outcome parity. |
| `src/app/admin/dashboard/(pages)/auditlogs/page.tsx` | Pending | Platform audit events. |
| `src/app/admin/dashboard/(pages)/billings/page.tsx` | Gated | P10 platform billing. |
| `src/app/admin/dashboard/(pages)/merchants/[id]/page.tsx` | Pending | Platform merchant detail. Verify merchant identity, membership and lifecycle operations. |
| `src/app/admin/dashboard/(pages)/merchants/page.tsx` | Pending | Platform merchants listing. |
| `src/app/admin/dashboard/(pages)/settings/page.tsx` | Pending | Platform account settings, password change and MFA. |
| `src/app/admin/dashboard/(pages)/staffs/page.tsx` | Pending | Platform staff directory, lifecycle and permissions. |
| `src/app/admin/dashboard/(pages)/support/page.tsx` | Gated | P12 support queue. |
| `src/app/admin/dashboard/(pages)/transactions/page.tsx` | Gated | P9 platform payments, findings and unmatched evidence views. |
| `src/app/admin/dashboard/(pages)/verifications/page.tsx` | Gated | P12 verification administration. |
| `src/app/admin/dashboard/(pages)/wallet-parameters/page.tsx` | Gated | P12 parameters and limits. P9 gates any provider-specific execution. |
| `src/app/admin/dashboard/page.tsx` | Pending | Platform shell and home. G2 gates aggregate cards. |
| `src/app/admin/forgot-password/page.tsx` | Pending | Platform forgot-password flow and audience test. |
| `src/app/admin/page.tsx` | Pending | Platform sign-in and MFA. |
| `src/app/admin/reset-password/page.tsx` | Pending | Platform reset flow and audience test. |
| `src/app/agents/page.tsx` | Pending | Public agent information. |
| `src/app/contact/page.tsx` | Pending | Public contact information. Verify any submission workflow against an approved contract. |
| `src/app/customers/page.tsx` | Pending | Public customer information. |
| `src/app/dashboard/(pages)/accounting/(pages)/accounting/page.tsx` | Draft #33/#34 | `/ledger` accounts and management. Reconcile legacy accounting navigation. |
| `src/app/dashboard/(pages)/accounting/analytics/[id]/page.tsx` | Draft #33 | `/ledger/accounts/[accountId]` for account detail. Verify legacy analytics parity against supported reports. |
| `src/app/dashboard/(pages)/accounting/analytics/page.tsx` | Draft #33 | `/ledger/reports` and account statements. Review which analytics need new aggregates. |
| `src/app/dashboard/(pages)/accounting/journals/page.tsx` | Draft #33/#34 | `/ledger/entries/[entryId]` and `/ledger/entries/new`. Check journal history discovery and parity separately. |
| `src/app/dashboard/(pages)/accounting/ledgers/page.tsx` | Draft #33 | `/ledger` charts and account statements. |
| `src/app/dashboard/(pages)/accounting/page.tsx` | Draft #33/#34 | `/ledger` area shell and accounts; verify legacy landing state. |
| `src/app/dashboard/(pages)/accounting/reports/page.tsx` | Draft #33 | `/ledger/reports` for trial balance, balance sheet and P&L. |
| `src/app/dashboard/(pages)/accounting/setup/page.tsx` | Draft #34 | `/ledger` account setup. Reconcile any remaining legacy setup controls. |
| `src/app/dashboard/(pages)/agents/page.tsx` | Draft #38 | `/agents` directory and lifecycle. #37 covers invitations. |
| `src/app/dashboard/(pages)/branchManagement/page.tsx` | Draft #35 | `/branches` and `/branches/[branchId]`. |
| `src/app/dashboard/(pages)/charges/page.tsx` | Excluded | Charges is retired under OD-1. Savings package fees cover the rule. |
| `src/app/dashboard/(pages)/collection/(pages)/collections/page.tsx` | Draft #41 | `/collections` list, filter and eligible cancellation. Merchant recording forms are excluded under OD-2. |
| `src/app/dashboard/(pages)/collection/(pages)/remittance/page.tsx` | Implemented | `/remittances` list and approval. Complete partial/rejection parity check. |
| `src/app/dashboard/(pages)/collection/page.tsx` | Replaced | Separate `/collections` and `/remittances` views. |
| `src/app/dashboard/(pages)/customer/page.tsx` | Draft #39 | `/customers` and `/customers/new`, with lifecycle details in #39. |
| `src/app/dashboard/(pages)/investment/(pages)/applications/page.tsx` | Gated | P11 investment applications. |
| `src/app/dashboard/(pages)/investment/(pages)/investments/create/page.tsx` | Gated | P11 investment setup using approved synthetic/non-executing behaviour. |
| `src/app/dashboard/(pages)/investment/(pages)/investments/page.tsx` | Gated | P11 investment inventory. |
| `src/app/dashboard/(pages)/investment/(pages)/transactions/page.tsx` | Gated | P11 investment transaction history and maturity evidence. |
| `src/app/dashboard/(pages)/investment/page.tsx` | Gated | P11 investment shell. |
| `src/app/dashboard/(pages)/loan/(pages)/applications/page.tsx` | Gated | P11 loan applications. |
| `src/app/dashboard/(pages)/loan/(pages)/loans/page.tsx` | Gated | P11 loan inventory, decisions and schedules. |
| `src/app/dashboard/(pages)/loan/(pages)/repayments/page.tsx` | Gated | P11 repayment history and schedules. |
| `src/app/dashboard/(pages)/loan/page.tsx` | Gated | P11 loan shell. |
| `src/app/dashboard/(pages)/package/(pages)/collection/page.tsx` | Draft #40 | Savings packages at `/setup`. |
| `src/app/dashboard/(pages)/package/(pages)/investment/page.tsx` | Gated | P11 investment products. |
| `src/app/dashboard/(pages)/package/(pages)/loan/page.tsx` | Gated | P11 loan products. |
| `src/app/dashboard/(pages)/package/page.tsx` | Partial | Savings configuration at `/setup`. Reconcile product navigation when P11 contracts land. |
| `src/app/dashboard/(pages)/settings/page.tsx` | Pending | Merchant profile and identity settings. |
| `src/app/dashboard/(pages)/staffManagement/page.tsx` | Draft #37 | `/staff` memberships and invitations. Reconcile role management at `/setup`. |
| `src/app/dashboard/(pages)/subscription/page.tsx` | Gated | P10 merchant subscription, invoice and suspension states. |
| `src/app/dashboard/(pages)/view-agent/[id]/page.tsx` | Draft #38 | `/agents/[membershipId]` operational history. |
| `src/app/dashboard/(pages)/view-agent/page.tsx` | Draft #38 | `/agents` directory. |
| `src/app/dashboard/(pages)/wallet/page.tsx` | Gated | P9 wallet/receipt evidence. Live wallet operations are deferred. |
| `src/app/dashboard/customer/[id]/page.tsx` | Draft #39 | `/customers/[customerId]` profile and lifecycle. Savings history exists, target/withdrawal parity remains open. |
| `src/app/dashboard/page.tsx` | Partial | `/` shows business identity; summary cards wait for G2. |
| `src/app/financial/page.tsx` | Pending | Public financial information. Avoid unsupported product claims. |
| `src/app/help/[id]/page.tsx` | Gated | P12 FAQ/help detail contract. |
| `src/app/help/page.tsx` | Gated | P12 FAQ/help listing contract. |
| `src/app/page.tsx` | Pending | Public landing page. `/` presently serves the merchant home. |
| `src/app/pricing/page.tsx` | Gated | P10 G3 pricing contract. |

## Open review items and acceptance evidence

Evidence is pending wherever a row calls for a new check or decision. Preserve the test name, head SHA, tested checkout/tree, base, workflow run, artifact and outcome for each accepted module.

| Area | Existing evidence | Evidence required for acceptance |
|---|---|---|
| Staff invitations (#37) | `staff-management.spec.ts` covers withdrawal, permissions and session revocation. The database test `a revoked invitation: setup completes, no membership` documents identity setup completing without business admission. | At the browser/API boundary, replay a withdrawn invitation before and after password setup and verify no merchant session, membership, role or branch is granted or restored. Record any backend defect with P3/P4. |
| Staff/agent integration (#37 → #38) | `agent-management.spec.ts` runs atop staff lifecycle. | On the reviewed base, retest agent history attribution, cross-agent and cross-tenant refusals, shared lifecycle and session behaviour. |
| Customer privacy (#39) | `customer-management.spec.ts` covers assignment history, permissions and lifecycle. | Prove balance-blocked anonymisation, removal of personal data in refreshed and cached views, privacy-safe audit and retained historical ledger linkage. |
| Package economics (#40) | `savings-package-management.spec.ts` covers immutability and archive/enrolment behaviour. | Record owner-approved percentage bounds and first-contribution terms for fixed/flexible packages. Compare server-calculated postings with displayed fee and net values. |
| Collections (#41) | `collections-management.spec.ts` checks lost-response retry and ordinary cancellation. `journey.spec.ts` checks approval and savings posting. The database test `before approval, with a reason: reversed in the books; after approval, refused` covers reason retention, linked reversal, repeated refusal and post-approval refusal. | Record the agent mobile web scope decision. Test allowed states, post-approval refusal, repeat cancellation, reason and history, concurrent approval/cancellation and the savings/ledger invariants. |
| Branches, roles and ledger (#33–#35) | Branch lifecycle in `refusals.spec.ts`. Ledger composition and `ledger-writes.spec.ts` on the stacked tree. | Rerun role and branch restrictions, direct navigation, API refusal and revocation in an existing session. Confirm journal and reversal retries use the original request identity and ledger history remains intact. |
| Dashboard, savings and platform core | Existing merchant setup and synthetic journey. | Reconcile pending routes against approved operations. Sign off each workflow with named tests and owner screenshots. |
| P9 settlement (#36) | Duplicate webhook and success with delayed balance, matching and interruption coverage in branch CI. | Record provider eligibility and batch/transaction/balance lifecycle for eventual live activation. P9 still owns limits, settled-share and payout accounting. |
| P10–P12 approval | Draft lane plans and pinned sources. | Record approved contract/migration SHAs on the integration base, run contract/manifest checks and record any accepted deferrals. |

## Integrated acceptance and production handoff

1. **Parity and preview (P13).** Complete each disposition, including deliberate differences from legacy and approved deferrals. Attach exact-head phone and desktop screenshots for each port and record owner feedback. Cover merchant at phone width and platform at tablet width.
2. **Browsers and accessibility (P13).** The current Playwright config runs Chromium. Add Firefox and WebKit core journeys and the designated Edge sign-in. Confirm current Chrome, Edge, Safari and Firefox behaviour. Record keyboard/focus behaviour and zero serious or critical axe violations on covered pages.
3. **Security and recovery (P13/P14).** Complete the web-client ASVS Level 2 self-review. Attach named tests for role, branch, tenant and audience isolation, session revocation, archived/deactivated/suspended states and sensitive data exposure. Exercise stale views, conflicting updates, duplicate submissions, lost responses, retries, concurrency and refresh after uncertain outcomes.
4. **Combined application (P13/P14).** After integration approval, pin the tested tree, run fresh installation and upgrade and exercise integrated merchant and platform journeys with payment execution disabled. Attach exact-tree CI, Browser E2E and Operations results. Record independent verdict and project lead closure.
5. **Validation (P14).** [PR #18](https://github.com/paxalpha/alphakolect_web/pull/18) records [15 of 50 qualifying P-25 attempts](https://github.com/paxalpha/alphakolect_web/blob/079766aa084ab541326e2a7aef4da736268b3492/docs/validation/PROBLEMS_LOG.md) at this snapshot. Use that authoritative register to add qualifying runs without duplication or changed criteria. Preserve the deterministic nonrecurrence failure. P-25 stays open. Validate deployed-role privileges, tenant isolation on the intended connection path and the remaining P14 problems.
6. **Operations (P15).** Exercise runtime isolation, network boundaries, monitoring and rollback on the intended host. Rehearse an off-machine restore and document recovery evidence. Obtain an authorized release decision on the tested integrated product with payment execution disabled.

## Repository reconciliation snapshot (2026-12-15)

The fetched baseline is `bc6d2f96b94083497c33be42c5c5f44946b6b829`. All 22 listed PRs were open and draft at capture. Git ancestry establishes merge bases and incorporation of ref tips. The workflow links record the source-PR results at capture. Older workflows remain historical evidence for their own tested bases.

| Draft PR | Source head at capture | Target and fetched tip | Computed common ancestor | Workflow evidence |
|---|---|---|---|---|
| [#12](https://github.com/paxalpha/alphakolect_web/pull/12) | `11ea6b44863d3761a614d46b445b760f3f45ecf0` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `031e4db138c6955d16a17b27998c5dc54a26eb10` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/43012202126) |
| [#14](https://github.com/paxalpha/alphakolect_web/pull/14) | `93538aca7ef3c5420f7c49ba3be07cae895f4c47` | `feat/p9-paystack` `99830db4ef9b91274c1e60a5226a7ea70ab35d54` | `8a1e023e27bf40b87d90953a6ccccf5e8d43f7ae` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/48158799917) |
| [#15](https://github.com/paxalpha/alphakolect_web/pull/15) | `25fcd600597946cf6650931ae4c4e3d056d5a2ce` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `cc6d387087a38961da72d3f2edb33f24bc16d32d` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/48209994781) |
| [#16](https://github.com/paxalpha/alphakolect_web/pull/16) | `05935cffc9e92cdb4ad00fa607807f1552a8e2c2` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `cc6d387087a38961da72d3f2edb33f24bc16d32d` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/48209278832) |
| [#17](https://github.com/paxalpha/alphakolect_web/pull/17) | `6f5f9d3effbd9d48b976ed82427169506f93dc80` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `0c956f6f62dd437d8315c50463940c08596f28d6` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49201626552) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49201626502) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49201626492) |
| [#18](https://github.com/paxalpha/alphakolect_web/pull/18) | `079766aa084ab541326e2a7aef4da736268b3492` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `034a5478313765d015ea513e879fcefcc3f08927` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49181495445) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49181495430) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49181495432) |
| [#19](https://github.com/paxalpha/alphakolect_web/pull/19) | `e16de7672e9ca29a5cd14b68d35ef4df9369b8cb` | `feat/p9-paystack` `99830db4ef9b91274c1e60a5226a7ea70ab35d54` | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/47228509887) |
| [#20](https://github.com/paxalpha/alphakolect_web/pull/20) | `c6f560f41a7a4e76c222abf95dc849de1f773d50` | `feat/p9-paystack` `99830db4ef9b91274c1e60a5226a7ea70ab35d54` | `ff472ea989169bbe43d9641c2219a6de79e50f47` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/47224497337) |
| [#21](https://github.com/paxalpha/alphakolect_web/pull/21) | `e90a72cf2203bdbe70519923308d55130f5eae79` | `feat/p9-paystack` `99830db4ef9b91274c1e60a5226a7ea70ab35d54` | `ff472ea989169bbe43d9641c2219a6de79e50f47` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/47224462197) (expected failure) |
| [#29](https://github.com/paxalpha/alphakolect_web/pull/29) | `f46217454bfb949e4318f41a70436a21158e7f32` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `1c028b5ff44d04ad7e95ac17ca3c287a302c39c5` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/48201883076) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/48201883036) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/48201882917) |
| [#31](https://github.com/paxalpha/alphakolect_web/pull/31) | `65a86ed19ff323e9d6a86eb1d84ad64e3b5c26ce` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49008812845) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49008812972) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49008812821) |
| [#32](https://github.com/paxalpha/alphakolect_web/pull/32) | `975d083ed5d356e0cb7428367f2616049b95c64f` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856444) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856314) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856342) |
| [#33](https://github.com/paxalpha/alphakolect_web/pull/33) | `e63ed47478dc8427036ebfd08b8458322d39a408` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916237) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916116) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916209) |
| [#34](https://github.com/paxalpha/alphakolect_web/pull/34) | `776c507d17ea2c1564fb06e1c91455e955d1a02f` | `codex/p13-ledger-frontend` `e63ed47478dc8427036ebfd08b8458322d39a408` | `e63ed47478dc8427036ebfd08b8458322d39a408` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675173) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675144) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675104) |
| [#35](https://github.com/paxalpha/alphakolect_web/pull/35) | `ba38cdf0fc2f3f544bf120df45917c9be70bee03` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274978) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274918) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274873) |
| [#36](https://github.com/paxalpha/alphakolect_web/pull/36) | `1669bf4aeb44c7dbf85d4fecb4fa0ca45ae292c3` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757932) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757938) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757943) |
| [#37](https://github.com/paxalpha/alphakolect_web/pull/37) | `b9b72899a4b14d26e1c8ba3395e03cc7ebaf8481` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49206333517) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49206333537) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49206333496) |
| [#38](https://github.com/paxalpha/alphakolect_web/pull/38) | `51c199496d72e58d2ec0141632de94649b37fa68` | `codex/p13-staff-management` `b9b72899a4b14d26e1c8ba3395e03cc7ebaf8481` | `b9b72899a4b14d26e1c8ba3395e03cc7ebaf8481` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49207760755) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49207760663) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49207760666) |
| [#39](https://github.com/paxalpha/alphakolect_web/pull/39) | `764047a8d756565a68f211d5ed3c83cd00b0cea5` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49222557921) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49222558036) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49222557937) |
| [#40](https://github.com/paxalpha/alphakolect_web/pull/40) | `ee9a1fafd976c483d4565864e57a37b63ccc7253` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49542504550) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49542504544) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49542504704) |
| [#41](https://github.com/paxalpha/alphakolect_web/pull/41) | `d262bc6582003329652ad4dc2c102dbf22ffd509` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49544583163) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49544583091) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49544583173) |
| [#42](https://github.com/paxalpha/alphakolect_web/pull/42) | `151512f418824e932fd0e904a3602957ed0c44b0` | `main` `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49547974915) · [Ops](https://github.com/paxalpha/alphakolect_web/actions/runs/49547976429) · [E2E](https://github.com/paxalpha/alphakolect_web/actions/runs/49547975006) |

<details>
<summary>43 fetched branch tips and their disposition</summary>

| Branch | Exact tip | Disposition |
|---|---|---|
| `chore/p0-workspace-skeleton` | `9aa4999ac143adfa35fb3b19c8e319beace624cc` | Tip in main history |
| `chore/remove-ci-open-branches` | `7ec8c8c4c8827e0175d492f6fc13bcbe5b7ef35b` | Tip in main history |
| `codex/p10-wat-calendar` | `65a86ed19ff323e9d6a86eb1d84ad64e3b5c26ce` | Draft #31 |
| `codex/p13-agent-management` | `51c199496d72e58d2ec0141632de94649b37fa68` | Draft #38 |
| `codex/p13-branch-management` | `ba38cdf0fc2f3f544bf120df45917c9be70bee03` | Draft #35 |
| `codex/p13-collections` | `d262bc6582003329652ad4dc2c102dbf22ffd509` | Draft #41 |
| `codex/p13-customer-management` | `764047a8d756565a68f211d5ed3c83cd00b0cea5` | Draft #39 |
| `codex/p13-ledger-frontend` | `e63ed47478dc8427036ebfd08b8458322d39a408` | Draft #33 |
| `codex/p13-ledger-writes` | `776c507d17ea2c1564fb06e1c91455e955d1a02f` | Draft #34 |
| `codex/p13-merchant-settings` | `151512f418824e932fd0e904a3602957ed0c44b0` | Draft #42 |
| `codex/p13-savings-package-management` | `ee9a1fafd976c483d4565864e57a37b63ccc7253` | Draft #40 |
| `codex/p13-staff-management` | `b9b72899a4b14d26e1c8ba3395e03cc7ebaf8481` | Draft #37 |
| `codex/p9-settlement-reconciliation` | `1669bf4aeb44c7dbf85d4fecb4fa0ca45ae292c3` | Draft #36 |
| `codex/pilot-completion` | `975d083ed5d356e0cb7428367f2616049b95c64f` | Draft #32 |
| `feat/mvp-merchant-mfa` | `b515aa2d271e83c6abbdd5e891688d04f607e152` | Tip in main history |
| `feat/mvp-operations` | `0ec739a1d6df33fdf9f8320fdd11a0882807b3a1` | Tip in main history |
| `feat/mvp-payments-off` | `7776108bab3d5664f4f279750e084dedde585a89` | Historical retained ref; compare tree or squash history before reuse |
| `feat/mvp-sprint` | `ba052b8d6fa305a8d69a5111122e090ae1522e3a` | Tip in main history |
| `feat/p1-db-foundation` | `14c0e914c8750b15ae7686397e7fccc342f011ca` | Tip in main history |
| `feat/p10-billing` | `11ea6b44863d3761a614d46b445b760f3f45ecf0` | Draft #12 |
| `feat/p10-billing-paystack` | `93538aca7ef3c5420f7c49ba3be07cae895f4c47` | Draft #14 |
| `feat/p11-loans-investments` | `25fcd600597946cf6650931ae4c4e3d056d5a2ce` | Draft #15 |
| `feat/p12-platform-services` | `05935cffc9e92cdb4ad00fa607807f1552a8e2c2` | Draft #16 |
| `feat/p13-frontend` | `6f5f9d3effbd9d48b976ed82427169506f93dc80` | Draft #17 |
| `feat/p14-validation` | `079766aa084ab541326e2a7aef4da736268b3492` | Draft #18 |
| `feat/p15-infrastructure` | `e16de7672e9ca29a5cd14b68d35ef4df9369b8cb` | Draft #19 |
| `feat/p2-contracts` | `a33e9a2c7d6bada43d8ef3cad9f92cc4a53bd316` | Tip in main history |
| `feat/p3-identity` | `7eaa7819ed724a508761fc37f4f91679fa90518c` | Tip in main history |
| `feat/p4-tenancy` | `a219a1ef380ad52bc4c791be510b3b032c67d298` | Tip in main history |
| `feat/p5-authorization-audit` | `e88720ec33f24a9fcd227bbc12483babb72dd874` | Tip in main history |
| `feat/p6-ledger` | `c2df1ad2a71ca243fc9a01c09ead6c98fbca8803` | Tip in main history |
| `feat/p7-customers` | `6bb97e08d199e6f8a702568b01250cb3525027b2` | Tip in main history |
| `feat/p8-savings` | `0f7f15e0f00cda7f25d23094068f144bc3536fea` | Tip in main history |
| `feat/p9-payments` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | Tip in main history |
| `feat/p9-payments-off` | `a8a9c8ca295daff4d34dcfbdb1e738e60c9d341d` | Tip in main history |
| `feat/p9-paystack` | `99830db4ef9b91274c1e60a5226a7ea70ab35d54` | Tip in main history |
| `fix/p22-worker-execute-check` | `d3a617dc5339138a2d706b766fdae5e7b3e365e7` | Tip in main history |
| `fix/p25-lock-analysis` | `826d6cff593775c4ff095b42921fa28e1f6399a0` | Tip in main history |
| `fix/remove-render-and-superadmin-recovery` | `32bad5392dd537bfd8ef5a77a25b3bc04dd339a7` | Tip in main history |
| `main` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Baseline |
| `proposal/p9-f11-repro` | `e90a72cf2203bdbe70519923308d55130f5eae79` | Draft #21 |
| `proposal/p9-f11-sync-logger` | `c6f560f41a7a4e76c222abf95dc849de1f773d50` | Draft #20 |
| `release/pilot-rc1` | `f46217454bfb949e4318f41a70436a21158e7f32` | Draft #29 |

</details>

The P13 integration order is #33 → #34 → #35 → #37 → #38 → #39 → #40 → #41 → #42. #42 is the merchant settings slice added after the implementation plan's inventory was written. #31 and #36 retain their P10 migration and P9 review gates. #32 is operational evidence. #20, #21 and #29 remain historical or review evidence. P14 remains open at the authoritative 15/50 snapshot.

### Outstanding release decisions

- P13 owner Q6, agent-web release audience and PWA scope remain open. Agent recording in the web candidate is synthetic acceptance evidence.
- The 100% package ceiling is enforced technically. Commercial approval of the ceiling is outstanding. The owner selected a one-day first-contribution fee for fixed packages and the full first contribution for flexible packages in P8 Q4.
- Dashboard aggregate definitions and unified agent last activity require reviewed contracts.
- P10 follow-ups G1, G2, N1 and N2 and the Paystack recovery review remain open. P11 Q1–Q14 gate the affected loan/investment rules. P12 email-provider selection and identity collection approvals remain separate.
- P15 host and off-machine restore rehearsals require authorized operators. Deployment and live payments require separate approval.

## Role-management review and combined baseline

The review update to [draft #44](https://github.com/paxalpha/alphakolect_web/pull/44) at `86a4d3140f0b704856556af3c0d98c2d5e6d6795` limits catalogue reads to role managers. Read-only staff still see assigned grant identifiers. The browser test verifies that archival removes effective permission and the Roles link after refresh in the existing staff session. Restoration returns both without a fresh login. The source base is `bc6d2f96b94083497c33be42c5c5f44946b6b829`, with passing [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49558276893), [16 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49558276667), and [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49558276849).

[Validation draft #43](https://github.com/paxalpha/alphakolect_web/pull/43) incorporated that exact role head at integration commit `ee607eb96b5a98fb3dfa5660ce74bc558ee45530` on the same `main` base (browser checkout `3ee22c0`). [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49558439266), [27 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49558439278), and [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49558439549) passed. The combined tests include role lifecycle, branch lifecycle, staff invitation replay and branch assignments, and agent activity isolation. This records the role-inclusive checkpoint before the public website increment. All source PRs are draft and unmerged.

## Merchant Operations Completion

[Draft #47](https://github.com/paxalpha/alphakolect_web/pull/47) consolidates the [dashboard from #46](https://github.com/paxalpha/alphakolect_web/pull/46) at `c5f08731a90c0322a4830d7c7fa2e287bf5802a7`, owner-only merchant audit history, and the approved savings lifecycle. The dashboard displays server-side balance-sheet totals as of a WAT business date. Owners can browse audit history by WAT date range. Authorized staff can set or clear a target goal, move savings internally, and record cash withdrawals handled externally. The batch uses the existing API contracts and permissions.

| Evidence | Exact source head | Base | GitHub checkout | Checks |
| --- | --- | --- | --- | --- |
| [Batch #47](https://github.com/paxalpha/alphakolect_web/pull/47) | `8301a1a44ce7ebc0b8c5da30437f284f48711a1c` | `integration/merchant-operations-base` at `3dfd142f5f8c29a781f6d035663dce532d254cad` | `c5858f56c70e1c9d2f07d4f1086cae8e84dc743f` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49654318605) · [28 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49654318821) · [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49654318874) |
| [Validation candidate #43](https://github.com/paxalpha/alphakolect_web/pull/43) | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | `main` at `bc6d2f96b94083497c33be42c5c5f44946b6b829` | `480731f463e0de2640971c4cfcf891e36c87005c` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848547) · [28 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848546) · [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848573) |

Both heads have Git tree `50b288259b3b8c129b9a7d0cd9a6385d1b872a1a`. The batch uses a fixed review base to preserve its diff after the validation branch advances. Both PRs remain draft and unmerged. Real-money execution is disabled.

The synthetic browser journey verifies collection approval, report and dashboard totals, goal creation and clearing, retry after a lost response with the original body and idempotency key, insufficient-balance refusal, both withdrawal records, resulting balances, and audit filtering. Staff navigation, direct-route access and the API refuse access to owner-only audit history. [Desktop and phone dashboard previews](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848546/artifacts/16933753357) are available for review.

Additional dashboard headcounts, collection volumes and trends still require approved aggregate definitions and contracts. Agent-web release scope, commercial approval of the savings fee ceiling, cross-browser acceptance, and P14/P15 validation remain open.

## Collections and Financial Operations review corrections

[Draft #48](https://github.com/paxalpha/alphakolect_web/pull/48) remains unmerged against the payments-disabled validation candidate at `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182`.

| Finding | Disposition |
| --- | --- |
| F-48-01 and F-48-05 | History and review display the WAT approval date and provide the original timestamp in the time element. The Cash at office statement uses that WAT date for both boundaries. Regression tests cover the second before and the instant of WAT midnight. Ledger effective dates still come from the server. If a posting's effective date differs from the WAT approval date, use the statement's date filters to include that date. |
| F-48-02 | Approval has no idempotency-key header in the approved contract. The transaction locks the selected collections and rechecks their recorded state. Concurrent calls and subsequent replays yield one approval, one cash posting and one savings effect. The API test asserts the remittance record, savings balance and cash statement. |
| F-48-03 | Recovery checks the exact submitted collection references using the approved list APIs. A verified remittance opens its evidence. If every selected collection remains recorded, only the same submission can be tried again under the server's transition guard. Missing, conflicting or inaccessible records keep the action blocked. Chromium covers response loss before commit and after commit, with one financial effect. Recovery references are held in the open page. |
| F-48-04 | Savings read and approval remain independent API grants. The browser needs savings read to inspect records and additionally needs approval authority to approve. The Chromium matrix covers all four combinations and requires MFA for approvers. Customer details and ledger statements and journals continue to require their respective permissions. |

Verified head `d73f68379018c36ed847126aafcbdc25f2a9536d`, GitHub test checkout `93fed6eae06a2a633f1760e49b2d279061324fe0`. [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49666298120) · [28 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49666298030) · [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49666298027) passed. The batch awaits the independent reviewer's verdict. The integration candidate and `main` stay at their reviewed heads, and real-money execution remains disabled.

The Loans and Investments build is gated on approved, implemented APIs. [P11 draft #15](https://github.com/paxalpha/alphakolect_web/pull/15) at `25fcd600597946cf6650931ae4c4e3d056d5a2ce` contains planning and owner decision records. The integration OpenAPI has no loan or investment operations. Application review, repayment recording, investment lifecycle and statements need the approved P11 contracts and server implementation before a merchant frontend can consume them.

## Platform tenant and staff administration

**Review update, 2026-12-16.** The independent verdict accepts #49's corrected tenant scope and #50's staff lifecycle scope. Both implementations remain in draft. Combined platform acceptance, remaining settings, and account-security acceptance remain pending. Staff administration is super-administrator-only. Delegated staff management has no approval.

[Draft #48](https://github.com/paxalpha/alphakolect_web/pull/48) was accepted by the independent reviewer at `d73f68379018c36ed847126aafcbdc25f2a9536d` and remains draft and unmerged.

| Draft | Exact head | Base | GitHub checkout | Verification |
| --- | --- | --- | --- | --- |
| [#49 Tenant administration and audit](https://github.com/paxalpha/alphakolect_web/pull/49) | `fab186e80321c563deb199113f921077a13f4549` | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | `6daa28847968d2df8cf5198b431946ceff692f07` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49677503833) · [29 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49677503918) · [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49677503746) |
| [#50 Platform staff lifecycle](https://github.com/paxalpha/alphakolect_web/pull/50) | `b752f3a14fc814283f91d58b0e1e7c260b33f8d7` | `fab186e80321c563deb199113f921077a13f4549` | `f73aaeb492cef5c26ec22d1facb21c7a5343030e` | [CI](https://github.com/paxalpha/alphakolect_web/actions/runs/49677988585) · [29 Chromium tests](https://github.com/paxalpha/alphakolect_web/actions/runs/49677988468) · [Operations](https://github.com/paxalpha/alphakolect_web/actions/runs/49677988567) |

F-49-01 now uses dedicated platform MFA enrollment and verification routes with platform sign-in links. The API response still determines the destination after MFA. A follow-up kept the route literals visible to the existing release check. The platform browser journey verifies both links, recovery-code sign-in, and API audience separation.

The staff draft is stacked on #49 over the payments-disabled validation candidate. It displays staff and grants, creates zero-permission memberships, confirms deactivation and reactivation, and uses the platform audit page for evidence. API and Chromium checks cover explicit grant replacement, unauthorized changes, session revocation, grant removal, zero-permission reactivation, super-admin exclusion from staff lifecycle, and cursor pagination.

The permission catalogue and editor are implemented in [draft #51](https://github.com/paxalpha/alphakolect_web/pull/51) after contract approval. Independent review of that draft and combined platform acceptance remain outstanding. Ownership transfer still needs a platform tenant-role lookup. P11 remains plan-gated. Both platform PRs remain draft and unmerged. The validation branch and main did not advance, and real-money execution remains disabled.

## Platform permission catalogue and editor

[Draft #51](https://github.com/paxalpha/alphakolect_web/pull/51) at `6fb7986e47a1cd9d3b892bd55f44045220359a3d` is stacked on #50 at `b752f3a14fc814283f91d58b0e1e7c260b33f8d7`. GitHub tested checkout `00fb4ecbb942cab6345d26b170c79f6480af8026`. The super-admin-only catalogue reads the database descriptors and records a required audit. Scoped replacement checks the full grant snapshot with the existing membership locks, preserves grants outside the catalogue and audits the committed change. Chromium verifies confirmation, stale-state and lost-response refresh, and the staff lifecycle regression. P11 remains gated, and real-money execution stays disabled.

[CI passed](https://github.com/paxalpha/alphakolect_web/actions/runs/49697817706) · [29 Chromium tests passed](https://github.com/paxalpha/alphakolect_web/actions/runs/49697817924) · [Operations passed](https://github.com/paxalpha/alphakolect_web/actions/runs/49697817781).
