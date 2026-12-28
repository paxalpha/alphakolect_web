# A second person for the sensitive commands

**Accepted as an accounting implementation specification** by the independent reviewer on 24 December 2026 (20:11), at `783a7854`. It is not accountant confirmation and not approval for real money: every **[D]** mark stays, and every money slice goes to the independent reviewer before `main`. The loan, investment and period close contracts refer to this rule; it is built with them. Marked **[D]**: chosen under the owner's delegation; **no accountant has confirmed it**.

## Which commands [D]

**Every reversal of a loan or investment posting**, so that no one person can undo a record of money, and besides them a write-off and the reopening of a month.

| Command | Who may ask or confirm | Besides the one who asked, may not confirm |
|---|---|---|
| Write off a loan | members who may write off, for the loan's branch | |
| Reverse a loan disbursement, repayment or write-off | members who may reverse it, for the loan's branch | |
| Reverse an investment's maturity | members holding `merchant.investments.approve` for its branch | the person who funded it; the person who made the standing maturity |
| Reverse an investment's funding or withdrawal | the same | |
| Reopen a month | the owner asks; a member the owner has allowed to confirm reopenings confirms (a new permission the owner can give) | |
| Undo an approved collection [D] | members who may approve hand-ins, for the customer's branch | the person who approved the hand-in |
| Undo a withdrawal or a move to target savings [D] | members who may pay withdrawals, for the customer's branch | the person who made it |

## How [D]

1. One person **asks**, with a reason. The request records who, when, the reason and the amounts. It posts nothing and changes no state. One request at most waits for each loan, investment or month; the one who asked, or the owner, can withdraw it.
2. **Someone else confirms.** The command then checks every condition of its contract again, under the lock, and posts. If the amounts are no longer those of the request, it is refused and must be asked again. Interest the daily run has accrued since the request is not such a change: reversing a funding takes every standing accrual.

The request and the confirmation each take their own `Idempotency-Key`. A restricted business is refused both.

## Correcting a default marked by mistake [D]

This is one command, not a request: the person who marked the default counts as the first person, and whoever corrects it is someone else who may mark a default for the loan's branch. The reason is required.

## A business with nobody else [D]

If no two different people can be found, one to ask and one to confirm, as the table allows, **the owner does it alone**, with the second factor, even where the table would exclude the owner, or the owner marked the default being corrected. **The activity record says there was no second person.** The database decides this when the command runs; no request can claim it.

## What is audited

The request and the confirmation each write an event in their own transaction, and the confirmation's names both people. The owner acting alone writes one that says there was no second person.

## To be tested when built

| # | Case | Expected |
|---|---|---|
| S-1 | the one who asked confirms | refused |
| S-2 | two people | posts once; the record names both |
| S-3 | nobody else may: the owner, with the second factor | posts; the record says there was no second person |
| S-4 | the same without the second factor | refused |
| S-5 | someone else may, and the owner tries to do it alone | refused |
| S-6 | the amounts change between asking and confirming (a repayment before a write-off is confirmed) | refused; nothing posts |
| S-7 | two confirmations at once | exactly one posts |
| S-8 | the owner marked a default and nobody else may correct it: the owner, with the second factor | the loan is `active`; the record says there was no second person |
| S-9 | each reversal (disbursement, repayment, write-off, funding, maturity, withdrawal) tried by one person, where someone else may | refused; nothing posts |
| S-10 | a repayment is recorded between asking to reverse the newest one and confirming | refused: it is no longer the newest |
| S-11 | a daily accrual posts between asking to reverse a funding and confirming | posts; that accrual is reversed too |

## Undoing a savings record [D]

Added under the owner's delegation; **no accountant has confirmed it**. It is the correcting entry of rule 11.1 and of the owner's answer Q6 (25 October 2026). The mirror of each entry is posted, for the whole amount, dated the day it is confirmed; nothing is edited or deleted, and the record keeps its status (the lists say when it was undone).

- Refused, changing nothing: savings, target savings or office cash would go below zero; it was undone already; the customer is removed or deactivated; or it is the collection that opened a cycle while others of that cycle stand (that one carries the cycle's days and, for a first-contribution package, the fee).
- A cycle with nothing left standing is set aside, so the collection entered anew opens a cycle and pays its fee.
- Not covered: part amounts, missing agent cash, loans, payments.

