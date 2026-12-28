# How AlphaKolect records money: questions for an accountant

**No accountant has confirmed anything in this document, or anything the software does.** Please answer each question
with yes, no, or what you would change.

It describes first release candidate 4 (28 December 2026): what the development line (`dev`) holds, and undoing an
approved collection, a withdrawal or a move (sections 1 and 3), which `dev` does not hold yet. Payments by
bank or wallet, loans and investments are not covered.

**Who chose each thing** is marked:

- **[Owner]**: the owner of AlphaKolect answered it in writing (25 October 2026, or earlier business rules).
- **[Delegated]**: chosen under the owner's delegation; the owner did not answer it.
- **[Design]**: taken while building; never put to the owner.

**Accounts used** (each business has its own books):

| Account | Kind | What it holds |
|---|---|---|
| Cash with agents (1210), one for each agent | Asset | Cash an agent has collected and not handed in |
| Cash at office (1200) | Asset | Cash handed in and not yet paid out or banked |
| Collections awaiting approval (2190) | Liability | Cash agents recorded that the business has not approved |
| Customer savings (2100), one for each customer | Liability | What the business owes the customer |
| Customer target savings (2110), one for each customer | Liability | Savings put aside towards a goal |
| Fees: first contribution (4100) and commission (4110) | Income | The business's savings fees |
| Opening balances (3200) | Equity | The other side of balances brought in from before |

Amounts are in naira, kept to the kobo. A balance in savings or cash can never go below zero. Every entry is dated by
the day in Lagos on which it is made **[Design]**. A posted entry is never edited or deleted **[Owner]**.

---

## 1. Collections and hand-ins

An agent records each customer's cash on a phone. Nothing is added to the customer's savings yet. The agent hands the
cash to the office; a person the business allows ticks the collections it covers and types the cash counted. The cash
must equal the ticked total exactly. Collections left out stay waiting until a later hand-in or cancellation
**[Owner]**. There is no entry for "cash short": the agent's account simply still holds it **[Delegated]**.

A collection recorded by mistake can be cancelled with a reason **before** approval; its entry is reversed **[Owner]**.

**Example.** An agent records ₦1,000 from Customer A, then hands it in.

| Step | Debit | Credit |
|---|---|---|
| Recorded | Cash with agents ₦1,000 | Collections awaiting approval ₦1,000 |
| Approved | Cash at office ₦1,000 | Cash with agents ₦1,000 |
| Approved | Collections awaiting approval ₦1,000 | Customer savings (A) ₦1,000 |
| Cancelled instead | Collections awaiting approval ₦1,000 | Cash with agents ₦1,000 |

**After** approval a mistake is corrected by undoing the collection, never by editing it **[Owner]**. One person asks and
gives a reason; a second person confirms, and it may not be whoever approved the hand-in **[Delegated]**. The owner may
act alone only when nobody else could, and the record says so **[Delegated]**. Each entry is made again the other way
round, for the whole amount, dated the day it is confirmed; earlier days are not restated **[Delegated]**.

| Undoing the ₦1,000 above | Debit | Credit |
|---|---|---|
| The fee, if one was taken | Fees | Customer savings (A) |
| The approval | Customer savings (A) ₦1,000 | Collections awaiting approval ₦1,000 |
| The approval | Cash with agents ₦1,000 | Cash at office ₦1,000 |
| The recording | Collections awaiting approval ₦1,000 | Cash with agents ₦1,000 |

**This corrects the books only; no cash moves.** It is right when the cash was never received, or has been given back to
the customer. It is refused if savings or office cash would go below zero, and for the collection that opened a savings
cycle while others of that cycle stand. Part of an amount cannot be undone. Cash an agent collected and lost has no entry
of its own.

> **Question 1.** Is this the right way to record collections and hand-ins, and to undo an approved collection?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 2. The savings fee, and when it becomes income

Each savings package has one kind of fee **[Owner]**. A savings cycle is 31 days and starts with the customer's first
collection; the next starts with the first collection after it ends **[Owner]**.

- **First-contribution fee:** on a fixed-amount package, one day's amount out of the cycle's first collection, even if
  that collection covers several days; on a flexible package, the whole first collection **[Owner]**.
- **Percentage fee:** a percentage of every collection, rounded **down** to the kobo **[Owner]**.

**The fee becomes income when the hand-in is approved, not when the agent records the cash** **[Delegated]**. The full
collection is credited to savings and the fee is taken out at once, as a separate entry the customer can see. Nothing is
deferred over the 31 days. A cancelled collection earns no fee.

**Example A, first contribution.** Fixed package of ₦1,000 a day; the first collection of a cycle is ₦5,000.

| Step | Debit | Credit |
|---|---|---|
| Approved | Cash at office ₦5,000 | Cash with agents ₦5,000 |
| Approved | Collections awaiting approval ₦5,000 | Customer savings ₦5,000 |
| Fee | Customer savings ₦1,000 | Fees, first contribution ₦1,000 |

**Example B, percentage.** A 2.5% fee on ₦333.35 is ₦8.33375, so ₦8.33 is taken: debit Customer savings ₦8.33, credit
Fees, commission ₦8.33.

> **Question 2.** Is it right to treat the whole fee as income on the day of approval, with nothing deferred?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 3. Withdrawals

One person the business allows records a withdrawal and pays the cash; their sign-in needs a second code, and the
record names them **[Owner]**. No second person approves. No fee is charged **[Design]**. The cash comes from Cash at
office; a withdrawal larger than the savings, or than the office cash in the books, is refused. Money can also be moved
from savings to target savings, and withdrawn from there.

**Example.**

| Step | Debit | Credit |
|---|---|---|
| Withdraw ₦500 from savings | Customer savings ₦500 | Cash at office ₦500 |
| Move ₦300 to target savings | Customer savings ₦300 | Customer target savings ₦300 |
| Withdraw ₦300 from target savings | Customer target savings ₦300 | Cash at office ₦300 |

A withdrawal or a move recorded by mistake is undone in the same way as a collection (section 1): one person asks, a
second confirms, and it may not be whoever recorded it **[Delegated]**. The entry is made again the other way round,
dated the day it is confirmed. **No cash moves:** undoing a withdrawal is right only when the money was not paid out, or
has been given back.

| Undo the ₦500 withdrawal | Debit | Credit |
|---|---|---|
| Dated the day it is confirmed | Cash at office ₦500 | Customer savings ₦500 |

> **Question 3.** Is one person enough for a withdrawal, are these entries right, and is this the right way to undo one?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 4. A removed customer who is owed money after a restore

A business may remove a customer's personal details only when nothing is held or waiting. If the system is later
restored from a backup made before the money was paid out, the books show the money as still held, although it may
already have left. The owner must say which it was **[Delegated]**:

- **Pay it now:** it was not paid before. Cash is handed over.
- **Already paid,** with the day: record it and **hand over no cash**.

**Both make the same entry, dated the day it is recorded, not the day of the earlier payment.** Only the description
differs ("Paid out on 20 December, before a restore; recorded again"). A waiting collection of that customer may still
be approved, with its usual fee.

**Example.** The books show ₦990 held for a removed customer.

| Choice | Debit | Credit | Cash handed over |
|---|---|---|---|
| Pay it now | Customer savings ₦990 | Cash at office ₦990 | ₦990 |
| Already paid on 20 December | Customer savings ₦990 | Cash at office ₦990 | None |

For "already paid", the entry assumes the books' office cash is too high by ₦990. If someone has already corrected the
office cash by a manual entry, or the money was paid from the bank, this entry would be wrong.

> **Question 4.** Is it right to record an earlier payment today, against office cash?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 5. Proof of an earlier payment, and who is claiming

**The software checks neither.** It keeps the amount, the savings account, the choice, the day, who recorded it and
when. It takes no document, note or receipt number. The customer's name and contact details are gone and do not come
back.

A proposed routine, **[Design]** and not enforced by anything:

1. Find who the customer is from the business's own paper or records.
2. For "already paid": find the signed receipt, withdrawal slip or bank record showing amount and date. Without it, do
   not record "already paid".
3. For "pay it now": check identity with a document, check the claim against the passbook or receipts, and have the
   claimant sign for the cash.
4. File the evidence outside the software under the customer reference shown in the address of their page.

**Example.** A claimant says ₦990 was never paid. The passbook shows the balance and no slip shows a payment: the owner
checks their identity, records "pay it now" (debit Customer savings ₦990, credit Cash at office ₦990), and files the
signed slip. If a slip from 20 December is found, the same entry is recorded as "already paid" and nothing is handed
over.

> **Question 5.** Is this routine enough, and how long should the evidence be kept?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 6. The owner alone approves an exceptional payout

For a removed customer, **only the owner** can pay, or approve a waiting collection. There is no second person, because
only the owner holds the permission involved, so nobody else could confirm **[Delegated]**. Each use is in the activity
record with the owner, amount, savings account, choice and day. Elsewhere in the software, some reversals need a second
person; this does not.

**Example.** The owner records the ₦990 payout of section 4 alone: debit Customer savings ₦990, credit Cash at office
₦990. The same person decides, records and may hand over the cash.

> **Question 6.** Is the owner alone acceptable here? If not, what second check should be made outside the software?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 7. Daily reconciliation of agents' cash, savings and the books

**There is no daily close in the software, and nowhere to enter a cash count.** What it offers: each agent sees their
total for the day and what is waiting; a hand-in is accepted only when the cash matches; account statements, a trial
balance, a balance sheet and a profit and loss report can be read at any date. A customer's balance **is** their account
in the books, so savings and books cannot be compared as two separate sources.

A proposed routine, **[Design]**:

1. Each agent's Cash with agents balance equals the collections still waiting, and the agent can show that cash.
2. Count the office cash and compare it with Cash at office.
3. Collections awaiting approval equals the total of all Cash with agents.
4. Compare the total of customer savings with a sample of passbooks or receipts.

**Example.** An agent records three collections of ₦1,000 (no fee yet) and hands in two.

| | Debit total | Credit total |
|---|---|---|
| Recorded, three | Cash with agents ₦3,000 | Awaiting approval ₦3,000 |
| Approved, two | Cash at office ₦2,000; Awaiting approval ₦2,000 | Cash with agents ₦2,000; Customer savings ₦2,000 |
| **At close** | Cash with agents **₦1,000**, office **₦2,000** | Awaiting **₦1,000**, savings **₦2,000** |

If the agent cannot produce the ₦1,000, the software has no entry that writes the shortage off. Cancelling the
collection would make it disappear from the agent's account, so it should not be used for missing cash.

A shortage in **office** cash can be entered by hand (debit an expense account, credit Cash at office).

> **Question 7.** Is this routine enough, and how should missing agent cash be recorded?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________

## 8. Opening balances

For money customers had saved before the business used AlphaKolect, the owner records each customer's balance with a
reason, such as the passbook page. It can be done only on an account that has never had an entry. It records what is
owed and claims no cash **[Delegated]**. The owner then enters the cash actually held, by hand.

**Example.** Customers' passbooks total ₦50,000; the cash counted is ₦45,000.

| Step | Debit | Credit |
|---|---|---|
| Opening balances, by customer | Opening balances ₦50,000 | Customer savings ₦50,000 |
| Cash held, by hand | Cash at office ₦45,000 | Opening balances ₦45,000 |

Opening balances is left with a ₦5,000 debit. That is the part not yet explained; it may be missing cash, but also other
assets or debts not yet entered. A full onboarding reconciliation is needed before real money.

A wrong opening balance can be reversed, if the customer's account still holds at least that amount, and recorded again.

> **Question 8.** Are these entries right, and must the difference be explained before the business starts?
> Yes ☐  No ☐  Change to: ______________________  Name: ______________  Date: ________
