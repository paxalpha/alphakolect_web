# Investment accounting contract

**For the independent reviewer. No money code is written until this is accepted.** The first investment slice (products and applications, with a preview of the return) posts nothing.

Sources: the owner's answers of 29 and 30 November 2026 (fixed term, flat rate, interest at maturity, no early withdrawal; funded by staff from the customer's Collection savings), the P11 plan §5.7 (PR #15, a draft, not approved) and the ledger on `main`.

## Accounts and postings

| Code | Account | Kind | Never below zero | Per customer |
|---|---|---|---|---|
| 2100 | Customer savings (Collection) | liability | yes | yes |
| 2120 | Customer investments | liability | yes | yes |
| 5300 | Interest on investments | expense | no | no |

All three accounts and all three templates exist. Every posting goes through `ledger.post_template_locked` in the command's own transaction, after its accounts are locked in one sorted call. A posting that would take a never-below-zero account below zero is refused and nothing is written. Entries are never edited or deleted: a correction is `ledger.post_reversal_locked`. No cash moves in any of these: money passes between what the business owes the customer in savings and in investments.

**Rounding.** Amounts are whole kobo. Interest = `floor(principal × rate_bp / 10000)`, in `numeric`, fixed when the application is made and copied to the investment. It is posted once, whole, so there is no remainder to carry.

## The worked investment

₦100,001 for 90 days at 3.33% flat: principal `10,000,100`, interest `floor(10,000,100 × 333 / 10000) = 333,003`, total `10,333,103` kobo.

| Event, and when it is recognised | Debit | Credit | Kobo | Template | Entry key | Reversal |
|---|---|---|---|---|---|---|
| **Funding**: when staff fund an approved application (not at approval) | 2100 | 2120 | 10,000,100 | `investment.created` | `investment:{id}:fund` | mirror; only while `active` |
| **Maturity**: on or after the maturity date | 5300 | 2120 | 333,003 | `investment.interest` | `investment:{id}:interest` | none planned; a mistake needs a reviewed correction |
| **Withdrawal**: back to Collection, only when `matured`, whole | 2120 | 2100 | 10,333,103 | `investment.withdrawn` | `investment:{id}:withdraw` | mirror, mistakes only |

**Balance:** 2120 receives `10,000,100 + 333,003 − 10,333,103 = 0`; 2100 ends `333,003` higher than it began; 5300 holds `333,003`. Each entry debits and credits the same amount.

**Not offered:** early withdrawal, part withdrawal, top-up, rollover, periodic interest, penalties. Interest is recognised as an expense when it is due, not accrued daily; **the accountant has not confirmed this**, and a term crossing a month or year end is where it matters.

## States, and the one event that moves each

An approved application is **only approved**: it posts nothing and no investment exists. No command takes a state from the request.

| From | Event (a command) | To | Posts |
|---|---|---|---|
| (approved application) | fund, refused above the Collection balance | `active` | funding |
| `active` | mature, on or after the date | `matured` | interest |
| `matured` | withdraw | `withdrawn` | withdrawal |
| `active` | reverse the funding, with a reason | `reversed` | the mirror |
| `withdrawn` | reverse the withdrawal, with a reason | `matured` | the mirror |

The maturity date is the funding date in West Africa Time plus the term in days. For a business under a restriction that blocks posting, maturity is deferred whole: nothing is written, and it matures once, at the same amount, after the restriction is lifted (P11-24).

## Idempotency

The request's `Idempotency-Key`, unique per member, returns the first answer to a retry. Each entry key above is derived from the investment, and the state is checked under the investment's lock, so a repeat under another key, or two maturity runs at once, cannot post twice. The entries, the state change and the audit event commit together or not at all. A withdrawal reversed and made again needs its key numbered (`…:withdraw:{n}`).

## Reconciliation to the ledger

A read-only daily check records a finding for every difference and changes nothing else.

| Check | Investment records | Ledger |
|---|---|---|
| I-1, per customer | principal of `active`, plus principal and interest of `matured` | the customer's `2120` balance |
| I-2, per business | interest of every investment that matured | net of the `5300` entries investments posted |
| I-3, per investment | its state | exactly the entries that state implies, by key and amount |
| I-4, per entry | every entry investments posted | has its investment |

`ledger.verify_projections()` separately checks balances against lines. A manual journal entry on a customer's `2120` or `2100` would break I-1: as for loans, **the ledger's owner is asked to refuse manual entries on accounts a domain posts to**.

## What is audited

Who, when, the action, the investment and the amounts, in the command's own transaction. Approval, rejection, withdrawal of an application (built) and every reversal carry a reason. A reason is free text typed by a member; the activity record's two-year retention applies. No name goes into an event or a narrative.
