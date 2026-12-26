# Loans and investments: the journeys to accept

Companion to the first release's list (`ACCEPTANCE.md`). Loans and investments follow that release, each behind a
switch. The journeys come from `LOAN_ACCOUNTING_CONTRACT.md` and `INVESTMENT_ACCOUNTING_CONTRACT.md` in
`docs/architecture`. **Neither contract is accepted by the reviewer yet**, so a journey that moves money may change.
Each browser test lands with the slice that builds its screen; this list says what it has to show.

"Built" names the pull request that has the screen and its test. "To write" has no screen yet. Screen wording and new
permission names are left to the slice.

## Before any journey

| What | Expected | One refusal | Browser test |
|---|---|---|---|
| The platform switches loans or investments on for one business (operator command, no screen) | The business's permitted members see that product's screens | Switched off, the owner included: not offered, and refused | Built in #103 (the journeys switch their business on); **to write**: one business switched off sees no Loans or Investments link and the page refuses |

A journey that hands cash over needs cash in the books first. A repayment from savings needs savings.

## Loans

The worked loan is the contract's: NGN 100,000 at 10% flat, four instalments, charge NGN 2,000. Interest NGN 10,000,
total NGN 110,000, instalment NGN 27,500.

| Who | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Staff, then another person | Add a product; apply for a customer; approve or reject with a reason; withdraw a waiting one | Approved is only approved: no balance changes | The person who applied cannot approve: "Someone else must approve" | Built on `main`: `refusals`, loans and investments are applied for… |
| Disburser | On the approved application, open the loan, then record the money as handed over | Loan wallet NGN 110,000; cash down NGN 100,000; savings down NGN 2,000; due dates shown | Not enough cash, or savings below the charge: refused and nothing changes | Built in #105 for the handing over; **to write**: the two refusals and the balances |
| Two people | Ask to reverse the disbursement, another confirms | Loan reads Reversed; every balance back | With a repayment standing: refused | Built in #105 for the owner acting alone; **to write**: a second person confirms, the asker cannot |
| Staff | Record a repayment in cash, from savings, from target savings | Owed falls by it; its interest share is counted | More than is owed: refused, nothing changes | **To write** |
| Staff | Pay off early | Everything still owed, no rebate; Repaid; takes no more | A repayment on a repaid loan | **To write** |
| Staff | Mark defaulted; take a part payment | Stays Defaulted until fully paid | Repaying a written-off, repaid, reversed or cancelled loan | **To write** |
| A second person | Correct a default marked by mistake, with a reason | Active; no balance changes | The person who marked it, where someone else may; no reason | **To write** |
| Two people | Write off, with a reason | Written off; nothing left in the loan wallet | One person alone, where someone else may | **To write** |
| Two people | Reverse the newest repayment; reverse a write-off | Balances as before it; a standing default stays | Reversing an older repayment first | **To write** |
| Cancel | Cancel a loan not yet handed over | Cancelled; the application can be opened again | Cancelling after the money was handed over | **To write** |

Every staff action above also needs, once per screen: a branch-restricted member sees only their branch's loans, and a
request whose answer is lost is retried, not repeated.

## Investments

The worked investment is the contract's: NGN 100,001 at 3.33% for 90 days. Interest NGN 3,330.03.

| Who | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Staff, then another person | Add a product; apply; approve or reject; withdraw a waiting one | Approved is only approved | The person who applied cannot approve | Built on `main`: `refusals`, loans and investments are applied for… (investment steps) |
| Staff | Fund the approved application from the customer's savings | Savings down, investment up; maturity date shown | Savings below the amount: refused, nothing changes | **To write** |
| System | Daily accrual, then maturity on the date | Customer sees the principal until maturity, then principal and interest | Withdrawing before maturity | **To write**; needs a test clock that can date an investment into the past, as `support/clock` does for trials |
| Staff | Withdraw a matured investment, whole | Back in savings, NGN 103,331.03 | Withdrawing it twice | **To write** |
| Two people | Reverse the funding | Reversed; savings whole, accruals undone | One person alone, where someone else may | **To write** |
| Two people | Reverse a maturity | Correction pending; the scheduled run leaves it | The funder confirms it, where someone else may; a withdrawal while pending | **To write** |
| Approver | From correction pending, mature again, or reverse the funding | Matured with the same amounts, or Reversed | Both at once: exactly one succeeds (API test is enough) | **To write** |
| Two people | Reverse a withdrawal | Matured again | Reversing a maturity while a withdrawal stands | **To write** |

## Not in a browser

Posting by account, rounding, idempotency keys, two commands at once, the daily reconciliation checks, and a
restricted business (staff actions refused, scheduled accrual and maturity still posted) belong to API and database
tests; the contracts' own case tables (A-1 to A-16, C-1 to C-7) say which. A browser test shows only what a person
reads on a screen and is refused there.
