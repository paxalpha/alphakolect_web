# Investment accounting contract

**Accepted as an accounting implementation specification** by the independent reviewer on 24 December 2026 (20:11), at `783a7854`. It is not accountant confirmation and not approval for real money: every **[D]** mark stays, and every money slice goes to the independent reviewer before `main`. The slice itself posts nothing.

**Where each rule comes from.** The owner answered (29 and 30 November 2026): a fixed term, a flat rate, funding by staff from the customer's Collection savings, interest *paid* at maturity, no early withdrawal. Marked **[D]** below: chosen under the owner's delegation; **no accountant has confirmed it**.

## Accounts and templates

| Code | Account | Kind | Never below zero | Per customer | On `main` |
|---|---|---|---|---|---|
| 2100 | Customer savings (Collection) | liability | yes | yes | yes |
| 2120 | Customer investments | liability | yes | yes | yes |
| 2310 | **Accrued interest on investments** [D] | liability | yes | no | **no, new** |
| 5300 | Interest on investments | expense | no | no | yes |

The chart has no account for interest owed but not yet payable. The nearest, `2300 Unearned loan interest`, is money customers owe the business, the opposite of this. `2310` is one account per business, as `2300` is; which investment each kobo belongs to is on the investment's own row.

| Template | Debit | Credit | On `main` |
|---|---|---|---|
| `investment.created` | 2100 | 2120 | yes |
| `investment.interest_accrued` [D] | 5300 | 2310 | **no, new** |
| `investment.interest_matured` [D] | 2310 | 2120 | **no, new** |
| `investment.withdrawn` | 2120 | 2100 | yes |

`investment.interest` (Dr 5300 / Cr 2120), on `main`, posts the whole interest at maturity. This contract does not use it.

Every posting goes through `ledger.post_template_locked`, in the command's own transaction, after its accounts are locked in one sorted call. A posting that would take a never-below-zero account below zero is refused and nothing is written. Entries are never edited or deleted; a correction is `ledger.post_reversal_locked`. No cash moves in any of these.

## Interest: accrued daily, cumulatively [D]

Interest for the term is `I = floor(principal × rate_bp / 10000)`, in `numeric`, fixed at application and copied to the investment. The term is `n` days. Dates are West Africa Time calendar dates (`util.wat_date()`).

- **F**, the funding date, is day 1. The term is the `n` days F to F + n − 1. The **maturity date is M = F + n**.
- At the end of day X, `d = min(X − F + 1, n)` days of the term have passed, and **`floor(I × d / n)` has been recognised**.
- **Each run posts the difference** between that and what the investment has already recognised. A missed run is made good by the next, and day `n` always completes exactly `I`: there is no rounding remainder.

| Moment | d | Recognised in total |
|---|---|---|
| At funding, during day F | 0 | nothing |
| The end of a month, last day L | `min(L − F + 1, n)` | `floor(I × d / n)`, dated L |
| The end of the day before maturity (M − 1) | `n` | `I` |
| Maturity (M or later) | `n` | `I`; nothing further accrues |

The run for day X happens after X has ended, and its entry's effective date is X. **A run that catches up over a month end posts one entry per month end passed, dated that month end, and then one for the latest day**, so a late run never moves expense into the wrong month or year. A difference of zero posts nothing.

**Before real books, period close is required** (`PERIOD_CLOSE_CONTRACT.md`). Once a month is closed, nothing is dated into it: a late accrual posts in the first open month and names the month it belongs to.

## The worked investment, crossing a year end

₦100,001 at 3.33% flat for 90 days, funded 1 December 2026. Principal `10,000,100`; `I = floor(10,000,100 × 333 / 10000) = 333,003`; M is 1 March 2027. Amounts in kobo. Runs are shown at month ends only: daily runs reach the same totals.

| Date | Event | d | Debit | Credit | Kobo | 2310 after |
|---|---|---|---|---|---|---|
| 1 Dec 2026 | Funding | 0 | 2100 | 2120 | 10,000,100 | 0 |
| 31 Dec 2026 | Accrual | 31 | 5300 | 2310 | 114,701 | 114,701 |
| 31 Jan 2027 | Accrual | 62 | 5300 | 2310 | 114,701 | 229,402 |
| 28 Feb 2027 | Accrual | 90 | 5300 | 2310 | 103,601 | 333,003 |
| 1 Mar 2027 | Maturity | 90 | 2310 | 2120 | 333,003 | 0 |
| later | Withdrawal | | 2120 | 2100 | 10,333,103 | 0 |

**Check.** 2310: `114,701 + 114,701 + 103,601 − 333,003 = 0`. 2120: `10,000,100 + 333,003 − 10,333,103 = 0`. 2100 ends `333,003` higher than it began. 5300 holds `333,003`: `114,701` in 2026 and `218,302` in 2027. The first daily run alone would post `floor(333,003 × 1 / 90) = 3,700`.

Until maturity the customer's `2120` balance is the principal alone: accrued interest is the business's liability, not yet the customer's to withdraw.

## States, and the one event that moves each

An approved application is **only approved**: it posts nothing and no investment exists. No command takes a state from the request; each checks the state under the investment's lock.

| From | Event | To | Posts |
|---|---|---|---|
| (approved application) | fund; refused above the Collection balance | `active` | funding |
| `active` | accrue, daily | `active` | the difference, if any |
| `active` | mature, on or after M; accrues to `n` first if a run was missed | `matured` | the move from 2310 to 2120 |
| `matured` | withdraw, whole | `withdrawn` | withdrawal |
| `active` | reverse the funding, with a second person | `reversed` | the mirrors of every standing accrual, newest first, then of the funding |
| `matured` | reverse the maturity, with a second person [D] | `correction_pending` | the mirror of the maturity move |
| `correction_pending` | mature again (a person) [D] | `matured` | the move from 2310 to 2120 |
| `correction_pending` | reverse the funding, with a second person [D] | `reversed` | the mirrors of every standing accrual, newest first, then of the funding |
| `withdrawn` | reverse the withdrawal, with a second person | `matured` | the mirror |

**Reversal rules [D].** Every reversal needs a reason and a second person (`SECOND_PERSON_RULE.md`). Its entries are dated the day it is made; earlier months are not restated. **A maturity can be reversed only while nothing has been withdrawn.** Whoever confirms the reversal of a maturity is neither the person who funded the investment nor the person who made the standing maturity (a scheduled run has no person), except where the owner acts alone because nobody else may. Its accruals stand, since the days did pass. An investment funded by mistake is then put right by reversing its funding, which removes the accruals too. `reversed` is final.

## Correction pending: after a maturity is reversed [D]

No accountant has confirmed this. A reversed maturity does **not** return the investment to `active`: it is already past `M`, so a scheduled run would mature it again at once and undo the correction. It goes to `correction_pending`.

- **The system never touches it.** The list of due maturities holds only `active` investments, and the system's maturity function itself refuses any other state, so a run that listed it before the reversal changes nothing. No accrual is due: all `n` days are already recognised.
- **What the books hold while it waits:** `2120` the principal, `2310` the whole interest `I`. Nothing can be withdrawn.
- **It leaves only by a person's command**, one of two: **mature again** (the same amounts, a new entry), or **reverse the funding** (for an investment that should not exist). Both are dated the day they are made.
- **Who:** members holding `merchant.investments.approve` for the investment's branch, the ones who reversed the maturity included. Both commands require a reason, and reversing the funding needs a second person.
- **Retry:** the same `Idempotency-Key` returns the first answer. Maturing again takes the next maturity key, `investment:{id}:mature:{k}`; each mirror has its `reversal:{entryId}` key.
- **Two at once** (two people, or the two different commands): each locks the investment and then checks its state, so one succeeds and the other is refused because the investment is no longer `correction_pending`; it writes nothing.
- **Waiting ones are visible.** Entering the state records the time, the person and the reason on the investment; leaving it clears the time and keeps the history in the audit record. The daily check lists every waiting investment, oldest first, with the date it has waited since. Waiting is not itself a difference.

| # | Case | Expected |
|---|---|---|
| C-1 | reverse a maturity, then the scheduled run | stays `correction_pending`; nothing posts |
| C-2 | withdraw while it waits | refused |
| C-3 | mature again | `matured`; `2310` falls and `2120` rises by the same amount as the first time |
| C-4 | reverse the funding instead | `reversed`; `2310` and `2120` return to nothing for it, savings are whole |
| C-5 | mature again and reverse the funding at once | exactly one succeeds |
| C-6 | the same request twice | posts once |
| C-7 | the funder or the person who matured it confirms the reversal of the maturity, where someone else may | refused |

## A restricted business [D]

No accountant has confirmed this. A restriction stops **what people start**. It does not stop **the system recognising what is already owed**.

| While a restriction blocks posting | Result |
|---|---|
| Funding, withdrawal, the staff maturity command, mature again, every reversal | refused; nothing is written |
| The daily accrual | posts, as for any business |
| Maturity by the scheduled run | posts, as for any business: `2310` moves to `2120`, and the customer cannot withdraw until the restriction is lifted |

So the books of a restricted business show the whole liability on its date, and nothing waits for the restriction to lift. This **replaces P11-24** (maturity deferred whole) and, for investment accrual and maturity, the cross-phase rule that a restricted business's scheduled money movement is deferred: there is no `deferred_restricted` outcome. An investment already in `correction_pending` needs a person's command, so it waits.

A run missed for any other reason (the scheduler was down, a failure) still catches up by the rule above.

**Not offered:** early or part withdrawal, top-up, rollover, periodic payment of interest, penalties.

## Idempotency

The request's `Idempotency-Key`, unique per member, returns the first answer to a retry. Each entry's key is derived from what it records, so a repeat under another key, or two runs at once, cannot post twice. The entries, the investment's row and the audit event commit together or not at all.

| Posting | Ledger entry key |
|---|---|
| Funding | `investment:{id}:fund` |
| Accrual reaching day d | `investment:{id}:accrual:{d}` |
| Maturity | `investment:{id}:mature:{k}`, `k` counting maturities of this investment |
| Withdrawal | `investment:{id}:withdraw:{k}`, `k` counting its withdrawals |
| Any reversal | `reversal:{entryId}`; the ledger also allows one reversal per entry |

## Reconciliation to the ledger

A read-only daily check records a finding for every difference and changes nothing else. "Recognised" is the total on the investment's row.

| Check | Investment records | Ledger |
|---|---|---|
| I-1, per customer | principal of `active` and `correction_pending`, plus principal and interest of `matured` | the customer's `2120` balance |
| I-2, per business | recognised on `active` and `correction_pending` | the `2310` balance |
| I-3, per business | recognised on `active`, `correction_pending`, `matured` and `withdrawn` | net of the `5300` entries investments posted |
| I-4, per investment | recognised is `floor(I × d / n)` for the last day it reached. An `active` one has reached yesterday, or the last day of its term once that has passed (an older day is a missed run), and one still `active` after the day `M` is a missed maturity; restricted business or not | the investment's standing accrual entries |
| I-5, per entry | every entry investments posted has its investment, and each state has exactly the entries it implies | entries by source and key |

`ledger.verify_projections()` separately checks each balance against its lines. A manual journal entry on `2100`, `2120` or `2310` would break these checks; refusing them is the separate ledger controls change.

## What is audited

Who, when, the action, the investment and the amounts, in the command's own transaction. A scheduled run is recorded as the system's, not a person's. Approval, rejection, withdrawal of an application (built), maturing again and every reversal carry a reason. A reason is free text typed by a member; the activity record's two-year retention applies. No name goes into an event or a narrative.

## For the reviewer: this differs from loans

Investment interest is an expense **as time passes**. Loan interest is income **only as it is repaid**, because the owner answered so (`LOAN_ACCOUNTING_CONTRACT.md`). A business therefore records what it owes customers sooner than what customers owe it: the cautious direction, but two bases in one set of books, which an accountant should confirm.
