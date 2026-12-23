# Loan accounting contract

**For the independent reviewer. No money code is written until this is accepted.** The first loan slice (products and applications) posts nothing.

Sources: the owner's answers of 29 and 30 November 2026 (flat interest; the loan charge taken from the customer's Collection wallet; interest counted as income as it is repaid; early settlement owes all the interest; an overpayment is refused; write-off allowed, with its own permission and a "Bad debts" account), the ledger on `main`, and `docs/business/BUSINESS_RULES.md` 8.1 to 8.3 and 11.1. Wallet and bank payouts, and repayment from a customer's Live wallet, are paused and out of this contract.

## Accounts and how postings are made

| Code | Account | Kind | Never below zero | Per customer |
|---|---|---|---|---|
| 1200 | Cash at office | asset | yes | no |
| 1300 | Customer loans (the Loan wallet: what is still owed) | asset | yes | yes |
| 2100 / 2110 | Customer savings / target savings | liability | yes | yes |
| 2300 | Unearned loan interest | liability | yes | no |
| 4200 | Loan interest income | revenue | no | no |
| 4300 | Loan application charges | revenue | no | no |
| 5400 | **Bad debts (new)** | expense | no | no |

Every posting uses a versioned template through `ledger.post_template_locked`, in the command's own transaction, after all the accounts it touches are locked in one sorted call. Entry keys come from the loan (`loan:{id}:…`), so a retry returns the first entry. A posting that would take a never-below-zero account below zero is refused and nothing is written. Entries are never edited or deleted: a correction is `ledger.post_reversal_locked`, which mirrors an entry once. Narratives carry the loan number and date, never a name.

Amounts are whole kobo. **Rounding:** interest = `floor(principal × rate_bp / 10000)`; instalment principal and interest are the floor of each total divided by the number of instalments, the last instalment taking the remainder; interest is recognised as `earned(paid) = floor(paid × interest / total)`, so each repayment recognises `earned(after) − earned(before)` and a fully repaid loan has recognised exactly the whole interest. The multiplication uses `numeric`.

## The worked loan

₦100,000 borrowed at 10% flat, four instalments, charge ₦2,000. In kobo: principal `10,000,000`, interest `1,000,000`, total `11,000,000`, instalment `2,750,000` (principal `2,500,000`, interest `250,000`), charge `200,000`.

| Event, and when it is recognised | Debit | Credit | Kobo | Template | Reversal |
|---|---|---|---|---|---|
| **Disbursement**: when the cash is handed over and recorded (not at approval) | 1300 | 1200 | 10,000,000 | `loan.disbursed_cash` | mirror; only while no repayment stands |
| **Interest**: charged at disbursement, not yet earned | 1300 | 2300 | 1,000,000 | `loan.interest_charged` | with the disbursement |
| **Fee (loan charge)**: at disbursement, from the customer's savings; refused if the savings cannot cover it, and then nothing is disbursed | 2100 | 4300 | 200,000 | `charge.loan_application` | with the disbursement (returns it to savings) |
| **Repayment in cash**: when the cash is received | 1200 | 1300 | 2,750,000 | `loan.repaid_cash` | mirror, newest repayment first |
| …from savings or target savings instead (no cash moves) | 2100 or 2110 | 1300 | 2,750,000 | `withdrawal.savings_to_loan` / `withdrawal.target_to_loan` | mirror, newest first |
| **Its split**: interest earned by this repayment, `floor(2,750,000 × 1,000,000 / 11,000,000)`; principal is the rest (`2,500,000`) | 2300 | 4200 | 250,000 | `loan.interest_earned` | with its repayment |
| **Early payoff** after one repayment: everything still owed, `8,250,000`; no rebate | 1200 | 1300 | 8,250,000 | `loan.repaid_cash` | as a repayment |
| …and the rest of the interest | 2300 | 4200 | 750,000 | `loan.interest_earned` | with it |
| **Write-off** after one repayment: the unearned interest first | 2300 | 1300 | 750,000 | `loan.written_off_interest` (new) | mirror, mistakes only |
| …then the unpaid principal | 5400 | 1300 | 7,500,000 | `loan.written_off_principal` (new) | with it |

**Balance check, repaid in full:** 1300 receives `+10,000,000 + 1,000,000 − 11,000,000 = 0`; 2300 `+1,000,000 − 4 × 250,000 = 0`; 4200 `= 1,000,000`; 1200 `−10,000,000 + 11,000,000 = +1,000,000`; with the charge, 2100 falls `200,000` and 4300 rises `200,000`. **Written off after one repayment:** 1300 `11,000,000 − 2,750,000 − 750,000 − 7,500,000 = 0`; 2300 `1,000,000 − 250,000 − 750,000 = 0`.

**An uneven repayment** of `1,000,000` first: `floor(1,000,000 × 1,000,000 / 11,000,000) = 90,909` is interest and `909,091` principal; the kobo left over is recognised by later repayments, the last completing exactly `1,000,000`.

**Overpayment** (above what is owed) is refused. **Reversal of a repayment** is newest-first only, so the recognised interest returns to its earlier value with no kobo left over. A disbursement with a standing repayment is not reversible.

## Invariants the money slice must test

1. Each customer's 1300 balance equals the sum over their open loans of `total − paid − written off`.
2. 2300 equals the sum over loans of `interest − earned − interest written off`.
3. For each loan, `paid` equals the standing repayments and the sum paid on its instalments; instalments add up to the total.
4. Every entry records its template version and its loan.

## What does not exist yet, and needs its owner

- `5400` and the two write-off templates: the ledger's (a forward migration adding them to the chart and to existing ledgers); the account's wording also needs the accountant.
- Cash at office (`1200`) is fed only by approved remittances: a business that lends from its bank cash has no template from `1000` to `1200` yet (`cash.drawn_from_bank`, proposed, the ledger's to add).
- The ledger's owner is asked to confirm that `charge.loan_application` (Dr 2100 / Cr 4300), worded for an application charge, is right for a charge taken at disbursement.
