# Paystack written clarification: status on 4 December 2026

**State: awaiting Paystack's substantive answer. Nothing below is a Paystack answer or approval.** Read from the owner-side mailbox at the project lead's request; no message was sent, changed or deleted by the parent. Names, addresses and account identifiers are left out of this file.

| Date | What happened |
|---|---|
| 28 November | The formal clarification request (eight numbered topics) was sent to Paystack support (the text is `P9_PAYSTACK_REQUIREMENTS_SENT.md`). A second copy of the same subject was sent in the same minute, in its own thread; no reply is on that second thread |
| 30 November | Paystack support replied asking only for the business ID. **No question was answered** |
| 4 December | The business ID was supplied with a shortened restatement of the eight questions, asking for written answers and escalation where needed |
| Since | No further reply seen at the time of reading |

**Condition 3 stays unmet**, and with it custody, identity collection, wallet creation and live deposits.

## When the answer arrives, check it against the ORIGINAL questions

The 4 December restatement is shorter and words several topics differently from the 28 November request. An answer to the restatement alone may leave these original points open:

| Original topic (28 November) | In the 4 December restatement |
|---|---|
| Whose BVN is required for a business or cooperative (director, owner, signatory); must names match the BVN; is there a business-entity validation route; required API fields | asks whether BVN and individual details are mandatory and whether business names can be used; **whose BVN, name matching, the business-entity route and the API fields are not asked** |
| The B2B2C naming feature: can it be enabled; format, length, truncation; Wema and Paystack-Titan | asks about naming and format in general; **the B2B2C feature is not named** |
| Can the fee be passed to the person transferring; illustrative settlement breakdown | asks how fees are calculated and deducted; **passing the fee to the payer and the worked breakdown are not asked** |
| Is the one-ledger, many-groups structure permitted | asks about segregation or pooling and custody; **whether the structure is permitted is not asked in those words** |
| Inbound Transfer Approval (Paystack-Titan only): can it be enabled; API accept and reject; rejected funds | asks about approval and rejection in general |
| The 1,000 dedicated-account assignment limit and how to raise it | **replaced by a question on transaction amount limits** |

These matter to the build: fee passing and incidence decide what the books record (the fee-correction plan does not freeze an equality for that reason), and the BVN question decides whether any identity is collected at all.

**Not yet asked at all:** whether two dedicated accounts under one integration can transfer between each other (draft, unsent: `P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md`).

## Draft follow-up (NOT SENT; the owner decides whether and when)

> Thank you. So that our design matches your requirements, could you also confirm in writing: (a) for a registered business or cooperative as the account customer, whose BVN is required, whether submitted names must match it, whether a business-entity validation route exists, and the exact API fields; (b) whether the B2B2C account-naming feature can be enabled for us, with its format and length limits for both providers; (c) whether the transaction fee can be borne by the person transferring, with a worked example showing gross amount, fee, VAT and the amount settled; (d) whether holding many independent savings groups' money behind one merchant balance, recorded in our ledger, is permitted for our category; (e) the limit on the number of dedicated accounts and how it is raised.

**Suggestion:** wait for their reply to the 4 December message first, then send only the points it leaves open.

## Update, 6 December 2026: Paystack's first substantive reply

Read from the thread by the parent (the reply of 6 December, 07:30 UTC, from Paystack support). **It is support's answer, not a compliance approval.** The same day the project lead sent a longer follow-up (below).

| Topic | What Paystack said | Still open |
|---|---|---|
| Category | A business that offers financial services belongs in **Financial Services**; that category **must validate customers and may create dedicated accounts only through the API** (no Dashboard creation) | whether this exact operating model is permitted |
| What creating an account needs | the customer's **full name, phone number and email address**; customer validation applies | **whose** identity (BVN) for a business or cooperative; whether an entity can be validated; the API fields |
| Naming | a **B2B naming feature** exists: it must be **enabled on the account**; the account name can then read `AlphaKolect / Customer Name`; a `product_name` parameter is passed with the business name in the customer name fields at creation. It does not relax validation | length, characters, truncation, Wema and Titan availability |
| Notifications | the guide describes a dashboard record, an email and webhooks; **support does not know** whether the participating customer gets the email or whether failed or reversed transfers notify them; it will ask the relevant team | the answer |
| Fee | documented **1% per incoming transaction, capped at ₦300** | whether it is deducted from the transfer or the settlement, whether it can be passed to the sender, VAT, other charges: **unanswered** |
| Settlement | automatic, **T+1** in Nigeria; **by default all funds, fees included, are swept to the payout account** on that schedule; a **manual payout** setting can be requested, which keeps funds in the **Paystack Balance** (withdrawn at will), still T+1 from collection | whether many groups' money may be held this way; segregation; safeguarding |
| Transfer approval | **Inbound Transfer Approval is supported on Paystack-Titan accounts only**: the backend answers a callback to approve or reject a credit (examples: over a funding cap, sender-name mismatch, blocked customer) | the callback contract, timeouts, refund of a rejected transfer |
| Limits | 1,000 dedicated accounts per business (more on request); no documented per-transfer or daily amount limits; these come from the customer's bank | none |

**Not answered at all:** custody (who holds the money, segregation), permission for the multi-business model, validation of businesses and cooperatives, fee incidence and VAT. **Condition 3 stays unmet.** Wallets, deposits, payouts and any collection of identity details stay off.

## What the 6 December reply changes (parent's reading; each item is a question to the lanes, not a decision)

1. **Phone number is now required to create an account** (full name, phone, email). Our adapter creates customers without a phone, and the owner has not approved collecting phone numbers: see `P9_OWNER_DVA_CUSTOMER_DETAILS.md` (unanswered).
2. **Settlement mode decides what "Paystack's balance" means.** By default money is swept to the payout bank account and **never sits in a Paystack Balance**; only a requested manual-payout setting keeps it there. The reconciler (P9-35), the settled-share design and every payout assume a pooled balance. **Before any deposit, the account's settlement mode must be known and chosen**, and the reconciliation source follows from it. Added to the P9 contract as an open dependency.
3. **The fee is still unknown**, which supports the decision not to freeze `gross - fee = net` in the schema.
4. **Account naming** needs the feature enabled and a `product_name` at creation; the adapter does not pass one yet. Plan, not code, until enabled.
5. **Inbound Transfer Approval (Titan only)** is a possible control point for limits: P12 decided inflow limits **flag** and do not refuse money (BR); approval lets a platform **refuse** before credit. That is a policy choice for the owner, not made here. It also needs a bank provider choice (Titan).
6. **Creation is API-only and validated** for our category: nothing may be created from the dashboard, and each created account needs a validated customer first.
7. **MVP unaffected:** the pilot runs with payments disabled and none of this is used.

## Follow-up sent by the project lead, 6 December 2026 (20:33 UTC)

Read from the sent message. It thanks support and asks for written confirmation, from the compliance, risk or product team where needed, of: (1) **whether this operating model is permitted** (many independent businesses and savings groups, accounts created through one merchant account, our own ledger attributing collections) or whether **each organisation needs its own Paystack account**; (2) **customer validation**: must every account customer be a natural person, can a company or cooperative be validated as itself, whose identity otherwise, is BVN mandatory, what alternatives, the API fields and name-matching; (3) **funds, custody and segregation**: who legally holds the money before and after the Paystack Balance, pooled or segregated, whether manual payout gives any safeguarding, whether keeping an internal ledger is permitted; (4) **fees and VAT** with a worked example on ₦100,000; (5) **B2B naming**: enablement, request structure, name length and characters; and further items on inbound approval, notifications and limits.

**This covers every open point of the 28 November request except one:** whether two dedicated accounts can transfer between each other (draft `P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md`, still unsent, still unneeded unless their answer leaves it open). **New question worth adding if they reply on settlement:** which settlement mode applies to this account, and how to request manual payout.
**Condition 3 stays unmet until written answers arrive.**

## 8 December 2026: the settlement and naming questions were sent

**Reported by the user, relayed by the lead; the sent copy was not read by the engineering side.** Sent on 8 December 2026 as a reply in the 6 December thread, covering the account's current settlement mode, manual payout and B2B account naming (the draft: `P9_PAYSTACK_EMAIL_SETTLEMENT_AND_NAMING.md`). **The sender adjusted the wording so that it asks and authorises no change yet**, so no setting of the account is being changed by it.

**State: awaiting Paystack's reply. Nothing is authorised.** The settlement mode is **unconfirmed**, so no real deposit, test or otherwise, may be made (plan §16.15, D-11). Condition 3 stays unmet; wallet creation and payouts stay off.

## 8 December 2026, 17:41 UTC: Paystack acknowledged and escalated

**Reported by the lead; not read by the engineering side.** Paystack replied in the same thread: it apologises for the delay and says the enquiry has been **reassigned to the relevant team** and an agent will be in touch. **It is an acknowledgement and an escalation only. None of the questions is answered.** (The sender's address is left out, as for the rest of this file.)

**Status: escalated to a specialist team, awaiting a substantive reply.** Nothing is authorised, and **no gate changes**: condition 3 stays unmet; wallet creation, payouts, identity collection and any real deposit, test or otherwise, stay off.

**Decision (the lead, under the standing rule): wait, and send no further email now.**

**What the next reply must contain to be accepted as an answer** (each in writing; one missing leaves its gate where it is):

| # | Acceptance criterion |
|---|---|
| 1 | Written **permission for the multi-business model**: many independent businesses and savings groups, accounts through one merchant account, our ledger attributing collections |
| 2 | The **exact validation rules**: when a BVN is required and whose; how a business is validated; how a cooperative is validated |
| 3 | **Custody, segregation and settlement** explained: who holds the money, whether it is pooled or segregated, how and when it settles |
| 4 | The account's **current payout setting**, and its **eligibility for manual payout** |
| 5 | **B2B naming** requirements: how it is enabled and what creation must send |
| 6 | **Fees, VAT and the duties to notify customers** |

Meeting these does not itself open a gate: the reviewer judges the reply, and the custody confirmation also needs a lawyer's written word.
