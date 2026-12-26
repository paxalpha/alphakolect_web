# Period close contract

**Accepted as an accounting implementation specification** by the independent reviewer on 24 December 2026 (20:11), at `783a7854`. It is not accountant confirmation and not approval for real money: every **[D]** mark stays, and every money slice goes to the independent reviewer before `main`. It is its own slice, reviewed by itself. Marked **[D]**: chosen under the owner's delegation; **no accountant has confirmed it**.

## The gate

**The ledger is not used as any business's real books until period close is built, reviewed and accepted.** Until then historical month-end posting (a late accrual run dating an entry into an earlier month) is acceptable because all data is synthetic.

## Months

A month is a calendar month in West Africa Time, per business ledger. It is `open` or `closed`. Months are closed in order, oldest first [D].

## Close

Only the owner, with the second factor; the permission is not grantable. A month closes only when:

- it has ended;
- every earlier month is closed;
- **every accrual is recognised through its last day**: each investment that had term days in the month has recognised `floor(I × d / n)` for that day, or has been reversed (`INVESTMENT_ACCOUNTING_CONTRACT.md`).

If an accrual is behind, the close is refused and names what is behind; it posts nothing itself.

## What a closed month refuses

**Nothing posts into it.** The rule is in the ledger's own posting core, by effective date, so no domain, template, reversal, manual entry or opening balance can pass it. The refusal has its own outcome. Closing and posting are ordered by a lock on the month, so an entry cannot slip in while it closes.

## Late accruals and corrections

Nothing is dated into a closed month, so its figures do not change. Several months may be open at once.

- **Every reversal and correction is dated the day it is made** [D] and **names the month it belongs to**: the month of the entry it reverses or corrects, closed or not.
- **Only a late accrual goes to the first open month** [D]: one that should have fallen in a closed month is dated the first day of the first open month, and names the month it should have fallen in.

This replaces, for a closed month only, the investment contract's rule that a catch-up run dates an entry at each month end passed.

## Reopen

Only the **latest** closed month, only when the owner asks, with a reason, and with a second person (`SECOND_PERSON_RULE.md`). An earlier month is reached by reopening the later ones first, one at a time. Close and reopen each write an audit event in their own transaction (who, when, which month, the reason for a reopen). A reopened month must pass the close conditions again.

## To be tested when built

Posting into a closed month by each path (template, reversal, manual, opening balance, scheduled run) is refused; close with an accrual behind is refused; close and post at once; reopen of a month that is not the latest is refused; a non-owner who closes, or asks to reopen, is refused; the second-person cases of `SECOND_PERSON_RULE.md`; a late accrual lands in the first open month with the month it belongs to; with two months open, a reversal of an entry of a closed month is dated the day it is made, not in the first open month, and names the reversed entry's month.

## Not part of this

Year-end closing entries and the transfer of results to retained earnings.
