# AlphaKolect: Loans and Investments — what we still need you to decide

**For:** the owner of AlphaKolect
**Prepared:** 28 November 2026
**Status: ANSWERED.** The selections and sign-off below are recorded in the [P11 owner decision register](../architecture/P11_OWNER_DECISION_REGISTER.md). The [signed Q4 clarification](P11_OWNER_Q4_CLARIFICATION.md) governs the loan charge.
**Why:** The next stage builds loans (application, approval, handing over the money, the repayment schedule, repayments)
and investments. Your signed rules already settle the main shape: loans, applications, approvals and repayments are in
scope (rule 8.1); a repayment from a customer's Live wallet reduces the wallet, increases the business's wallet and
reduces the loan balance owed (8.2); a repayment can also come from a withdrawal out of the Collection or Target Savings
wallet (8.3, 7.2); a mistake is corrected by a visible reversing entry, never a deletion (11.1); and you answered on the
ledger form that loan interest is recorded as *unearned* when the loan is given and counts as income as it is repaid
(P6, Q3). The questions below are what is still open. **"Not sure" is a fine answer.**

**Payouts stay off.** Sending money out of a Live wallet to a customer's wallet or bank account is switched off and cannot
be switched on in production until a separate approval of yours (the payments plan, P9-22). Everything below about
"handing over the loan" is therefore **the record and the books of it**; in this stage the money is handed over in
cash, and the system records that it was.

**Repaying from a customer's Live wallet (rule 8.2) is not part of this stage.** Customer Live wallets stay switched off
until the custody and regulation question (OPEN-12) is settled in writing, so this stage records repayments in cash and from
the Collection or Target Savings wallet. The Live-wallet repayment is built after that, and the books for it are ready.

**Answered by:** Mayowa Edward Fadahunsi **Date:** 29th of November, 2026

---

## Part A — Loans

## Q1. How is the loan handed over?

- ☐ **Cash only for now: the business hands the customer the cash and the system records it; handing over by wallet or
  bank transfer is designed and recorded but refused until payouts are approved** *(Our suggestion: it is the only way
  that needs no payout, and the books for the others are ready.)* - I choose this
- ☐ Cash, and also by wallet or bank transfer as soon as payouts are approved
- ☐ Other: ______
- ☐ Not sure

## Q2. How is the interest worked out?

The old system took the interest as a flat percentage of the amount borrowed, once, for the whole loan (₦100,000 at
10% is ₦10,000 interest, so ₦110,000 to repay), though one screen worked it out differently, per month.

- ☐ **A flat percentage of the amount borrowed, for the whole loan, fixed when the loan is approved and never
  recalculated** *(Our suggestion: it is what the old system did when it created a loan, and it is what your ledger
  answer (₦110 = ₦100 + ₦10) assumes.)* - I choose this
- ☐ A flat amount set by the loan package
- ☐ Other: ______
- ☐ Not sure

## Q3. When a customer repays, how much of it counts as interest?

You decided that interest counts as income as it is repaid. If a customer repays ₦11,000 on a ₦110,000 loan carrying
₦10,000 interest:

- ☐ **In proportion: each repayment counts as interest by the same share the interest has in the whole amount (here one
  eleventh, ₦1,000), to the kobo, and the last repayment takes whatever is left** *(Our suggestion: it is fair and
  needs no choice between principal and interest.)* -  I choose this
- ☐ Interest first: repayments count as interest until all the interest is earned
- ☐ Principal first: interest counts only once the amount borrowed is repaid
- ☐ Other: ______
- ☐ Not sure

## Q4. The loan charge (the old system's "package loan charges")

The old system took a loan charge out of the customer's Collection wallet when the loan was created.

- ☐ **A charge set on the loan package, taken from the customer's Collection wallet when the loan is handed over; if the
  wallet does not hold enough, the loan is not handed over until it does** *(Our suggestion: it matches the old system
  and the "Loan application charges" income account you approved.)* - I choose this
- ☐ The charge is taken out of the cash handed over (the customer receives less)
- ☐ No loan charge
- ☐ Other: ______
- ☐ Not sure

## Q5. The repayment schedule

- ☐ **Each loan package sets the repayment frequency (daily, weekly or monthly) and the number of repayments; the
  total to repay is divided into equal instalments, any odd kobo in the last one** *(Our suggestion: it gives each
  customer a clear schedule and the business a clear "overdue".)* - I choose this
- ☐ One due date at the end only (as the old system did)
- ☐ Other: ______
- ☐ Not sure

## Q6. How many loans at once?

The old system allowed one running loan per customer account.

- ☐ **One running loan per customer; a new one only when the last is fully repaid** *(Our suggestion: as before.)* - I choose this
- ☐ Several at once
- ☐ Not sure

## Q7. Who applies, who approves, who hands over the money?

- ☐ **Three separate permissions the owner grants as wished: *apply* (staff apply on a customer's behalf), *approve or
  reject*, and *hand over the money*. One person may hold more than one if the owner grants them** *(Our suggestion: like
  withdrawals, you decide how strict each business is. Customers apply through staff for now; applying from the customer
  app comes later.)* - I choose this
- ☐ The person who approves can never be the person who hands over the money (always two people)
- ☐ Other: ______
- ☐ Not sure

## Q8. Who records a repayment paid in cash?

- ☐ **Staff with the repayment permission record cash repayments at the office; agents do not (rule 3 says agents record
  collections only)** *(Our suggestion: it keeps rule 3 as you signed it. Agents collecting loan repayments in the field
  can be added later if you want it.)* - I choose this
- ☐ Agents may also record a customer's loan repayment, confirmed by the business like a collection
- ☐ Other: ______
- ☐ Not sure

## Q9. Repaying early, and paying too much

- ☐ **A customer may settle early but still owes the whole interest (no discount); a repayment above what is owed is
  refused** *(Our suggestion: the simplest, and it never creates money that belongs to nobody.)* - I choose this
- ☐ Early settlement earns a discount on the interest (you set how)
- ☐ Other: ______
- ☐ Not sure

## Q10. Late payments, defaults and write-offs

- ☐ **No late penalty for now. The system shows which instalments are overdue. Staff may mark a loan *defaulted* by
  hand. Writing a loan off (giving up on the balance) is a separate permission, recorded as a visible entry against a new
  "Bad debts" expense account that your accountant approves** *(Our suggestion: the old system had a "Defaulted" status
  and nothing else; a write-off needs a new account the chart does not have.)* - I choose this
- ☐ A late penalty (you set how it is worked out)
- ☐ No write-off at all for now
- ☐ Other: ______
- ☐ Not sure

## Part B — Investments

## Q11. What is an investment?

The old system had investment packages with a rate and a duration in days, applications, and transactions (deposit,
interest, withdrawal) — and no investment has ever been made.

- ☐ **A fixed-term investment: the customer puts an amount from their Collection wallet into an investment package for its
  term at its flat rate; the interest is recorded when the investment matures; at maturity the amount and interest wait
  in the customer's investment record until staff move them back to the Collection wallet, from where the customer
  withdraws as usual** *(Our suggestion: it is the smallest design that matches your ledger answers (investment
  created, interest, withdrawn) and needs no money to move out of a Live wallet.)* - I choose this
- ☐ Also allow topping up an investment before it matures
- ☐ Other: ______
- ☐ Not sure

## Q12. Withdrawing before maturity

- ☐ **Not allowed; the investment is withdrawn at maturity** *(Our suggestion: no early-withdrawal rule has been given.)* - I choose this
- ☐ Allowed, with no interest
- ☐ Allowed, with a penalty (you set how)
- ☐ Other: ______
- ☐ Not sure

## Q13. Who funds and who approves?

- ☐ **Staff apply on the customer's behalf, and staff with the approval permission fund it (taking the amount from the
  customer's Collection wallet); the customer cannot invest more than the Collection wallet holds** *(Our suggestion:
  the same shape as loans and as withdrawals.)* - I choose this
- ☐ The customer invests from their own app
- ☐ Other: ______
- ☐ Not sure

## Part C — Permissions

## Q14. The permissions

We will ask you to approve the wording of each new permission, in the form you used for savings, before it exists. They
are proposed as: **view loans · manage loan packages · apply for a loan · approve or reject a loan · hand over a loan ·
record or reverse a repayment · write a loan off · view investments · manage investment packages · approve or fund an
investment · withdraw a matured investment.**

- ☐ **All can be given to staff by the business owner, none to agents, as with the savings permissions** *(Our suggestion.)* - I choose this
- ☐ Some are only for you (the platform), the rest for businesses: ______
- ☐ Other: ______
- ☐ Not sure

---

## Your sign-off

- ☐ **All suggestions are accepted.** - Yes all are accepted
- ☐ **Accepted except** (write the question numbers and what should change):

> Answer:
