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

## 2. Existing state

### 2.1 What `main` (`031e4db`) already holds for P11 — verified by reading the code

| Piece | State | Source |
|---|---|---|
| Schemas `loans` and `investments` | Created, **empty**; listed in Prisma's schema list | baseline migration `20260927000100`, `schema.prisma` line 25 |
| Chart accounts | System accounts exist for every business: `1300 Customer loans` (asset, non-negative, per customer — the **Loan wallet**), `2120 Customer investments` (liability, non-negative, per customer), `2300 Unearned loan interest` (liability, non-negative), `4200 Loan interest income`, `4300 Loan application charges`, `5300 Interest on investments` (expense). **There is no bad-debt expense account and no interest-receivable account** | `ledger.chart_template`, migration `20261023000100_ledger_core` |
| Posting templates (version 1) | `loan.disbursed_cash` (Dr 1300 / Cr 1200), `loan.disbursed_wallet` (Dr 1300 / Cr 1100), `loan.interest_charged` (Dr 1300 / Cr 2300), `loan.interest_earned` (Dr 2300 / Cr 4200), `loan.repaid_cash` (Dr 1200 / Cr 1300), `loan.repaid_wallet` (Dr 1100 / Cr 1300), `charge.loan_application` (Dr 2100 / Cr 4300), `withdrawal.savings_to_loan` (Dr 2100 / Cr 1300), `withdrawal.target_to_loan` (Dr 2110 / Cr 1300), `investment.created` (Dr 2100 / Cr 2120), `investment.interest` (Dr 5300 / Cr 2120), `investment.withdrawn` (Dr 2120 / Cr 2100). **A reversal needs no template: it is `ledger.post_reversal` (P6 §3.3). A write-off has no template** | same migration; P6 plan §4 |
| Posting rules | One writer, `ledger.post_entry`/`post_template` (definer, not executable by the app); non-negative accounts refuse to go below zero; every entry idempotent by key; a reversal is a new mirrored entry, at most once; a domain reverses its own entries (P6-9); the posting core has a `…_locked` form that re-asserts held projections without waiting (P8-10) | P6 §3.3, P8 §7 |
| Customer sub-accounts | A customer's `1300`, `2100`, `2110` and `2120` sub-accounts are opened by `ledger.open_subaccount` **at onboarding** (`customers.insert_customer_locked`, migration `20261025000300` line 106; the savings migration repeats it for existing customers, `20261027000100` line 391), so a loan or an investment never inserts an account (L3) | P6 §3.1, P6-2; the two migrations |
| Savings | Withdrawals to cash exist; **withdrawals to repay a loan do not** — the owner's Q8 answer deferred them "with loans" | `P8_OWNER_SAVINGS.md` Q8; P8 §1, §6 |
| Customers | `customers.current_agent`, branch scope, anonymisation. **Anonymisation already refuses a customer who "still has … a loan with the business"** (`BALANCE_NOT_ZERO`; the check reads the customer's `1300` balance, migration line 664) — P11 must keep that check true, not change it | `customers_functions`; `apps/api/src/modules/customers/service.ts:130` |
| Permissions | **None for loans or investments.** Existing: `merchant.savings.read`, `merchant.packages.manage`, `merchant.remittances.approve`, `merchant.withdrawals.create`, `merchant.ledger.{read,manage,post}` | `permission_catalog`, `savings_functions`, `ledger_commands_and_reads` |
| Contracts, API module, tables | **None.** No `loans` or `investments` module under `apps/api/src/modules`, no endpoint, no table, no Prisma model | search of contracts, API, schema and migrations: only the references above |
| Payments (P9) | `main` holds the **TransactPay** build (`payments_core`, `payments_functions`). The **Paystack** switch lives on `feat/p9-paystack` (`7a80448`) and is not in `main`; payouts are off there (P9-22) | §12 |
| Lock categories | Savings is 17; payments 18 and billing 19 on the P9/P10 branches (P10-12). **20 and 21 are assumed free for loans and investments** (A2, §14) | P8 §9; `P10_IMPLEMENTATION_PLAN.md` P10-12 |

### 2.2 What the owner has already decided (E)

| Source | Decision |
|---|---|
| BR 8.1 | Loans, applications, approvals and repayments are in scope |
| BR 8.2 | A repayment from the customer's Live wallet reduces that wallet, increases the business's Live wallet and reduces the Loan wallet |
| BR 8.3, 7.2 | A repayment can come from a withdrawal out of the Collection or Target Savings wallet |
| BR 4.4 | The Loan wallet is a record: the balance **still owed** |
| BR 4.5 | Money never moves from a Live wallet *into* a record wallet |
| BR 9.1 | Investments are kept (unused only because the system is in test) |
| BR 3 | Customers see their own balances and pay loan repayments from their Live wallet; agents record collections for their own customers **only**; staff do what the business owner allows |
| BR 11.1, 11.4 | Money records are never deleted: a mistake is a visible reversing entry; every money action records who and when |
| BR 11.3 | Anonymisation removes personal details; money records stay |
| P6 Q3 | Loan interest is recorded **at disbursement as unearned** and **counts as income as it is repaid** ("110 = 100 + 10") |
| P6 Q2 | Customer loans is an **asset**; a repayment is Dr cash / **Cr Customer loans**; moving savings to a loan is Dr savings / Cr Customer loans |
| P8 Q8 | Cash withdrawals first; **withdrawals to repay a loan come with loans** (that is, P11) |
| Follow-up F-A1 | Nothing is live; all current data is test data; nothing is carried over unless asked |

### 2.3 The legacy behaviour (read from `legacy/current-system`; all test data: 0 loans, 0 applications, 0 repayments, 0 investments in production)

| Area | What it did | What P11 does about it |
|---|---|---|
| Loan creation (`loanController.createLoan`) | Found the customer **by name**; refused a second running loan on the same *account number*; interest was a flat amount, or `principal × rate%` once, with the package consulted when the body gave none; total = principal + interest; remaining = total; status `Pending` | Customer by id inside the tenant; one running loan per customer kept as an assumption to confirm (Q6); interest fixed at approval (Q2) |
| Loan detail (`getLoanById`) | **Recomputed** interest as `rate% × months` for the detail view: a different figure from creation for the same loan (legacy defect) | Interest is stored once and never recomputed (P11-3) |
| Loan status (`updateLoanStatus`) | Any status could be set by anyone with the route; `Active` stamped the approver | An explicit state machine with a command per transition (§4.3); no free status write |
| Loan charge | Deducted from `collection_balance` by direct wallet writes and posted by `bookDoubleEntry` inside a swallowed `try/catch` ("Journal entry skipped"): a charge could be taken with no entry | Posted through the ledger inside the same transaction as the disbursement; a failure refuses the whole command (§8) |
| Repayment create (`repaymentController`) | `amountPaid` / `remainingAmount` read-modify-write on the loan with **no row lock**; status `Completed` when remaining ≤ 0 | One locked transaction: ledger and schedule together (§8) |
| Repayment delete | `destroy()` of the row with the loan's totals adjusted by hand and **no reversing entry** (inventory G6) | A reversal command only; nothing deleted (BR 11.1) |
| Loan applications | The `LoanApplication` model's camelCase columns did not match the snake_case table, so the applications API could not work; the frontend's "applications" page called `/loans` and created loans directly | A real application entity with its own table and endpoints (§4, §7) |
| Investments | `investments` (amount, rate, duration in days, status Active / Completed / Matured / Cancelled, `maturity_date`, `total_return`), `investment_applications` (target amount, duration, status), `investment_transactions` (deposit / withdrawal / interest, by package); 7 journal postings; the list page called the *applications* API; `merchantId = req.user.id \|\| body.merchantId \|\| 1` (a tenancy hole) | The tenant comes from the session only; the funding-maturity-withdrawal model of Q11; the page/API naming is P13's |
| Package kinds | `packages` held collection, loan and investment kinds in one 55-column table with 22 unmapped columns | Separate loan and investment packages in their own tables (P8 already moved savings packages out) |
| Uploads | `POST /loans` took a multer form upload (the loan form) | Documents are P12's private storage; not in P11 (A9) |

The inventory's question (§1.13 item 6: are loans and investments intended features or abandoned?) is answered by
BR 8.1 and 9.1: **in scope**.

