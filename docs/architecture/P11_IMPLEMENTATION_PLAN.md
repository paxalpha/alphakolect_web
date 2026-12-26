# P11 implementation plan — loans and investments

**Status: DRAFT for the independent reviewer. Slice A remains blocked.** The lane's orientation is
`docs/architecture/lanes/P11_LANE.md`. The [owner decision register](P11_OWNER_DECISION_REGISTER.md) consolidates
the signed answers, the later delegated rulings and the decisions still due.

| | |
|---|---|
| Branch / PR | `feat/p11-loans-investments`, draft [PR #15](https://github.com/paxalpha/alphakolect_web/pull/15), base `main` |
| Base | Historical planning base `031e4db`. The implementation base still needs to be named under §31.3 E-6. See the [current dependency pins](P11_DEPENDENCY_PINS.md) for the observed heads. |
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
| Customers | `customers.current_agent`, branch scope, anonymisation. **Anonymisation already refuses a customer who "still has … a loan with the business"** (`BALANCE_NOT_ZERO`; the check refuses when **any** of the customer's sub-account projections is non-zero — `1300` and `2120` included — migration line 664) — P11 must keep that check true, not change it | `customers_functions`; `apps/api/src/modules/customers/service.ts:130` |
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

## 3. The rules this phase must satisfy

Each rule has a number the tests cite. **E** = signed by the owner; **D**/**Q** as in the labels above.

| # | Rule | Label | Test (§9) |
|---|---|---|---|
| BR-8.1 | Loans, applications, approvals and repayments exist | E | loan lifecycle suite |
| BR-8.2 | A Live-wallet repayment reduces the customer's wallet, increases the business's, and reduces the Loan wallet | E, **gated** | the gated path's contract and refusal tests (§5.4); real-money tests wait for OPEN-12 (the map's own P8b rule: sandbox, production flag off) |
| BR-8.3 / 7.2 | A repayment can come from a withdrawal out of Collection or Target Savings, reducing that wallet at once and never above its balance (7.3, 7.4) | E | repayment-from-savings suite |
| BR-4.4 | The Loan wallet is the balance **still owed** — it equals the customer's outstanding principal **plus** unpaid interest (P6 Q3 puts interest in `1300`) | E | invariant L-1 (§5.6) |
| BR-4.5 | No Live → record wallet movement | E | nothing in P11 reads or writes a Live wallet (static guard) |
| BR-3 | Agents record collections only; staff only what the owner grants; customers see their own; nobody sees another business | E | authorization, policy and isolation matrices |
| BR-3.1 | No cross-tenant read or write | E | tenant isolation matrix + RLS catalog guard |
| BR-11.1 | Money records are never deleted; a mistake is a visible reversing entry | E | reversal suite; static guard: no `DELETE`/`UPDATE` of money rows by the app role |
| BR-11.3 | Anonymisation leaves money records; a customer with a loan or an investment balance is refused | E | the existing anonymisation test extended (§9) |
| BR-11.4 | Every money action records who and when | E | each command row and entry carries the actor; activity events (§7.3) |
| P6 Q3 | Interest is unearned at disbursement and income as it is repaid | E | interest-recognition suite |
| P6-9 | A domain reverses its own entries | E | repayment and disbursement reversal commands; the generic reversal endpoint still refuses them |
| P6 §7 | Post only through templates | E | static guard on the new functions: no direct entry inserts |
| **Interest rule** | A flat percentage of the principal for the whole loan, fixed at approval | **Q2**, D P11-3 | rounding and no-recompute tests |
| **Recognition rule** | Cumulative-floor proportional recognition (§5.3) | **Q3**, D P11-4 | recognition edge tests |
| **One running loan** | One loan not completed or written off per customer | **Q6**, A | the second-loan refusal test |
| **Schedule** | Equal instalments on the product's frequency | **Q5**, D P11-5 | schedule edge tests |
| **Early settlement, overpayment** | Early settlement owes the whole interest; overpayment refused | **Q9**, D | refusal tests |
| **Loan charge** | Taken from Collection at disbursement | **Q4**, D P11-8 | charge tests |
| **Investment** | Fixed term, flat rate, interest at maturity, no early withdrawal | **Q11, Q12**, D P11-10 | investment suite |

Where a **Q** answer later differs, the design absorbs it as follows: the recognition rule, the schedule rule, the charge
timing and the interest kind each sit in **one** function (`loans.compute_terms`, `loans.recognise_interest`, the
disbursement command) so a different answer is a forward migration of that function, never a change of tables (the P6
posture: "the chart and the templates are data").

## 4. Domain model

All tables in the `loans` and `investments` schemas, which exist and are empty on `main`. Conventions copied from P8
(E): money is `bigint` kobo with a range CHECK (`BETWEEN 1 AND 10000000000000`, ADR-11); every table carries
`merchant_id`, a composite foreign key `(merchant_id, customer_id)` to `customers.customers`, and a foreign key to the
merchant; **RLS enabled with an app policy and no app privilege on the tables** — all access is through definer
functions, permission-checked in the database (B1, R19), so the app role cannot read or write a row directly (the P8
pattern); UUIDv7 keys; rows are never deleted; terms never change once written (P8-7).

### 4.1 Loans

| Table | Holds | Notes |
|---|---|---|
| `loans.products` | name (one active per merchant), `interest_rate_bps` (flat, for the whole loan), `frequency` (`daily`/`weekly`/`monthly`), `installments` (count), `charge_minor` (the loan charge, 0 allowed; **superseded for the first slice by §25.2: the column and the charge leg arrive with Q4's answer, in one later migration**), `min_minor`, `max_minor`, status `active`/`archived`, creator | Terms immutable (a new product for new terms; rename and archive only). Interest kind and frequency are Q2/Q5 answers held as data. The legacy "package" for loans |
| `loans.applications` | customer, product, `requested_minor`, purpose, notes, status `pending` → `approved` / `rejected` / `cancelled`, applied-by and decided-by membership, decided-at, reason, the applicant's idempotency key | Unique per actor on the key. One pending application per customer (D P11-11). Branch is the customer's (P7 branch scope) |
| `loans.loans` | application (unique: one loan per application), customer, product, **a snapshot of the terms at approval** (`principal_minor`, `interest_minor`, `charge_minor`, `frequency`, `installments`), `total_minor = principal + interest`, status, `approved_*`, `disbursed_*` (method, who, when, the cash-handed-over reference), `paid_minor`, `interest_earned_minor`, `defaulted_*`, `written_off_*`, the ledger entry ids of the disbursement | Status machine in §4.3. `paid_minor` and `interest_earned_minor` are updated only inside the repayment commands, under the loan's lock, and are checked against the ledger by invariant L-1 |
| `loans.installments` | loan, number, due date, `due_minor`, `principal_part_minor`, `interest_part_minor`, `paid_minor` | Created at disbursement (the schedule starts when the money is handed over); never edited except `paid_minor` by a repayment or its reversal. "Overdue" is a **read** (due date before today and `paid_minor < due_minor`), never a stored flag |
| `loans.repayments` | loan, customer, `amount_minor`, `source` (`cash`, `collection_savings`, `target_savings`; `live_wallet` is not accepted until §5.4's gate), who recorded it, the date received, status `posted`/`reversed`, the entry ids (the repayment and the interest recognised), the actor's idempotency key (unique per actor), reversal who/when/why | Never deleted (BR 11.1). A repayment from savings also holds the savings movement it came from (one record, two entries — §5.2) |
| `loans.repayment_allocations` | repayment, installment, `amount_minor` | Exactly what a repayment paid on each instalment, so a reversal restores the schedule without re-deriving it |

### 4.2 Investments

| Table | Holds | Notes |
|---|---|---|
| `investments.products` | name (one active), `rate_bps` (flat for the term), `term_days`, `min_minor`, status | Terms immutable (as P8-7). Q11 |
| `investments.applications` | customer, product, `amount_minor`, status `pending` → `approved` / `rejected` / `cancelled`, applied-by, decided-by, reason, the actor's key | One pending per customer and product (D P11-11) |
| `investments.investments` | application (unique), customer, product, **terms snapshot** (`principal_minor`, `interest_minor` = `floor(principal × rate_bps / 10000)`, `term_days`), `funded_on`, `matures_on`, status `active` → `matured` → `withdrawn` (or `reversed`), funded-by, matured-at, withdrawn-by/at, the entry ids of funding, interest and withdrawal | Funded only from the customer's Collection savings (Q11), in the same command that approves it (§5.7). The interest is recorded **at maturity** (D P11-10) |

### 4.3 The state machines

```
loan application:  pending ──approve──► approved (creates the loan, status approved)
                   pending ──reject───► rejected (terminal, reason)
                   pending ──cancel───► cancelled (terminal, by applicant staff or approver)

loan:              approved ──disburse──► active          (schedule created, entries posted)
                   approved ──cancel────► cancelled        (nothing was posted)
                   active ──last repayment──► completed    (paid_minor = total_minor)
                   active ──mark defaulted──► defaulted     (by hand; repayments still accepted)
                   defaulted ──repayment brings paid to total──► completed
                   active|defaulted ──write off (gated by Q10)──► written_off
                   active ──reverse disbursement (only if no posted repayment)──► reversed
                   completed|written_off|reversed|cancelled: terminal

repayment:         posted ──reverse──► reversed (terminal; the loan returns to active or defaulted, installments restored)

investment application: pending ──approve (= fund)──► approved (creates the investment, active)
                        pending ──reject / cancel──► rejected / cancelled
investment:        active ──maturity (the worker, on or after matures_on)──► matured
                   matured ──withdraw──► withdrawn (terminal)
                   active ──reverse funding (a mistake, before maturity)──► reversed (terminal)
```

Every transition is its own command with its own permission, its own row lock and its own activity event; **no
command sets a status from a request body** (the legacy `updateLoanStatus` defect).

## 5. Ledger accounting and posting templates

Everything posts through P6's templates, in the command's own transaction, using the `…_locked` posting core (P8-10) after
the command has taken **every projection it will post to in one sorted acquisition** (L3, L6). Nothing in P11 inserts an
entry, a line or an account directly (static guard, §9). Entry keys derive from the command: `loan:{loanId}:disburse:principal`,
`…:interest`, `…:charge`; `repayment:{repaymentId}:cash`, `…:interest`; `investment:{id}:fund`, `…:interest`, `…:withdraw`.
A retry reaches the same keys and returns the first answer (§8). **Narratives carry the loan or investment number and the
date, never a name** (BR 11.3: anonymisation removes names; money records stay).

### 5.1 Disbursing a loan in cash (E templates; the method is Q1; D P11-6)

One command, one database transaction, up to three entries:

| Entry | Template | Debit | Credit | Amount |
|---|---|---|---|---|
| Principal handed over | `loan.disbursed_cash` | `1300` customer | `1200` Cash at office | principal |
| Interest charged, unearned (P6 Q3) | `loan.interest_charged` | `1300` customer | `2300` Unearned loan interest | interest |
| Loan charge (Q4, only if > 0) | `charge.loan_application` | `2100` customer | `4300` Loan application charges | the product's charge |

After it, the customer's Loan wallet (`1300`) holds principal + interest, the books show the interest as unearned, and
the charge has left the customer's Collection wallet as revenue. `1200` is non-negative: **if the office cash is less than the principal the
command is refused (`INSUFFICIENT_BALANCE`) and nothing is written** — the ledger's rule, not a separate check. The cash
actually handed over is recorded by the person who hands it over (the permission of §6); the system never moves it.

**Gap G-1 (recorded, §15):** `1200` grows only by approved remittances. A business that lends from its bank cash has no
template moving `1000` to `1200`, so such a loan cannot be disbursed. This plan does **not** invent a template; it
asks the reviewer whether to add `cash.drawn_from_bank` (Dr 1200 / Cr 1000) as a P6 template version (data, versioned; a
P6 interface addition that needs P6-lane review — lane rule 5) or to accept the limit.

### 5.2 Repayments (E templates; sources are BR 8.2/8.3 and Q8)

| Source | Entry | Template | Debit | Credit |
|---|---|---|---|---|
| Cash at the office (staff-recorded, Q8) | the repayment | `loan.repaid_cash` | `1200` | `1300` customer |
| Collection wallet (BR 8.3, 7.2) | the repayment | `withdrawal.savings_to_loan` | `2100` customer | `1300` customer |
| Target Savings wallet (BR 8.3, 7.2) | the repayment | `withdrawal.target_to_loan` | `2110` customer | `1300` customer |
| Customer Live wallet (BR 8.2) | — | `loan.repaid_wallet` (`1100` / `1300`) | **not built in P11** (§5.4) | |
| Any of the above | interest recognised (P6 Q3) | `loan.interest_earned` | `2300` | `4200` Loan interest income (only if the amount recognised is > 0) |

A repayment from savings is **one command with two ledger effects and no cash**: the savings wallet falls at once (BR
7.3) by the ledger's non-negative rule on its locked projection, so a repayment above the balance is refused (BR 7.4),
and the Loan wallet falls by the same amount. **P11 does not change P8's tables** (P11-9, §14): P8's `savings.movements`
kinds are a closed CHECK; the repayment is read in the loan's repayments and in the ledger statement of `2100`/`2110`.

The amount of a repayment is limited to what is still owed on the loan (`total − paid`): above it the command is refused
(`OVERPAYMENT`, Q9); the ledger's non-negative rule on `1300` is the second line of defence.

### 5.3 Recognising interest (P6 Q3 answered; the allocation rule is Q3 here; D P11-4)

Interest is earned as the loan is repaid, **in proportion**, by one function:

```
earned_to_date(paid) = floor( paid × interest_total / total )          -- numeric arithmetic, never bigint
recognised_now       = earned_to_date(paid_after) − earned_to_date(paid_before)
```

`paid × interest_total` can reach 10^26 kobo² (the amount range is 10^13), beyond a 64-bit integer: **the SQL uses
`numeric`** and the test suite carries an overflow case. The cumulative floor makes the sum of what is recognised equal
the interest exactly when the loan is fully paid (`earned_to_date(total) = interest_total`), with no rounding left over
and no "last payment takes the remainder" special case.

Worked example (kobo shown as naira for reading): principal ₦100,000, flat 10% → interest ₦10,000, total ₦110,000; four weekly
instalments of ₦27,500 (principal part ₦25,000, interest part ₦2,500 — each instalment's parts are floored and the last
takes the remainder so they sum to the whole). A repayment of ₦27,500: `earned_to_date(27,500) = floor(27,500 × 10,000 /
110,000) = ₦2,500` → entries Dr 1200 / Cr 1300 ₦27,500 and Dr 2300 / Cr 4200 ₦2,500. The Loan wallet is ₦82,500, unearned
interest ₦7,500 (₦10,000 − ₦2,500), income ₦2,500.

If the owner answers Q3 differently (interest first, or principal first) only `earned_to_date` changes (a forward
migration of one function); the tables, templates and invariants are unaffected.

### 5.4 Repayment from the customer's Live wallet (BR 8.2): gated, not built in P11 (D P11-7)

`loan.repaid_wallet` exists. It would be posted when P9's verified payment event confirms a transfer customer VA →
business VA, never before (`TARGET_ARCHITECTURE` §6: the ledger never records real-money movement the provider has not
confirmed). It depends on customer Live wallets (feature-gated until OPEN-12), on P9's payment orders, on the Paystack
adapter (on `feat/p9-paystack`, not in `main`), and on KYC limits (P12). **P11 builds none of it**: `loans.repayments.source`
excludes `live_wallet` by CHECK; adding it is a forward migration after the P9 Paystack branch merges, with the order
reference and an event idempotency key `(provider, provider_tx_id)` as P9 defines. P11 documents the interface (§12) so
the reviewer can see exactly what the later change needs. The owner's BR 3 ("customers pay loan repayments from their
Live wallet") is therefore **not delivered by P11** and the release record says so.

### 5.5 A disbursement by wallet or bank transfer is a payout — and payouts are off (E; D P11-6)

P9-22: payouts are off unless `PAYSTACK_PAYOUTS=on`, and `on` is refused in production; the owner's explicit approval and
P10's posting of the transfer fee and stamp duty (owner Q9: the business bears both) come first (payout dependency record,
conditions 8 and 13). Therefore in P11:

- `loans.loans.disbursement_method` accepts **`cash` only** (CHECK). A request naming `wallet` or `bank` is refused
  `422 PAYOUTS_OFF` before any lock is taken; **no payment order is created, no provider is called, no `payments` table is
  read or written** (static import guard: the `loans` module may not import `payments`).
- The books for it are designed, not built: `loan.disbursed_wallet` (Dr 1300 / Cr 1100) would post **after** a confirmed
  payout, together with P10's fee and stamp-duty entries, in a two-phase flow (order `pending` → provider confirms → post).
  P9-R6 (the payout lacks `accountName` and a name enquiry) and P7's lack of customer bank details (A10) are prerequisites.
- A later phase that turns it on needs the owner's explicit approval (P9 dependency record) and its own review; nothing
  in P11's tests, fixtures or configuration switches any payout switch on.

### 5.6 Interest, charges and write-off: what is not covered by an existing template

| Event | Treatment |
|---|---|
| **Write-off (Q10)** | The chart has no bad-debt account. A write-off needs `5400 Bad debts` (expense) and two templates, because a template takes one amount: `loan.written_off_interest` (Dr 2300 / Cr 1300, the unearned remainder `interest − earned`) and `loan.written_off_principal` (Dr 5400 / Cr 1300, the rest of the outstanding). Account and templates arrive in **one forward migration** of `ledger.chart_template` and the existing ledgers (the P6 posture for an owner's answer), versioned. **Not built unless the owner answers Q10 yes**; the final account wording is also OPEN-8 (accountant) |
| **Defaulting** | A status only (`defaulted`); **no entry** — a default is not a ledger event (the receivable stays an asset until written off) |
| **Late penalties, rebates on early settlement** | None (Q9, Q10 suggestions). No template |
| **Repayment reversal** | `ledger.post_reversal` of both entries, newest repayment first only (§5.8) |
| **Disbursement reversal** | `ledger.post_reversal` of its entries; allowed only while no posted repayment exists; loan → `reversed` |

### 5.7 Investments (E templates; the model is Q11, D P11-10)

| Command | Template | Debit | Credit | When |
|---|---|---|---|---|
| Fund (the approval of the application) | `investment.created` | `2100` customer | `2120` customer | on approval, atomically, principal; refused above the Collection balance (BR 7.4's rule) |
| Mature | `investment.interest` | `5300` Interest on investments | `2120` customer | at or after `matures_on`, by the worker, idempotent by `investment:{id}:interest`; the interest is the stored `interest_minor` |
| Withdraw | `investment.withdrawn` | `2120` customer | `2100` customer | principal + interest, in one entry, by staff with the permission, only when `matured`; the customer then withdraws cash through P8 as usual |
| Reverse the funding (a mistake) | `ledger.post_reversal` | — | — | only while `active`, with a reason |

Interest is recognised as an expense **when it is due** (maturity), not accrued daily: the simplest rule that matches the
owner's templates (A5, §14). The investment is a record, not money: **no Live wallet is involved** (BR 4.5), no payout, and
nothing in this section depends on P9.

### 5.8 Reversals (BR 11.1, TA-4; D P11-12)

A repayment or a disbursement is reversed **only by its own command**, which reverses each of its entries with
`ledger.post_reversal` (each at most once, the unique index deciding under concurrency) and restores the loan and the
schedule from the stored allocations; the generic `POST …/ledger/entries/{id}/reversal` still refuses these entries (P6-9).
A repayment can be reversed **only if it is the newest posted repayment of the loan**: interest recognition is a
function of the cumulative amount paid, so reversing an older repayment while a newer stands would leave a rounding
residue of up to one kobo in `4200`; reversing newest-first leaves none. To correct an older one, reverse the newer ones
first and record them again. This is a deliberate restriction (§15 R-3), and the property test checks that any
sequence of repayments and newest-first reversals returns every account to its earlier balance.

### 5.9 The invariants (checked by tests and by an operator function)

| # | Invariant |
|---|---|
| L-1 | For every customer: the `1300` projection = Σ over their loans in `active` or `defaulted` of `total − paid − written_off` (a loan that is `completed`, `reversed`, `written_off` or `cancelled` contributes zero) |
| L-2 | For every business: the `2300` projection = Σ over its loans of `interest − earned − interest_written_off` |
| L-3 | Each loan: `paid_minor` = Σ posted repayments; = Σ `installments.paid_minor` = Σ `repayment_allocations`; Σ instalment `due_minor` = `total_minor`; Σ parts = principal and interest |
| L-4 | Every entry posted for a loan or investment carries its template version and a source reference naming the loan, repayment or investment |
| L-5 | For every customer: the `2120` projection = Σ of their investments' `principal` (+ `interest` once matured) not yet withdrawn or reversed |
| L-6 | A loan is `completed` exactly when `paid_minor = total_minor`; a `completed` loan's `earned` = `interest_minor` |

`loans.verify_balances()` (**revised in §29.1: a mutating, scheduler-called, definer-only task that records findings; the operator reads them through separate functions**) checks L-1 to L-6 in the same way as P6's
`ledger.verify_projections()`; running it nightly and alerting was proposed as P12's obligation; **§26's "operator function" is itself superseded by §28.1/§29.1: `loans.verify_balances` is scheduler-called through P12's `jobs.run_scheduled_task`, writes its findings, and the operator only reads them**.

## 6. Permissions and tenant isolation

### 6.1 Permissions (D P11-13; the grants and the wording are Q7, Q14 — **not decided by this plan**)

New catalog entries, all `merchant` audience. Following P5/P6/P8, the owner approves each permission's wording in a form
**before** the migration is written (P6/P8 forms are the precedent), and every one is grantable by the business owner to
staff. **None is grantable to agents or to the platform** (BR 3: agents record collections only; platform staff see a
business's money records only on a separate grant, and P11 adds no platform endpoint).

| Permission | Allows | Scope | Needed by |
|---|---|---|---|
| `merchant.loans.read` | List and read loans, applications, schedules, repayments, products | branch (customer's branch, P8-11) for customer-bound reads; products business-wide | all reads |
| `merchant.loans.manage` | Create, rename and archive **loan products** | business-wide | §7 products |
| `merchant.loans.apply` | Record or cancel an application for a customer | branch | applications |
| `merchant.loans.reject` | Reject a loan application | branch | Slice A rejection |
| `merchant.loans.approve` | Proposed later authority to approve an application or mark a loan defaulted | branch | Slice B decisions |
| `merchant.loans.disburse` | Record that the loan money was handed over (the disbursement); reverse a disbursement | branch | disbursement |
| `merchant.loans.repay` | Record a repayment (cash, or from savings); reverse a repayment | branch | repayments |
| `merchant.loans.writeoff` | Write a loan off — **only if Q10 is answered yes** | branch | write-off |
| `merchant.investments.read` | List and read investments, applications, products | branch / business-wide for products | reads |
| `merchant.investments.manage` | Create, rename and archive investment products | business-wide | products |
| `merchant.investments.approve` | Apply for, approve (fund) or reject an investment; reverse a funding | branch | funding |
| `merchant.investments.withdraw` | Withdraw a matured investment into the Collection wallet | branch | withdrawal |

Why separate *approve* from *disburse* from *repay*: the owner's rule 3 lets each business owner decide staff levels
("record-only, or record and approve", Q7c); keeping the money-handing step on its own permission lets a business
choose to separate duties, and Q7 asks whether any business needs them **always** separate (a database-enforced
"approver ≠ person who hands over the money" rule is available as a one-line check and is **not** applied unless the owner answers Q7's second
option). Reading a loan never needs a money permission, and a session that may repay but not read gets a repayment's
answer without reading the books (the P6-8 posture).

### 6.2 Tenant isolation (E: BR 3.1, P4/P5 matrices)

- **The business comes from the session** in every function (R19); never from a body, a path or a parameter (the legacy
  `merchantId = body.merchantId || 1` hole). A foreign loan, application, product or investment id answers `404`, the
  same as a missing one (the tenant isolation matrix).
- **RLS on every new table** with the app policy, **no app privilege** on any of them; every read and write is a definer
  function that checks the permission in the database (`tenancy.assert_authority`) and the branch scope.
- **Composite foreign keys** `(merchant_id, customer_id)`, `(merchant_id, product_id)`, `(merchant_id, loan_id)` so a
  child row can never reference another business's parent; the RLS catalog guard and the grants inventory list the new
  tables.
- **Branch scope** exactly as customers and savings (P7, P8-11): a restricted staff member sees and acts on their branch's
  customers' loans and investments only; products are business-wide.
- **The customer audience** reads only its own loans, schedule, repayments and investments (`self_*` functions keyed by
  the session's customer; a customer of another business is invisible). A customer has **no write** in P11 (Q7, Q13).
- **Agents and platform:** no loan or investment endpoint (the matrix asserts `403`/`404` per audience).
- **Suspension (P10):** the central middleware already makes a suspended business's customers read-only and blocks
  agents; P11 inherits it by registering its endpoints in the same matrix (A7, §14).
- **Activity record (TA-14):** identifiers and amounts only, never a name or a free-text note's content (§7.3).

## 7. Interfaces (D P11-14: the endpoint set; paths follow P6 and P8; amounts are kobo strings, ADR-11)

Contracts are written first in `packages/contracts` (zod + the endpoint registry), the OpenAPI is regenerated and the
`openapi:check` and the oasdiff breaking-change check run in CI. The frozen route map (99 operations at P8) grows by
the endpoints below; the registry-parity test covers them. Money commands carry an `Idempotency-Key` (P6, P8-9).

### 7.1 Merchant (business owner and staff)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /v1/merchant/loan-products` · `POST` · `PATCH …/{productId}` | `loans.read` / `loans.manage` | rename or archive only (terms immutable) |
| `GET /v1/merchant/loan-applications` · `GET …/{applicationId}` | `loans.read` | filters: customer, status, branch; cursor |
| `POST /v1/merchant/loan-applications` | `loans.apply` | body: customer, product, requested amount, purpose, notes; `Idempotency-Key` |
| `POST …/loan-applications/{applicationId}/approval` | `loans.approve` | fixes the terms (principal, interest, charge, frequency, instalments) and creates the loan, status `approved`; may approve a **lower** amount than requested (the approver names it), never higher |
| `POST …/loan-applications/{applicationId}/rejection` · `…/cancellation` | `loans.reject` / `loans.apply` | reason required for a rejection |
| `GET /v1/merchant/loans` · `GET …/{loanId}` | `loans.read` | the loan, its schedule (with overdue as a computed field), outstanding principal and interest, repayments |
| `POST …/loans/{loanId}/disbursement` | `loans.disburse` | cash only (§5.5); posts §5.1; creates the schedule; `Idempotency-Key` |
| `POST …/loans/{loanId}/disbursement/reversal` | `loans.disburse` | only while no posted repayment exists; reason required |
| `POST …/loans/{loanId}/repayments` | `loans.repay` | body: amount, `source` (`cash` \| `collection_savings` \| `target_savings`), date received; posts §5.2–5.3; `Idempotency-Key` |
| `POST …/loans/{loanId}/repayments/{repaymentId}/reversal` | `loans.repay` | newest posted repayment only (§5.8); reason required |
| `POST …/loans/{loanId}/default` | `loans.approve` | marks `defaulted`; no entry |
| `POST …/loans/{loanId}/write-off` | `loans.writeoff` | **only if Q10 is yes**; otherwise not registered |
| `GET /v1/merchant/loans/overdue` | `loans.read` | instalments past due, by branch and customer; the read the P12 notifications will use |
| `GET/POST /v1/merchant/investment-products` · `PATCH` | `investments.read` / `investments.manage` | as loan products |
| `GET/POST /v1/merchant/investment-applications` · `GET …/{id}` | `investments.read` / `investments.approve` | applying and funding are one permission here (Q13 may split it) |
| `POST …/investment-applications/{id}/approval` | `investments.approve` | **funds it**: posts `investment.created`, creates the investment; refused above the Collection balance |
| `POST …/investment-applications/{id}/rejection` · `…/cancellation` | `investments.approve` | |
| `GET /v1/merchant/investments` · `GET …/{investmentId}` | `investments.read` | status, maturity date, interest |
| `POST …/investments/{investmentId}/withdrawal` | `investments.withdraw` | matured only; posts `investment.withdrawn`; `Idempotency-Key` |
| `POST …/investments/{investmentId}/funding-reversal` | `investments.approve` | active only; reason required |

Approving **is** a decision, not a request for the money: an approved loan holds no money and posts nothing until the
disbursement command. A customer can be approved today and handed the cash tomorrow.

### 7.2 Customer (mobile app; read only in P11)

`GET /v1/customer/loans` · `GET /v1/customer/loans/{loanId}` (the schedule, what is still owed, repayments, overdue) and
`GET /v1/customer/investments` · `GET …/{investmentId}`. No other write exists. (Applying from the app and repaying
from the Live wallet are not delivered by P11: Q7, Q13, §5.4.)

### 7.3 Errors and events

| Errors (stable codes) | |
|---|---|
| `409` | `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_IN_PROGRESS` (P6); `LOAN_STATE` (a command not allowed in the loan's status, e.g. repaying an `approved` loan); `ALREADY_REVERSED`; `RUNNING_LOAN_EXISTS` (Q6); `PRODUCT_NAME_TAKEN` |
| `422` | `INSUFFICIENT_BALANCE` (office cash, or the savings wallet, or the Collection wallet for a charge or a funding); `OVERPAYMENT`; `PAYOUTS_OFF` (§5.5); `NOT_REVERSIBLE` (later repayments exist, §5.8); `AMOUNT_OUT_OF_RANGE` (the product's bounds); `PRODUCT_ARCHIVED`; `NOT_MATURED`; `CUSTOMER_INACTIVE` (P7-13) |
| `404` | not found **or another business's** (never a `403` that reveals existence) |
| `403` | the permission is missing, or the audience is wrong |

Activity events (atomic, pattern A, **identifiers and amounts only**, TA-14), mirrored in the audit catalog: `loans.product_created`,
`loans.product_updated`, `loans.application_created`, `loans.application_decided`, `loans.loan_disbursed`,
`loans.disbursement_reversed`, `loans.repayment_recorded`, `loans.repayment_reversed`, `loans.loan_defaulted`,
`loans.loan_written_off` (only with Q10), `investments.product_created`, `investments.product_updated`,
`investments.application_created`, `investments.application_decided`, `investments.funded`, `investments.matured`,
`investments.withdrawn`, `investments.funding_reversed`. A refusal by the database alone is recorded best effort (`…/denied`),
as in P6 to P8.

## 8. Failure handling, concurrency and the lock order

### 8.1 Principles (E from P6/P8)

One command is one database transaction; **nothing is written unless the outcome is `ok`**; every money command is
idempotent; the ledger never runs ahead of reality — and in P11 there is no provider, so nothing in P11 can leave the
books and a provider out of step. Retries return the first answer; a different body under a used key is `409`.
Idempotency is held **on the command's own row**, unique per actor (`(merchant, actor, idem_key)`, P8-9), checked under
the posting's locks; entry keys derive from the command (§5).

### 8.2 The failures and their outcomes

| Failure | Outcome |
|---|---|
| The same request retried (client timeout, double click) | The first answer; one set of entries (the unique `(merchant, actor, idem_key)` and the derived entry keys) |
| A different body under a used key | `409 IDEMPOTENCY_KEY_REUSED` |
| Two repayments on one loan at once | Both take the same projections in ascending order; the second sees the first's `paid` and either lands or is refused `OVERPAYMENT`; the schedule and `paid` are never lost (the legacy read-modify-write race) |
| A repayment from savings racing a P8 withdrawal on the same wallet | Serialised by the wallet's `2100`/`2110` projection lock; the second is refused `INSUFFICIENT_BALANCE`; neither overdraws (BR 7.4) |
| Approval racing a rejection or a cancellation | The application row lock; one wins, the other `409 LOAN_STATE` |
| Two disbursements of one loan | The loan row lock and its status; the second `409`; the derived entry keys would also return the first entry |
| A second running loan for one customer (Q6) | A partial unique index on `(merchant_id, customer_id)` for loans in `approved`, `active`, `defaulted`: the DB refuses the contested insert, `409 RUNNING_LOAN_EXISTS` |
| A repayment racing a reversal of an earlier repayment | The newest-first rule is checked under the loan's lock: the reversal is refused `NOT_REVERSIBLE` if a newer posted repayment exists at that moment |
| The loan charge cannot be taken (Collection wallet too low) | The whole disbursement is refused, nothing written (§5.1) — never a loan handed over with its charge missing (the legacy "Journal entry skipped") |
| Office cash too low | `INSUFFICIENT_BALANCE`, nothing written (§5.1; gap G-1) |
| The process dies mid-command | The transaction rolls back; nothing partial; a stale in-progress claim is taken over by the same request after two minutes (P6-10) |
| The customer is deactivated between approval and disbursement | The disbursement is refused `CUSTOMER_INACTIVE` (P7-13); the approved loan can be cancelled (nothing was posted) |
| An anonymisation while money is outstanding | Refused by the existing check, which covers every one of the customer's sub-accounts (`1300` and `2120` too: `BALANCE_NOT_ZERO`); **no change to P7 is needed**, and §9 adds the tests that prove it for loans and investments. An approved loan not yet disbursed holds no balance, so it does not block anonymisation: its disbursement is then refused (`CUSTOMER_INACTIVE`) |
| A product is archived after approval | No effect: the loan holds its snapshot of the terms |
| A payout (wallet or bank) is requested | `422 PAYOUTS_OFF` before any lock; nothing created, nothing sent (§5.5) |
| The maturity worker crashes or runs late | Idempotent per investment (`investment:{id}:interest`); due rows are claimed `SKIP LOCKED`; a late run catches up everything with `matures_on ≤ today`; a double run posts once |
| A projection drifts from its lines | `ledger.verify_projections()` (P6) and `loans.verify_balances()` (§5.9) report it; the nightly run is P12's scheduler task, P11's logic (§29.1) |
| A loan's `paid` disagrees with the ledger | L-1 to L-6 fail the invariant tests in CI; nothing repairs silently — a correction is a reversal plus a new entry (BR 11.1) |

### 8.3 Lock order (P8's discipline, L3/L6; **the numbers are an assumption (A2)** until the guard is run against the branch tips)

Every command takes locks in ascending category, and **every projection it will post to in one sorted acquisition before
the first entry**; contested inserts come last. Loans are category **20** and investments **21**, after payments (18) and
billing (19) on the P9/P10 branches; if P12 or P9 takes a number first, the plan renumbers — the lock-order guard fails
loudly rather than allowing a clash. The loan's customer never changes, so reading it before the projection locks is safe.

| Command | Footprint (P8's notation: category:mode, `+` a contested insert) |
|---|---|
| `approve_application` | business 2:S, actor, customer 16:S, application 20:NKU, `+20` loan (the partial unique index decides a second running loan) |
| `disburse_loan` | 2:S, actor, projections 14:NKU (`1300`, `1200`, `2300`, `2100`+`4300` with a charge), customer 16:S, loan 20:NKU, `+20` instalments, `+15` entries |
| `record_repayment` (cash) | 2:S, actor, projections 14:NKU (`1300`, `1200`, `2300`, `4200`), 16:S, loan 20:NKU, instalments 20:NKU, `+20` repayment and allocations, `+15` |
| `record_repayment` (savings) | the same with `2100` or `2110` in place of `1200` |
| `reverse_repayment`, `reverse_disbursement` | as the command they undo, with the repayment row 20:NKU |
| `fund_investment` (approval) | 2:S, actor, projections 14:NKU (`2100`, `2120`), 16:S, application 21:NKU, `+21` investment, `+15` |
| `mature_investments` (worker) | per investment: projections 14:NKU (`5300`, `2120`), investment 21:NKU skip locked, `+15` |
| `withdraw_investment` | projections 14:NKU (`2120`, `2100`), 16:S, investment 21:NKU, `+15` |

Every new function is classified with its footprint in the guard (`packages/db/test/support/lock-*.ts`) and the lock
categories 20 and 21 are added to it — the guard is the reviewer's evidence, not this table.

### 8.4 The worker task

**Superseded by §20.3 (no worker grant until the role matrix exists; maturity is a staff command meanwhile).** `investments.mature_due()` would be registered like P9's `worker-tasks.ts`: a periodic task, idempotent, run under the worker's
own role (which needs execute on this one function and nothing else: a grants-inventory entry and a worker-role test,
as P9 did). Loans have **no worker task**: "overdue" is a read, and nothing posts on the passage of time (§5.6).

## 9. Tests

**Every test runs in GitHub Actions on PR #15** (format, lint, typecheck, the OpenAPI check, `pnpm test`, `pnpm test:concurrency`,
build, the API contract check, gitleaks) — the CI workflow already runs all of these (`.github/workflows/ci.yml`). A
local run is only a minor check, and **no result is claimed until it is read from the run on the exact head**. No test
calls a provider; no test switches a payout or wallet flag on; the FakeProvider is not needed.

### 9.1 Database tests (`packages/db/test/loans.test.ts`, `investments.test.ts`)

| Suite | Proves |
|---|---|
| Products and terms | one active name per business; terms never change once written (trigger); archive and rename only; bounds CHECKs |
| Application → approval | state machine edges; approval fixes terms and creates exactly one loan; a lower amount may be approved, never higher; the one-pending and the running-loan (Q6) unique indexes; a foreign product or customer is refused (composite FKs) |
| Disbursement | the three entries and their accounts (§5.1) for a loan with a charge and without; the schedule's instalments sum to the total, parts sum to principal and interest, last takes the odd kobo; refused with cash too low or Collection too low **with nothing written**; refused for `wallet` and `bank` with `PAYOUTS_OFF`; refused for an inactive customer |
| Repayment | cash and from each savings wallet: entries, allocation oldest-instalment-first, `paid`, status `completed` on the last; **overpayment refused**; BR 7.4 (the savings wallet cannot go negative) and 7.3 (it falls at once) |
| Interest recognition (P6 Q3) | the worked example of §5.3; cumulative-floor edges (₦0.01 loans, interest smaller than the instalment count, amounts at the 10^13 range limit **for the `numeric` overflow**); sum recognised = interest exactly at completion for 500 random loans |
| Reversal (BR 11.1) | a repayment reversed newest-first restores the schedule, `paid`, the earned interest and every balance to the exact earlier values; an older one is refused `NOT_REVERSIBLE`; nothing updated or deleted — both entries stay visible; a disbursement reverses only with no posted repayment; the generic reversal endpoint refuses these entries |
| Invariants L-1 to L-6 | a **randomised property run** (several seeded runs, many operations of disburse / repay from each source / reverse / default / fund / mature / withdraw), checked **after every operation**, with `loans.verify_balances()` and P6's `verify_projections()` returning no difference |
| Investments | funding refused above the Collection balance; maturity posts the interest once however often the worker runs; withdrawal only when matured; no early withdrawal; the funding reversal while active only |
| Anonymisation (BR 11.3) | a customer with an outstanding loan, or an investment, is refused `balance_not_zero`; after both are settled it succeeds and the money rows remain with no name in any narrative (a scan of the narratives) |
| Static guards | no direct `INSERT` into `ledger.*` from a P11 function (templates only); no P11 function references `payments.*`; no `DELETE`/`UPDATE` of a posted money row; no payout or provider flag appears in any P11 file or fixture |

### 9.2 Concurrency tests (`loans-races.test.ts`, in `test:concurrency`, **50 staged runs each**, as P6 to P8)

1. Two repayments of one loan at once, together exceeding what is owed: one lands, the other `OVERPAYMENT`.
2. A repayment from savings against a P8 withdrawal of the same wallet: neither overdraws.
3. A disbursement retried at once under the same key and under two keys: one set of entries.
4. Approval against rejection and against cancellation of one application.
5. A repayment reversal against a newer repayment: either order leaves the books balanced and the rule intact.
6. Two maturity runs at once: the interest posts once.
7. A second application approved for one customer at once (Q6): one loan only.

### 9.3 API and guard tests

- `apps/api/test/loans/*.test.ts` for every endpoint: success shapes, errors (§7.3), the idempotent retry, validation of
  the `Idempotency-Key`, kobo-string amounts.
- **The authorization matrix** (each endpoint × each audience and permission), **the policy matrix** and **the tenant
  isolation matrix** (every endpoint × a foreign business ⇒ `404`) extended with the new resources, **branch-scope** cases (a
  restricted staff member sees only their branch), the customer's own-data-only reads, agents `403`.
- The lock-order guard's categories 20 and 21 and every function's footprint; the grants inventory; the RLS catalog guard;
  R19 (the business only from the session); the contested keys; TA-14 (activity events carry no name); the permission
  catalog and its wording guard; the contracts registry-parity test; the OpenAPI check and the breaking-change check.
- A **worker-role test** for the one function the worker may execute (as P9 did).

### 9.4 What is deliberately not tested here

Real money, a provider, a payout and a Live-wallet repayment (§5.4, §5.5): P11 has no path to them. The refusal tests above
are the evidence that they cannot happen.

## 10. Acceptance criteria

P11 may be proposed for closure only when **all** of these hold, each by a result read on the exact head of PR #15:

| # | Criterion | Evidence |
|---|---|---|
| AC-1 | BR-8.1 and 8.3 behave as §5 says; BR-8.2 is **not delivered** and the record says so; BR-4.4, 11.1, 11.3, 11.4, 3 and 3.1 hold | the suites of §9.1 and the matrices, in the CI run |
| AC-2 | OPEN-9 is applied exactly as the owner answered Q1–Q10 (the suggestions are not an answer) | the answered form in the repository and the plan's registry (§14) updated to cite it |
| AC-3 | Every posting uses a P6 template; every entry balances; L-1 to L-6 hold after every operation of the property run | the property and invariants suites |
| AC-4 | No path creates a payment order, calls a provider or moves money out of a wallet; `PAYOUTS_OFF` refuses wallet and bank disbursement; no flag was switched | the static guards and the refusal tests |
| AC-5 | The concurrency suite's seven races pass 50 runs each | `test:concurrency` in CI |
| AC-6 | Every endpoint is in the authorization, policy and isolation matrices; the contracts and OpenAPI are current; no breaking change against `main` | CI: `openapi:check`, the contract job |
| AC-7 | The new permissions' wording is approved by the owner in a signed form; none is grantable to agents | the form; the catalog guard |
| AC-8 | The lock-order guard classifies every new function; the grants inventory and RLS catalog list every new table | the guard tests |
| AC-9 | The secret scan is green and no credential is in any file | the gitleaks job |
| AC-10 | The independent reviewer's verdict is recorded; the project lead's approval is recorded | the plan's §13 |
| AC-11 | The release record names what stays blocked: wallet and bank disbursement (P9-22), Live-wallet repayment (OPEN-12, P9 Paystack), write-off if Q10 is no | §13 |
| AC-12 | **Every hostile scenario of §19 has its named test and a result read from CI on the exact head recorded in §17**; none was weakened or skipped; **T-1 to T-9 of §20.2 are green**; any failure is recorded as a finding (H6 first); the cross-phase sheet of §18 is current and each (b) dependency has its agreed strategy | the CI run; §17; §18 |

## 11. Implementation sequence (after the plan is reviewed **and** implementation is authorized; none of it starts before)

Each step is its own commit or small run of commits, pushed to PR #15, and **each step's CI result is read before the
next begins**. Nothing is merged. The order follows P6 and P8 (contracts and database first, API last) and puts what
needs the owner's answers last, so a late answer delays only that step.

| Step | What | Needs |
|---|---|---|
| 0 | **Preconditions, no code** (rev 7: the owner's answers are in except Q4, §22): the reviewer's plan verdict; the owner's answers to `P11_OWNER_LOANS_INVESTMENTS.md` (at least Q1–Q9 for loans; Q11–Q13 before investments); the owner's approval of the permissions' wording (Q14); the lock categories checked against the branch tips (A2); the project lead's authorization to implement | reviewer; owner; project lead |
| 1 | `packages/contracts`: the new permissions, the endpoint set of §7, the errors; OpenAPI regenerated; the registry-parity test | step 0 |
| 2 | Migration `…_loans_core`: the `loans` tables of §4.1, composite FKs, RLS with no app privilege, the partial unique indexes (running loan, one pending), immutable-terms triggers; Prisma models; the RLS, grants and migrations-table guards | 1 |
| 3 | Migration `…_loans_functions` (products, applications, approval): the permissions' catalog rows and descriptions, the events, `create_product`, `update_product`, `create_application`, `decide_application`, `cancel_application` and the reads | 2 |
| 4 | **Disbursement**: `compute_terms`, the schedule, `disburse_loan` (cash only, `PAYOUTS_OFF` for the rest), the three postings, `reverse_disbursement`; the lock-order guard's category 20 and footprints | 3; G-1's answer if a business needs bank cash |
| 5 | **Repayments**: `record_repayment` from cash, `recognise_interest` (the `numeric` function), allocation, completion; `reverse_repayment` (newest first) | 4; Q3 |
| 6 | **Repayment from savings**: the `withdrawal.*_to_loan` source of step 5, with the savings wallets' locks; the races of §9.2 against P8's withdrawal | 5 |
| 7 | Loan reads, `overdue`, the customer's `self_loans`, `default`, `loans.verify_balances()` | 5 |
| 8 | The loans API module (repository, service, routes), the audit catalog mirror, refusal wording, the contract and matrix tests | 7 |
| 9 | Migration `…_investments_core` and `…_investments_functions`; products, applications, funding, `mature_investment`, withdrawal, funding reversal; category 21; the worker task and its role test | 8; Q11–Q13 |
| 10 | The investments API module and the customer's reads; matrices | 9 |
| 11 | The property run, the seven races, the static guards, the anonymisation tests; the whole-phase gate in CI | 10 |
| 12 | **Write-off (Q10 answered yes, §22), only after P6 accepts the submission of §20.1 (S-1 to S-3):** `write_off`, its permission and tests. P11 writes no chart or template migration | 11; accountant (OPEN-8) |
| 13 | The plan's build record (§17) and the closure request to the reviewer | 11 |

A step that finds the plan wrong **stops and amends the plan first** (revision log), as P6 and P8 did.

## 12. Dependencies and the exact upstream commits they rest on

Use the [current dependency pins](P11_DEPENDENCY_PINS.md) for branch heads and applicability by slice. The entries below preserve the original planning references.

P11's branch is cut from `main` and **does not contain the P9 Paystack branch or any P10 branch**. Every assumption about
them is pinned to an exact commit, read on **2026-11-28**; if a pin moves, the assumption is re-read before any step that
depends on it.

| Dependency | What P11 uses | Pinned to | State |
|---|---|---|---|
| **`main`** | P1 to P9 (TransactPay build): RLS and roles, identity, tenancy, authorization and audit (P5), the ledger (P6), customers (P7), savings (P8), payments core (TransactPay) | `031e4db138c6955d16a17b27998c5dc54a26eb10` (PR #15's base) | read; CI green on PR #15's head `63a8b79` |
| **P6 ledger** (closed, in `main`) | the chart, `ledger.post_template[_locked]`, `post_reversal[_locked]`, `open_subaccount`, `verify_projections`; templates v1 | `main` above; P6 plan rev 4 | the only writer; **no change proposed except the optional G-1 template and Q10's chart/template additions, each a P6-interface change reviewed first** |
| **P7 customers** (closed, in `main`) | `customers.customers`, branch scope, the four sub-accounts opened at onboarding, anonymisation's all-sub-accounts check | `main` above | unchanged |
| **P8 savings** (closed, in `main`) | the `2100`/`2110` wallets and their non-negative rule, withdrawal discipline (P8-9/P8-10), the idempotency pattern, the permission-form pattern | `main` above; branch tip `0f7f15e` at read | **no P8 table or function is changed** (P11-9) |
| **P9 payments** | **only what §5.4 and §5.5 name as later work**: payment orders and verified events (Live-wallet repayment), the payout switch `PAYSTACK_PAYOUTS` and its production refusal (P9-22), the fee and stamp-duty posting (the payout dependency record, row 1, with the provider-fee chart account 2290 added by P9). **P11's build touches none of it** and imports none of it | `feat/p9-paystack` at `7a80448` (plan rev 8; payouts off by default and refused in production). `main` carries the older TransactPay build | P9 is open (reviewer's Paystack verdict and the project lead's closure outstanding, per the P9 plan header) |
| **P10 billing** | **Nothing at build time.** Its relevance is the payout fee and stamp duty (owner Q9: the business bears both), which a wallet disbursement would need posted; P10 is the first to send a payout and owns that work | `feat/p10-billing-paystack` at `ee42e1d` (recovery review §6, plan rev 9); the older `feat/p10-billing` at `11ea6b4` is superseded by it | plan under review; nothing built |
| **P12** | the nightly `verify_projections` and `loans.verify_balances` run; notifications of due and overdue instalments; documents for loan forms | `feat/p12-platform-services` (no commits ahead of `main` read) | not started; obligations only |
| **P13 / P14** | P13 ports the legacy loan and investment pages to the contracts of §7; P14's parity report maps the legacy endpoints (`/loans`, `/loan-applications`, `/repayments`, `/investments`, `/investment-applications`, `/investment-transactions`) to them | — | later |

Interface agreements this plan asks the neighbouring lanes to confirm **before** integration (lane rule 5):

1. **P9/P10:** the payout switch stays off and refused in production; P11 never reads or writes `payments.*`; a later
   wallet disbursement and wallet repayment are built **after** both lanes' closure, as a forward migration against the
   then-current `main`, with the order reference and the `(provider, provider_tx_id)` idempotency P9 defines.
2. **P12:** lock categories 20 and 21 and the migration timestamps (the latest on `main` is `20261028000200`; the Paystack
   branch adds `20261119000100`); permission names `merchant.loans.*` and `merchant.investments.*`; the chart's `5400`
   if Q10 is yes (P10 may also add chart accounts: the payout fee account is 2290 on the P9 branch).
3. **P6:** whether to add `cash.drawn_from_bank` (G-1) and, with Q10, `5400` and the two write-off templates.

## 13. Closure, and what is passed on

**Closure** follows the pattern of P6 to P8: the plan is reviewed and approved; implementation is authorized; the build is
done in the steps of §11; the whole gate passes in CI on the exact head; the independent reviewer gives a verdict on the
build; **the project lead approves the closure** (never this lane, never the reviewer alone; the reviewer keeps every gate,
no self-approval). A phase can be technically complete while its release stays blocked: the closure record must name
what stays blocked (AC-11).

**What stays blocked at P11's closure, by design:**

| Blocked | By |
|---|---|
| Loan disbursement by wallet or bank transfer (a payout) | P9-22 (off, refused in production), the owner's explicit approval, and P10's fee and stamp-duty posting |
| Loan repayment from a customer's Live wallet (BR 8.2) | OPEN-12 (customer Live wallets feature-gated), the P9 Paystack branch's merge, P12's KYC limits |
| ~~Write-off, if the owner answers Q10 no~~ (Q10 is yes, §22: write-off waits only for P6's submission) | P6 |
| Customer self-application and agent-collected repayments | the owner (Q7, Q8, Q13) |

**Obligations passed on (revised in §29.1):** P12's scheduler runs `loans.verify_balances()` daily and alerts on a non-zero count (P12's own event); the operator reads the findings; `ledger.verify_projections()` is P6's and not asked here;
notifications for due and overdue instalments; loan documents. P10/P9 — the wallet disbursement and wallet repayment
paths above, and the fee and stamp-duty posting. P13 — the screens, with the legacy page/API naming confusion fixed. P14 —
the BR traceability report rows for 8.1–8.3 (8.2 marked not delivered).

## 14. The registry: decisions, assumptions and owner questions

### 14.1 Decisions proposed by this plan (D) — the project lead's standing instruction: take the recommended option and record it; the reviewer may overrule any

| # | Decision | Taken | Why |
|---|---|---|---|
| P11-1 | Where the code lives | The `loans` and `investments` schemas (they exist, empty); definer functions only, RLS with no app privilege, composite FKs, UUIDv7 | The P8 pattern; the app can reach nothing directly (B1) |
| P11-2 | Approval | Approving an application **fixes the terms and creates the loan** as a snapshot (principal, interest, charge, frequency, instalments); a later change to a product never touches a loan | The legacy loan could drift; P8-7 for terms |
| P11-3 | Interest | Computed once, at approval, as `floor(principal × rate_bps / 10000)`, stored, never recomputed | The legacy detail view recomputed it differently from creation (§2.3) |
| P11-4 | Interest recognition | `earned_to_date(paid) = floor(paid × interest / total)`, in `numeric`; each repayment recognises the difference | Matches P6 Q3 ("income as it is repaid"); no remainder rule; Q3 here confirms the proportional allocation |
| P11-5 | Schedule | Equal instalments by the product's frequency and count; instalment parts floored, the last takes the remainder; created at disbursement | Q5 suggestion; the legacy had one due date |
| P11-6 | Disbursement | **Cash only.** Wallet and bank are refused `PAYOUTS_OFF`; no payment order, no provider, no `payments` import | P9-22; the lane brief |
| P11-7 | Live-wallet repayment | Not built in P11; designed as a gated forward migration after P9 Paystack and OPEN-12 | §5.4 |
| P11-8 | The loan charge | Taken from the customer's Collection wallet at disbursement, in the same transaction; refused if it cannot be taken | The legacy behaviour made safe; Q4 suggestion |
| P11-9 | Savings interface | **No change to any P8 table or function.** A repayment from savings is a loan command posting through the P6 template; it shows in the loan's repayments and in the wallet's ledger statement, not in P8's `savings.movements` list | Avoids a change to a closed phase; the reviewer is asked (G-8) |
| P11-10 | Investments | Fixed term, flat rate for the term; funded from Collection at approval; interest posted as an expense at maturity by the worker; withdrawn into Collection when matured; no top-up, no early withdrawal | The smallest model matching the owner's three templates; Q11–Q13 suggestions |
| P11-11 | One pending application | One pending loan application per customer; one pending investment application per customer and product | Prevents duplicate approvals |
| P11-12 | Reversal | Newest repayment first; a disbursement only with no posted repayment; generic reversal refuses these entries | No rounding residue (§5.8) |
| P11-13 | Permissions | Eleven new, all grantable to staff, none to agents or platform; wording approved by the owner first | §6.1; Q7, Q14 |
| P11-14 | Endpoints | §7's set; no free status write | the legacy `updateLoanStatus` |
| P11-15 | Gate | The plan is reviewed before code; one review of the build at the end, by the independent reviewer; the project lead closes | P6 to P8 |

### 14.2 Assumptions (A) — relied on, not established

| # | Assumption | How it will be checked |
|---|---|---|
| A1 | *(Resolved: customer sub-accounts `1300`, `2100`, `2110`, `2120` exist for every customer, opened at onboarding and backfilled by the savings migration — verified in the migrations; kept here so the numbering stays stable)* | — |
| A2 | Lock categories 20 (loans) and 21 (investments) are free | The lock-order guard run against the tips of the P9, P10 and P12 branches before step 4 |
| A3 | **Superseded by §21.1:** every business date is a WAT calendar date from the platform's one shared database function. *(Rev 1–3 text, partly wrong:)* a due date is a calendar date, taken from the database's `current_date` exactly as P8 takes its cycle days (`savings_functions`, `current_date`): ~~there is no business time zone anywhere in `main`~~ **ADR-11 fixes WAT; `main` has only inline uses**; the ledger's effective date is the date of the command | Read in the migrations on 2026-11-28 (the P8 use); a business time zone is a platform-wide decision, not P11's; recorded as a known simplification |
| A4 | No legacy loan or investment data is carried over (all test data, F-A1) | Confirmed by the inventory (0 rows); the owner confirms once in the form's sign-off |
| A5 | Investment interest is an expense when due (maturity), not accrued daily | Q11; the accountant (OPEN-8) |
| A6 | One running loan per customer (Q6) | Q6 |
| A7 | **Withdrawn (§21.2):** no central middleware is assumed; every operation is classified explicitly against P10's S1–S11 and an unclassified one is refused | — |
| A8 | **Withdrawn (§25.3): P6's shared range rule replaces it.** *(Earlier:)* The amount range 10^13 kobo and `numeric` arithmetic cover every product | The overflow test (§9.1) |
| A9 | The P12 documents module's contract will exist before loan forms are wanted | P12 plan; not needed for P11 |
| A10 | Customers' bank details are not held anywhere (P7), so a bank disbursement could not be addressed even if payouts were on | Read the P7 plan and the customers schema (no bank column was seen) |

### 14.3 Owner questions (Q) — in `docs/business/P11_OWNER_LOANS_INVESTMENTS.md`; **answered 2026-11-29 (§22): Q1–Q3 and Q5–Q14 as suggested; Q4's marked choice differed from the suggestion and the sign-off and was resolved on 2026-11-30 as the Collection wallet (§27.1)**

| Q | Subject | Plan's dependence |
|---|---|---|
| Q1 | The disbursement method | P11-6 stands whatever the answer: nothing can be a payout |
| Q2 | The interest basis | P11-3 |
| Q3 | The allocation of a repayment to interest | P11-4 (one function) |
| Q4 | The loan charge | P11-8 |
| Q5 | The schedule | P11-5 |
| Q6 | One loan or several | the unique index |
| Q7 | Apply, approve, hand over: separate people? | §6.1; an optional DB rule |
| Q8 | Who records a cash repayment | `loans.repay` staff-only |
| Q9 | Early settlement and overpayment | §5.2 |
| Q10 | Default, penalties, write-off | step 12 only if yes |
| Q11 | What an investment is | P11-10 |
| Q12 | Early withdrawal | P11-10 |
| Q13 | Who funds and approves an investment | `investments.approve` |
| Q14 | The permissions | §6.1; AC-7 |

**No build step that depends on an unanswered Q may start.** The owner's earlier answers that already bind P11 are in §2.2.

## 15. Findings the lane recorded while planning (contradictions, gaps, stale assumptions, cross-lane points)

| # | Finding | Where it lands |
|---|---|---|
| G-1 | **Cash cannot reach `1200` except by approved remittances.** No template moves bank cash (`1000`) to office cash, so a loan to be handed over in cash is refused when the office holds too little. A real business may lend from bank cash | Question to the reviewer: add `cash.drawn_from_bank` (a P6 template version) or accept (§5.1) |
| G-2 | **The chart has no bad-debt expense account** and no write-off templates; a write-off cannot be posted today | Q10; one forward migration if yes (§5.6) |
| G-3 | **BR 3 says customers pay loan repayments from their Live wallet and BR 8.2 describes it; P11 cannot deliver it** (customer Live wallets are feature-gated, OPEN-12, and the P9 Paystack branch is unmerged). The owner and the project lead must see this, so the traceability report (P14) does not mark 8.2 covered | §5.4, §13 |
| G-4 | **`TARGET_ARCHITECTURE` §10/§12 and the owner's later answer differ.** §10 says "flat interest recognised over term" (OPEN-9's recommendation) and lists no `2300`; the owner's P6 Q3 answer says unearned at disbursement and income as repaid, and the P6 chart has `2300`. **The owner's later, signed answer governs**; §10 of the target architecture is stale on this point and should be amended when the plan is accepted | §5.3 |
| G-5 | **The target architecture says the Loan wallet is "a sub-account per customer/loan"; P6 built it per customer.** With one running loan (Q6) they coincide; if several are allowed, `1300` is the customer's total and the per-loan balance lives in `loans.loans` (L-1 sums) | §5.9 |
| G-6 | **`RESTRUCTURING_MAP` and the lane document say P11 is "parallelisable after P8 + P9"; `main`'s P9 is the TransactPay build, since replaced by Paystack on an unmerged branch.** P11 is deliberately independent of the provider so the build is unaffected; the dependence is only for the gated paths | §12 |
| G-7 | **P8's `savings.movements` kinds are a closed CHECK**, so a repayment from savings is not in the savings movements list (P11-9). Is that acceptable, or should a forward P8 migration add `savings_to_loan` and `target_to_loan`? | Reviewer ruling |
| G-8 | **Platform staff have no read of loans or investments** (BR 3: "only if you give that permission"). A support or finance staff member cannot see a business's loans in P11 | Later, with the platform grants; **not yet asked of the owner** (the form's Q14 covers business staff only) |
| G-9 | **The secret scan reads every branch's history**; the first head of this lane (`96181e6`) failed it for two P9 fingerprints, fixed by `63a8b79`. Any further lane cut from a branch carrying them needs the same two entries | recorded; no action in P11 |
| G-10 | **Legacy defects the new design closes by construction:** a loan found by customer *name*; the interest recomputed differently in the detail view; a loan charge taken with the journal "skipped"; a repayment deleted with no reversing entry; a free status write; the applications model that could not work; `merchantId` from the body with a fallback to `1` | §2.3, §4.3, §6.2 |
| G-11 | **Resolved by §21.1 (WAT from one shared function).** *(Rev 1–3 text, partly wrong: ADR-11 already fixes WAT; the function is named by P10, §21.1:)* No business time zone exists in `main`: P8 uses the database's `current_date`, and P11 would follow, so "due" and "matures" are days in the database's zone (A3). Late-evening Nigerian transactions could land on the next UTC day | Raised for the reviewer; a platform-wide decision, not P11's |
| G-12 | **The `charge.loan_application` template is named for an application but the legacy charged at creation**; the owner's Q4 decides the timing, and P11-8 puts it at disbursement | Q4 |

### Risks

| # | Risk | Mitigation |
|---|---|---|
| R-1 | `paid × interest` overflows a 64-bit integer | `numeric` arithmetic and a test at the range's top (§9.1) |
| R-2 | Lock-category collision with P9/P10/P12 | A2 and the guard; renumber before step 4 |
| R-3 | Newest-first reversal is awkward for a mistake in an old repayment | Deliberate (§5.8); the cost is re-recording the newer ones; the owner can be asked if it matters |
| R-4 | Owner answers arrive late and block steps | §11 puts the owner-dependent steps last; the loans' core (4–8) needs Q1–Q9 only |
| R-5 | Reliance on unmerged branches | P11 uses none at build time; pins in §12 |
| R-6 | Flat interest on a long loan is expensive to the customer | A business rule (Q2), not a defect; the rate and term are the business's |
| R-7 | An approved loan sits a long time before disbursement while the customer's state changes | Re-checks at disbursement (`CUSTOMER_INACTIVE`) and a cancel command |
| R-8 | A reviewer's overruling of a **D** after the build starts | The plan is amended and re-reviewed first (§11 note) |

## 16. Revision log

**Chronology note (rev 16).** Revisions 11 to 15 were first dated "1 December 2026" in error. Their commits are dated **30 November 2026** (local time, WAT, +0100; `git log` author dates `01:23`, `02:01`, `02:16`, `20:12` and `21:04`), and the dates below are corrected. Revisions 1 to 7 are 28 to 29 November, revision 8 is 29 November (`08:37`), revisions 9 and 10 are 30 November (`00:25`, `00:53`). Revision 16 is 3 December.

| Rev | Date | Change |
|---|---|---|
| 19 | 2026-12-08 | Two lead decisions under the standing rule: the cash repayment by loan number confirmed (§33.1 supersedes §32's loan-id wording); §34 a suspended business may reverse a cash repayment it entered during that suspension, newest first, with a reason and the same audit (`POST /v1/merchant/cash-repayments/reversal`); every other reversal stays refused; new class (b) dependency on P10: the active billing restriction's id |
| 18 | 2026-12-08 | R1-14: §32 (the lead's ruling, D-14) and §33: every open choice decided under the standing rule, not as the owner's answer (P11-18 to P11-29, permission wording included); the cash repayment addressed by loan number (`POST /v1/merchant/cash-repayments`) so a suspended business needs no lookup; nothing without a recommended option |
| 17 | 2026-12-04 | §31: the charge confirmation request to P6 as its own document (unanswered, the leg stays gated); P15 at `2375fe1` checked against P11's functions, eight mismatches (M-1 to M-8); slice A (loan products and applications, no arithmetic, no date, no posting) with entry conditions E-1 to E-6, slices B and C with E-7 to E-10 including P10's WAT functions and P6's shared arithmetic; pins refreshed |
| 16 | 2026-12-03 | The reviewer's fifth verdict (register §19 at `274db89`): the dates of revisions 11 to 15 corrected to 30 November (chronology note above); §30.1 one table for `loans.read_balance_checks`, `loans.read_balance_findings` and `loans.read_balance_finding_detail`; the permission `platform.loans.audit` is a proposed name whose wording the owner has not approved; §30.2 Q4 resolved, the charge leg gated on P6 (2100, 4300, `charge.loan_application` v1, non-negative refusal), the cash repayment strict |
| 15 | 2026-11-30 | P15's PR-14: §29.9 the operator's findings read returns counts, codes and an opaque `finding_ref` only; the detail is `loans.read_balance_finding_detail` on the platform-staff path under a new proposed permission `platform.loans.audit` (owner approval of wording), audited as a sensitive read |
| 14 | 2026-11-30 | The reviewer's fourth verdict (register §17 at `dcf5a27`): §29.1 `loans.verify_balances` is **mutating**, scheduler-called, definer-only, S7, one check per WAT day, with separate operator reads `loans.read_balance_checks` and `loans.read_balance_findings` (decision P11-17: findings capped per run); §29.2 five outcomes and `deferred_restricted` as a successful deferral; §29.3 the exact request to P6 for the charge, the charge leg gated on it; §29.4 core-jobs runtime; §29.5 cash repayment unanswered; §29.6 re-read status of P12 `18e2268` and P15 `663a387`, both stale on P11; §29.8 seven findings; stale "operator" statements corrected in place |
| 13 | 2026-11-30 | P15's conflicts resolved (register §16 at `075c59c`): §28.1 `loans.verify_balances` is scheduler-called through `jobs.run_scheduled_task` (decision P11-16: it records findings in `loans.balance_checks` and `loans.balance_findings`, ids only; the operator reads them through `loans.read_balance_findings` and cannot run it); §28.2 `investments.mature_investment` is S8 (defer while restricted), footprint `14, 21, 23, +15`, new outcome `deferred_restricted`, tests R-1 to R-6; §28.3 P12's allow-list confirmed by name at `e673465` (two gaps asked of P12); §28.4 Q4 resolved and the cash repayment strict; §28.6 pins from the register |
| 12 | 2026-11-30 | The owner's answers of 2026-11-30 (forms committed as left): §27.1 **Q4 resolved: the charge is taken from the Collection wallet** (decision log P11-8, S-6 withdrawn, charge back in the first slice, three points for P6 to confirm); §27.2 the suspended-business form is ambiguous (no option is marked recommended), strict refusal kept, the exact sentence to ask the owner; §27.3 §22 reconciled |
| 11 | 2026-11-30 | The last reconciliation round (register §14 at `c0cd988`): §26.1 P12 and P15 re-read, pins from the register; §26.2 the maturity entry points as one table (scheduler path versus staff command; definer-only versus API grant) and `loans.verify_balances` as an operator function; §26.3 P12's allow-list does not name P11's functions, P12 asked; §26.4 first slice restated; §26.5 strict default and no producer role kept; §26.6 six gaps found in a whole re-read and fixed (old function name left live, system actor column, the nightly check's owner, the F1 test, a renamed contract path) |
| 10 | 2026-11-30 | The way-forward (register §12 at `0d0341f`): §25.1 the scheduler contract and the named functions (`investments.list_due_maturities`, `investments.mature_investment`, `investments.mature_now`), requests R1–R6 to P12, no P11 event; §25.2 Q4 isolated and the first slice listed; §25.3 arithmetic as needs on P6's shared functions, A8 withdrawn; §25.4 pins from `git log` of each path. Docs only |
| 9 | 2026-11-30 | The reviewer's 30 November verdict (register §11 at `9e44a16`): §24.1 the repayment split kept, an owner form on whether a suspended business may record a cash repayment written and unanswered (strict S5 stands until then); §24.2 Q4 untouched; §24.3 pins by path and last-change commit for P9, P10, P12 and P15; §24.4 P12's renumbering re-read at `7c5c4f4`. Docs only |
| 8 | 2026-11-29 | The reviewer's package verdict (register §10 at `cc71cea`): §23.1 categories 20/21 stand, P12 not yet renumbered at its head `1c1d6df`; §23.2 P11 produces **no** outbox events yet; §23.3 the repayments endpoint stays one S5 operation with a recommended split (cash S6, savings S5) for the reviewer; §23.4 pins replaced by the package's heads and the documents not in this tree listed. Q4 untouched |
| 7 | 2026-11-29 | The owner's answers (form signed 2026-11-29) recorded as §22: Q1–Q3, Q5–Q14 as suggested; **Q4's marked choice contradicts both the suggestion and the sign-off**, so a one-question clarification form is written and the disbursement step waits; both accountings carried (new template S-6 if the charge comes out of the cash handed over); write-off now in scope |
| 6 | 2026-11-29 | P10 named the functions (`util.wat_date`, `util.wat_midnight`, plan §23.12, head `3cec97d`): "name pending P10" replaced, pinned, class (b); `wat_midnight` for instalment and maturity cutoffs |
| 5 | 2026-11-29 | Register §9.6: ADR-11 already fixes WAT (the "no business time zone" statements corrected); the shared date function is name pending P10, a class (b) dependency, and P11 writes no inline `AT TIME ZONE`; boundary tests kept with controlled instants |
| 4 | 2026-11-29 | The consistency pass (register at `f7cf725`): §21.1 WAT business calendar and its boundary tests (A3, G-11 superseded); §21.2 A7 withdrawn, operations proposed against S1–S11; §21.3 lock categories 20 and 21 checked at the branch tips (documents, not the guard). Docs only |
| 3 | 2026-11-29 | The cross-phase decisions (register at `3965061`) applied as §20: chart and template additions are a submission to P6 (D-06); duplicate-event safety specified and tested, T-1 to T-9 (D-01); no worker grants, one function listed (D-07); suspension classification awaits P10, nothing added (D-05); approval, obligation and disbursement kept distinct; pins kept and flagged; §20.7 lists what is superseded. No code |
| 2 | 2026-11-28 | The parent's review requests: §18 (every dependency classed planning-only or implementation-required, what P11 owns, the worker's integration strategy) and §19 (hostile validation); AC-12 added. No other section changed |
| 1 | 2026-11-28 | First plan, for the independent reviewer. The owner's form (`P11_OWNER_LOANS_INVESTMENTS.md`) is written and unanswered; no code |

## 17. Build record

*Empty until implementation is authorized and begins.*

## 18. Cross-phase architecture sheet (for the parent's review; added after the reviewer's request, rev 2)

A pin records which version a statement rests on; **it does not put that code on this branch**, which is cut from `main`
`031e4db`. Every dependency is therefore classified: **(a) planning-only** — P11 cites its decisions or contracts at an
exact SHA and its build needs nothing from it; **(b) implementation-required** — P11's code needs its interfaces,
migrations, types or services. This plan does not change the branch structure.

| Dependency | Class | What exactly is needed, and from which SHA | Integration strategy |
|---|---|---|---|
| P1 roles, RLS, util, UUIDv7; P3/P4 identity and tenancy (sessions, memberships, branches); P5 `tenancy.assert_authority`, permission catalog, audit | **(b)** | All in `main` `031e4db`: `tenancy.assert_authority`, the catalog tables, `audit.audit_events`, the guards | None needed: already on the branch |
| P6 ledger | **(b)** | `ledger.post_template[_locked]`, `post_reversal[_locked]`, `open_subaccount`, `verify_projections`, template v1 rows, chart rows (`main` `031e4db`) | None. Additions G-1 and Q10 would be **P6-interface changes**: a forward migration on this lane's PR, reviewed against P6's rules first |
| P7 customers | **(b)** | `customers.customers` (composite FK target), branch scope, the four sub-accounts opened at onboarding, anonymisation's all-sub-accounts check (`main`) | None |
| P8 savings | **(b)** | The `2100`/`2110` wallets and the non-negative rule through the ledger; the P8-9/P8-10 patterns. No P8 table or function is called or changed | None |
| P9 payments, payout switch, fee and stamp-duty posting (`feat/p9-paystack` `7a80448`) | **(a)** | Planning-only: P9-22 (payouts off, refused in production) and the payout dependency record. **P11 imports no `payments` code, reads no `payments` table and has no FK to one** (static guard) | None for the build. A later wallet disbursement or repayment is a separate change **after P9 merges** |
| P10 billing (`feat/p10-billing-paystack` `ee42e1d`) | **(a)** | Planning-only: it owns posting the payout fee and stamp duty and the lock category 19 | None; categories 20/21 are checked against it (A2) |
| **Worker process and its database role** (the maturity task, plan §8.4) | **(b), one item** | `main` already holds `apps/api/src/worker.ts`, `modules/payments/worker-tasks.ts` and the worker role in `bootstrap.psql` (**TransactPay-era**). The reshaped worker (`worker-loop.ts`, `packages/db/sql/checks/worker-role.sql`, `worker-role.test.ts`) exists **only** on `feat/p9-paystack` `7a80448` | **Recommendation: wait for the P9 Paystack merge, then rebase P11 onto the new `main` before step 9** (investments' maturity). Steps 1–8 (all loans) need no worker and are not delayed. **Fallback if P9 is slow:** ship investments with maturity as a staff command (no worker) and add the task later. Neither is done by this lane without the parent's say |
| P12 notifications, documents, KYC | **(a)** | Planning-only: overdue read, loan forms, nightly checks | None |
| P13 / P14 | **(a)** | Consumers of §7's contracts and the parity report | None |

**What P11 owns.**

| Kind | Owned |
|---|---|
| Database | Schemas `loans` (`products`, `applications`, `loans`, `installments`, `repayments`, `repayment_allocations`) and `investments` (`products`, `applications`, `investments`); their definer functions, triggers, partial unique indexes and RLS policies; permission rows `merchant.loans.*`, `merchant.investments.*`; lock categories 20 and 21 (A2). Nothing is created in `ledger`, `savings`, `customers` or `payments` (except G-1/Q10 template or account rows if approved, owned by P6's review) |
| API contracts added | The endpoints of §7: 31 merchant operations and 4 customer reads, grouped under `loan-products`, `loan-applications`, `loans`, `investment-products`, `investment-applications`, `investments`; no change to an existing contract |
| Wallet and ledger responsibilities | **Record wallets only.** P11 posts to `1300`, `2100`, `2110`, `2120`, `1200`, `2300`, `4200`, `4300`, `5300` through P6 templates. It **never touches a Live wallet** (`1100`) and holds no provider state. Wallet disbursement and repayment are not built (§5.4–5.5) |
| Shared services used | The ledger's posting and reversal, the idempotency pattern (own-row keys, P8-9), the permission catalog, the audit catalog, the lock-order and grants guards, the contracts registry. **Nothing is duplicated**: no second posting path, no second idempotency store, no second payment adapter |
| Worker and deployment assumptions | One periodic task (`investments.mature_investment`), idempotent, called by P12's scheduler through definer entry points (§25.1); **no runtime role is granted EXECUTE on any P11 function** (superseded wording: an earlier revision granted the worker role). Loans need no worker. No new service, queue, secret, environment variable, flag or infrastructure; migrations apply in order with the others (timestamps after the latest on the merged `main`). No deployment is part of P11 |

## 19. Hostile validation (added after the reviewer's request, rev 2)

**Rules for this section.** Synthetic data only; no real money, no production, no deployment, no provider. Every test below
runs **in GitHub Actions on PR #15**; docker is for minor local checks only. **A failed hostile test is a finding and is
never weakened, skipped or re-tuned to pass**; it goes to the revision log and the reviewer. **Evidence** means the named
test's result read from the CI run on the exact head recorded in §17; **today there is none (design only; base `main`
`031e4db`, plan head in the revision log)**, and no row may be marked verified until it exists. Severity: **C** critical
(money or cross-tenant), **H** high, **M** medium. Likelihood is the chance without the control; the reasoning follows it.
Owner is the phase that owns the control: **P11** unless stated.

Abbreviations: *actor* S = business staff with a limited permission; O = owner of another business; AG = an agent; CU = a
customer; PL = platform staff; X = an outside attacker with no session; W = a malicious or faulty worker run.

### 19.1 A. Input hostility (amounts, rates, dates, schedules)

| ID | Asset · actor · entry · preconditions | Adversarial scenario | Expected control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| A1 | Loan terms · S with `loans.apply` · `POST loan-applications` · valid session | Amount `0`, negative, `1e30`, `"12.5"`, `"١٠٠"`, a number instead of a kobo string, above the product's bound | zod kobo-string contract; DB `CHECK (BETWEEN 1 AND 10^13)`; product min/max | `422 AMOUNT_OUT_OF_RANGE` / `400`; nothing written | contract + DB tests with a table of hostile amounts | H / high: the first field an attacker sends; money-bearing | P11 |
| A2 | Interest · S creating a product · `POST loan-products` | Rate of `-5%`, `10^9` bps, a fractional rate, a term of `0` or `100000` instalments | CHECK ranges on `interest_rate_bps`, `installments` (bounded, e.g. ≤ 1,000), frequency enum | `422`; no product | DB CHECK tests at and beyond each edge | H / med: a negative rate would pay the customer | P11 |
| A3 | Schedule · S · approval | Terms asking for 10^6 instalments to make the schedule insert huge (resource exhaustion); a frequency string outside the enum | The instalment cap in A2; enum CHECK; the schedule is built in one bounded insert | `422`; no partial schedule | cap test; timing guard (one disbursement under a fixed row bound) | M / low: needs a product the attacker can create | P11 |
| A4 | Dates · S · repayment `date received`, investment `matures_on` | A date in year 1900 or 9999, the future, an impossible date, a time-zone string | Date is a calendar date in a bounded window (not before the loan's disbursement, not after today); maturity computed server-side from `term_days`, never taken from the request | `422` | boundary tests | M / med | P11 |
| A5 | Free text · S/CU · notes, purpose, reasons | 1 MB note, control characters, HTML/SQL, a name inside a narrative | Length CHECK; parameterised functions; narratives built server-side from numbers and dates only (never from text input) | `422`; narratives hold no name | length and injection tests; narrative scan (§9.1) | M / med | P11 |
| A6 | Idempotency key · S · `Idempotency-Key` | A 10,000-character or non-ASCII key | `^[\x21-\x7e]{1,255}$` (P8's CHECK) | `400` | header validation test | M / med | P11 (pattern from P8) |
| A7 | Identifiers · O/S · any path id | A malformed UUID or a SQL fragment as `loanId` | UUID validation in the contract | `400`; never reaches SQL as text | matrix of malformed ids | M / med | P11 |

### 19.2 B. Identity, authorization, tenant isolation

| ID | Asset · actor · entry · preconditions | Scenario | Control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| B1 | Another business's loans · O (own business) · any loan endpoint | Supplies a foreign `loanId`, `customerId` or `productId`, or a foreign `merchantId` in the body | Business from the session only (R19); RLS; composite FKs; every function re-checks | `404`, the same as a missing id | tenant-isolation matrix over every endpoint × a foreign business | **C** / high: the most-sought bug | P11 over P4/P5 |
| B2 | Loans of a branch · S restricted to branch A · reads and writes | Reads, approves or repays a branch-B customer's loan | Branch scope as P7/P8-11 inside each function | `404` | branch-scope cases | H / high | P11 |
| B3 | Loan money commands · AG · every merchant and loan endpoint | An agent's session calls apply, approve, disburse, repay | The audience check (BR 3); no loan permission is grantable to agents | `403` | authorization matrix, agent column | **C** / med: agents hold cash in the field | P11 over P5 |
| B4 | Own loans only · CU · `GET /v1/customer/loans/{id}` | A customer enumerates ids to read another customer's loan, or another business's | `self_*` functions keyed by the session's customer | `404` | customer isolation tests incl. cross-business | H / high | P11 |
| B5 | Platform data · PL · loan endpoints | Platform staff without an explicit grant read or act on a business's loans | P11 registers no platform endpoint (G-8) | `403`/`404` | audience matrix | H / low | P11 |
| B6 | Separation of duties · S with approve+disburse · both commands | One person approves and hands over alone | Optional DB rule only if the owner answers Q7's second option; otherwise permitted by owner's grant and **recorded** (approver and discloser on the row) | If the rule is on: `403 SAME_ACTOR` | rule test, both settings | H / med: fraud by a single insider; owner's choice (Q7) | P11 + owner |
| B7 | Session misuse · X | A request with no session, an expired, a revoked or another audience's token | P3/P5 middleware; functions also require the session | `401` | matrix, no-session column | **C** / med | P3/P5 (P11 tests it) |
| B8 | Suspended business · CU/AG/S | Acting while the business is suspended | P10's central suspension rules | `402/403/423` | matrix row, **only once P10 is in `main`** (A7) | M / med | P10 |

### 19.3 C. Concurrency, duplicates, idempotency, restarts

| ID | Asset · actor · entry · preconditions | Scenario | Control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| C1 | Repayment · S/network · `POST repayments` | The same request retried or double-clicked | Own-row key unique per actor; derived entry keys | The first answer; one set of entries | idempotency test, then 50-run race (§9.2 #3 pattern) | **C** / high: mobile and slow networks | P11 |
| C2 | Repayment · two staff members | Two different repayments racing to overpay one loan | Projection locks in ascending order; `paid` checked after the locks; ledger non-negative on `1300` | One lands, one `OVERPAYMENT` | race #1, 50 runs | **C** / med | P11 |
| C3 | Disbursement · two staff | Two disbursements of one loan, under one or two keys | Loan row lock + status; derived entry keys | Second `409 LOAN_STATE` | race #3, 50 runs | **C** / med: double handing-over of cash | P11 |
| C4 | Approval · two approvers | Approve and reject, or approve twice, the same application | Application row lock + status | One wins; the other `409` | race #4 | H / med | P11 |
| C5 | Savings wallet · S | A repayment from savings racing a withdrawal of the same wallet | Projection lock; non-negative | Second `INSUFFICIENT_BALANCE`; no overdraw | race #2 | **C** / med | P11 over P6/P8 |
| C6 | Reversal · two staff | Reversing one repayment twice, or reversing an older repayment while a newer one lands | Unique reversal index (TA-4); newest-first check under the loan lock | `ALREADY_REVERSED` / `NOT_REVERSIBLE`; books balanced | race #5 | **C** / med | P11 over P6 |
| C7 | Running-loan rule · S | Two simultaneous approvals for one customer | The partial unique index decides | Second `409 RUNNING_LOAN_EXISTS` | race #7 | H / med | P11 |
| C8 | Command in flight · restart | The process dies after some work | One transaction: rollback; stale claim takeover after two minutes (P6-10) | Nothing partial | kill-and-retry test (a staged failure injected after each posting) | **C** / low per run, certain over time | P11 over P6 |

### 19.4 D. Financial integrity

| ID | Asset · actor · entry · preconditions | Scenario | Control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| D1 | Interest income · S/any | Rounding steals or invents kobo: tiny loans, interest below the instalment count, many tiny repayments | `earned_to_date` cumulative floor; the sum equals the interest exactly at completion | No residue; L-6 | 500 random loans; ₦0.01 cases | H / high: arithmetic edge | P11 |
| D2 | Interest arithmetic · overflow | `paid × interest` beyond 64 bits at the range limit | `numeric` arithmetic; the amount range CHECK | Never wraps or errors silently | overflow test at 10^13 | H / low–med | P11 |
| D3 | Loan balance · S | Overpayment, or a repayment greater than the Loan wallet | `paid ≤ total`; ledger non-negative on `1300` | `OVERPAYMENT` / `INSUFFICIENT_BALANCE` | edge tests | **C** / high | P11 |
| D4 | Ledger · any | Negative, zero or huge amounts reaching the ledger | Positive-amount CHECK in the ledger and the contract | Refused | A1 table repeated at the ledger | **C** / low (defence in depth) | P6/P11 |
| D5 | Books · bug or attack | A loan or investment command leaves the books unbalanced | Σdebits = Σcredits trigger; one transaction; templates only; static guard | The whole command refused | property run after every operation + `verify_projections` | **C** / low, impact total | P6/P11 |
| D6 | Repayment reversal | Reversal leaves `paid`, the schedule or earned interest wrong | Stored allocations; newest-first; one function | Restored exactly | reversal property: any sequence returns accounts to the earlier balance | H / med | P11 |
| D7 | Loan charge · S | A loan handed over while its charge fails, or the charge taken twice | Same-transaction charge posting; derived entry key | Whole disbursement refused / once | tests incl. retry | H / med (the legacy "journal skipped" bug) | P11 |
| D8 | Office cash · S | A disbursement record when no cash exists | `1200` non-negative | `INSUFFICIENT_BALANCE`, nothing written | edge test | H / med | P11 over P6 (G-1) |
| D9 | **A disbursement record without a payout** · S with `loans.disburse` | Records a loan as "handed over by wallet or bank" so the customer is owed and the books show a transfer that never happened (payouts are off) | `disbursement_method` accepts `cash` only; `wallet`/`bank` refused before any lock; no payment order exists to point to | `422 PAYOUTS_OFF`; **the loan stays `approved`, no entry, no schedule** | refusal tests; static guard: no P11 file references a payout flag or `payments.*` | **C** / med: the exact false state the reviewer named | P11 (depends on P9-22 staying off) |
| D10 | **A payout that stays unavailable must not leave a loan false** | An approved loan whose wallet disbursement is unavailable | The only states are `approved` (nothing posted) and `active` (cash handed over, entries posted); there is **no "disbursing" or "pending payout" state**; cancellation of an `approved` loan posts nothing | A loan is never `active` without its entries | state-machine test: no path reaches `active` without all disbursement entries (queried from the ledger) | **C** / low | P11 |
| D11 | Cash disbursement | The cash-handed-over record is false (staff claims, never gave) | The permission holder is **named on the row** (BR 11.4); reversal available; segregation option B6 | Auditable; reversible | audit tests (actor on every row/event) | H / med: insider fraud; mitigated, not preventable by code | P11 + owner |
| D12 | Investment funding · S | Funding above the Collection balance, or twice | Non-negative `2100`; row lock; derived keys | `INSUFFICIENT_BALANCE` / once | edge + race | H / med | P11 |
| D13 | Investment withdrawal | Withdrawing before maturity, or twice | Status check under the row lock | `NOT_MATURED` / `409` | tests | H / med | P11 |
| D14 | Interest on investments | Maturity posts interest twice or on a reversed funding | Idempotent key; status guard | Once | double-run test (§9.2 #6) | H / med | P11 |
| D15 | Anonymisation | Anonymising a customer with a loan or an investment | Existing all-sub-accounts check | `balance_not_zero` | extended test | H / med | P7, tested by P11 |

### 19.5 F. Worker hostility (the maturity task only)

| ID | Asset · actor · entry · preconditions | Scenario | Control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| F1 | Runtime role · W | A worker, API or scheduler role calls a P11 function directly or reads loans (**revised in rev 11: no runtime role holds EXECUTE on any P11 maturity function; the only path is P12's definer scheduler function, or the session wrapper for the API role**) | No grant to any runtime role; no table privilege; `PUBLIC` revoked | `42501` | per-role check: no login role's effective EXECUTE set contains `list_due_maturities` or `mature_investment`; the API role holds `mature_now` only; the worker roles hold none | H / low | P11 (framework from P9) |
| F2 | Maturity run · W | Run twice, concurrently, late, or after a crash | Idempotent keys; `SKIP LOCKED`; catch-up on `matures_on ≤ today` | Interest posted once | races + restart test | H / med | P11 |
| F3 | Clock · W/host | A wrong host clock matures investments early | Maturity compares to the **database's** date, never the process clock | No early maturity from the app clock | test with a skewed app clock | H / low | P11 |
| F4 | Task flood · W | Thousands due at once | A bounded batch per run | Remaining rows next run | batch test | M / low | P11 |

### 19.6 G. Privacy

| ID | Asset · actor · entry · preconditions | Scenario | Control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| G1 | Personal data in the books | A customer's name in a narrative or activity event, surviving anonymisation (BR 11.3) | Narratives and events carry numbers and ids only | None to leak | narrative and event scan (TA-14) | H / med | P11 |
| G2 | Reads over-sharing | A customer-audience response containing staff notes, another customer's id or internal ids | Response shapes in the contract; `self_*` functions | Fields absent | contract shape tests | M / med | P11 |
| G3 | Loan documents (later) | A loan form left publicly reachable | Not in P11; P12's private storage | — | — (recorded dependency) | H / n/a | P12 |
| G4 | Logs | An amount or name logged | Existing pino redaction; no new logging of bodies | Redacted | log-capture test on one endpoint | M / low | P11 |

### 19.7 H. Abuse and state-transition manipulation

| ID | Asset · actor · entry · preconditions | Scenario | Control | Failure behaviour | Test | Sev / Lik, why | Owner |
|---|---|---|---|---|---|---|---|
| H1 | Loan status · S | Forcing a status by a body field, or repaying an `approved` or `reversed` loan | No command takes a status; each command checks the current status under the row lock | `409 LOAN_STATE` | full transition matrix: every command × every status | **C** / high (the legacy `updateLoanStatus`) | P11 |
| H2 | Approved terms · S | Changing a product's terms after approval, or approving a higher amount than requested | Terms immutable; snapshot on the loan; approval amount ≤ requested | `422` / no effect | tests | H / med | P11 |
| H3 | Reversal abuse · S | Reversing disbursements or repayments repeatedly to hide cash, or after completion | Reason required; every reversal an event and a visible entry; disbursement reversal only with no posted repayment | Auditable, bounded | reversal tests; events present | H / med | P11 |
| H4 | Defaulting · S | Marking good loans defaulted, or hiding a default | A status only, an event, no entry; repayment still allowed | Auditable | tests | M / med | P11 |
| H5 | Generic reversal endpoint · S with `ledger.post` | Reversing a loan entry through the ledger endpoint so the loan row and the books disagree | P6-9: domain entries refused there | `NOT_REVERSIBLE` | test against the P6 endpoint with a P11 entry | **C** / med | P6 (tested by P11) |
| H6 | Manual journal · S with `ledger.post` | A manual entry directly on `1300` or `2120` to alter balances | Control accounts refuse postings (P6 §3.3); sub-accounts… **GAP:** a manual entry could target a customer's `1300` **sub-account** and break L-1 | If it can: L-1 fails and `verify_balances` reports it | **Test to be written first: attempt it; if it succeeds it is a finding against P6's manual-entry rules, raised to the reviewer** | **C** / low–med: needs `ledger.post` | P6 (finding if it passes) |
| H7 | Payout switch | Anyone turning a payout on through P11 | No P11 code reads or writes any flag; static guard; `on` is refused in production by P9 | Refused | guard test | **C** / low | P9 (P11 guards its side) |
| H8 | Enumeration and timing | Probing which loan ids exist | `404` for foreign and missing alike; no timing difference by design (constant-shaped lookup inside the function) | Indistinguishable | identical-response test | M / med | P11 |
| H9 | Rate-limit/abuse | Hammering money commands | The platform's existing rate limits on authenticated routes | `429` | one test per command class | M / med | P3/P5 |

**H6 is recorded as a possible finding, not a claim:** I have not run it. `ledger.post_manual_entry` refuses a *control* account (`control_account`, migration `20261023000300`) but takes any other active account of the ledger, and a customer's `1300` or `2120` is a sub-account, so a manual entry may be able to post to it, bypassing the loan row; the same would hold for P8's `2100`/`2110`. The proposed P6-side control, if the test passes, is to refuse manual entries on domain-owned sub-accounts; the plan treats that as a hostile test to be written first, and if it passes, as a finding
for P6's owner and the reviewer — **never worked around inside P11**.

**What P11 depends on from P9 and P10 for these scenarios:** only that payouts remain off and refused in production (P9-22,
`7a80448`), which D9, D10 and H7 rely on. Nothing in P11 needs P9 or P10 code. If a payout ever becomes available, a
**separate** change adds the wallet disbursement, with its own hostile review (fee, stamp duty, late reversal: the payout
dependency record, rows 1 to 8).


## 20. Revision 3: the cross-phase decisions applied

Source: the reviewer's cross-phase verdict as recorded in `docs/architecture/CROSS_PHASE_DECISIONS.md` on `feat/p9-paystack`
at `3965061` (read with `git show` on 2026-11-28; **status of every decision there: adopted as recommended, subject to the
reviewer's confirmation**; it authorises no implementation). This section **supersedes** any earlier statement of this plan
that it contradicts; §20.6 lists exactly which.

### 20.1 (D-06) The chart and template additions are a **submission to P6**, not a P11 migration

P6 owns the canonical chart and the shared templates. P11 owns only its domain's accounting requirement. **This plan
therefore adds nothing to `ledger.*` itself.** It submits the five items below to P6's foundation, to be written as a
forward migration **by or for P6's owner**, reviewed against P6's rules (P6 plan §3.2, §4, P6-12: templates versioned,
a version fixed once written). The reviewer's checklist is answered item by item.

**Checked against `main` `031e4db` (`ledger.chart_template`, `ledger.posting_templates`, migration `20261023000100`) on 2026-11-28:**
no account `5400` exists; no template named `cash.drawn_from_bank`, `loan.written_off_interest` or `loan.written_off_principal`
exists; the identifiers are unused. *Not checked:* the P9 Paystack branch adds account `2290` (provider fees) and P10 may
add others (a VAT account is mentioned in the decision register); **the parent must confirm that `5400` and these template
codes collide with neither** before the submission is accepted.

| # | Addition | Classification | Debit / credit direction | Purpose | Reversal handling | Needed by |
|---|---|---|---|---|---|---|
| S-1 | Account **`5400 Bad debts`**, merchant ledger | Expense; debit-normal; not non-negative (like `5100`–`5300`); not a control account (no subject) | Increases by a debit | The cost of a loan the business gives up on (Q10) | An account is never deleted; it is archived only at a zero balance (P6-14); but it is a *system* chart account, so never archived by a business. The entries that use it are reversed by their own domain command | Q10 only |
| S-2 | Template **`loan.written_off_interest`** v1 | Reduces a liability (unearned interest) against the receivable | **Dr `2300`** Unearned loan interest / **Cr `1300`** customer | Write off the unearned remainder of the interest (`interest − earned`); no income is lost because none was earned | `ledger.post_reversal` of its entry, by the domain's own `reverse_write_off`, newest event only, mistakes only (recovery of a written-off loan is **not** designed) | Q10 only |
| S-3 | Template **`loan.written_off_principal`** v1 | Expense against the receivable | **Dr `5400`** Bad debts / **Cr `1300`** customer | Write off the unpaid principal (the rest of the outstanding balance) | As S-2 | Q10 only |
| S-4 | Template **`cash.drawn_from_bank`** v1 | Asset to asset | **Dr `1200`** Cash at office / **Cr `1000`** Cash at bank | The business takes cash out of its bank account to hand to a borrower (G-1). `1000` itself can hold funds only by `directors.funding` or `wallet.loaded` reversals, so a business that lends from bank cash first records the funding that put money there | `ledger.post_reversal`; the ledger refuses it if the cash has meanwhile been spent (`1200` is non-negative) | Needed by **any** cash loan funded from bank cash; **not Q10-dependent** |
| S-5 | *(none)* — P11 needs no new account for investments, charges or interest | — | — | The existing `2120`, `5300`, `4200`, `4300`, `2300` suffice | — | — |

A write-off is **two entries** because a template takes one amount (P6 §4): the interest part and the principal part; their
sum is the outstanding balance, so `1300` returns to zero for the loan.

**Migration order (requested position; the parent fixes it in the dependency graph before anything is written):** the
register's order is P9, then **P6's additions (D-06)**, then P10 and P11. P11 asks for S-4 before its build step 4 (disbursement,
if the reviewer accepts G-1) and S-1 to S-3 before its step 12 (only if the owner answers Q10 yes). **P11 writes none of
them**, edits no ledger object in any of its migrations, and its build steps wait for the accepted submission. If P6's owner
declines S-4, G-1 stands as a documented limit (a cash loan is refused when office cash is too low).

### 20.2 (D-01) A maturity or lifecycle event processed twice never posts twice

There is no "exactly one worker" assumption anywhere in P11. Safety is a property of **each operation**, established in
the database, so a worker restart, two overlapping runs or a duplicate delivery change nothing.

**The specification, for every P11 operation that can be delivered or retried (maturity; and, equally, funding,
disbursement, repayment, reversals, application decisions):**

1. **Atomic claim by state.** The operation reads its subject `FOR NO KEY UPDATE`, and `SKIP LOCKED` for the maturity batch,
   and proceeds only if the subject is in the one status the operation requires (`investments.investments.status = 'active'
   AND matures_on <= current_date` for maturity). A subject in any other status is a **no-op that returns the recorded
   result**, never an error that a retry loop would repeat and never a second posting.
2. **One transaction.** The status change, the ledger entry and the activity event commit together or not at all; a crash
   at any point leaves the subject still claimable and **nothing posted**.
3. **A unique logical key.** The entry key is derived from the subject and the event (`investment:{id}:interest`,
   `loan:{id}:disburse:principal`, `repayment:{id}:cash`, …); the ledger returns the existing entry for a repeated key (P6
   §3.3), and a database unique constraint on the subject's event record (one `matured_at` per investment, one
   disbursement per loan) is the last line of defence, independent of the ledger.
4. **No lease needed.** Operations are short single transactions; no row is held across a call to anything outside the
   database, so there is nothing to expire. (If a later phase adds an external call, it adds its own lease; P11 has none.)
5. **No result depends on how often it is called.** `mature_investment` called any number of times, in any overlap, yields
   the same books as one call.

**Tests (CI, against database state, not process exit codes; the P6 to P8 staged-race style, 50 runs each where concurrent):**

| # | Scenario | Assertion |
|---|---|---|
| T-1 | `mature_investment` called twice in sequence for one investment | one `investment.interest` entry per investment; `5300` and `2120` change once; second call returns zero rows processed |
| T-2 | Two runs of `list_due_maturities` then `mature_investment` at once over the same candidates | each investment matured exactly once, none skipped, none twice (`SKIP LOCKED`) |
| T-3 | Two connections race for the **same** investment | one posts, the other no-ops; one entry |
| T-4 | **Termination mid-process:** an injected failure after the posting and before the commit, then a rerun | nothing posted after the failure; the rerun posts once; status and entry agree |
| T-5 | **Duplicate delivery** of each command (the same request body and key, then a different key for the same subject) | the first answer / `409 LOAN_STATE`; one set of entries; every derived key present exactly once |
| T-6 | A **late run** (investment overdue by weeks) and a run on the maturity date | the same single entry, the same amount (the stored `interest_minor`) |
| T-7 | A restart between claim and posting (the same fault injected at each of the operation's statements in turn) | after any single fault the state is "not done" and the retry completes it once |
| T-8 | Loan lifecycle replay: disburse, repay, reverse, each delivered twice and in the opposite overlap | L-1 to L-6 hold after every step; the entry count equals the number of distinct logical events |
| T-9 | The ledger's own uniqueness removed in a test copy | the subject's unique constraint (point 3) alone still prevents a second posting — **the test would fail if the control were removed**, the reviewer's standard |

A failed test here is a finding, never weakened (§19). These are added to §9.2 as races 8 to 10 (T-2/T-3, T-4/T-7, T-5) and
to **AC-5/AC-12**: acceptance requires T-1 to T-9 green on the exact head.

### 20.3 (D-07) Worker grants: none until the role matrix exists

**No execute grant to `alphakolect_worker` (or any worker role) is written by this plan or by P11's build until P15 and P9
publish the role and privilege matrix (D-02, D-07).** The role name `alphakolect_jobs` is not assumed either.

**The one function P11 will need a runtime to execute, to be listed in that matrix:**

| Function | Purpose | Reads / writes | Why a runtime needs it |
|---|---|---|---|
| `investments.mature_due(p_limit integer)` **(superseded by §25.1: `investments.list_due_maturities` and `investments.mature_investment`, one investment per call)** | Matures investments whose `matures_on` has passed: status `active → matured` and the `investment.interest` entry, idempotent (§20.2) | `investments.investments` (update), the ledger through the posting core, `audit` events | the only time-driven operation in P11 |

Everything else in P11 is a session command (staff or customer), executed by the API's application role, **not** by a
worker. Loans have no time-driven operation at all (§5.6). Until the matrix exists:

- `investments.mature_investment` is created **without** any worker grant (privileges follow P8's pattern: no app privilege on the
  tables, the function reachable only by its stated role once one is named);
- **maturity runs only as a staff command** (`POST …/investments/{id}/maturity`, permission `investments.approve`, same
  function, same idempotency) — which is also the fallback of §18; no scheduling is needed for correctness;
- F1's test (§19.5) is re-stated: *no grant on any P11 function to any worker role exists*, and when the matrix names a role
  the test becomes *that role holds execute on `investments.mature_investment` and nothing else of P11's*, rejecting excess as the
  reviewer's `worker-role.sql` rule requires.

### 20.4 (D-05) Suspension: classification waits for P10's table; the extension is not added

P11 adds **no `x-while-suspended` extension and no suspension code** (P10 owns the semantics; tenancy status is P4's). The
register says the extension will fail closed when a classification is absent and never implies "permitted while
suspended". So that P11 can classify the moment P10 publishes its table by operation category, the plan records the
operations and what each *is*, which is **not a classification and not binding**:

| Category (by what the operation does) | P11 operations |
|---|---|
| Read only | every `GET` (products, applications, loans, schedules, overdue, investments); the customer's reads |
| Creates an obligation or an instrument | approve a loan application; disburse; fund an investment |
| Moves money records between a customer's wallets | repayment (cash, from Collection or Target Savings); investment withdrawal into Collection |
| Corrects | reversals (repayment, disbursement, funding); default |
| Administrative data | products, applications (create, cancel, reject) |
| Time-driven | `investments.mature_investment` (and its staff command) |

Open points P10's table must answer for P11 (asked, not assumed): whether a **repayment** by a suspended business's staff
or customer is allowed (BR 10.4 makes customers read-only while suspended, which would block a customer repaying from the
app; staff-recorded cash repayments are the business's own books); whether **maturity** continues for a suspended business
(interest is owed to customers regardless); and what happens to a command already running when suspension begins.

### 20.5 Approval, obligation and actual disbursement stay distinct; nothing disburses while payouts are off

| Concept | Loan | Investment |
|---|---|---|
| **Approval** (a decision) | `application → approved`: the terms are fixed and the loan row exists with status `approved`. **No money, no entry, no obligation, no schedule** | `application → approved` **is** the funding (an internal record-to-record move; no cash and no provider) |
| **Obligation** (what the customer owes) | Created **only** when the disbursement is recorded: the `1300` receivable and the `2300` unearned interest are posted, the schedule is created, status `active` | Created at funding: the business owes the customer in `2120` |
| **Actual disbursement** | The cash was handed over, **recorded by the named person** (`loans.disburse`); for a cash loan the obligation and the actual disbursement are one recorded event because the handing over *is* the record | not applicable (nothing leaves the business) |
| **A wallet or bank disbursement** | **Not available.** While payouts are off (P9-22, refused in production) the request is `422 PAYOUTS_OFF`: the loan stays `approved`, nothing is posted, no obligation arises. When a payout path exists, a **separate state between `approved` and `active`** (payout ordered, awaiting provider confirmation) is added then, so that the obligation arises only on confirmation — **designed in a later reviewed change, never inferred now** | — |

**Consequently no code path in P11 can create an obligation without a recorded disbursement, and none can record a
disbursement the business did not make in cash.** Payment and payout contracts are consumed **only through P9's published
dependency contract** when it exists (its items are `available`, `available-with-constraints`, `planned`, `unresolved` or
`not-authorized`); P11 builds against none of them, and treats every one not `available` as absent.

### 20.6 Pins (the register's §5 policy) and the other decisions

**Pins.** A pin is a reviewed baseline. **No pin below was changed in rev 3**: the register says to re-pin only to heads the
reviewer has seen, and this lane does not know which they are.

| Upstream | Commit | Relied on | Class | What would invalidate it | How this lane learns of a change |
|---|---|---|---|---|---|
| `main` | `031e4db138c6955d16a17b27998c5dc54a26eb10` | P1 to P9 objects named in §2.1 and §18 | implementation-required (already on the branch) | a commit on `main` touching `ledger`, `savings`, `customers`, `tenancy` or the worker | the parent's notice; and a fetch before every build step |
| P9 (decision register) | `3965061` | `CROSS_PHASE_DECISIONS.md` D-01 to D-11 only | planning-only | a revision of the register | the parent's message |
| P9 (payout rules) | `7a80448` | P9-22 and the payout dependency record: payouts off, refused in production | planning-only | any change to P9-22 or the record. **P9's head has moved since (`3965061`); I have not re-read the plan at that head, and have not confirmed the reviewer saw `7a80448`** | re-pin when P9 publishes its dependency contract |
| P10 | `ee42e1d` | the payout fee and stamp-duty ownership; lock category 19 | planning-only | **stale: the register reports P10's head as `a87efbf`**; not re-read; categories 20/21 stay an assumption (A2) | re-pin only to a head the reviewer has seen, on the parent's word |
| **P10: the WAT business-date function** | **`util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date`** (`STABLE`) and **`util.wat_midnight(p_date date) RETURNS timestamptz`** (`IMMUTABLE`), created by P10's **first migration (step 0a)**, P10 plan §23.12 | every P11 business date (§21.1) | **implementation-required (b)** | a change of either signature or of the migration's position; the migration not being the first | **pinned to P10's head `3cec97d`** (`feat/p10-billing-paystack`; the names read from `P10_IMPLEMENTATION_PLAN_REV9.md` at that commit, 2026-11-29). **Not on this branch:** P11's steps 4 to 10 wait for it to reach `main` or the integration branch, by the parent's strategy; P11 changes no branch structure |
| P9 dependency contract | *not yet published* | nothing: P11 consumes **no** payment or payout item until it exists and an item is `available` | — | — | the parent |

**The other decisions, as they touch P11:**

| Decision | Effect on P11 |
|---|---|
| D-02, D-07 | §20.3: no worker role or grant assumed; one function listed |
| D-03, D-10 | P11 publishes **no outbox event** and builds no transport. Its only outward signals are the activity-record events of §7.3 and the `overdue` read. When P12's event registry is agreed, P11 will name the events it **means** (a loan became overdue; an investment matured), owned by P11, delivered by P12; none is invented now |
| D-04 | P11 never creates a payment order, never edits `payments.create_order` or the credit path, and has no hook into them. The KYC and limits policy is not consulted: no provider money moves in P11 |
| D-08 | P11 does not post to, rely on or change account `1100` (the business Live wallet): none of its templates in this plan uses it (`loan.disbursed_wallet` and `loan.repaid_wallet` are the gated ones, §5.4–5.5). It is therefore **outside the gate** and not blocked by P9-35 |
| D-09 | P11 uses P6's kobo integer arithmetic (ADR-11) and PostgreSQL `numeric` for the one product that exceeds 64 bits (§5.3); it adds no money package. If P14's inventory finds a shared primitive, P11 adopts it |
| D-11 | No branch change by P11; it does not assume the integration branch exists |

### 20.7 What this revision supersedes in earlier sections

| Earlier text | Now |
|---|---|
| §5.1 "asks the reviewer whether to add `cash.drawn_from_bank`", §5.6, §12 point 3, §15 G-1/G-2 | A **submission to P6** with the full classification, direction, purpose and reversal (§20.1); P11 writes no ledger migration |
| §11 step 12 "one forward migration and its own review" | The write-off waits for the accepted P6 submission (§20.1); Q10 must also be yes |
| §8.4 and §18 "the worker task … run under a role granted execute on that one function"; §9.3 worker-role test | No grant until the matrix exists; maturity is a staff command meanwhile (§20.3) |
| §9.2 races 1–7 | Add T-1 to T-9 (§20.2) as races 8 to 10 and as part of AC-5 and AC-12 |
| §18 "Nothing is created in … `ledger` … (except G-1/Q10 rows owned by P6's review)" | Nothing is created in `ledger`; rows are P6's submission |
| §12 and §18 pins | Unchanged, flagged unconfirmed (§20.6) |


## 21. Revision 4: the consistency pass (register §9 at `f7cf725`)

Source: `CROSS_PHASE_DECISIONS.md` §9 on `feat/p9-paystack` at `f7cf725` (X-1 lock categories, X-2 calendar, X-3 suspension),
and `SUSPENSION_SEMANTICS.md` on `feat/p10-billing-paystack` at `048936d` (read 2026-11-29; **not confirmed seen by the
reviewer**, so nothing is built on it). Docs only.

### 21.1 (X-2) One business calendar: West Africa Time, from one database function

**Supersedes assumption A3 and finding G-11.** Every date P11 stores or compares as a *business day* is a **WAT calendar
date (Africa/Lagos, UTC+1, no daylight saving) computed in the database by the platform's one shared function**:

- a loan's **instalment due dates** (disbursement date + n frequency steps);
- an investment's **`funded_on` and `matures_on`**, and the test "is it due" in `mature_investment`;
- a repayment's **cutoff**: the date received may not be after today's WAT date nor before the loan's disbursement date; an
  instalment is **overdue** when its due date is before today's WAT date;
- the ledger entries' **effective date** for every P11 posting.

**The business zone is documented:** ADR-11 (`TARGET_ARCHITECTURE.md` §2, and OPEN-15 "NGN only, WAT", both on `main`) already fixes it: all dates are WAT (Africa/Lagos). Rev 1–3's statement that no business time zone is documented was wrong about the ADR; what is true is that **`main` has only inline uses** (P8's cycle days use `current_date`; its notices format times in Lagos time) and **no shared function exists on any branch**.

**The functions (class b, pinned to P10's head `3cec97d`):** `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` (`STABLE`) gives the WAT calendar date of an instant; `util.wat_midnight(p_date date) RETURNS timestamptz` (`IMMUTABLE`) gives the instant a WAT date begins. P10 creates both in its first migration (step 0a, plan §23.12). P11 **writes no inline `AT TIME ZONE` expression and no date function of its own**; a static guard greps P11's functions for `AT TIME ZONE`, `current_date`, `now()::date` and the app clock. Their use:

- today's business date, the repayment cutoff, a due-date test and the ledger's effective date: `util.wat_date()` (with an explicit instant argument in tests);
- **an instalment's cutoff** (the instant it falls overdue: the start of the WAT day after its due date) and the instant an investment becomes due (the start of `matures_on`): `util.wat_midnight(due_date + 1)` and `util.wat_midnight(matures_on)` compared with the instant, never a date string compared with `now()`.

The dependency is **not on this branch** (cut from `main`): P11's steps 4 to 10 wait until the functions reach `main` or the parent's integration branch; the plan names no other strategy. The boundary tests below stay, with **controlled instants** (the test passes the instant explicitly; it never reads the wall clock).

**Tests (CI, crossing the boundary; each runs with the session's time zone set to UTC, to a different zone, and with a skewed
application clock, to show the result does not depend on them):**

| # | Instant (UTC) | Expected WAT date and result |
|---|---|---|
| W-1 | 22:59:59 | same calendar day as UTC: a loan disbursed here has its first weekly instalment seven WAT days on |
| W-2 | 23:00:00 | the **next** WAT day |
| W-3 | 23:30:00 | the next WAT day: a disbursement at 23:30 UTC on the 1st is dated the 2nd; its instalments follow from the 2nd |
| W-4 | 23:30 UTC on the day before `matures_on` (WAT) | the investment **is due** (it is the maturity day in WAT) and `mature_investment` matures it once |
| W-5 | 22:30 UTC on the day before `matures_on` (WAT) | **not due** yet: `mature_investment` returns `not_due` and writes nothing |
| W-6 | 23:30 UTC | a repayment dated "tomorrow in UTC" but today in WAT is accepted; dated the day after WAT-today is refused |
| W-7 | 23:30 UTC on an instalment's due day eve | the instalment is not overdue until the WAT day after its due date begins |

**P8's savings cycle still uses `current_date`** and is **not changed by P11**. Any difference between P8's days and this
calendar (a collection near midnight, a customer repaying from savings on a boundary) is **P14's finding for P8's owner**, not
P11's to change. P11 records the one place it can show: a repayment from savings is dated in WAT while the savings wallet's
own cycle days are not.

### 21.2 (X-3, D-05) Withdraw A7; classify every P11 operation against P10's categories once approved

**A7 is withdrawn.** P11 does **not** expect a central middleware to cover its endpoints without per-module code. Every
operation is classified **explicitly** against P10's `SUSPENSION_SEMANTICS.md` categories **S1 to S11**; an unclassified
operation is refused or deferred (fail closed), and **P11 adds no `x-while-suspended` extension** until P10's table is
approved. The table below is **a proposal for that approval**, not a classification in force:

| Proposed category | P11 operations |
|---|---|
| **S3** business reads of its records (refused) | `GET` loan products, loan applications, loans (list, one), `overdue`, investment products, applications, investments (list, one) — 11 reads |
| **S4** business writes (refused) | create or edit a loan product or investment product; create, approve-decide (reject, cancel) an application; **approve a loan application** (creates an unfunded approval; no money moves); **default**; the three **reversals** (repayment, disbursement, funding) |
| **S5** customer-visible money movement initiated by the business (refused; **defer**) | **disburse a loan**; **record a repayment** (`POST …/repayments`: **one endpoint, classified at its strictest source**, because a repayment from Collection or Target Savings moves a customer's wallet; a cash-only repayment would be S4, and splitting the endpoint by source is an option for the reviewer); **fund an investment** (approval of an investment application); **withdraw a matured investment** into Collection |
| **S8** business-effect scheduled job (**defer**, unless the reviewer rules otherwise) | `investments.mature_investment` and its staff command: interest is what a customer is *paid*, so P11 proposes **defer**, not S7, and asks the reviewer (P10's table says the owning lane argues S7 for pure record-keeping; P11 does not) |
| **S10** customer reads (allowed; writes refused) | the four customer reads (`GET /v1/customer/loans`, `…/{loanId}`, `/investments`, `…/{investmentId}`); the customer has no write in P11 |
| S1, S2, S6, S7, S9, S11 | none of P11's operations |

Counts, from §7.1: 31 merchant operations — 11 S3 reads, **16 S4 writes** (the write-off, if built, included), **4 S5** (disburse, record a repayment, fund an investment, withdraw an investment) — plus the staff `maturity` command added by §20.3 (S8, a 32nd), and 4 customer reads (S10). **The first point P10's table must settle for P11:** is a
**cash repayment** recorded by staff refused for a suspended business, or something the business must still be able to
do to be paid? P11 proposes the stricter class to stay consistent with the owner's rule (BR 10.4) and records it as a question to the
reviewer, not an assumption. A repayment is a customer paying the business, not a business spending: a refusal there could
leave a customer's payment unrecorded, which the reviewer may weigh as an S6/S7 argument.

### 21.3 (X-1) Lock categories 20 and 21, checked against the branch tips

| Branch tip | What I read | Result |
|---|---|---|
| `feat/p9-paystack` `f7cf725` | the register §9.1 (**20 loans, 21 investments (P11), 22 limits and usage (P12, proposed)**); `P9_IMPLEMENTATION_PLAN.md` ("payments tables are category 18") and `P9_CROSS_PHASE_CONTRACT.md`; `lock-plan.ts` (payments footprints) | consistent: 18 payments; 20 and 21 unused |
| `feat/p10-billing-paystack` `048936d` | `P10_IMPLEMENTATION_PLAN.md` ("`billing` is lock category 19, after payments (18)") and `…_REV9.md` | consistent: 19 billing; 20 and 21 unused |
| `feat/p12-platform-services` `c1ef926` | `P12_IMPLEMENTATION_PLAN.md` (its lock text is claim-style, `SKIP LOCKED`, one row; **it does not name a category number at this tip**); the register says P12 claims 22 | no use of 20 or 21 found |

**What this is not:** I did **not** run the lock-order guard (`lock-plan.ts` and its test) against these tips — that is a CI
or build-time check, and P11 has no migration to run it with. **A2 is therefore confirmed by the documents at the tips and
the register, not by the guard**; the guard run against the then-current tips remains a precondition of build step 4.
Ordering confirmed: a transaction ascends 18 → 19 → 20 → 21 → 22; P11 never takes 18, 19 or 22. A P11 command that
posts to the ledger takes 14, 16 then 20 or 21 (§8.3), so it **never holds a P12 limits lock (22) and never waits for one**.


## 22. Revision 7: the owner's answers (29 November 2026)

Source: `docs/business/P11_OWNER_LOANS_INVESTMENTS.md`, answered by Mayowa Edward Fadahunsi on **29 November 2026**
(committed as written, `202a34f`). The owner marked a choice beside each of Q1 to Q14 and signed "**All suggestions are
accepted. Yes all are accepted**". **This section supersedes every "unanswered" statement elsewhere in this plan**
(§14.3, §11 step 0, the header, §13); §22.4 lists them.

### 22.1 The answers, as given (E)

| Q | Owner's marked choice | Same as the suggestion? | Effect on this plan |
|---|---|---|---|
| Q1 | Cash only; wallet and bank designed, recorded, refused until payouts are approved | yes | P11-6 stands as designed (§5.5) |
| Q2 | Flat percentage of the amount borrowed, for the whole loan, fixed at approval, never recalculated | yes | P11-3 confirmed |
| Q3 | Proportional recognition, to the kobo, the last repayment takes the rest | yes | P11-4 confirmed (§5.3) |
| **Q4** | **"The charge is taken out of the cash handed over (the customer receives less)"** | **NO — differs, and contradicts the sign-off** | **Unresolved: §22.2** |
| Q5 | Frequency and number of repayments set by the loan package; equal instalments, odd kobo in the last | yes | P11-5 confirmed |
| Q6 | One running loan per customer | yes | A6 confirmed; the partial unique index (§8.2) |
| Q7 | Three separate permissions (apply, approve or reject, hand over); one person may hold more if granted; customers apply through staff for now | yes | §6.1 confirmed; **no database "approver ≠ person who hands over" rule** (not chosen) |
| Q8 | Staff record cash repayments at the office; agents do not | yes | `loans.repay` staff only (§6.1) |
| Q9 | Early settlement owes the whole interest; an overpayment is refused | yes | §5.2 confirmed |
| Q10 | No late penalty; overdue shown; staff mark *defaulted* by hand; **write-off is a separate permission, recorded against a new "Bad debts" account that the accountant approves** | yes | **Write-off is now in scope**: P6 submission S-1 to S-3 (§20.1) is needed and `merchant.loans.writeoff` exists; account wording still OPEN-8 (accountant) |
| Q11 | Fixed-term investment from Collection; interest at maturity; matured amount waits until staff move it back to Collection | yes | P11-10 confirmed (§5.7) |
| Q12 | No early withdrawal | yes | P11-10 confirmed |
| Q13 | Staff apply; staff with the approval permission fund it from Collection | yes | §7.1 confirmed (applying and funding under `investments.approve`) |
| Q14 | All eleven permissions grantable to staff by the business owner, none to agents | yes | P11-13 confirmed; **the owner has accepted the proposed wording as written in the form**; the wording is approved at the level of the form's list (the catalog's description text is still drafted for the owner's sight in the P5/P8 manner at build step 3) |

Still open and **not asked of the owner**: the platform's read of loans (G-8); the platform-wide business calendar and the
payout rules are not the owner's here.

### 22.2 Q4 — the answer and the sign-off disagree; nothing is inferred **(RESOLVED 2026-11-30, §27.1: the Collection wallet)**

The marked choice for Q4 is the option that takes the charge **out of the cash handed over**, which is **not** the
suggestion (Collection wallet). The sign-off says all suggestions are accepted. Both cannot hold. The standing rule is
that an owner's answer is never inferred, so a one-question form is written
(`docs/business/P11_OWNER_Q4_CLARIFICATION.md`, **unanswered**). Until it is answered:

- **The disbursement command (build step 4) does not start** (it is the only step the charge touches);
- the plan carries both accountings, so either answer is a change of one function, not of the tables:

| | A: from the Collection wallet (the suggestion; P11-8) | B: out of the cash handed over (the marked choice) |
|---|---|---|
| Cash the customer receives | the full principal | principal − charge |
| What the customer owes (`1300`) | principal + interest | principal + interest (unchanged) |
| Entries | `loan.disbursed_cash` (Dr 1300 / Cr 1200, principal); `loan.interest_charged`; `charge.loan_application` (Dr 2100 / Cr 4300, the charge) | `loan.disbursed_cash` for the **net** (Dr 1300 / Cr 1200); **`loan.charge_deducted`** (Dr 1300 / Cr 4300, the charge — **a new template, S-6**); `loan.interest_charged` |
| Refusals | Collection wallet below the charge; office cash below the principal | office cash below the **net**; the charge must be **less than the principal** (a product CHECK: `charge_minor < min_minor`) |
| Record on the loan | `charge_minor` | `charge_minor`, and the cash actually handed over (`cash_handed_minor = principal − charge`) shown to the customer and on the schedule's first read |
| P6 submission | none new | **S-6 added to §20.1:** `loan.charge_deducted` v1, Dr `1300` customer / Cr `4300` Loan application charges (asset to revenue, direction as stated; reversed by `ledger.post_reversal` with the disbursement; needs the register's order and P6's review, like S-1 to S-5) |

Under **B** the charge never touches the customer's savings, so BR 7.4 and the Collection locks drop out of the
disbursement's footprint (§8.3); under **A** they stay. The reviewer should see both before the owner answers.

### 22.3 What the answers change in the plan's gates

- **AC-2** ("OPEN-9 applied exactly as the owner answered Q1–Q10") is **satisfiable for Q1–Q3, Q5–Q10**; **Q4 remains open**.
- **Step 0 of §11:** the owner's answers (Q1–Q9, Q11–Q13) and the permission wording (Q14) are in, **except Q4**. The reviewer's
  plan verdict, P6's acceptance of the submission (S-1 to S-4, and S-6 if B), P10's WAT functions on `main`, and the
  project lead's authorization are still outstanding.
- **§13's "write-off blocked if Q10 is no"** no longer applies: write-off is wanted; it still waits for P6's submission.
- **The write-off build step (12)** is now in scope, not conditional.
- **Hostile validation** (§19) gains: write-off abuse (a write-off of a loan with a large unpaid balance by a single person: the
  owner chose separate permission and no forced second person; the event and the actor are the control), and a write-off
  followed by a repayment (refused: terminal state, §4.3).

### 22.4 Statements superseded by this section

§14.3 ("all unanswered"; the table's right-hand column still reads correctly as dependencies); §11 step 0 and step 12 ("only if Q10
is yes"); §13's "Write-off, if the owner answers Q10 no" row; §19's "Q7's second option" (not chosen); the plan header's
"unanswered". Each is marked in place.


## 23. Revision 8: the reviewer's verdict on the package (register §10 at `cc71cea`)

Source: `CROSS_PHASE_DECISIONS.md` §10 and `CROSS_PHASE_REVIEW_PACKAGE.md` §1 on `feat/p9-paystack` (read with `git show`,
2026-11-29). The reviewer classed P11 **B/C**; none of the four items below changes the design. **Q4 stays blocked on the
owner; this revision chooses nothing on it (§22.2).** Docs only.

### 23.1 (CF-14) Lock categories 20 and 21 stand; re-checked against the §10.1 map and P12's current head

The register's §10.1 map is the single source until the guard's own map is edited by reviewed change:

| Category | Owner | P11 |
|---|---|---|
| 18 payments · 19 billing | P9 · P10 | never taken by P11 |
| **20 loans · 21 investments** | **P11** | **ours; unchanged** |
| 22 limits and policy · 23 restriction rows · 24 documents · 25 support · 26 schedules and relay · 27 outbox ingress ("the highest any producer reaches; every producer enqueues last") · 28 delivery | P12 / P10 / P12 … | never taken by P11 (§23.2) |

**P12's current head** is `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392` (the package's pin; the branch tip I read on 2026-11-29 is
the same). Its plan **still uses the old numbering** (22 limits, **23 documents**, **26 outbox ingress**), so P12 has **not yet
renumbered** to the §10.1 map; the collision on 23 with P10 is therefore still present at that head, **not mine**. Nothing in
P12's plan at that head uses 20 or 21. P11's categories stand under both the old and the §10.1 numbering. As the register
says, a category map is not a substitute for the guard passing on the branch tips, and the guard is not evidence until P-25
is understood: **A2 stays "confirmed by documents, not by the guard"**.

### 23.2 (CF-16) Does P11 produce any P12 outbox event? **None yet.**

**P11 produces no P12 outbox event in this plan.** It never calls `jobs.enqueue_event` and takes **no** category 27. Its
only outward signals are the activity-record events of §7.3 (written atomically in the same transaction by the audit
catalog, not by the outbox) and the `overdue` read. **P12 can drop P11 from its producer list** (its plan §4 says P10's and
P11's events, including "loan decisions", are "added by their lanes"; none is added now). *No footprint ends at 27 for P11.*

If a later reviewed change adds one (a loan became overdue; an investment matured; a loan decision), it is a **separate
change with its own plan revision**, and its footprint would be stated then in the form the register requires: the
existing footprint of §8.3 followed by the producer's enqueue, `… 14, 16, 20|21, +15, 27`, with `subject_ref` and `sequence`
supplied by P11, exact payload types, unknown fields rejected at enqueue, and the producer's EXECUTE on `jobs.enqueue_event`
named in P15's matrix. None of that is written now, so none can be wrong.

P12's registered `loan_supporting_document` (disabled; "P11's lane enables it by its own review") is **not enabled here**; P11
has no document feature (§1).

### 23.3 (CF-18) The repayments endpoint: the strict S5 stands; my recommendation is to split it

**In force until the reviewer rules:** `POST …/loans/{loanId}/repayments` is **one operation classified S5**. That is a
**safe refusal, and it may not be the right business rule**: a suspended business could not record cash it has **already
received** (the reviewer's CF-18).

**Recommendation to the reviewer — split by source into two operations, each classified and tested:**

| Operation | Source | Proposed class | Why | Test (CI) |
|---|---|---|---|---|
| `POST …/loans/{loanId}/repayments` (**cash received and recorded**) | cash at the office, already handed over | **S6**, inbound money and its bookkeeping, *continues* while suspended | the money is already in the business's hands; refusing the record leaves a customer's payment unrecorded and the books wrong; it posts `loan.repaid_cash` + interest earned and moves no customer wallet | a restricted business records a cash repayment: accepted, entries posted, `1300` falls; the same call from a customer or agent audience: `403`; replay idempotent |
| `POST …/loans/{loanId}/repayments/from-savings` (**savings-funded**) | Collection or Target Savings wallet | **S5**, customer-visible money movement initiated by the business, *refused* (defer) | it **moves a customer's wallet** on the business's decision | a restricted business: refused with the S5 outcome, **no entry, no wallet change**; unrestricted: as §5.2 |

**What this needs from P10, stated plainly:** P10's table describes S6 as "not an API operation of the business". A staff
member recording a receipt **is** an API operation. The split is therefore sound only if P10's table says so for a
*staff-recorded receipt of money already received* (and which restriction outcome it returns). P11 does **not** assume it; if the
reviewer rules the other way, the two operations stay and **both** are S5 (the safe default), or the single endpoint remains.

Counts if the split is accepted (from §7.1 and §21.2): **32** merchant operations — 11 S3 reads, 16 S4 writes, **4 S5**
(disburse, repay from savings, fund an investment, withdraw an investment), **1 S6** (cash repayment) — plus the staff
`maturity` command (S8) and 4 customer reads (S10). Reversing a cash repayment stays S4 (a correction, not a receipt).

### 23.4 (CF-13) Pins refreshed to the package's heads; which documents are not in this tree

The package's §1 heads (read from GitHub by the parent on 2026-11-29). **None of these is in this branch.** Rows marked **relied**
are what P11's plan uses; the rest are listed so nothing is assumed:

| PR / lane | Exact head | Relied on by P11 | Class |
|---|---|---|---|
| #13 P9 | `ae3e7cf35b4219171385ef76cc0070478e022119` (package); **tip now `cc71cea9932b82b5cdb9204a4c68dc59db8fca93`**, a later documents-only commit | the register (§9, §10) and `P9_CROSS_PHASE_CONTRACT.md`, whose row for P11 reads *planning-only* and *May read `payments.receipts` classification only through P9's functions*: **P11 reads no payments object** | planning-only |
| #14 P10 | `3cec97d1eeb227aad7d3b8ff3ad28ae662326a3e` | `util.wat_date`, `util.wat_midnight` (§12), `SUSPENSION_SEMANTICS.md`, `BILLING_EVENT_REGISTRY.md` | WAT functions **implementation-required (b)**; the rest planning-only |
| #15 P11 | this branch (base `main` `031e4db`) | — | — |
| #16 P12 | `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392` | the lock categories (§23.1) and the event catalog (§23.2) | planning-only |
| #17 P13 | `397b3cb8be1fc43ee5afd5ffde54becdf84bd3a9` | consumes P11's contracts later | none |
| #18 P14 | `8ce7f8beb8365dec5500d030f5333b97a68545a3` | the parity report later | none |
| #19 P15 | `67f2e96e601c396701d8806c2ad61e5354ba1e5a` | `P15_ROLE_RUNTIME_MATRIX.md`: its rows 41 and 124 already list "P11's maturity-posting function" with no grant (consistent with §20.3) | planning-only |

**Documents the plan cites that are *not in this tree* (only on the named branch):** on `feat/p9-paystack` —
`CROSS_PHASE_DECISIONS.md`, `CROSS_PHASE_REVIEW_PACKAGE.md`, `P9_CROSS_PHASE_CONTRACT.md`, `P9_IMPLEMENTATION_PLAN.md` rev 8,
`P9_PAYOUT_DEPENDENCY_RECORD.md`; on `feat/p10-billing-paystack` — `P10_IMPLEMENTATION_PLAN.md`,
`P10_IMPLEMENTATION_PLAN_REV9.md`, `SUSPENSION_SEMANTICS.md`, `BILLING_EVENT_REGISTRY.md`, `P10_OWNER_SUSPENSION_ACCESS.md`;
on `feat/p12-platform-services` — `P12_IMPLEMENTATION_PLAN.md`; on `feat/p15-infrastructure` — `P15_ROLE_RUNTIME_MATRIX.md`.
**Code in none of them is on this branch**; `main` holds only the TransactPay-era P9. The branch structure is unchanged and
nothing is rebased or merged by this lane. The earlier pins of §12 and §20.6 (`7a80448`, `ee42e1d`) are **replaced by this table**.


## 24. Revision 9: the reviewer's 30 November verdict (register §11 at `9e44a16`)

Source: `CROSS_PHASE_DECISIONS.md` §11 on `feat/p9-paystack` at `9e44a16` (read with `git show`, 2026-11-30). Verdict on P11:
conditional. Docs only. **Q4 is untouched and stays blocked on the owner** (§22.2): nothing here chooses it.

### 24.1 The repayment split is kept; whether a suspended business may record cash is the owner's question

The two operations of §23.3 stand:

| Operation | Class | Status |
|---|---|---|
| `POST …/loans/{loanId}/repayments` — **cash received and recorded by staff** | **S6** (inbound money and its bookkeeping) *proposed* | **its treatment while the business is suspended is an owner question** |
| `POST …/loans/{loanId}/repayments/from-savings` — **customer wallet (Collection or Target Savings)** | **S5** (refused while suspended) | settled: it moves a customer's wallet on the business's decision |
| Withdrawals out of savings or an investment into Collection | S5 | settled |

**Whether a billing-suspended business may still *record* a cash repayment is not P11's decision.** It would add one action to
what the owner's Q13 (11 Nov 2026) allows a suspended business's staff to do (the subscription page, the amount owed, the
invoices and the wallet's details, "nothing else"). A form is written and **unanswered**:
`docs/business/P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md` (options: allowed — cash already received must be recordable /
refused while suspended / not sure; it states the Q13 scope that applies and what each option means for a customer who
repaid in cash).

**Superseded by §32 and §33.1 (D-14): a cash repayment is allowed and audited; savings repayment stays refused.** *(Rev 9:)* Until the owner answers, the strict S5 refusal stands for both repayment operations. That is a safe refusal and may not be
the business's rule. The tests for each answer are written now so neither costs a design change:

| Owner's answer | `…/repayments` (cash) while suspended | Test (CI) |
|---|---|---|
| (none yet) | refused as S5; no entry, nothing recorded | refusal test: no ledger row, `1300` unchanged |
| allowed | accepted; `loan.repaid_cash` and the interest entry posted with the date actually received (WAT cutoff, §21.1); every entry names the actor | a suspended business records cash: accepted and idempotent; a customer or agent audience: `403`; `…/from-savings`: still refused |
| refused | refused as S5 (as now); recordable on restoration **with the real date received** (the cutoff allows a past date up to today) | refused while suspended; after restoration the same cash recorded with its earlier date: accepted, schedule and interest correct |

P10's table must also say that a staff-recorded receipt of cash already received can be S6 despite its "not an API operation of
the business" wording; P11 does not assume it (§23.3).

### 24.2 Q4

Unchanged: the owner's marked choice differs from the suggestion and from the sign-off; `docs/business/P11_OWNER_Q4_CLARIFICATION.md`
is unanswered; the disbursement step does not start; both accountings are carried (§22.2).

### 24.3 Pins refreshed: by path and the commit that last changed it

Per the register (§11, priority 5): documents are pinned **by path and the commit that last changed them**, read on
2026-11-30. None of these files is in this branch; no branch is restructured or rebased. This table **replaces §23.4's and §20.6's**.

| Lane (tip read) | Path | Last changed by | Relied on |
|---|---|---|---|
| P9 `feat/p9-paystack` tip `9e44a16c356a508ae47cac0a9844a0d66ec94043` | `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | `13f551a` | P11 row: planning-only; reads no payments object |
| | `docs/architecture/CROSS_PHASE_DECISIONS.md` | `9e44a16` | D-01 to D-11, §9 to §11 |
| | `docs/architecture/CROSS_PHASE_REVIEW_PACKAGE.md` | `7511faa` | the package's heads (§23.4) |
| | `docs/architecture/P9_PAYOUT_DEPENDENCY_RECORD.md` | `3433929` | payouts off; the eight conditions |
| | `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `0225ce9` | P9-22 |
| P10 `feat/p10-billing-paystack` tip `655b16893d39346c1e32f3ab9ad65460bb50fd9c` | `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `655b168` | **§23.12: `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` (`STABLE`) and `util.wat_midnight(p_date date) RETURNS timestamptz` (`IMMUTABLE`)**, first migration step 0a — **class (b)**; re-read at this commit: the names are unchanged |
| | `docs/architecture/SUSPENSION_SEMANTICS.md` | `f5f897f` | categories S1–S11; S11a in force, S11b refused until the owner answers J1 |
| | `docs/architecture/BILLING_EVENT_REGISTRY.md` | `8acdb88` | event names (P11 produces none) |
| | `docs/business/P10_OWNER_SUSPENSION_ACCESS.md` | (path only; J1 form) | the owner's Q13 scope as P10 states it |
| P12 `feat/p12-platform-services` tip `7c5c4f4d132ea9dc72c3456e7c0bf2760a2cb08b` | `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `7c5c4f4` | the lock categories (§24.4) and the producer list: **P11 removed** |
| P15 `feat/p15-infrastructure` tip `db92819` | `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `9d9bb3f` | the "P11 maturity-posting function" rows, no grant |

### 24.4 P12 has renumbered: re-read at `7c5c4f4`

Read on 2026-11-30 (`docs/architecture/P12_IMPLEMENTATION_PLAN.md`, last changed by `7c5c4f4`): P12 now follows the register's §10.1 map:
**20, 21 loans and investments (P11)**, 22 limits, 24 documents, 25 support, 26 schedules and relay state, 27 outbox ingress
("the highest any producer reaches; every producer enqueues last"), 28 delivery. Its plan states **"P11 states no events and
is removed from the producer list"**, which matches §23.2 (none yet). P11's categories 20 and 21 stand, and the collision on 23 is
resolved on P12's side. Two small leftovers in P12's plan are **P12's to fix, not P11's**: line 184 still says P10's and P11's events
"are added by their lanes" (P11 adds none now), and P12 asks that the guard be run against the tips of `main` and the P9, P10 and
P11 branches before any P12 migration (P11's branch carries no migration, so there is nothing of P11's for it to read).
The guard has still **not** been run by this lane (§23.1).

## 25. Revision 10: the way-forward (register §12 at `0d0341f`)

Source: `CROSS_PHASE_DECISIONS.md` §12, items X-07, X-13, X-16, X-20, on `feat/p9-paystack` at `0d0341f0cab2e87be2233a79d094f3db20fe30b8`
(read 2026-11-30). Docs only; **nothing is authorized to build**. Q4 and the suspended-business cash repayment stay with the owner.

### 25.1 (X-07) The scheduler contract: P12 orchestrates, P11 owns the financial logic

**The division.** P12's scheduler decides *when to call*; **P11 decides what is due, calculates it, and posts it.** P11 provides
narrow definer entry points; P12 never reads or writes a P11 table, and P11 never reads P12's.

| Question | Answer |
|---|---|
| **Who decides an instalment is due or overdue?** | **P11, in the database, at read time; no job decides it.** Due when `util.wat_date() >= due_date`; **overdue** when `now() >= util.wat_midnight(due_date + 1)` and `paid_minor < due_minor` (§21.1). Nothing is stored or flagged; a late or missed scheduler run therefore changes nothing |
| **Who creates a due or overdue notification event?** | **Nobody. P11 publishes no event today** (§23.2), takes no category 27, and calls no `jobs.enqueue_event`. If P12 wants reminders it may ask (§25.1 requests R4); an event is then a reviewed change with its footprint stated, as the register requires |
| **Who owns the maturity calculation?** | **P11.** The interest is computed once at approval (`interest_minor`, stored, never recomputed); maturity applies the stored amount. The *arithmetic* (rounding) is P6's shared function set (§25.3) |
| **Who posts investment maturity?** | **P11**, through P6's posting core and the `investment.interest` template, inside its own definer function (§20.2, §5.7). P12 never posts |
| **Which runtime triggers it?** | **P12's scheduler**, on the platform runtime, calling the two entry points below once per WAT day (at least; more often is harmless). Until the P15 role matrix and P12's scheduler exist, the staff command is the only caller (§20.3) |

**The functions P11 will provide (names fixed now so P15 can add them; this supersedes the earlier single name `investments.mature_due`, §20.3):**

| Function | Signature | Owner | Security | Grant path | Does |
|---|---|---|---|---|---|
| `investments.list_due_maturities` | `(p_limit integer DEFAULT 100) RETURNS TABLE(investment_id uuid)` | the migrator role | `SECURITY DEFINER`, `search_path` pinned, `PUBLIC` revoked | **no runtime role receives EXECUTE.** P12's definer scheduler entry point (owner path) calls it; if the matrix needs a grant it is the one P15 names for that owner path | Read-only: ids of `active` investments with `now() >= util.wat_midnight(matures_on)`, oldest first, no lock held. Names no merchant, customer or amount |
| `investments.mature_investment` | `(p_investment_id uuid) RETURNS TABLE(outcome text, entry_id uuid)` | the migrator role | `SECURITY DEFINER`, `search_path` pinned, `PUBLIC` revoked | as above | Matures **one** investment in its own transaction; `outcome` ∈ `ok`, `already_matured`, `not_due`, `not_found`; actor columns **NULL** on the activity event, as P9's worker functions write theirs (`payments_functions`, `payments.wallet_provisioned`); no session |
| `investments.mature_now` (session) | `(p_session_id uuid, p_investment_id uuid) RETURNS TABLE(outcome text, entry_id uuid)` | the migrator role | `SECURITY DEFINER`; checks `investments.approve` and branch scope | the API's application role (as P8's commands) | The staff command (the fallback of §20.3); calls the same internal core |

**Why one investment per call, not a batch:** a batch in one transaction would hold the first investment's row lock (category 21)
while taking the next one's projections (category 14), which breaks the ascending order. One call, one transaction, one footprint.

**Lock footprint of `mature_investment` and `mature_now`** (categories as the register's §10.1 map): the investment's customer
and the business's `2120` customer sub-account and `5300` projections **14:NKU** (one sorted acquisition), then the investment row
**21:NKU** (`SKIP LOCKED`, status re-checked under it), then the inserts `+15` (entry and lines) — **ends at 15; no category 27**.
`mature_now` adds the session prefix (`2:S`, `A3:NKU`) as P8's commands do. The candidate list is read unlocked, so the
projections to lock are known before any row lock.

**How a late or doubled scheduler run is absorbed:** by the investment's own status and keys, never by the scheduler (§20.2).
- *Late* (the scheduler was down for days): `list_due_maturities` returns everything overdue; each posts the same stored amount once.
- *Doubled* (two runs, two schedulers, a retry after a timeout): the second call finds `status <> 'active'`, returns `already_matured`
  and writes nothing; a concurrent call on the same row skips or waits and then no-ops. Tests T-1 to T-9 apply to these two functions.
- *Interrupted:* the transaction rolls back, the investment stays `active`, the next run completes it.
- *The scheduler's own record* (which run, when, with what result) is **P12's**, kept in its own transaction after P11's returns.

**Requests to P12 (requests, not facts; P12 states which it accepts):**
- **R1** Call `investments.list_due_maturities`, then `investments.mature_investment` once per id, each in its own transaction, at least once per WAT day.
- **R2** Own retry, backoff, and the run record; treat `already_matured` and `not_due` as success, `not_found` as a finding to log.
- **R3** Reach P11 only through these functions; no grant to a runtime role on any P11 table or function.
- **R4** *If* due or overdue reminders are wanted, ask P11 for a reviewed read entry point (candidate:
  `loans.list_overdue_for_notice(p_as_of timestamptz, p_limit integer, p_after uuid)`, read-only, returning loan, instalment and merchant
  **ids only**) and a reviewed event; none is designed or built now.
- **R5** Keep P11 off the producer list until a P11 event is reviewed (it already is, `7c5c4f4`).
- **R6** Correct P12's plan line 184 ("P11's events … added by their lanes") to say none exist yet.

**Not P11's:** loans have **no** time-driven function at all (§5.6).

### 25.2 (X-13) Q4 is isolated; the first slice that needs neither Q4 nor a payout **(Q4 resolved, §27.1: the charge is now in the slice and the isolation below is no longer needed)**

Two owner decisions stay unanswered and block only what they touch: **Q4** (the loan charge, §22.2) and **a suspended business's cash
repayment** (§24.1). **Q4 is isolated by construction:** the first slice has **no loan-charge column, no charge leg and no
`charge.*` posting at all**; the charge arrives as **one later forward migration** (the product's `charge_minor`, the
charge leg of `disburse_loan`, and S-6 if the owner chooses the cash-deduction option). Nothing in the first slice has to be
undone when Q4 is answered, either way. Payouts are never in a slice.

**First slice (loans, cash only), by step, with what each waits for.** *Nothing is authorized yet; "can start" means "once the plan
is approved and the project lead authorizes the build".*

| # | Item (the §11 steps in brackets) | Needs Q4? | Needs a payout? | Also waits for |
|---|---|---|---|---|
| 1 | Contracts, permissions, error codes, OpenAPI (1) | no | no | the owner's permission wording sight (accepted in Q14) |
| 2 | Tables: products (no charge), applications, loans, instalments, repayments, allocations; RLS, composite FKs, unique indexes, immutable-terms triggers (2) | no | no | — |
| 3 | Products and applications: create, edit, cancel, reject, list; the **approval decision's state change** (3) | no | no | — (the terms' arithmetic below waits for P6) |
| 4 | **Terms, schedule and interest arithmetic** (flat interest, instalment split) (4) | no | no | **P6's shared arithmetic (X-16, §25.3)** and **P10's `util.wat_date`/`util.wat_midnight` on the integration base** |
| 5 | **Disbursement, cash only:** principal and interest entries **and, since §27.1, the charge leg from the Collection wallet**; `PAYOUTS_OFF` for wallet and bank (4) | **resolved** | **no** (cash only) | step 4; office cash needs `cash.drawn_from_bank` (S-4) only for bank-funded cash, otherwise remittances |
| 6 | **Repayment posting from cash** and **from savings**, interest recognition, completion (5, 6) | no | no | step 4; **P6 arithmetic** for recognition; the cash operation's suspension class waits for the owner (strict S5 until then) |
| 7 | **Repayment reversal, disbursement reversal, default,** reads, overdue read, customer reads, `loans.verify_balances` (7) | no | no | — |
| 8 | API module, audit catalog mirror, matrices, races T-1…T-9 for the loan functions, property run (8, 11) | no | no | the suspension table's approval (S-classes added once approved, §21.2) |
| 9 | **Investments** (all of §5.7), the two maturity entry points and the staff command (9, 10) | no | no | step 4's arithmetic and WAT; no scheduler needed, the staff command suffices |

**Not in the first slice, and why:**

| Deferred | Waiting for |
|---|---|
| ~~The loan charge (leg, column, S-6)~~ (**now in the slice, §27.1; S-6 withdrawn**) | — |
| Write-off, `5400`, S-1 to S-3 | P6's acceptance of the submission (§20.1) |
| `cash.drawn_from_bank` (S-4) | the reviewer's ruling (G-1) and P6 |
| Cash repayment recordable by a suspended business | the owner (§24.1) |
| Wallet or bank disbursement; Live-wallet repayment | payouts off (P9-22), OPEN-12, the P9 dependency contract |
| Scheduler wiring, reminders, any P11 outbox event | P12's acceptance of §25.1, the P15 matrix, a reviewed event |
| Platform-staff reads (G-8) | the owner |

### 25.3 (X-16) Arithmetic and rounding: P11 states needs, not a private rule

**P6 owns shared money and rounding** (one SQL function set, one TypeScript module). This plan therefore **fixes no private
rounding rule for interest and instalments**. §5.3, P11-3, P11-4 and P11-5 are restated as **requirements P11 places on P6's
function set, offered as acceptance vectors**, and P11 conforms to whatever P6 provides:

| P11 needs (from the owner's answers and §5) | As a P6 function (names are P6's) | Vectors P11 will test through it |
|---|---|---|
| Flat interest on a principal at a rate in basis points, **to the kobo, rounded down** (the P8 precedent, owner Q2 "to the kobo"; Q2 here: flat, fixed at approval) | a rate-times-amount function | ₦100,000 at 1,000 bps = ₦10,000; a case that does not divide; ₦0.01 |
| Proportional recognition: `earned_to_date(paid) = floor(paid × interest / total)`, **cumulative**, so the last repayment completes the interest exactly (owner Q3) | a proportion function, **with an intermediate wider than 64 bits** (`numeric`) | the worked example of §5.3; completion equals the interest for 500 random loans; a value at the range's top |
| An amount divided into equal instalments, the odd kobo in the last, parts summing to the whole (owner Q5) | an allocation function | sums equal the total for any count; last differs by less than the count |
| Validation of an amount and the **one range rule** | the shared validator | see below |

**Range.** The register's X-16 aligns every lane to the wire contract (19 digits) as the reference. P8's table CHECK is `BETWEEN 1 AND
10^13` kobo; **P11's tables follow the shared range rule P6 publishes**, and a narrower product bound (a loan product's minimum and
maximum) is a *business* bound, not the range. P11 tests the range in the three places the register names (provider parser is P9's;
TypeScript validation and SQL are P11's) once P6's module exists. Until then no P11 migration or contract hard-codes a numeric bound
beyond what P6 publishes; the 10^13 in earlier sections is **P8's existing bound, cited, not a P11 decision** (and `A8` is withdrawn
as a P11 assumption: P6's rule replaces it).

### 25.4 (X-20) Pins refreshed from `git log -1 --format=%H -- <path>`

Read on 2026-11-30 at the tips below. **Every path is absent from this branch's tree** (this lane is cut from `main` `031e4db`, and no
branch is rebased). This table **replaces §24.3's**.

| Path (on branch @ tip) | Last-changing commit |
|---|---|
| `docs/architecture/CROSS_PHASE_DECISIONS.md` (`feat/p9-paystack` @ `0d0341f0cab2e87be2233a79d094f3db20fe30b8`) | `0d0341f0cab2e87be2233a79d094f3db20fe30b8` |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` (same) | `13f551a5cd8b161d795ed75d708a86cca9d183b8` |
| `docs/architecture/P9_PAYOUT_DEPENDENCY_RECORD.md` (same) | `3433929f0b7c6df729466fc9af9f6569bacd458b` |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` (same) | `0225ce97d6df4d61ff5cc2eb1ece1f0cfc702726` |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` (`feat/p10-billing-paystack` @ `4ba39e9909abe50f6f4472fc037f7b722b5d41bc`) | `4ba39e9909abe50f6f4472fc037f7b722b5d41bc` (the WAT functions' §23.12 re-read for the names; unchanged) |
| `docs/architecture/SUSPENSION_SEMANTICS.md` (same) | `f5f897fd0e7ee639ca308570f0eb245844957a1c` |
| `docs/architecture/BILLING_EVENT_REGISTRY.md` (same) | `8acdb88557186c14d76af819941c9e78df2ae860` |
| `docs/business/P10_OWNER_SUSPENSION_ACCESS.md` (same) | `0834133d7fc6f5d4d4cf73991a6aa5209fe258d4` |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` (`feat/p12-platform-services` @ `a16f9f21a7deae446cd1ad51291b43cdc3ce7670`) | `a16f9f21a7deae446cd1ad51291b43cdc3ce7670` (changed since `7c5c4f4`; **not re-read for P11 this revision: the §24.4 reading stands as of `7c5c4f4` only**) |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` (`feat/p15-infrastructure` @ `82024afa83507a90f94cfd8c532cb8f268fbf334`) | `87f3c33bc664eb2a119ca25963b0214eae3f4e41` (changed since `9d9bb3f`; **not re-read**) |


## 26. Revision 11: the last reconciliation round (register §14 at `c0cd988`)

Source: `CROSS_PHASE_DECISIONS.md` §14 at `c0cd9883551546e5e7da66b0322c5d9c3f6b540c` and `CROSS_PHASE_PIN_REGISTER.md` at
`3050c00f7cd989e69d0cfe8164329e6722394143` (read 2026-11-30). Docs only. The reviewer's reading of P11 is "strong progress"; what blocks
P11 in the register is "maturity functions missing from P15, stale pin §25.4".

### 26.1 P12 and P15 re-read; exact paths and last-change commits (supersedes §25.4)

Taken from `git log -1 --format=%H -- <path>` at each tip and cross-checked against the register's table. **All paths below are absent from this branch's tree.**

| Path | Branch @ tip | Last-change commit | Read for P11 |
|---|---|---|---|
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `feat/p12-platform-services` @ `06840f2081152a331dbe3c93bd367c642c042f46` | `06840f2081152a331dbe3c93bd367c642c042f46` | **yes, now**: categories 20/21 P11; producers: "P11 states no events and is removed"; the §19.7 questions; **its scheduler allow-list does not yet name P11's functions** (§26.3) |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `feat/p15-infrastructure` @ `c742b7d6c6c8af708fb938a8b81c446fe035f9ba` | `260a4c9c806dbf36fb0f7f3f1f70515f91cbbd3d` | **yes, now**: row 5 "**P11 maturity function: MISSING**"; row 41 "a function P11 proposes"; Q-M6 |
| `docs/architecture/P15_IMPLEMENTATION_PLAN.md` | same | `c742b7d6c6c8af708fb938a8b81c446fe035f9ba` | not read for P11 |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `feat/p10-billing-paystack` @ `3cc3f91f1cc4658b6c978f3338f4906bf86ae669` | `3cc3f91f1cc4658b6c978f3338f4906bf86ae669` | **re-read**: `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` (`STABLE`) and `util.wat_midnight(p_date date) RETURNS timestamptz` (`IMMUTABLE`) unchanged |
| `docs/architecture/SUSPENSION_SEMANTICS.md` | same | `f5f897fd0e7ee639ca308570f0eb245844957a1c` | unchanged since §24.3 |
| `docs/architecture/BILLING_EVENT_REGISTRY.md` | same | `2aa2e7b1e4fde55dd2d02e2bda74098bb30b8c3f` | P11 appears in no event |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `feat/p9-paystack` @ `c0cd9883551546e5e7da66b0322c5d9c3f6b540c` | `9284bc63a5bd0a16f32e056bf8f908177e675eea` | **replaces my earlier cited `P9_CROSS_PHASE_CONTRACT.md`** (13f551a; the old path still exists but the register points here): P11 reads no payments object; payouts and customer wallets `not-authorized` |
| `docs/architecture/P9_PAYOUT_DEPENDENCY_RECORD.md` | same | `3433929f0b7c6df729466fc9af9f6569bacd458b` | unchanged |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | same | `0225ce97d6df4d61ff5cc2eb1ece1f0cfc702726` | unchanged |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | same | `c0cd9883551546e5e7da66b0322c5d9c3f6b540c` | the register's own pin table lists an older commit (`34328b6`); the path has changed since |

### 26.2 The maturity entry points, handed to P15 and P12 as one table (X-07; P15 row 5 and Q-M6)

**`mature_now` and `mature_investment` have different callers and different permission paths.** `mature_investment` is the
**scheduler path**: it takes no session, checks no permission, and is reachable only through P12's definer scheduler function (its authority
is that chain); it acts on any tenant's due investment by design, and is harmless because it matures only investments already due, once.
`mature_now` is the **staff path**: it takes a session, checks `investments.approve` and branch scope inside the database, and acts only on the
session's own business. The scheduler cannot call `mature_now` (it has no session) and the API role cannot call `mature_investment`.

| | `investments.list_due_maturities(p_limit integer DEFAULT 100)` | `investments.mature_investment(p_investment_id uuid)` | `investments.mature_now(p_session_id uuid, p_investment_id uuid)` | `loans.verify_balances()` |
|---|---|---|---|---|
| Returns | `TABLE(investment_id uuid)` | `TABLE(outcome text, entry_id uuid)`; outcomes `ok`, `already_matured`, `not_due`, `not_found` | same | `TABLE` of differences, L-1 to L-6 (§5.9); read only |
| Owner | migrator role | migrator role | migrator role | migrator role |
| Security context | `SECURITY DEFINER`, `search_path` pinned, `PUBLIC` revoked | same | same | same |
| Caller | P12's definer scheduler function (**scheduler path**) | the same scheduler function, once per id (**scheduler path**) | the API's application role, for a staff member's request (**staff command**) | **superseded by §28.1: the scheduler path too, through `jobs.run_scheduled_task`; the operator only reads findings** |
| Runtime | the platform runtime's scheduler pass | same | the API process | the operator |
| Direct grant, or definer-only | **definer-only**: EXECUTE to no login role | **definer-only** | **direct EXECUTE to the API role only** (the P8 pattern for session commands) | **superseded by §28.1: definer-only; the operator holds EXECUTE on `loans.read_balance_findings` only** |
| Data read | `investments.investments` (`status`, `matures_on`, ids) | the investment; the customer's `2120` and `5300` projections; `util.wat_midnight(matures_on)` | the session, role and branch; then as `mature_investment` | ledger projections; `loans.*` rows; counts only, no names |
| State changed | none | the investment `active → matured`; one `investment.interest` entry; one activity event (actor columns **NULL**, as P9's workers write) | same, the event naming the staff member | none |
| Lock categories | none held | **superseded by §28.2: `14:NKU`, `21:NKU` (`SKIP LOCKED`), `23:S` (the restriction state row), `+15`; ends at 15; no 27.** (Earlier: `14:NKU`, `21:NKU`, `+15`) | `2:S`, `A3:NKU`, then as `mature_investment` | share locks on projections, category 14, no write |
| Positive tests | returns exactly the due, `active` investments, oldest first, in the limit | matures once; a late run posts the same stored amount; a doubled run returns `already_matured`; boundary instants (§21.1 W-4, W-5) | a permitted staff member matures their own due investment | detects a deliberately broken projection (mutation test) |
| Negative tests | `alphakolect_app` and every worker role cannot call it (`42501`); a not-yet-due investment is absent | not callable by the API role, the worker roles or `PUBLIC`; `not_due` writes nothing; a foreign or missing id: `not_found`; a termination mid-run leaves it `active` | no permission: refused with the best-effort denied event; another business's investment: `not_found`; a not-due investment: `not_due`; the scheduler path cannot reach it | not callable by the API or worker roles |

**What P11 asks of P15** (a request): fill the matrix row 5 and Q-M6 with the first three columns above (names, owner, security, caller,
grant path); list `mature_now` among the **API role's** grants beyond payments; list `loans.verify_balances` with the operator rows; and note that **no
login role receives EXECUTE on `list_due_maturities` or `mature_investment`**, so the per-role check's "effective grants equal the approved ones"
holds for them by being absent. The matrix's own test for definer-only functions (positive through the definer chain, negative direct) is the one stated in the table.

### 26.3 P12's scheduler allow-list: not yet naming P11; P12 is asked

At `06840f2` P12's plan says: producers are P12, P10 and P9, **"P11 states no events and is removed"**; the nightly projection checks and the due-reminder read
are "recorded as requests, **neither accepted here**… P12 has not agreed to either"; and its scheduler is `jobs.schedules` rows whose tasks are
"narrow functions". **I found no allow-list in P12's plan that names `investments.list_due_maturities` or `investments.mature_investment`.** So this is
**not confirmed**. A request to P12 (R1 to R6 of §25.1, restated): add to the scheduler's allow-list, as a task, *"call `investments.list_due_maturities`, then
`investments.mature_investment` per id, once per WAT day"*; accept or refuse the nightly `loans.verify_balances` (which §13 calls "P12's obligation": it is **not** a
scheduler task under the matrix as written, and P11 now proposes it as an **operator** function instead, §26.2); state that due reminders stay off until §26.5.
P11 has sent this request to the P12 and P15 sessions (not an acceptance).

### 26.4 The first slice and what it waits for (X-13; unchanged, restated)

The slice of §25.2 stands: **no Q4, no payout.** What needs **P6's shared arithmetic** (X-16): the terms' interest, the instalment split, recognition on
repayment, therefore slice items 4 to 6 and 9's interest. What needs **P10's `util.wat_date` and `util.wat_midnight`** on the integration base: every due date, the
overdue read, the maturity test, the repayment cutoff, the effective date — therefore items 4 to 9. What needs **neither** (and can start once authorized):
items 1 to 3 (contracts, tables, products, applications, rejection and cancellation, state machine, reads' shapes) and the tenancy, authorization and
isolation matrices over them.

### 26.5 Cash repayment while suspended; and notifications

- **Cash repayment while a business is suspended:** the **strict default stands** (S5, refused) until the owner answers
  `docs/business/P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md`, which is unanswered (§24.1). Q4 stays isolated and unanswered (§22.2, §25.2).
- **Notifications:** **P11 stays off the producer list.** It defines no event. To become a producer it must fully state each event — name, version, producing
  function, dedupe key, sequence rule, lock footprint ending at outbox category 27, scheduler entry and delivery policy — as a separate reviewed revision. Candidate events
  (`loans.instalment_overdue`, `investments.matured`) are **named here only so nobody invents them**; none is specified.

### 26.6 What I found myself on a whole re-read (not listed by the reviewer), all fixed in this revision

| # | Finding | Fix |
|---|---|---|
| F-1 | The old function name `investments.mature_due` (a batch) and "run by the worker under a granted role" survived in §8.3, §8.4, §9.3, §18, §19 F1, §20.2 and §21.1 after §25.1 replaced it | renamed everywhere it was live; the history is left marked "superseded" |
| F-2 | §25.1 said the scheduler's activity event names `system:scheduler`; **no such column exists**: P9's worker functions write the actor columns NULL | corrected to NULL (§26.2) |
| F-3 | §13 and §11 called the nightly `loans.verify_balances` "P12's obligation", but P12 has not accepted it and the matrix does not let the platform runtime call it | re-assigned to an **operator** function, to P15's operator row (§26.2, §26.3) |
| F-4 | §19 F1 still tested a grant the plan no longer gives | rewritten as the per-role "no EXECUTE" assertion |
| F-5 | My pins cited `P9_CROSS_PHASE_CONTRACT.md`; the register points to `P9_DEPENDENCY_CONTRACT.md` | §26.1 |
| F-6 | §25.4 claimed two documents "not re-read" | re-read; §26.1 |


## 27. Revision 12: the owner's answers of 30 November 2026 (Q4; cash repayment while suspended)

Source: three forms in `docs/business/`, committed as the owner left them (`3d0e8c1`, `8454061`, `75000f6`), answered by **Mayowa Edward
Fadahunsi, 30 November 2026**; the parent's work order (register §14/§15 at `bfa338a`). Docs only.

### 27.1 Q4 is RESOLVED: the charge is taken from the customer's Collection wallet when the loan is handed over

| | |
|---|---|
| Form | `P11_OWNER_Q4_CLARIFICATION.md`; answer "**I go with your suggestions**"; that form's own suggestion is the first option: *the charge is taken from the customer's Collection wallet when the loan is handed over* (the customer receives the full principal in cash; if the wallet holds less than the charge, the loan is not handed over until it does) |
| Corroboration | in `P11_OWNER_LOANS_INVESTMENTS.md` the owner moved the Q4 mark from "taken out of the cash handed over" to the Collection-wallet option (`75000f6`) |
| Who and when | Mayowa Edward Fadahunsi, 30 November 2026 (the date line on the clarification form reads "30th of Nove,mber, 2026"; the owner's words are not edited) |
| Effect | **§22.2's contradiction is closed.** Option A is the rule (P11-8 confirmed); **option B and template S-6 (`loan.charge_deducted`) are withdrawn** and appear nowhere in the build |

**Decision log:** *P11-8 confirmed by the owner, 2026-11-30 (Mayowa Edward Fadahunsi): the loan charge is debited from the customer's Collection
wallet at disbursement through the posting core, with the existing template `charge.loan_application`; refused, with nothing written, if the wallet cannot cover it.*

**The first slice is updated (supersedes §25.2's isolation of Q4).** The charge is **in** the first slice, no longer a later migration:

| Change | Detail |
|---|---|
| Product | `loans.products.charge_minor` is a column from the start (the charge, 0 allowed; terms immutable, P8-7) |
| Disbursement (§25.2 item 5) | `disburse_loan` posts three entries as §5.1 already describes: `loan.disbursed_cash` (Dr `1300` / Cr `1200`, principal), `loan.interest_charged` (Dr `1300` / Cr `2300`), and, if the charge is above zero, **`charge.loan_application` (Dr `2100` customer / Cr `4300`)** |
| Refusals | office cash below the principal, or the Collection wallet below the charge: `INSUFFICIENT_BALANCE`, nothing written (the ledger's non-negative rule on `1200` and `2100`) |
| Locks (§8.3) | the disbursement footprint keeps `2100` and `4300` in its sorted projection acquisition (14), as written |
| Still out | wallet or bank disbursement (a payout; `PAYOUTS_OFF`), exactly as before |

**What P6 must confirm** (a request to P6's owner, not a fact): (1) that debiting the customer's **Collection wallet sub-account `2100`** (a non-negative liability) and
crediting **`4300 Loan application charges`** (revenue) through the existing, active **`charge.loan_application` version 1** is the intended mapping for a loan charge taken at disbursement;
(2) that the owner's approved wording of `4300` ("charges for loan applications") covers a charge taken **at disbursement**, not only at application; (3) that **no new template or account** is needed.
No P6 submission is required for Q4; S-1 to S-4 (write-off, cash from bank) are unchanged (§20.1).

**Acceptance (AC-2) is now satisfiable for every question Q1–Q14** (the last item the owner had open was Q4).

### 27.2 The cash repayment of a suspended business: the owner's note selects nothing; the strict refusal stands **(superseded by §32, D-14)**

The owner wrote on `P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md`: "**I go with what you recommend best**" (30 November 2026). **That form marks no option as
recommended**: it lists "Allowed", "Refused while suspended" and "Not sure", each with its meaning, and no suggestion. The note therefore **selects no option, and the plan
does not infer one** (the standing rule). The form is committed **unchanged**. **The strict refusal stands (S5) for both repayment operations** until the owner ticks one.

**The exact sentence to ask the owner** (to be sent as written):

> *"On the form about a suspended business recording a cash repayment, no option is marked as recommended, so your note "I go with what you recommend best" does not choose one. Please tick exactly one box: Allowed, Refused while suspended, or Not sure."*

(The lane's own view, for the reviewer only, is the §23.3 recommendation to split the endpoint; it is **not** put to the owner as the answer and is not marked on the form.)

### 27.3 Reconciliation with §22 (the answers of 29 November)

| §22 row | State now |
|---|---|
| Q1–Q3, Q5–Q14 | unchanged, as suggested |
| **Q4** | **resolved (§27.1): the Collection wallet** |
| The sign-off "all suggestions accepted" | now consistent with every marked choice |
| Open owner items | **one**: the suspended-business cash repayment (§27.2); plus the platform's read of loans (G-8), never put to the owner |


## 28. Revision 13: P15's conflicts, resolved (register §16 at `075c59c`)

Source: `CROSS_PHASE_DECISIONS.md` §16 at `075c59ccb9f8cd4588e55ffda5513bb00cec0256` (read 2026-11-30); P12 at `e67346532fe7c00103c65caf1fd08f0418c388a6`;
P10 at `29958ec60c65048d3ae7047a3bcdf9c38f89aef7` (§23.17, §23.18 input for P11); P15 at `353765828aef24c572174de5b3e58b3360ddab1c` (matrix §4A.6). Docs only.

### 28.1 `loans.verify_balances` is scheduler-called through `jobs.run_scheduled_task`; the operator reads findings, does not run it (ruling)

**Corrects §26.2 and §26.3** (which made it operator-only). The ruling: P12 orchestrates, P11 owns the logic. Consequences, stated by P11:

| Item | Revised |
|---|---|
| Caller | **P12's scheduler**, through `jobs.run_scheduled_task('loans.verify_balances', lease, …)`; **definer-only** (no login role holds EXECUTE), as the two maturity functions |
| Cadence (a request to P12) | once per WAT day, after WAT midnight (`util.wat_date()`); a missed run is picked up late; nothing depends on it for correctness |
| What it does | **Computes L-1 to L-6 (§5.9) each in one SQL statement, so one snapshot** (no isolation-level setting is needed and no projection is locked: a check that locked every projection would stall postings), then **records** a run row and **one finding row per difference** in P11's own tables, `loans.balance_checks` (run time, counts per invariant) and `loans.balance_findings` (invariant code, **ids only**: merchant, customer or loan; the expected and actual amounts) |
| Footprint | **no lock held; `+20` inserts last** (the findings), no outbox (27), no category above 20 |
| The operator's part | **reads** the findings through `loans.read_balance_findings` (§29.1, **revised in §29.9: a reference and a code only**), an **operator-role** read-only definer function; the operator **cannot run** the check and holds no EXECUTE on `verify_balances` |
| Alerting | the run row's counts are what P12's run record already holds (counts, never ids); a non-zero count is P12's alert condition. Any notification would need an event (§28.5) and is not defined |
| Classification | P10's input (§23.18): a read-only check, **S7, continue while restricted** (P10's proposal; **P11 classifies it S7**) |
| New (decision **P11-16**) | the two tables and the read function are a P11 design addition forced by the ruling ("the operator may read findings"): without a store the findings would vanish in the scheduler's counts-only record. If the reviewer prefers another place for findings, only these two tables move |

Requests (not facts): **P12** — add `loans.verify_balances` as a third allow-list row (batch task, one call per run, outcome counts, never ids; its present plan says "not a P12 duty": `e673465` §20.2). **P15** — I3 in the manifest: `loans.verify_balances()` definer-only, and `loans.read_balance_findings` on the operator row; remove the "operator-only run" wording.

### 28.2 `investments.mature_investment` is a business-effect job (S8, defer while restricted): footprint 21 then 23

| | Footprint |
|---|---|
| Before (§26.2) | `14:NKU`, `21:NKU`, `+15` |
| **Now** | **`14:NKU` (the `2120` customer and `5300` projections, one sorted call) → `21:NKU` (the investment, `SKIP LOCKED`, status re-checked) → `23:S` (`FOR SHARE` on that merchant's `tenancy.restriction_state` row) → `+15` (entry and lines)**; ends at 15, **no outbox (27)**, because P11 enqueues nothing |

The restriction row is P10's (one row per merchant, `version`, `blocked_categories`, created with the merchant; P10 §23.17). **Order is ascending (14, 21, 23).**
After taking the share lock the function reads `blocked_categories`; **if S8 (the business-effect job category) is blocked**, it writes **nothing** and returns a **new outcome
`deferred_restricted`**; otherwise it matures as before. A restriction that commits while a maturity is mid-flight serialises on the lock: **either the maturity completed before
the restriction took effect, or it defers: never half of each.** The investment stays `active`; after the cure, the late run matures it once at its stored amount (§25.1).

**Outcome set is now** `ok`, `already_matured`, `not_due`, `not_found`, **`deferred_restricted`**. Request to P12: treat `deferred_restricted` as **success** (it will be listed again), like `not_due`.
`investments.mature_now` (the staff command, §20.3) is classified **S5** (a business-initiated money movement) and refused for a restricted business; it takes the same `23:S` and returns the same outcome.
The §26.2 table's footprint cells are replaced by the row above. **Whether pure record-keeping at maturity may continue for a restricted business is the reviewer's ruling** (S8's exception, P10 §23.18); P11 proposes none and defers.

**Tests (CI):**
| # | Scenario | Assertion |
|---|---|---|
| R-1 | An investment due, the business **restricted** with S8 blocked | `deferred_restricted`; no entry, no status change, no event |
| R-2 | The restriction **lifted**, the scheduler lists and calls again | matures once at the stored amount; `1` entry |
| R-3 | A restriction commits **while** a maturity holds its locks (staged, 50 runs): the restriction waits for the maturity's share lock, or the maturity then sees it | each run ends either fully matured (before) or deferred (after); never an entry for a deferred investment, never a matured investment without its entry |
| R-4 | Lock order | the lock-order guard's footprint for the function reads `14, 21, 23, +15` and passes ascending; a mutation that takes 23 before 21 fails it |
| R-5 | A restricted business with S8 **not** blocked (a different restriction type) | matures normally |
| R-6 | `mature_now` for a restricted business | refused (S5), same share lock, no entry |

These are added to T-1 to T-9 (§20.2) and to AC-12.

### 28.3 P12's allow-list names both maturity functions: confirmed

**Confirmed by reading P12 at `e67346532fe7c00103c65caf1fd08f0418c388a6`** (§20.2 "The actual P11 entry points, now in the scheduler's allow-list", table rows for
`investments.list_due_maturities` and `investments.mature_investment`, each by exact name, signature and security; R1, R2, R3, R5 and R6 accepted; R4 not accepted). The only gaps: (a) the
new outcome `deferred_restricted` (§28.2), and (b) `loans.verify_balances` (§28.1), which P12 still lists as "not a P12 duty": **both asked of P12**; P15's manifest I1/I2 still say "P12 has not named" (stale at `353765828`; P15's to refresh).

### 28.4 Q4 and the cash repayment: unchanged

Q4 stands **resolved as the Collection wallet** (§27.1; Mayowa Edward Fadahunsi, 2026-11-30). The suspended-business cash repayment remains **ambiguous: the strict refusal (S5) stands** until the owner ticks one option (§27.2, the exact sentence stands).

### 28.5 Notifications: still no P11 event

No change: P11 is off the producer list; nothing here enqueues, so no footprint ends at 27.

### 28.6 Pins (supersedes §26.1's rows; paths absent from this branch)

From `git log -1 --format=%H -- <path>` at the tips (read 2026-11-30); the register itself is `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`.

| Path | Branch @ tip | Last-change commit |
|---|---|---|
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `feat/p9-paystack` @ `075c59ccb9f8cd4588e55ffda5513bb00cec0256` | `075c59ccb9f8cd4588e55ffda5513bb00cec0256` |
| `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` | same | `bfa338a6906efbb02ae2aa592c5945e65338ab86` |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `feat/p10-billing-paystack` @ `29958ec60c65048d3ae7047a3bcdf9c38f89aef7` | `87a2aafc9deb0c22c50f7ea79123f431b95a22e4` |
| `docs/architecture/SUSPENSION_SEMANTICS.md` | same | `549a6610c18d4276914b71a479c5767a2514870b` |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `feat/p12-platform-services` @ `e67346532fe7c00103c65caf1fd08f0418c388a6` | `e67346532fe7c00103c65caf1fd08f0418c388a6` |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `feat/p15-infrastructure` @ `353765828aef24c572174de5b3e58b3360ddab1c` (as read) | `7e51c00a3c02dfc54117d9c9ff834a8c1736db67` |
| `docs/architecture/P15_PRIVILEGE_MANIFEST.md` | same | `b2f8618cb118fe19639b2cbfd19d09f9ac8af49c` |

`P9_DEPENDENCY_CONTRACT.md`, `P9_PAYOUT_DEPENDENCY_RECORD.md`, `P9_IMPLEMENTATION_PLAN.md`: unchanged from §26.1 (not re-read this revision).

### 28.7 A P-25 occurrence on this PR (recorded, not re-run)

CI run `46333979776`, attempt 1, on head `5cbf27c6029b3ef852008882a51141b7c6f1b4a0`: the job "Format, lint, typecheck, test, build" **failed at `pnpm test`**: one failed suite,
`apps/api/test/locks/transaction-classes.test.ts`, `TypeError: Cannot read properties of null (reading 'indexOf')` at `packages/db/test/support/lock-analysis.ts:452`; **2,085 other tests passed**,
19 skipped; the other two jobs (API contract, gitleaks) succeeded. **The commit changed one file only, `docs/architecture/P11_IMPLEMENTATION_PLAN.md`** (diff against the last green head `99f42a4`),
so no code, migration or test could have caused it. This is **the signature of P-25** as recorded in P14's problems log (the same file, line and error, "recurring, unexplained, without a code change").
This is its **third recorded occurrence and the first on P11's PR**. Per the reviewer's P-25 ruling it is **not re-run to obtain green**, the lock-analysis guard is not treated as reliable evidence,
and the failure is retained as evidence for P-25's owner. P11 has no migration or function yet, so the failing guard reads nothing of P11's.


## 29. Revision 14: the reviewer's fourth verdict (register §17 at `dcf5a27`)

Source: `CROSS_PHASE_DECISIONS.md` §17 and `CROSS_PHASE_INTEGRATION_PLAN.md` on `feat/p9-paystack` at `dcf5a27e0d5e0a19982033a8cc2ddac0a4521682` (read 2026-11-30).
Docs only. **P11's reading by the reviewer: strong, conditional.** This revision gives P12 and P15 the exact facts they need, and corrects the places in this plan that still said "operator".

### 29.0 What P12 and P15 read, and why their statements about P11 are stale

At their current heads they cite **older P11 heads** (P12 `18e2268` cites P11 `99f42a4`; P15 `663a387` cites P11 `99f42a4` and `5137bda`) and say P11 "still calls `verify_balances` an operator function". **That was corrected in
P11 revision 13 (`4cc666b`, §28.1), which neither had read; both are asked to re-pin to a current P11 head** (this revision's head, recorded in the report and in the pin register). Two of their rows are also **out of step with the design below** and need
correcting on their side: P15's manifest I4 lists `verify_balances` as state-changing "none", lock "14 share" (it writes, and holds no lock: §29.1), and P12's catalog row calls the task "read" (it is **mutating**).

### 29.1 `loans.verify_balances`: mutating, scheduler-called, S7; the operator has no EXECUTE on it

**The facts, for P12's catalog row and P15's manifest row I4:**

| Fact | Value |
|---|---|
| Name and signature | `loans.verify_balances() RETURNS TABLE(check_id uuid, invariant text, differences integer)` — **one row per invariant** (L-1 to L-6); **counts and codes only, never an id, a name or an amount** in the result |
| **Mutating** | **yes.** It inserts **one `loans.balance_checks` row** and **one `loans.balance_findings` row per difference** (§28.1). It changes nothing else: no loan, ledger, savings or customer row |
| Idempotency | **one check per WAT day**: `loans.balance_checks` is unique on `check_date = util.wat_date()`. A second call the same WAT day (a doubled run, a retry, an expired lease) **returns the recorded counts and writes nothing** |
| Owner, security | the migrator role; `SECURITY DEFINER`; `search_path` pinned; `PUBLIC` revoked |
| **Caller** | **only** P12's scheduler through `jobs.run_scheduled_task('loans.verify_balances', …)`; **definer-only: no login role holds EXECUTE** |
| **The operator** | **has NO EXECUTE on it**, and cannot run it |
| Runtime | the **core-jobs runtime (database only)**; not the payments runtime, not the platform runtime (§29.4) |
| Data read | ledger projections and lines; `loans.*` and `investments.*` rows; computed by **one SQL statement per invariant (one snapshot each)**: **no row or projection lock is taken** |
| State changed | the two P11 tables above only |
| Lock categories | **none held while checking; `+20` inserts last** (the check row, then the findings). **No category 21 or above, no outbox (27)** |
| Restriction class | **S7** (an obligation, continue while restricted): P10's proposal, P11's classification (§28.1); it moves no business money and takes no `23` lock |
| Bound | at most 6 count rows returned; findings rows are capped at **1,000 per run** with a final `truncated` row, so a systemic fault cannot flood the table (decision **P11-17**) |
| Positive tests | a clean run records a check and no findings; a **deliberately corrupted** projection (a mutation test) and a corrupted loan `paid` each produce the named invariant's finding; a doubled call the same WAT day writes nothing; the boundary instants of §21.1 decide the day |
| Negative tests | `alphakolect_app`, every worker role and the operator role cannot call it (`42501`); per-role check: it is in no login role's effective EXECUTE set; it **changes nothing outside** `loans.balance_checks` and `loans.balance_findings` (a before/after of every other P11, ledger and savings table in the test) |

**The separate operator findings-read functions** (so the operator can read findings without being able to run the check):

| | `loans.read_balance_checks` | `loans.read_balance_findings` |
|---|---|---|
| Signature | `(p_limit integer DEFAULT 30, p_after date DEFAULT NULL) RETURNS TABLE(check_id uuid, check_date date, ran_at timestamptz, invariant text, differences integer)` | `(p_check_id uuid, p_limit integer DEFAULT 100, p_after uuid DEFAULT NULL) RETURNS TABLE(finding_ref uuid, invariant text)` **(return shape changed in §29.9: counts and codes and an opaque reference only; no merchant, customer or loan id, no amount)** |
| Schema, owner | `loans`; the migrator role | same |
| Security | `SECURITY DEFINER`, `search_path` pinned, `PUBLIC` revoked, **read-only** | same |
| Grant | **EXECUTE to the operator role only** (the role name is P15's: the operator's own login, which holds no migrator credential, §17.2) | same |
| Reads | `loans.balance_checks` | `loans.balance_findings`: **only the finding's opaque reference and invariant code** (§29.9); the detail is not returned to the operator |
| Locks | none | none |
| Tests | positive: the operator reads a recorded check and its findings, in pages; negative: `alphakolect_app`, the worker roles and **the operator cannot write** or call `verify_balances`; a non-operator cannot read | same |

Retention of the two tables is **not decided here**: they are diagnostics, not money records (BR 11.1 does not apply to them), but they should not grow without bound. Open request to P12/P15 (a retention rule, as P6 left for idempotency records); until one exists nothing is deleted.

### 29.2 `investments.mature_investment` outcomes, and `deferred_restricted`

**Five outcomes:** `ok`, `already_matured`, `not_due`, `not_found`, **`deferred_restricted`**. **`deferred_restricted` is a successful deferral**: the investment **stays `active`**, nothing is written (no entry, no status change, no event),
and it is **listed again** by `investments.list_due_maturities` after the restriction is lifted, when it matures once at its stored amount (§28.2, tests R-1 to R-6). `not_found` is a finding, never a retry loop. P12 treats the first four as success or the finding stated, and `deferred_restricted` as success.

### 29.3 The loan charge: owner's answer stands; its implementation stays gated on P6's confirmation

The owner answered (2026-11-30, Mayowa Edward Fadahunsi): the charge is taken from the customer's **Collection wallet** when the loan is handed over (§27.1). **The charge implementation stays gated: the charge leg of `disburse_loan`
is not built until P6 confirms the mapping.** Disbursement without a charge (product charge 0) is not gated by it. **The exact request to P6** (to be sent as written):

> *"P11 asks P6's owner to confirm, for a loan charge taken at disbursement: (1) the posting `charge.loan_application` version 1 (Dr `2100` Customer savings, customer sub-account / Cr `4300` Loan application charges) is the intended and sufficient mapping, active and unchanged; (2) account `2100` is the right account to debit (the customer's Collection wallet, non-negative), so a charge above the balance is refused by the ledger with nothing written; (3) account `4300`, approved by the owner as "charges for loan applications" (P6 form, Q1), is the right credit for a charge taken at disbursement rather than at application; (4) no new account or template is needed. If any of the four is not so, state what changes and the migration order."*

Until P6 answers, the plan treats the four points as **unconfirmed**, the first slice's disbursement item 5 builds the principal and interest legs only, and the charge leg waits (this narrows §27.1's "charge back in the first slice" to "in the slice once P6 confirms").

### 29.4 Runtime: the core-jobs runtime, database only

The maturity functions (`list_due_maturities`, `mature_investment`) and `verify_balances` run in the **core-jobs runtime (database access only)**: **not the payments runtime** (Paystack key) and **not the platform runtime** (mail and storage credentials). None needs a provider, a mail or a storage credential. P15 placed `jobs.run_scheduled_task` there (register §17.2). `mature_now` is the API process's (its role). This replaces "the platform runtime's scheduler pass" in §25.1.

### 29.5 The cash repayment of a suspended business stays unanswered **(superseded by §32, D-14)**

**Unchanged:** the owner's note on that form selected no option (the form marks none as recommended); the strict refusal stands (§27.2, exact question stands).

### 29.6 Re-read status, statement by statement

| Statement | Re-read at | Status |
|---|---|---|
| P12's allow-list names both maturity functions; R1–R3, R5, R6 accepted | P12 `18e2268b5521ee2436e08f96d6a73b5de1b4e0b8` | **re-read (§20.3, §20.5)**; now a `jobs.task_catalog` table, not a bare `CASE`; the `verification.nightly` row is **disabled until P11 corrects its statement**: this revision is that correction, **P12 is asked to enable it as a mutating task** |
| P12's row for `loans.verify_balances`: "read" / "counts only" | same | **stale against §29.1** (mutating); counts-only is right |
| P12 raises `ops.verification.mismatch_found.v1` on a difference | same | **P12's own event** from the counts; P11 enqueues nothing (§23.2) |
| P15 rows I1–I4; core-jobs runtime | P15 `663a387cbb1a4b983924cce5d60df2a7bfa8dc2b` | **re-read**: I1, I2, I3 match; **I2 lists four outcomes (stale: five, §29.2) and "14,21,23 FOR SHARE": matches §28.2**; **I4 stale** (state changed "none", lock "14 share"; scheduler-called is right) |
| P15: "P11's and P12's plans still call `verify_balances` operator" | cites P11 `99f42a4` | **stale**: corrected in P11 `4cc666b` (§28.1) and again here |
| P10 `util.wat_*`, S8, category 23, S7 for the check | P10 `87a2aafc9deb0c22c50f7ea79123f431b95a22e4` (plan last changed there) | **stale-by-age**: read in §28 at `29958ec`; the plan changed since and **was not re-read line by line this revision** |
| P9 dependency contract, payout record | P9 `dcf5a27e0d5e0a19982033a8cc2ddac0a4521682` | **not re-read this revision**: stale-by-age, relied on only for "no payments object read, payouts off" |

### 29.7 Pins (from `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`, last changed `1c9280de9979b5c7e9e847e4059ea488205ce14c`; each by `git log -1 --format=%H -- <path>`; all absent from this branch)

| Path | Branch @ tip | Last-change commit |
|---|---|---|
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `feat/p9-paystack` @ `dcf5a27e0d5e0a19982033a8cc2ddac0a4521682` | `9038583cf085982230060f65994ee649526d738a` |
| `docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md` | same | `dcf5a27e0d5e0a19982033a8cc2ddac0a4521682` (read for the register's summary only) |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `feat/p10-billing-paystack` @ `87a2aafc9deb0c22c50f7ea79123f431b95a22e4` | `87a2aafc9deb0c22c50f7ea79123f431b95a22e4` |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `feat/p12-platform-services` @ `18e2268b5521ee2436e08f96d6a73b5de1b4e0b8` | `18e2268b5521ee2436e08f96d6a73b5de1b4e0b8` |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `feat/p15-infrastructure` @ `663a387cbb1a4b983924cce5d60df2a7bfa8dc2b` | `663a387cbb1a4b983924cce5d60df2a7bfa8dc2b` |
| `docs/architecture/P15_PRIVILEGE_MANIFEST.md` | same | `d8fceded8a8e267690eeeb32b0be01815a4927ff` |

### 29.8 What I found myself on a whole re-read

| # | Finding | Fix |
|---|---|---|
| F-7 | §5.9, §8.2, §13 and §26 still said `loans.verify_balances` is an **operator, read-only** function in five places after §28.1 changed it | corrected in place in this revision |
| F-8 | The check was "idempotent" by neither key nor day; a doubled scheduler run would have written two check rows | one check per WAT day (§29.1) |
| F-9 | An unbounded findings table; nothing stopped a systemic fault from flooding it | a 1,000-row cap with a `truncated` marker (P11-17), and the retention request |
| F-10 | `mature_now` was classed S5 but its outcome set was not stated | same five outcomes; refused for a restricted business (§28.2) |
| F-11 | The charge leg was declared "in the slice" (§27.1) without noting the register's gate on P6's confirmation | narrowed in §29.3 |
| F-12 | P12 and P15 hold stale P11 pins; their "operator" statements come from them | §29.0, asked to re-pin |
| F-13 | The plan said "the platform runtime's scheduler pass" (§25.1) | core-jobs runtime (§29.4) |

### 29.9 (PR-14) The operator reads counts, codes and an opaque reference only; detail goes through the platform-staff path

P15's PR-14: an operator read that returns merchant, customer and loan ids with amounts is not free of customer data. **Ruling (recommended; the project lead confirms): the operator gets counts and codes and an opaque finding reference, nothing else.** Applied:

| | Before (§29.1) | **Now** |
|---|---|---|
| `loans.read_balance_checks` | counts per invariant | **unchanged**: counts and codes (it never returned ids) |
| `loans.read_balance_findings` | `…(finding_id, invariant, merchant_id, customer_id, loan_id, expected_minor, actual_minor)` | **signature and owner unchanged** (`(p_check_id uuid, p_limit integer DEFAULT 100, p_after uuid DEFAULT NULL)`, `loans` schema, migrator-owned, `SECURITY DEFINER`, `search_path` pinned, `PUBLIC` revoked, EXECUTE to the operator role only), **return shape now `TABLE(finding_ref uuid, invariant text)`**: an opaque reference and the invariant code; **no merchant, customer or loan id and no amount** |
| The reference | the table's key | `finding_ref` is a random value kept on the finding row and **derived from no merchant, customer or loan id**; it identifies a finding for follow-up, nothing more |

**The detail is read through the platform-staff path** (an authorized platform session; never the operator role):

| | |
|---|---|
| Function | `loans.read_balance_finding_detail(p_session_id uuid, p_finding_ref uuid) RETURNS TABLE(outcome text, invariant text, merchant_id uuid, customer_id uuid, loan_id uuid, expected_minor text, actual_minor text, found_at timestamptz)` |
| Owner, security | the migrator role; `SECURITY DEFINER`; `search_path` pinned; `PUBLIC` revoked |
| Caller, grant | the API's application role (direct EXECUTE), for a **platform-staff session**; the business is not taken from the session (platform audience); **no operator, worker or scheduler role** |
| Authorization | a **new platform permission, proposed `platform.loans.audit`** (read a loan-balance finding's detail), **grantable only by the Super Admin** and approved in wording by the owner before it exists (the owner's rule: platform staff see a business's money records only if granted; never inferred) |
| Audit | a **sensitive read**: `loans.balance_finding_read` recorded atomically with the actor, in P5's sensitive-read class; outcomes `ok`, `forbidden`, `not_found` |
| Endpoint | `GET /v1/platform/loan-balance-findings/{findingRef}` (platform audience; restriction class **S9**, not affected) |
| Locks | none held (a single read) |
| Tests | positive: a platform member holding the permission reads the detail, and the read is audited; negative: a platform member **without** it is refused; a merchant, agent or customer session is refused; **the operator role cannot call it** and the operator's findings read returns **no id or amount** (a column-set assertion on the result type); an unknown reference is `not_found` |

This **opens, for findings only, the platform read of loans that G-8 recorded as absent**; no other platform read of loans is created. Requests (not facts): **P15** — row I4's findings read has the new shape; the new function and permission appear among the API role's grants and the permission catalogue; **P5/owner** — approval of the permission's wording.


## 30. Revision 16: the reviewer's fifth verdict (register §19 at `274db89`)

Source: `CROSS_PHASE_DECISIONS.md` §19 on `feat/p9-paystack` at `274db8959f9d820aaf04b6ea4861220ed2d7d614` (read 2026-12-03). Docs only. Revision dates 11 to 15 are
corrected to 30 November (the chronology note under §16).

### 30.1 The three read functions of the balance check: one table for P15

These restate §29.1 and §29.9 in one place; where they differ, this table governs. **No function here changes anything**, and **none takes a row or table lock**
(each is a single read statement; no category is acquired, so there is no footprint to order). `loans.verify_balances` (the mutating check) is not one of them (§29.1).

| | `loans.read_balance_checks` | `loans.read_balance_findings` | `loans.read_balance_finding_detail` |
|---|---|---|---|
| Signature | `(p_limit integer DEFAULT 30, p_after date DEFAULT NULL)` | `(p_check_id uuid, p_limit integer DEFAULT 100, p_after uuid DEFAULT NULL)` | `(p_session_id uuid, p_finding_ref uuid)` |
| Return columns and types | `TABLE(check_id uuid, check_date date, ran_at timestamptz, invariant text, differences integer)` | `TABLE(finding_ref uuid, invariant text)` — **an opaque reference and an invariant code only** | `TABLE(outcome text, invariant text, merchant_id uuid, customer_id uuid, loan_id uuid, expected_minor text, actual_minor text, found_at timestamptz)`; `outcome` is `ok`, `forbidden` or `not_found`, and every other column is NULL unless `ok` |
| Carries | counts and codes; no id of a merchant, customer or loan; no amount | no id of a merchant, customer or loan; no amount; `p_after` is a `finding_ref` (keyset paging) | ids and amounts (as kobo strings); **never a name** |
| Owner | the migrator role | the migrator role | the migrator role |
| Security context | `SECURITY DEFINER`, `search_path` pinned, `PUBLIC` revoked, read-only | same | same; checks the session, the platform audience and the permission inside the database |
| Caller | the operator, with their own login (register §17.2) | the operator | the API, for an authorized **platform-staff** session (`GET /v1/platform/loan-balance-findings/{findingRef}`) |
| Runtime | the operator's own database session; no application runtime | same | the API process |
| Grant path | `EXECUTE` to the **operator role** only | `EXECUTE` to the **operator role** only | `EXECUTE` to the **API application role** (`alphakolect_app`) only; the operator, worker, scheduler and read-only roles hold none |
| Authorization | the role grant | the role grant | permission **`platform.loans.audit`**, a **dedicated** new platform permission, grantable only by the Super Admin; P5's `assert_authority` for the platform audience |
| Audit | none (counts only) | none (references and codes only) | **a sensitive read**: `loans.balance_finding_read`, recorded atomically with the actor and the `finding_ref`, for `ok`; a refusal is recorded as `denied` |
| Lock footprint | none (no category) | none (no category) | none held by the read; the session check takes P5's session prefix as any platform read does (`2:S`, `A3:NKU` at most), and the audit row is the only write |
| Suspension class | S9 (platform operation) | S9 | S9 |
| Positive tests | the operator reads checks in pages | the operator reads a check's references and codes | a member holding the permission reads the detail and the read is audited |
| Negative tests | the API, worker, scheduler and read-only roles are refused (`42501`) | the same, **and the result type has exactly the two columns** (a catalog assertion) | without the permission: `forbidden`; a merchant, agent or customer session: refused; **the operator role cannot call it**; unknown reference: `not_found` |

**(Superseded by §33.3, P11-20: the wording is decided under the standing rule, not approved by the owner.)** **The permission's wording is not approved.** `platform.loans.audit` is a **proposed name**; neither its wording nor its existence is assumed. **The owner approves the wording** (in the
P5/P6/P8 permission form manner) **before** it is created, and until then the detail function is not built and nobody can read a finding's detail through it. A proposal for the owner's form,
**not an approved text**: *"See the details behind a loan balance check's finding: which business, customer and loan, and the amounts."*

**One correction of §29.9:** it said the detail read has no lock and the audit row is its only write; the table above states that precisely (the session prefix is P5's and is not new).

### 30.2 The loan charge stays gated; Q4 stays resolved; the cash repayment stays strict

- **Q4 stays resolved:** the charge is taken from the customer's Collection wallet (owner, 2026-11-30, Mayowa Edward Fadahunsi; §27.1).
- **The charge leg stays gated on P6's confirmation** of **account `2100`** (the customer's Collection wallet), **account `4300`** (Loan application charges) and **`charge.loan_application` version 1**
  (Dr `2100` customer / Cr `4300`), **including the non-negative behaviour**: `2100` is non-negative, so a charge above the wallet's balance must be refused by the ledger (`INSUFFICIENT_BALANCE`) with **nothing written**, and
  P6 confirms that no template, account or ledger change is needed for that refusal. The exact request is in §29.3; its point (2) includes this. **Not confirmed.** Disbursement of a zero-charge product is not gated.
- ~~A cash repayment recorded while a business is suspended stays refused (strict) until the owner ticks one option (§27.2).~~ **Superseded by §32 (D-14): allowed and audited.**


## 31. Revision 17: the charge request, P15 checked at `2375fe1`, the first implementation slice, pins

Docs only; nothing is authorized to build.

### 31.1 The loan charge: the confirmation request is its own document

`docs/architecture/P11_P6_CHARGE_CONFIRMATION_REQUEST.md` is the self-contained request to P6's owner or the reviewer (`2100` debit, `4300` credit,
`charge.loan_application` version 1 for a charge taken at disbursement, the non-negative behaviour, the reversal, the evidence on `main` by file and line, six
questions answered yes / no / change). **Unanswered. The charge leg stays gated** (§29.3, §30.2).

### 31.2 P15 at `2375fe199ebefe9c6d434a1b5aec6d60e88cfe97` against P11's functions

Read: `P15_ROLE_RUNTIME_MATRIX.md` (last changed `2375fe1`) and `P15_PRIVILEGE_MANIFEST.md` (last changed `b3edffc`).

**Matching:** I1 signature, definer-only, no lock; I2's five outcomes and footprint `14, 21, 23, +15` with no 27, S8; the core-jobs runtime and J7; I4 definer-only, mutating, S7,
one run per WAT day, 1,000-row cap, `+20` last; I5 and I6 signatures, return columns and operator-only grant; I7 signature, return columns, `alphakolect_app` for a platform
session, the permission marked as needing the owner's wording; the operator's list (O-5, O-6) excludes `verify_balances` and the detail read.

**Mismatches and stale statements (P15's to correct; each is a request):**

| # | Where in P15 | What it says | What P11 specifies |
|---|---|---|---|
| M-1 | Manifest row I3 (`mature_now`) | footprint `2, A3, 14, 21, +15` | **`2, A3, 14, 21, 23 (FOR SHARE on the restriction row), +15`** (§28.2). The matrix's I3 says "then as I2", which includes 23, so **matrix and manifest disagree** |
| M-2 | Matrix and manifest I3 | negative tests: permission, other business, not due | add **refused for a restricted business (S5)**, with no entry (R-6, §28.2), and state the class and the five outcomes explicitly |
| M-3 | Matrix I4 | returns "a coded run result and counts" (the manifest gives no return) | `TABLE(check_id uuid, invariant text, differences integer)`, one row per invariant (§29.1); P12's plan at `37cc7db` already states this |
| M-4 | Matrix I7, manifest I7 | lock "none" | no lock of its own; the platform session check takes P5's usual session prefix (`2:S`, `A3:NKU` at most) (§30.1). Minor |
| M-5 | `jobs.task_catalog` row for `investments.list_due_maturities` | restriction class `S8` | P11 never classified this read. It returns ids across businesses and changes nothing; **deferral is decided per business inside `mature_investment`**. P11 asks that one business's restriction never suppress the listing |
| M-6 | Matrix §4A.6 header; manifest I2, I3, I4 to I7 | cite P11 `5137bda`, `d9ad774`, `90d4558` | stale pins: re-pin to this revision's head |
| M-7 | PR-11 (matrix) | "the operator findings-read function is still MISSING, and P11 and P12 plans still say operator" | stale: I5 to I7 exist in the same matrix, and P11 corrected its statement in `4cc666b` and `b31185e` |
| M-8 | Matrix row 6 of the MISSING table and the §4A.6 resolutions | "five rows, I1 to I5" | the table holds **I1 to I7** |

### 31.3 The first implementation slice and its entry conditions

The [Slice A evidence record](P11_SLICE_A_GATE_EVIDENCE.md) tracks all six gates against the current pins. Slice A remains blocked.

**Slice A — loan products and applications.** Chosen because it needs **no money arithmetic, no business date, no ledger posting and no other lane's function**.

| In slice A | Not in slice A |
|---|---|
| Contracts, error codes and OpenAPI for loan products and applications | approval (it computes interest) |
| Permissions `merchant.loans.read`, `.manage`, `.apply`, `.reject` (rejection only) | disbursement, schedules, repayments, reversals, default, write-off |
| Tables `loans.products` (with `charge_minor`, stored and never posted here) and `loans.applications`; RLS, no app privilege, composite foreign keys, one-pending index, immutable-terms trigger | `loans.loans`, instalments, repayments |
| Commands: create, rename and archive a product; record, cancel and reject an application; reads | the charge posting; investments |
| Tenancy, authorization and policy matrices; lock-order guard category 20 and footprints; audit events | any scheduler or operator function |

Slice A restates §25.2 items 1 to 3 and **removes the approval decision from item 3**, because approving fixes the interest and so needs the arithmetic.

**Entry conditions for slice A (all of them):**

| # | Condition | State today |
|---|---|---|
| E-1 | The reviewer's verdict approving this plan | Exact reconciled plan awaits approval |
| E-2 | The project lead's authorization to implement | Reconciliation authorized. Slice A implementation remains blocked |
| E-3 | Owner review of the four Slice A permission identifiers and catalogue descriptions | Satisfied for the design. The owner approved the four descriptions, including `merchant.loans.reject` for rejection only |
| E-4 | P10's suspension classification approved for each operation (S3 or S4, D-05) | Satisfied for the Slice A design. [Three S3 reads and five S4 writes](P11_SLICE_A_GATE_EVIDENCE.md#e-4--approved-slice-a-suspension-classification) are approved, with both classes refused during billing restriction |
| E-5a | Independently approve the category 20 design and its accounting boundaries against the approved base, and independently review P-25 with closure or explicit owner risk acceptance recorded | The two-stage sequence is approved. Design approval, approved-base catalogue evidence and P-25 disposition remain open |
| E-6 | The branch built from the base the parent names, with ancestry proof and an approved migration and rollback sequence | Ancestry compared. Approved base and base-specific migration and rollback evidence pending |

**E-5b is required for Slice A acceptance after implementation.** On the exact implementation PR head, verify the installed category 20 entries, loan product and application functions, runtime grants, public-execution denial, approved lock footprints and accounting boundaries. Record the combined lock-order guard, API transaction-class and focused regression results. The [gate evidence](P11_SLICE_A_GATE_EVIDENCE.md#e-5--category-20-design-and-executable-verification) defines the two stages. This sequencing decision leaves Slice A blocked and grants no implementation or release authority.

**Slice B — approval, schedule, disbursement without a charge, repayments, reversals, default, loan reads.** All of A's conditions, and:

| # | Condition | State today |
|---|---|---|
| E-7 | **P10's `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` and `util.wat_midnight(p_date date) RETURNS timestamptz`** present on the integration base, applied first, their boundary tests passing | Implemented in draft #31. Absent from the compared `main` and full-app trees. P11's base is pending |
| E-8 | **P6's shared arithmetic**: one SQL function set and one TypeScript module, with names and signatures published, meeting the vectors of §25.3, and the shared range rule | **not published on any branch P11 read**; `main` holds only `apps/api/src/platform/money.ts` (a `Money` type and a positivity check) |
| E-9 | G-1 ruled (whether `cash.drawn_from_bank` is added) | open; without it a cash loan is limited to office cash |
| E-10 | Owner or delegated decision on cash repayment during billing restriction, with the required P10 policy and contract | Delegated rulings in §§32–34. P10 classification, active restriction identity and cross-lane harmonization remain due |

**The charge leg** is added to slice B only when the six questions of §31.1 are all answered yes. **Slice C — investments** needs A, B's E-7 and E-8, P12's `task_catalog` rows and
dispatcher, P15's matrix approved, and P10's restriction state row (category 23) on the base.

### 31.4 Historical pins (4 December 2026)

The [current dependency pins](P11_DEPENDENCY_PINS.md) supersede this snapshot for review.

| Path | Branch @ tip | Last-change commit |
|---|---|---|
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `feat/p9-paystack` @ `598c93b7d41d446b88d44dc139b051f292739107` | `5eabaa46bd1247e12aeeacdcef1b51d8d790ccc9` |
| `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` | same | `274db8959f9d820aaf04b6ea4861220ed2d7d614` |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `feat/p10-billing-paystack` @ `a750de6d22bb839c5cf6ff5e6b9cee8f98082dda` | `8b4efb107d869d0dca8ddac36439e64346ad333a` (the two `util.wat_*` signatures checked present at the tip) |
| `docs/architecture/SUSPENSION_SEMANTICS.md` | same | `a750de6d22bb839c5cf6ff5e6b9cee8f98082dda` (**changed; not re-read line by line this revision**) |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `feat/p12-platform-services` @ `37cc7db6bf9fc1bba1924578c58a55878be9474f` | `37cc7db6bf9fc1bba1924578c58a55878be9474f` (read for the `loans.verify_balances` rows only) |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `feat/p15-infrastructure` @ `2375fe199ebefe9c6d434a1b5aec6d60e88cfe97` | `2375fe199ebefe9c6d434a1b5aec6d60e88cfe97` (read, §31.2) |
| `docs/architecture/P15_PRIVILEGE_MANIFEST.md` | same | `b3edffc3d1de817373b9a02019e3d48ae1d45dd0` (read, §31.2) |
| `main` | `031e4db138c6955d16a17b27998c5dc54a26eb10` | the ledger evidence of §31.1 |

### 31.5 P15 moved after §31.2: re-checked at `a67825ffd73386a5a230dc45d964fda5cba097a6`

Read on 2026-12-04: `P15_ROLE_RUNTIME_MATRIX.md` (last changed `2aa8a170411b294218964ad8128674860f185c7c`) and `P15_PRIVILEGE_MANIFEST.md` (last changed `a67825ffd73386a5a230dc45d964fda5cba097a6`). **These two pins replace the P15 rows of §31.4.**

| Mismatch | At `a67825f` |
|---|---|
| M-1 (manifest I3 footprint lacks `23`) | **open** |
| M-2 (I3 lacks the restricted-business refusal, class and outcomes) | **open** |
| M-3 (matrix I4 return shape) | **open** |
| M-4 (I7 lock "none") | **resolved in the matrix** (the session prefix, the audit row the only write); the manifest's I7 row still reads "none" |
| M-5 (`list_due_maturities` classed S8 in the task catalog) | **open** |
| M-6 (stale P11 pins in I1 to I7) | **open** (I1 `99f42a4`, I2 `d9ad774`, I3 `5137bda`, I4 to I7 `90d4558`) |
| M-7 (PR-11: read function "still MISSING", plans "still say operator") | **open** |
| M-8 ("five rows, I1 to I5") | **open** |

The signatures, return columns and grants of I5, I6 and I7 and the operator's list (O-5, O-6) still match.

## 32. The lead's ruling on a cash repayment while suspended (8 December 2026)

**Amended by the lead, 8 December 2026, under the standing rule:** (1) **§33.1 supersedes the loan-id wording below**: the cash repayment is `POST /v1/merchant/cash-repayments`, addressed by loan number with a check digit, because suspended staff cannot look a loan up. (2) The line "Reversing a cash repayment: S4, refused" is **amended by §34**: one narrow reversal is allowed.

**Allowed for a billing restriction.** Ruled by the lead under the user's standing rule (P9 plan §16.15, D-14, on `feat/p9-paystack`): the owner had delegated it ("I go with what you recommend best", 30 November). **This supersedes the strict S5 default for cash** wherever this plan states it (the S5 table of the earlier revisions and §23's "if the reviewer rules the other way").

| Operation | Class now |
|---|---|
| ~~`POST …/loans/{loanId}/repayments`~~ `POST /v1/merchant/cash-repayments` (§33.1), **cash received and recorded** (staff only) | **S6** (P10's S6b): continues while the business is suspended; **audited like any repayment**, naming who recorded it; it is the one action added to the owner's Q13 list |
| `POST …/repayments/from-savings` | **S5**: refused while suspended |
| Reversing a cash repayment | **S4**: refused while suspended |
| Agents | blocked, as Q13 says |

**So the split of §23 is adopted:** two operations, and the counts it states for "if the split is accepted" are the counts. Other restriction types (compliance, security and so on) are not covered by this ruling. **Tests (when built, in CI):** a restricted business records a cash repayment and it is posted and audited; the same call by an agent or a customer is refused; repaying from savings and reversing are refused with no entry and no wallet change. Nothing is built by this section.

## 33. Revision 18 (R1-14): every open choice decided under the standing rule, and how the suspended-business cash repayment works

§32 (the lead's ruling) stands as written; this section adds what it leaves to P11 and decides the rest. **Where the two differ (the shape of the cash operation, below), this section proposes and the lead may overturn it.**

**The standing rule (the user, December 2026, relayed by the lead):** for each open question take the recommended option and record it with its
reason; escalate only where there is no recommended option. **Everything in §33.2 is decided under that rule. None of it is the owner's answer**, and the
owner may overturn any of it. Docs only; no code or migration until the plan is approved.

**Already the owner's own answers, unchanged:** Q1 to Q3 and Q5 to Q14 (29 November 2026), and Q4 (30 November 2026: the loan charge is taken from the customer's Collection wallet).

### 33.1 D-14 and §32: the one operation a suspended business needs

Source: **D-14**, decided by the lead on 8 December 2026 under the standing rule (`P9_IMPLEMENTATION_PLAN.md` §16.15, last changed `0f892244ceb5bdea06877913277075e09671bc27`
on `feat/p9-paystack`) and P10's classification (`SUSPENSION_SEMANTICS.md`, last changed `5c6737f521da97bb458f6587ea6ad95f32bdf295`: **S6b, no restriction lock**; both absent from this branch). Reason given there: the owner delegated it ("I go with what you recommend best", 30 November); it records cash already received; refusing would show a
customer who has paid as owing, perhaps overdue. **Its conditions:** audited like any repayment, naming who recorded it; **it adds exactly this one action** to what the owner's Q13 allows; repaying from savings
and reversing a repayment stay refused; agents stay blocked.

**With §32 this replaces the strict refusal** of §24.1, §27.2, §29.5 and §30.2; the exact sentence of §27.2 is **not** sent.

**The design that keeps "exactly one action".** A suspended business's staff may read no loan (S3 refused), so the one operation must work **without any lookup**:

| | |
|---|---|
| Operation | `POST /v1/merchant/cash-repayments` with `{ loanNumber, amount, dateReceived }` and an `Idempotency-Key`. It is §32's "cash received and recorded" operation, **addressed by loan number instead of `…/loans/{loanId}/repayments`**, because a suspended business's staff cannot look a loan id up. One operation, suspended or not; the savings form stays `…/loans/{loanId}/repayments/from-savings` |
| Finding the loan | by **`loanNumber`**, a new column `loans.loans.loan_number`: unique per business, assigned at approval, digits with a **check digit** (a mistyped number is refused, not applied to another loan), no personal data in it; shown on the loan reads and in the customer's app (customer reads stay allowed while suspended) |
| Permission and scope | `merchant.loans.repay`, branch scope, the business from the session |
| Answer | `{ repaymentId, loanNumber, amount, dateReceived }` only: **no balance, name or schedule**, so the answer reads nothing a suspended business may not read |
| Posting | as §5.2 and §5.3: `loan.repaid_cash` and the interest recognised, dated when the cash was received (WAT cutoff, §21.1) |
| Audit | `loans.repayment_recorded`, atomic, naming the actor, with a boolean **`whileSuspended`** |
| Footprint | projections `14:NKU`, customer `16:S`, loan and instalments `20:NKU`, then `+20`, `+15`; **no restriction lock (23)**, as P10 classifies S6b; no 27. `whileSuspended` is a plain read of the restriction state, so it can miss a restriction committing at the same instant; the operation is allowed either way |
| Class | **S6b** (business-side bookkeeping of money already received), as P10 now states; **for a billing restriction only** (P11-29) |
| Requests to P13 | a way to enter this on the page a suspended business can reach |

**Overturned by the lead (§34): the narrow reversal there is allowed.** *(Rev 18:)* **Consequence to note:** a repayment entered wrongly while suspended **cannot be reversed until the business is restored** (D-14 keeps reversals refused). The check digit and the overpayment refusal are the guards.

**Tests (CI), added to §32's:** D-1 a suspended business records a cash repayment: accepted, posted, audited with `whileSuspended = true`; D-2 the savings repayment, every reversal but §34's, and every other loan write stay refused; D-3 an agent and a customer are refused, and so is the cash operation under a non-billing restriction; D-4 a wrong check digit and an unknown number write nothing; D-5 a retry records once; D-6 the answer has exactly the four fields.

### 33.2 The other open choices, decided under the standing rule (not the owner's answers)

| # | Question | Decided: the recommended option | Reason | Still needs |
|---|---|---|---|---|
| P11-18 | Cash repayment while suspended | **Allowed and audited** (D-14, §32, §33.1) | decided by the lead | — |
| P11-19 | How staff name the loan when they can read nothing | a loan number with a check digit | keeps D-14's "exactly one action" | — |
| P11-20 | The wording of the new permissions (§33.3), including `platform.loans.audit` | the wording below | the names were accepted in Q14; the text follows P8's plain style; replaces "the owner approves the wording first" (§6.1, §30.1) | — |
| P11-21 | G-1: may a business lend from its bank cash? | **yes: add `cash.drawn_from_bank`** (S-4) | without it a business with money in the bank cannot lend | P6 accepts the submission |
| P11-22 | G-7: do savings movements list loan repayments? | **no change to P8** | closed phase; the repayment shows in the loan and the wallet's statement | — |
| P11-23 | G-8: platform staff reading loans | **none beyond the finding detail** (§29.9) | least access; BR 3 | — |
| P11-24 | May record-keeping at maturity continue for a restricted business? | **no: the whole maturity defers** | one rule; it matures once after the lift at the stored amount | — |
| P11-25 | Retention of the balance-check tables | **delete nothing** until P12 and P15 set a rule | deleting is the irreversible choice | a retention rule |
| P11-26 | The write-off account's name | **`5400 Bad debts`** | accepted in Q10 | the accountant's review (OPEN-8); P6 |
| P11-27 | Reversal order (R-3) | **newest first** | no rounding residue | — |
| P11-28 | One repayments endpoint or two (CF-18) | **two**: cash and from-savings, S6b and S5 | adopted by the lead (§32) | — |
| P11-29 | The cash repayment under a restriction that is **not** billing (compliance, security) | **refused** | D-14 covers billing only; the strict choice until ruled | a ruling if wanted |

### 33.3 Permission wording (P11-20)

The [owner-approved E-3 wording](P11_SLICE_A_GATE_EVIDENCE.md#e-3--approved-slice-a-catalogue-wording) governs the Slice A catalogue. The broader descriptions below are planning text for later scope.

| Permission | Wording |
|---|---|
| `merchant.loans.read` | See loans, applications, repayment schedules and repayments. |
| `merchant.loans.manage` | Add, rename and archive loan packages. |
| `merchant.loans.apply` | Record or cancel a loan application for a customer. |
| `merchant.loans.approve` | Approve loan applications and mark loans as defaulted. |
| `merchant.loans.disburse` | Record that a loan was handed over in cash, and reverse that record. |
| `merchant.loans.repay` | Record loan repayments, and reverse them. |
| `merchant.loans.writeoff` | Write off what is still owed on a loan. |
| `merchant.investments.read` | See investment packages, applications and investments. |
| `merchant.investments.manage` | Add, rename and archive investment packages. |
| `merchant.investments.approve` | Record, approve or reject investment applications, fund an investment from a customer's savings, mark a due investment matured, and reverse a funding. |
| `merchant.investments.withdraw` | Move a matured investment back to the customer's savings. |
| `platform.loans.audit` | See the details behind a loan balance check's finding: which business, customer and loan, and the amounts. |

### 33.4 What this rule does **not** decide, and what is escalated

**Not owner choices, so not decided here:** the reviewer's verdict on this plan; the lead's authorization to build; **P6's confirmation of the loan charge** (`P11_P6_CHARGE_CONFIRMATION_REQUEST.md`,
C-1 to C-6: the lane's recommendation is yes to each, but a lane does not confirm another's objects or its own request); P6's shared arithmetic; the accountant's review; P10's WAT functions and
suspension table; payouts and custody.

**Both points below were ruled by the lead on 8 December: the loan number confirmed (§32), the reversal consequence overturned (§34).** **Escalated for lack of a recommended option: nothing.** For the lead to note: the loan number (P11-19) the no-reversal consequence of §33.1, and that P11-19 changes the address of §32's cash operation.


## 34. Lead decision: while suspended, a business may reverse a cash repayment it entered during that suspension

**Decided by the lead on 8 December 2026 under the user's standing rule. Not the owner's answer.** It **overturns** the consequence §33.1 recorded
("a wrong entry cannot be reversed until the business is restored"). **Reason given:** a wrong entry must not leave a customer's balance wrong for the whole
suspension. **The decision:** newest-first, with a reason and the same audit; **every other reversal stays refused until the business is restored.**

### 34.1 The design (P11's)

| | |
|---|---|
| Operation | `POST /v1/merchant/cash-repayments/reversal` with `{ loanNumber, amount, dateReceived, reason }` and an `Idempotency-Key`. **No lookup is needed**, because suspended staff can read no loan: they name what they entered |
| Which entry | the loan's **newest posted repayment**, and only if **all** of these hold: it is a **cash** repayment; its amount and date received equal the request's; it was **entered during the business's current billing suspension** |
| "That same suspension" | the repayment stores `entered_under_restriction_id`: the id of the active **billing** restriction record when it was recorded (NULL when the business was not suspended). The reversal requires it to equal the id of the billing restriction active now. A repayment entered before the suspension, or during an earlier one, does not qualify |
| When not suspended | this operation always refuses; the ordinary reversal (§7.1) is the one to use |
| Several wrong entries | newest first, one at a time; each next one becomes the newest |
| Reason | required, stored on the repayment's reversal as any reversal's (§4.1) |
| Permission and scope | `merchant.loans.repay`, branch scope, the business from the session; agents and customers refused |
| Posting | as any repayment reversal (§5.8): both entries mirrored with `ledger.post_reversal_locked`, the schedule and interest restored, the loan back to `active` or `defaulted` if that repayment had completed it |
| Audit | `loans.repayment_reversed`, atomic, naming the actor, with **`whileSuspended` true**: the same audit as the recording |
| Answer | `{ repaymentId, loanNumber, amount, reversed: true }`: no balance, name or schedule |
| Refusal | one code, `NOT_REVERSIBLE`, for every non-qualifying case, so the answer tells nothing about the loan |
| Footprint | projections `14:NKU`, customer `16:S`, loan, repayment and instalments `20:NKU`, then `+15`; no restriction lock, as the recording (S6b); no 27 |
| Restriction type | **billing only**; under any other restriction it is refused (P11-29) |

**A race at the edge, stated:** the restriction is read without a lock (S6b). A repayment recorded at the very instant a suspension begins may be stored as
entered before it, and then cannot be reversed until restoration; it never lets an earlier entry be reversed.

**Requests to P10 (not facts):** (1) record this exception beside "reversing a repayment stays S4" in `SUSPENSION_SEMANTICS.md`, as S6b for this one operation;
(2) provide a read of the **active billing restriction's id** for a business, which P11 stores and compares: **a new implementation dependency (class b)** of the loan
repayment step. Until it exists, the column is NULL and the operation refuses.
**For the lead:** D-14's text in the P9 plan still says reversing stays refused; it needs the same amendment.

### 34.2 Tests (CI, when built)

| # | Scenario | Assertion |
|---|---|---|
| V-1 | Suspended: record cash, then reverse it with a reason | reversed; loan, schedule, interest and every balance back to the earlier values; both audits carry `whileSuspended` |
| V-2 | Two entries in the suspension | the older is refused while the newer stands; reversing newest then older works |
| V-3 | An entry made **before** the suspension, and one made in an **earlier** suspension | `NOT_REVERSIBLE`, nothing written |
| V-4 | Wrong amount, wrong date, unknown loan number, or a savings repayment as newest | `NOT_REVERSIBLE`, nothing written |
| V-5 | No reason; an agent; a customer; a non-billing restriction; an unsuspended business | refused, nothing written |
| V-6 | A retry with the same key; two concurrent reversals | reversed once |
| V-7 | The ordinary reversal endpoint while suspended | still refused (S4) |

**Counts:** this adds one merchant operation (33 with the maturity command counted apart). It supersedes D-2 of §33.1 as far as "every reversal stays refused".
