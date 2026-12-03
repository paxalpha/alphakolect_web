# Request to P6's owner (or the reviewer): confirm the posting of a loan charge taken at disbursement

**From:** the P11 lane (loans and investments), PR #15. **Prepared:** 4 December 2026. **Status: NOT ANSWERED.** This document is
self-contained: everything needed to answer it is below. P11's loan-charge leg is **not built** until it is answered.

## 1. The situation

The owner decided (30 November 2026, Mayowa Edward Fadahunsi) that a loan package may carry a **loan charge**, and that it is
**taken from the customer's Collection wallet when the loan is handed over** (not out of the cash, and not at application). If
the wallet holds less than the charge, the loan is not handed over until it does. Nothing else about the charge changes.

P11 intends to post it inside the same database transaction as the disbursement, using P6's existing template and posting core,
and to add **no** account or template of its own.

| | |
|---|---|
| Posting | `charge.loan_application` (version 1) |
| Debit | `2100` Customer savings, the customer's sub-account |
| Credit | `4300` Loan application charges |
| Amount | the loan's charge, in kobo; posted only if above zero |
| When | in `disburse_loan`, with `loan.disbursed_cash` (Dr `1300` / Cr `1200`) and `loan.interest_charged` (Dr `1300` / Cr `2300`) |

## 2. Evidence on `main` (`031e4db138c6955d16a17b27998c5dc54a26eb10`)

Paths are under `packages/db/prisma/migrations/` unless stated. Read by P11; please verify.

| Fact | File and line |
|---|---|
| Account `2100`: merchant ledger, liability, **non-negative = true**, per customer, "a customer's collection savings" | `20261023000100_ledger_core/migration.sql` line 69 |
| Account `4300`: revenue, non-negative = false, not per subject, "charges for loan applications" | same file, line 81 |
| Template `charge.loan_application`: description "A loan application charge taken from the customer's savings"; lines debit `2100` (customer) / credit `4300` | same file, lines 119 to 120 |
| A ledger's system accounts copy the chart's `non_negative` | same file, lines 198 to 200 |
| A customer sub-account inherits its control account's `non_negative` | `20261023000200_ledger_posting/migration.sql` lines 391 to 395 |
| Templates are versioned: `version` defaults to 1, one active version per code, entries record theirs | `20261025000100_ledger_review/migration.sql` lines 15, 20, 52 to 55 |
| The non-negative rule: a posting that would take such an account below zero returns `insufficient_balance` and writes nothing | `20261027000300_savings_review/migration.sql` lines 121 to 129 (the locked posting core) |
| The template entry point that takes already-held projections | same file, line 220 (`ledger.post_template_locked`) |
| Reversal as a mirrored entry on the same core | same file, line 269 (`ledger.post_reversal_locked`) |
| An entry is reversed at most once | `20261023000100_ledger_core/migration.sql` lines 47 to 48 |
| Tests: savings never go below zero; a reversal that would take a non-negative account below zero is refused; every merchant template posts and balances | `packages/db/test/ledger.test.ts` lines 469 to 478, 673 to 684, and from line 702 |

**What the evidence does not show:** that the template, named and described for an *application* charge, is the intended mapping for
a charge taken at *disbursement*; no test posts it in that circumstance, because loans do not exist yet.

## 3. Behaviour P11 relies on

1. **Non-negative:** if the customer's `2100` balance is below the charge, the posting returns `insufficient_balance`; P11 then rolls
   back the **whole** disbursement (principal, interest and charge): nothing is written.
2. **Reversal:** a mistaken disbursement is reversed by P11's own command, which reverses each of its entries with
   `ledger.post_reversal_locked`. Reversing the charge is Dr `4300` / Cr `2100` (the mirror): it returns the amount to the
   customer's wallet. `4300` is not non-negative and `2100` rises, so the mirror is not refused by the non-negative rule.
3. **Idempotency:** the entry key is `loan:{loanId}:disburse:charge`; a repeat returns the existing entry.

## 4. The questions: answer each **yes**, **no**, or **change**

For **no** or **change**, please say what must change and the migration order.

| # | Question | Answer (yes / no / change) | Note |
|---|---|---|---|
| C-1 | `2100` is the correct account to **debit** for a loan charge taken from the customer's Collection wallet |  |  |
| C-2 | `4300` is the correct account to **credit** for a loan charge taken at disbursement (its approved wording is "charges for loan applications") |  |  |
| C-3 | Template `charge.loan_application` **version 1**, active and unchanged, is the intended mapping for a charge taken at disbursement; **no new template or version** is needed |  |  |
| C-4 | The **non-negative behaviour** of `2100` is the intended refusal for an uncovered charge, with nothing written and no other ledger change needed |  |  |
| C-5 | The **reversal** in §3 item 2, by P11's own command through `ledger.post_reversal_locked`, is correct |  |  |
| C-6 | No new account, template or migration is needed in P6's objects |  |  |

**Answered by:** ______________________  **Role:** ______________________  **Date:** ______________________

## 5. What happens on each answer

- **All yes:** P11's charge leg may be built, with the tests of its plan (§9 and §29.3), once the rest of its entry conditions are met.
- **Any no or change:** the charge leg stays unbuilt; P11 revises its plan and asks again. A zero-charge disbursement is unaffected.
