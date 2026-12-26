# Loan accounting contract

**Accepted as an accounting implementation specification** by the independent reviewer on 24 December 2026 (20:11), at `783a7854`. It is not accountant confirmation and not approval for real money: every **[D]** mark stays, and every money slice goes to the independent reviewer before `main`. The slice itself posts nothing.

Marked **[D]** below: chosen under the owner's delegation; **no accountant has confirmed it**. The rest is the owner's answer or the ledger as it is.

Sources: the owner's answers of 29 and 30 November 2026 (flat interest; the loan charge taken from the customer's Collection wallet; interest counted as income as it is repaid; early settlement owes all the interest; an overpayment is refused; write-off allowed, with its own permission and a "Bad debts" account), the ledger on `main`, and `docs/business/BUSINESS_RULES.md` 8.1 to 8.3 and 11.1. Wallet and bank payouts, and repayment from a customer's Live wallet, are paused and out of this contract.

## Accounts and how postings are made

| Code | Account | Kind | Never below zero | Per customer |
|---|---|---|---|---|
| 1000 | Cash at bank | asset | yes | no |
| 1200 | Cash at office | asset | yes | no |
| 1300 | Customer loans (the Loan wallet: what is still owed) | asset | yes | yes |
| 2100 / 2110 | Customer savings / target savings | liability | yes | yes |
| 2300 | Unearned loan interest | liability | yes | no |
| 4200 | Loan interest income | revenue | no | no |
| 4300 | Loan application charges | revenue | no | no |
| 5400 | **Bad debts (new)** [D] | expense | no | no |

New templates, all [D]:

| Template | Debit | Credit |
|---|---|---|
| `charge.loan_disbursement`: the loan charge, taken at disbursement | 2100 | 4300 |
| `loan.written_off_interest` | 2300 | 1300 |
| `loan.written_off_principal` | 5400 | 1300 |
| `cash.drawn_from_bank`: bank cash brought to the office, so there is cash to lend | 1200 | 1000 |

`charge.loan_application` stays for a charge taken when an application is made. Loans do not use it.

Every posting uses a versioned template through `ledger.post_template_locked`, in the command's own transaction, after all the accounts it touches are locked in one sorted call. Entry keys come from the loan (`loan:{id}:…`), so a retry returns the first entry. A posting that would take a never-below-zero account below zero is refused and nothing is written. Entries are never edited or deleted: a correction is `ledger.post_reversal_locked`, which mirrors an entry once. Narratives carry the loan number and date, never a name.

Amounts are whole kobo. **Rounding:** interest = `floor(principal × rate_bp / 10000)`; instalment principal and interest are the floor of each total divided by the number of instalments, the last instalment taking the remainder; interest is recognised as `earned(paid) = floor(paid × interest / total)`, so each repayment recognises `earned(after) − earned(before)` and a fully repaid loan has recognised exactly the whole interest. The multiplication uses `numeric`.

## The worked loan

₦100,000 borrowed at 10% flat, four instalments, charge ₦2,000. In kobo: principal `10,000,000`, interest `1,000,000`, total `11,000,000`, instalment `2,750,000` (principal `2,500,000`, interest `250,000`), charge `200,000`.

| Event, and when it is recognised | Debit | Credit | Kobo | Template | Reversal |
|---|---|---|---|---|---|
| **Disbursement**: when the cash is handed over and recorded (not at approval) | 1300 | 1200 | 10,000,000 | `loan.disbursed_cash` | mirror; only while no repayment stands |
| **Interest**: charged at disbursement, not yet earned | 1300 | 2300 | 1,000,000 | `loan.interest_charged` | with the disbursement |
| **Fee (loan charge)**: at disbursement, from the customer's savings; refused if the savings cannot cover it, and then nothing is disbursed | 2100 | 4300 | 200,000 | `charge.loan_disbursement` (new) | with the disbursement (returns it to savings) |
| **Repayment in cash**: when the cash is received | 1200 | 1300 | 2,750,000 | `loan.repaid_cash` | mirror, newest repayment first |
| …from savings or target savings instead (no cash moves) | 2100 or 2110 | 1300 | 2,750,000 | `withdrawal.savings_to_loan` / `withdrawal.target_to_loan` | mirror, newest first |
| **Its split**: interest earned by this repayment, `floor(2,750,000 × 1,000,000 / 11,000,000)`; principal is the rest (`2,500,000`) | 2300 | 4200 | 250,000 | `loan.interest_earned` | with its repayment |
| **Early payoff** after one repayment: everything still owed, `8,250,000`; no rebate | 1200 | 1300 | 8,250,000 | `loan.repaid_cash` | as a repayment |
| …and the rest of the interest | 2300 | 4200 | 750,000 | `loan.interest_earned` | with it |
| **Write-off** after one repayment: the unearned interest first | 2300 | 1300 | 750,000 | `loan.written_off_interest` (new) | mirror, mistakes only |
| …then the unpaid principal | 5400 | 1300 | 7,500,000 | `loan.written_off_principal` (new) | with it |

**Balance check, repaid in full:** 1300 receives `+10,000,000 + 1,000,000 − 11,000,000 = 0`; 2300 `+1,000,000 − 4 × 250,000 = 0`; 4200 `= 1,000,000`; 1200 `−10,000,000 + 11,000,000 = +1,000,000`; with the charge, 2100 falls `200,000` and 4300 rises `200,000`. **Written off after one repayment:** 1300 `11,000,000 − 2,750,000 − 750,000 − 7,500,000 = 0`; 2300 `1,000,000 − 250,000 − 750,000 = 0`.

**An uneven repayment** of `1,000,000` first: `floor(1,000,000 × 1,000,000 / 11,000,000) = 90,909` is interest and `909,091` principal; the kobo left over is recognised by later repayments, the last completing exactly `1,000,000`.

**Overpayment** (above what is owed) is refused. Every reversal needs a second person (`SECOND_PERSON_RULE.md`). **Reversal of a repayment** is newest-first only, so the recognised interest returns to its earlier value with no kobo left over. A disbursement with a standing repayment is not reversible.

## Invariants the money slice must test

1. Each customer's 1300 balance equals the sum over their open loans of `total − paid − written off`.
2. 2300 equals the sum over loans of `interest − earned − interest written off`.
3. For each loan, `paid` equals the standing repayments and the sum paid on its instalments; instalments add up to the total.
4. Every entry records its template version and its loan.

## Acceptance matrix: repayments on a defaulted loan

The worked loan, marked defaulted with nothing paid. Each reversal below is asked by one person and confirmed by another. Amounts in kobo; interest earned so far is `floor(paid × 1,000,000 / 11,000,000)`. The money slice must test every row, in this order.

| # | Command | Paid after | This repayment: interest + principal | Interest earned after | State |
|---|---|---|---|---|---|
| A-1 | repay `1,000,000` | 1,000,000 | 90,909 + 909,091 | 90,909 | `defaulted` |
| A-2 | repay `2,750,000` | 3,750,000 | 250,000 + 2,500,000 | 340,909 | `defaulted` |
| A-3 | repay `500,000` | 4,250,000 | 45,454 + 454,546 | 386,363 | `defaulted` |
| A-4 | repay `6,750,001` | 4,250,000 | refused: more than is owed; nothing posts | 386,363 | `defaulted` |
| A-5 | repay `6,750,000` (all that is owed) | 11,000,000 | 613,637 + 6,136,363 | 1,000,000 | `repaid` |
| A-6 | reverse that repayment | 4,250,000 | mirrored | 386,363 | `defaulted` |
| A-7 | reverse the newest again (A-3) | 3,750,000 | mirrored | 340,909 | `defaulted` |
| A-8 | write off | 3,750,000 | `659,091` unearned interest, then `6,590,909` principal | 340,909 | `written_off` |

After A-8, `1300`: `11,000,000 − 3,750,000 − 659,091 − 6,590,909 = 0`, and `2300`: `1,000,000 − 340,909 − 659,091 = 0`.

Also tested: **A-9**, a part payment on an `active` loan, then marked defaulted, then that payment reversed: still `defaulted`. **A-10**, the same repayment request sent twice on a defaulted loan posts once. **A-11**, two repayments at once that together exceed what is owed: one posts, the other is refused.

## Loan states, and the one event that moves each

An approved application (built in the first slice) is **only approved**: it posts nothing and no loan exists. The money slice adds a loan, created `awaiting_disbursement` from an approved application, with these states. No command takes a state from the request: each checks the current state under the loan's lock.

| From | Event (a command) | To | Posts |
|---|---|---|---|
| (approved application) | open the loan | `awaiting_disbursement` | nothing |
| `awaiting_disbursement` | disburse (cash recorded as handed over) | `active` | principal, interest, charge |
| `awaiting_disbursement` | cancel | `cancelled` | nothing |
| `active` | a repayment leaving something owed | `active` | repayment, interest earned |
| `defaulted` | a repayment leaving something owed [D] | `defaulted` | repayment, interest earned |
| `active`, `defaulted` | a repayment bringing `paid` to the total (early payoff included) | `repaid` | repayment, interest earned |
| `active` | mark defaulted (by hand) | `defaulted` | nothing |
| `defaulted` | correct a default marked by mistake [D] | `active` | nothing |
| `active`, `defaulted` | write off, with a second person (`SECOND_PERSON_RULE.md`) | `written_off` | the two write-off entries |
| `active`, `defaulted`, `repaid` | reverse the newest repayment, with a second person | from `repaid`: `defaulted` if a default mark stands, else `active`; otherwise unchanged [D] | the mirrors |
| `active` with no standing repayment | reverse the disbursement, with a second person | `reversed` | the mirrors |
| `written_off` | reverse the write-off (a mistake), with a second person | as before the write-off | the mirrors |

`repaid`, `written_off`, `reversed` and `cancelled` take no new repayment. Overdue is read from the dates, never stored, and posts nothing.

**Defaulted stays defaulted [D]; no accountant has confirmed it.** A part payment changes what is owed, not the state. Only full settlement moves a defaulted loan on, to `repaid`. Neither a payment nor the reversal of one removes a default, and no rehabilitation after payment is offered.

**A default marked by mistake [D]** is corrected by one command, which returns the loan to `active` and posts nothing. It needs a reason, and **someone other than the person who marked the default**; where nobody else may, the owner alone, with the second factor, recorded as such (`SECOND_PERSON_RULE.md`). It is only for a mistake: repayments since the mark are no ground for it, and they stand unchanged. The database cannot judge whether the mark was a mistake; the second person and the recorded reason are the control. The audit event holds who marked, who corrected and the reason.

| # | Command on a defaulted loan | Expected |
|---|---|---|
| A-12 | another member corrects the default, with a reason | `active`; nothing posts; no balance changes |
| A-13 | the person who marked it tries, where someone else may | refused |
| A-14 | without a reason, or on a loan that is not `defaulted` | refused |
| A-15 | after A-12, the newest repayment is reversed | still `active`; it may be marked defaulted again |
| A-16 | the owner marked it and nobody else may correct it: the owner, with the second factor | `active`; the record says there was no second person |

## A restricted business [D]

No accountant has confirmed this. A restriction stops what people start: disbursement, a repayment recorded by staff, a write-off and every reversal are refused and nothing is written. Loans have no posting the system makes by itself (interest is recognised only as it is repaid), so nothing accrues or waits. What is owed and overdue stays readable, and the daily check still runs.

## Idempotency of each posting

Two keys guard every command. The request's `Idempotency-Key`, unique per member, returns the first answer to a retry and refuses the same key with another body. Each entry's ledger key is derived from the thing it records, so a second attempt under a different request key still cannot post twice; the state check under the lock refuses it first.

| Posting | Ledger entry key |
|---|---|
| Principal | `loan:{loanId}:disbursement:principal` |
| Interest charged | `loan:{loanId}:disbursement:interest` |
| Charge | `loan:{loanId}:disbursement:charge` |
| Repayment (any source) | `loan:repayment:{repaymentId}` |
| Interest earned by it | `loan:repayment:{repaymentId}:interest` |
| Write-off | `loan:{loanId}:write-off:{n}:interest` and `:principal`, `n` counting write-offs of the loan |
| Any reversal | `reversal:{entryId}`; the ledger also allows one reversal per entry |

All the entries of one command, the loan's row changes and its audit event commit in one transaction, or none do.

## Reconciliation to the ledger

`loans.verify_balances()` (read only, run daily by the scheduler, one snapshot per check) records a finding for every difference and changes nothing else. A finding is put right by a reversal and a new entry, never by editing a balance.

| Check | Loan records | Ledger |
|---|---|---|
| R-1, per customer | sum of `total − paid − written off` over open loans | the customer's `1300` balance |
| R-2, per business | sum of `interest − earned − interest written off` | the `2300` balance |
| R-3, per business | sum of interest recognised on standing repayments | net of the `4200` entries the loans posted |
| R-4, per loan | `paid` | standing repayments, their entries, and the instalments' paid amounts |
| R-5, per entry | every entry the loans posted has its loan record, and every standing loan record its entry | entries by source and key |

`ledger.verify_projections()` separately checks each balance against its lines. Manual journal entries on a customer's `1300` or `2100` would break R-1; from reading its function (not from a test), the ledger's manual entry accepts any active account that is not a control account, so the ledger controls change refuses manual entries on accounts a domain posts to.

## What is audited

Every command writes one event in the same transaction: who (the member), when, the action, the loan and the amounts. Decisions also carry their reason: approval, rejection and withdrawal (built), and cancellation, default, the correction of a default, write-off and every reversal (money slice). A refusal the database alone makes is recorded best effort. Names and contact details are never written into events or narratives; a reason is free text typed by a member, so the screens ask for no personal details in it, and the activity record's two-year retention applies.

## For the reviewer: this differs from investments

Loan interest is income **only as it is repaid**, because the owner answered so. Investment interest is an expense **as time passes**, accrued daily (`INVESTMENT_ACCOUNTING_CONTRACT.md`). The two sides of the books are on different bases, which an accountant should confirm.

## Before real books

Period close is required (`PERIOD_CLOSE_CONTRACT.md`): nothing posts into a closed month. A reversal or correction is dated the day it is made and names the month it belongs to.

## What does not exist yet

Account `5400` and the four new templates. A separate ledger controls change adds them to the chart and to existing ledgers and refuses manual entries on accounts a domain posts to. Nothing uses them until this contract is accepted.
