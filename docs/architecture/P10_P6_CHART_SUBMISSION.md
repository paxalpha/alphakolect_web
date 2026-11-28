# P10 submission to P6's chart foundation: accounts and templates

**From:** P10 (billing). **To:** P6's owner (the chart and shared templates, decision D-06). **Status:** a submission for review; P10 writes no migration for these until P6's owner accepts them and the parent fixes the migration order. Read against `20261023000100_ledger_core` (chart lines 63 to 92; templates lines 94 onward) at `7a80448`.

## 1. What is asked, and what it means in accounting

| # | Ledger | Code | Name | Type | Normal side | Non-negative | Accounting meaning | Needed when |
|---|---|---|---|---|---|---|---|---|
| A1 | platform | **2500** | VAT payable | liability | credit | yes | VAT AlphaKolect has collected inside subscription prices and owes to the tax authority. Credited when a subscription is received, debited when remitted. Used **only if** the accountant confirms VAT is inside the price (owner Q10) | Only on the accountant's letter; the account may exist unused |
| A2 | merchant | **5400** | Provider transfer charges | expense | debit | no | The transfer fee Paystack charges on a payout, borne by the business (owner Q9) | Only when payouts are enabled (off, P9-22) |
| A3 | merchant | **5410** | Stamp duty on transfers | expense | debit | no | The stamp duty charged on a payout, borne by the business (owner Q9) | Same |

| # | Template | Ledger | Lines | Purpose |
|---|---|---|---|---|
| T1 | `platform.subscription_received_vat` | platform | Dr 1100 (price); Cr 4100 (price less VAT); Cr 2500 (VAT) | A subscription received with VAT inside the price. Three lines, so the template carries its own amounts rather than one amount repeated; this needs a template form that P6's `post_template_locked` does not have today (it repeats one amount on every line). **Open point for P6:** either extend templates with per-line shares, or post this entry with `post_entry_locked` and explicit lines. P10 prefers the second, which needs no change to the template engine |
| T2 | `payout.sent` | merchant | Dr 1000 (amount); Cr 1100 (amount) | A payout to the business's own bank account |
| T3 | `payout.charges` | merchant | Dr 5400 (fee); Dr 5410 (stamp duty); Cr 1100 (fee plus stamp duty) | The provider's charges on that payout. Same single-amount limit as T1: two debit amounts |

**Reversals** are covered by `ledger.post_reversal_locked`, which reverses any entry line for line; no reversal template is needed. **Direction** of every line is stated above and in the lines' sides.

## 2. Checks the reviewer should make (D-06)

- **Does not already exist:** platform codes today are 1000, 1100, 3000, 3100, 4100, 5100; merchant 5xxx are 5100, 5200, 5300. 2500, 5400 and 5410 are free **[V]**.
- **Identifiers unique:** `(ledger_kind, code)` is the chart's primary key; template codes are unique per version.
- **Classification consistent:** a VAT liability is credit-normal like the merchant chart's 2xxx liabilities; the charges are debit-normal like 5xxx.
- **Existing ledgers:** `ledger.open_ledger` copies the chart when a ledger opens, so **existing ledgers need the account inserted by the migration** (the platform ledger exists already); a test shows one platform account and no duplicates.
- **Nothing existing depends on the old structure:** P9's posting of `platform.wallet_received` and every savings template touch other codes.
- **Migration order:** after P6's foundation, before P10's charge migration; fixed by the parent in the dependency graph.

## 3. What P10 does not do

It does not edit the chart or templates in its own migration, and it does not use A2, A3, T2 or T3 until payouts are enabled, which is P9's switch (P9-22). If the reviewer prefers, A2, A3, T2 and T3 move to the payouts phase wholly; A1 and T1 are needed only if the accountant's letter says so.
