# Business-rule wording about wallet movement: for the owner to confirm

**Status:** a list, not a change. **Owner confirmation is PENDING.** The form exists,
`docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` (prepared 30 November 2026, found on `feat/p9-paystack` at `0d0341f`), and
it is **UNANSWERED**: its "Answered by" and "Date" fields read "not answered yet", and its answer boxes are empty. Nobody may
fill them in for the owner.

**The three-operation model below is NOT an approved change to `docs/business/BUSINESS_RULES.md`.** It is the engineers' and the
reviewer's reading of how money moves, offered to the owner for confirmation. **The old wording stays unchanged, and stays the
specification, until the owner confirms in writing**; P14 does not edit the approved rules. Until then the traceability rows that
depend on this wording stay flagged REWORDING, and the tests check the observable effect (balances, entries, narrative), not a
provider transfer.

**Why this list exists:** the reviewer (register §11, 30 November 2026) asked that the wording that describes wallet-to-wallet
movement as if money moved between provider accounts be reconciled with the real model. P14 supplies the exact sentences and
the tests that depend on the answer; the owner decides.

(An earlier version of this document said the form was "being created" and spoke as if the owner would confirm. Both were stale
by the time of the reviewer's second assessment, and are corrected here.)

## 1. The model the sentences are checked against (proposed, unconfirmed)

From the reviewer's verdict (`CROSS_PHASE_DECISIONS.md` §11, read at `9e44a16`) and the owner form's Q1 to Q3: three separate operations, not one generic transfer. **Proposed, not approved.**

| Operation | Provider call? | Fee | Books |
|---|---|---|---|
| **(a) External customer funding** through the customer's dedicated account | **Yes, the only one that invokes Paystack** | Paystack's fee belongs here, read from the provider's response, never assumed | gross sent, Paystack's actual fee, net credited, whether the fee was deducted or added, who bears it, settlement state |
| **(b) Internal: a customer's wallet to an Ajo (contribution) or merchant destination** | No | None | ledger only |
| **(c) Internal: the business's wallet to the platform (the subscription)** | No | None | ledger only |

Not confirmed (waits for Paystack's written reply): that a provider-level transfer between two dedicated accounts exists or is
free; that the customer can bear the dedicated-account fee in this flow.

## 2. The exact sentences

Quoted from `BUSINESS_RULES.md` at `main` `031e4db` (line numbers are that file's). "Reads as" is what the sentence says to an
ordinary reader; "model" is P9's operation it appears to describe.

| Rule | Line | Sentence (verbatim) | Reads as | Model | For the owner to confirm |
|---|---|---|---|---|---|
| **4.1** | 43 | "Only Live wallets hold real money. Each Live wallet is a TransactPay bank virtual account." | Each Live wallet is a provider bank account, and TransactPay is the provider | the account is a Paystack dedicated account for the customer or business (provider changed); balances in AlphaKolect are books | That "Live wallet" means a book balance backed by the funds held at the provider, and that the provider is Paystack |
| **5.4** | 58 | "Live wallet collection: the amount moves from the customer's Live wallet to the business's Live wallet, and the same amount is recorded in the customer's Collection wallet." | Money leaves one provider account and arrives in another | **(b)**, after **(a)** has funded the customer | That the move is a ledger allocation with no provider call and no fee |
| **8.2** | 80 | "A repayment from the customer's Live wallet: (1) reduces the customer's Live wallet, (2) increases the business's Live wallet, and (3) reduces the Loan wallet (balance owed)." | Same as 5.4, plus a loan balance falling | **(b)** | Same confirmation, for loan repayments |
| **10.3** | 100 | "After the trial, the subscription is taken monthly from the business's Live wallet and moved to the Platform Live wallet." | A monthly provider transfer to AlphaKolect's account | **(c)** | That the charge is a ledger entry between the two book balances, with no provider call |
| **Rule 3, Customers row** | 37 | "…pay contributions and loan repayments from their Live wallet (Q7d)" | The customer pays from a provider account | **(b)** after **(a)** | The same as 5.4 and 8.2 |
| **T1** | 134 | "Can money move **between two virtual accounts** (customer → business, business → platform)? Rules 5.4, 8.2 and 10.3 depend on it. --> Yes, Money between wirtual and normal bank acccounts" | A provider transfer between virtual accounts exists (the owner's note says "virtual and normal bank accounts") | not what P9's model does: **(b)** and **(c)** are not provider transfers | That T1's answer no longer decides 5.4, 8.2 and 10.3, since they are ledger movements |

Rules that name TransactPay and are **not** wallet movement but need the owner's eye on the provider: **2.4** ("closed with
TransactPay") and **T2**, **T3**. They are tracked in the matrix (rows 2.4, T1 to T3) and the TransactPay closure checklist.

Rules **consistent** with P9's model and left as they are: **4.5** ("Money never moves from a Live wallet into a Collection or
Target Savings wallet"), **4.4** (the three record-only wallets), **5.5**, **5.6**.

## 3. What depends on the answer

| Item | Depends on | Effect of the owner's answer |
|---|---|---|
| Traceability rows **4.1, 5.4, 8.2, 10.3, T1** and row **3.0** (customers' Live-wallet payments) | The wording | Their REWORDING flag is removed when the owner confirms; until then they stay flagged and the tests check the observable effect (balances, entries, narrative) |
| **UAT S-02** (wallet created only after confirming; test mode) | 4.1 | Which account the owner expects to see created |
| **UAT S-13** (monthly charge, suspension, restore) | 10.3, (c) | Whether the owner expects a bank-visible transfer or an entry in the books |
| **UAT S-15** (a customer pays a contribution from their Live wallet; loans) | 5.4, 8.2, (a) and (b) | The customer-visible steps: funding first (with its fee), then the internal move |
| Integration **J-08** (money from outside), **J-11** (Live-wallet collection and repayment), **J-12** (billing) | (a), (b), (c) | The expected ledger entries and fees per operation |
| Hostile scenarios **H-01, H-07, H-37** | (a) and (c); settlement | What a deposit, a settled balance and a charge mean in the books |
| `docs/business/P14_OWNER_UAT.md` **Q3** | the same question | P9's form now exists and is unanswered; **one question, one answer**: Q3 points to it and is marked answered when P9's form is |

The UAT scripts that do **not** depend on the answer: S-01, S-03 to S-11, S-14, S-16, S-17.

## 4. What P14 will and will not do

1. P14 will **not** edit `BUSINESS_RULES.md`. If the owner confirms, the wording change is a reviewed amendment (plan D-9 recommends a
   dated amendments section) made by whoever the project lead names.
2. P14 will keep the five rows flagged until the confirmation is on record with its date, then re-test and unflag.
3. The tests assert the **effect**, never a provider transfer that the model says does not happen: for (b) and (c), the fake
   provider records **zero** calls, which is itself a test (a sabotage that makes a ledger move call the provider must fail it).
