# Opening savings balances

What a customer had already saved before the business used AlphaKolect, recorded by the owner. Ledger controls, stage 2. Marked **[D]**: chosen under the owner's delegation; **no accountant has confirmed it**.

## The posting [D]

`Dr 3200 Opening balances` / `Cr 2100` (savings) or `2110` (target savings). It records what the business owes and claims no cash or bank.

The owner then enters the cash and bank actually held with an ordinary journal entry, `Dr 1200` or `1000` / `Cr 3200`.

**What is left in `3200` is the part of the opening position not yet explained.** It is not a figure for missing cash: the business's other assets, its debts and adjustments also land there. **Before real money, a business needs a full onboarding reconciliation that explains the balance, checked by an accountant.**

`savings.verify_opening_balances()` (operator, read only) lists a business whose standing openings differ from what the command posted to `3200`; the owner's own entries there are not openings.

## Which wallets

- A **first** opening only on a wallet that **has never had a ledger entry**; otherwise `WALLET_HAS_HISTORY`, and the screen shows the balances before anything is typed. A collection still awaiting approval has not touched the wallet; the screen shows its amount.
- One standing opening per customer and wallet. After a reversal the wallet may be opened again, whatever has happened in it since, because the first opening was made on an unused wallet.
- **A replacement names what it replaces.** It takes a reason and its own `Idempotency-Key`. Original, reversal and replacement, with both amounts, are shown together on the screen and recorded in the activity record. **The database cannot judge whether the new amount is right**: it checks the shape of the request, not the passbook.
- **A wallet with older entries** (an earlier manual entry, say) waits for a migration procedure reviewed by itself. It is not built.

## Dates

Both the opening and its reversal are dated by the Lagos day (`util.wat_date()`).

## Reversal

A reversal is allowed when its entries are valid **now**: the wallet holds at least the amount. It does **not** prove that the original money was never withdrawn: the wallet may have been emptied and filled again. The cash and bank entries are separate and are not reversed with it.

## The reason: content, access, retention

| | |
|---|---|
| Content | 1 to 300 characters saying why the figure is right (the passbook and page, for example). No contact details or identity numbers. The form cannot enforce this |
| Who reads it | the owner, on the customer's page. It is **not** in the activity record, which holds the opening's id, and the reporting role cannot read the column. Database administrators and backups do hold it |
| Kept | with the opening record until the customer is anonymised, which clears it and the reversal's reason. Amounts, dates and who acted stay with the entries. Copies in backups remain until those are rotated out |

## The upgrade stops: a business already uses code 3200

The upgrade does not renumber a business's account. It stops with `already use code 3200`, having changed nothing in that step. To go on, as the database migrator:

1. Find the account:

   ```sql
   SELECT l.merchant_id, a.id, a.name FROM ledger.accounts a JOIN ledger.ledgers l ON l.id = a.ledger_id
    WHERE l.owner_kind = 'merchant' AND a.code = '3200' AND NOT a.is_system;
   ```

2. Agree a free code with the business, and keep a note of the agreement: this change writes no audit event.
3. Change that one account's code. Its entries and balance stay with it:

   ```sql
   UPDATE ledger.accounts SET code = '<agreed code>' WHERE id = '<account id>' AND NOT is_system;
   ```

4. Mark the stopped migration rolled back, then deploy again:

   ```text
   prisma migrate resolve --rolled-back 20261224050080_ledger_opening_balances_account
   prisma migrate deploy
   ```

`packages/db/test/upgrade.test.ts` runs these steps.

## Known limit

The owner's cash and bank entry dated with the Lagos day is refused as a future date between 00:00 and 01:00; fixing that is a separate change.
