# P11 implementation plan — loans and investments

**Status: revision 1 (2026-11-28), DRAFT for the independent reviewer. No code, no migration and no contract has been
written, and none will be until the plan is reviewed and implementation is authorized.** The lane's orientation is
`docs/architecture/lanes/P11_LANE.md` (not the specification). The owner's open questions are
`docs/business/P11_OWNER_LOANS_INVESTMENTS.md`, **unanswered**: every owner-dependent point below is marked as such and
is never inferred.

| | |
|---|---|
| Branch / PR | `feat/p11-loans-investments`, draft [PR #15](https://github.com/paxalpha/alphakolect_web/pull/15), base `main` |
| Base | `main` at `031e4db` (PR #11, the P9 TransactPay build) — **it lacks the P9 Paystack branch and the P10 branches** (§12 pins them) |
| CI evidence at brief time | PR #15 head `63a8b79`: CI run `46095560870` success (format, lint, typecheck, test, build; API contract; gitleaks). The earlier head `96181e6` had failed the secret scan, fixed by `63a8b79` (the two reviewed P9 fingerprints) |
| Inputs | `BUSINESS_RULES.md` §3, 4.4–4.5, 7, 8, 9.1, 11; `RESTRUCTURING_MAP.md` P11 row, §7.2 and the P8 row; `TARGET_ARCHITECTURE.md` §7 (ledger), §8 (wallets), §10 (loans), §12 (OPEN-9), module list; `P6_IMPLEMENTATION_PLAN.md` (§3, §4 templates, §7); `P8_IMPLEMENTATION_PLAN.md` (§1 not-in-P8, §6, P8-7 to P8-12); `P6_OWNER_ACCOUNTS_AND_MAPPINGS.md` (Q3); `P8_OWNER_SAVINGS.md` (Q8); `CURRENT_SYSTEM_INVENTORY.md` §1.10, §1.11, flows F6, F10–F12, gaps G6–G9; `legacy/current-system/backend` loan, repayment and investment controllers and migrations; the P9 plan (P9-22, payout dependency record) on `feat/p9-paystack` and the P10 plan on `feat/p10-billing-paystack` |
| Exit (RESTRUCTURING_MAP P11 row) | BR-8.1–8.3 tests; OPEN-9 decisions applied |

## How to read the labels

Each statement carries one of these, so the reviewer can tell what is settled from what is not.

| Label | Meaning |
|---|---|
| **E** (established) | Stated by the owner's signed rules or answers, the closed P6/P7/P8 plans, or the code on `main`; the source is cited |
| **D** (decision proposed) | A choice this plan makes using the project lead's standing instruction (take the recommended option, record it); the reviewer may overrule it. Numbered `P11-n` (§14) |
| **A** (assumption) | Something this plan relies on and has not verified; each is listed with how it will be checked (§14) |
| **Q** (owner question) | Only the owner can decide; asked in `P11_OWNER_LOANS_INVESTMENTS.md`, numbered `Q1`–`Q14` there. Never inferred; the design is built so an answer changes data or one forward migration, not the structure where possible |

## 1. Scope

**In P11 (E: the restructuring map's P11 row and the lane document):**

*Loans* — loan packages (the terms a business offers); applications; approval and rejection; the **disbursement record**
(the record and the books of handing the money over, never a transfer); the repayment schedule; outstanding principal
and interest; repayment posting from cash, and from a withdrawal out of Collection or Target Savings (BR-7.2, 8.3,
promised by P8 Q8); repayment reversal; the loan charge (OPEN-9, the legacy "package loan charges"); defaulting and
write-off (subject to Q10); customer-side reads.

*Investments* — investment packages; applications; funding; interest at maturity; withdrawal of a matured investment;
customer-side reads.

*Across both* — the business rules, tenant isolation, permissions, the double-entry tests, the activity-record events,
and the contract and API for the above.

**Not in P11:**

| Excluded | Why / where it goes |
|---|---|
| Any real disbursement (cash leaving a Live wallet to a customer's wallet or bank account) | A disbursement by wallet or bank **is a payout, and payouts are off** and refused in production (P9-22, `PAYSTACK_PAYOUTS`; condition 8 of the P9 payout dependency record needs the owner's explicit approval and P10's fee and stamp-duty posting). P11 designs and tests the record and the accounting of it, never an order and never a call (§5.5, P11-6) |
| Repayment from a customer's Live wallet | Needs customer Live wallets, which are feature-gated until OPEN-12 (`TARGET_ARCHITECTURE` §8) and P9's verified payment events. Designed as a gated path (§5.4); no order is created in P11 (P11-7) |
| Any change to `payments`, `ledger` core functions, or P10's billing | Cross-lane: only the interfaces in §12 are used; a change goes to that lane's review first (lane rule 5) |
| Documents (loan forms, selfies) | P12 documents module; P11 stores a reference column only if P12's contract exists (A9, §14) |
| Notifications of due or overdue instalments | P12 outbox; P11 exposes the overdue read it will use |
| Interest on investments paid periodically, top-ups, early withdrawal, rollover | Not requested by any signed rule; asked as Q11–Q12 |
| Late-payment penalties | No rule or legacy behaviour exists; asked as Q10 |
| Customer self-service application for a loan or investment | BR §3 gives customers view and repayment only; asked as Q7 and Q13 |
| UI | P13; this plan names the legacy pages it replaces (§2.3) |

