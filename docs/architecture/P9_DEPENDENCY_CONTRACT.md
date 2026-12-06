# P9 dependency contract (what downstream phases may rely on)

**Prepared:** 28 November 2026, P9 lane session, answering the work order of `CROSS_PHASE_DECISIONS.md` section 6 (decisions D-01 to D-11, `3965061`). **Plan and documents only: no code,
no migration, no provider call.** It supersedes the list in `P9_CROSS_PHASE_CONTRACT.md` section 1 where they differ, and keeps that file's inventory of objects. Nothing here is approved by the
reviewer; every pin is **a proposal for the reviewer to confirm** (`CROSS_PHASE_DECISIONS.md` section 5: a pin is a reviewed baseline, not the newest head).

**Pin.** Code at `7a80448022bd88d4c34d99645b4066f0b18aaf9d` (CI green: run 46092610365). Documents at the head of PR #13 when a downstream lane reads them. Commits after `7a80448` on this branch touch only
`docs/`. **A downstream lane pins the commit the reviewer has seen**, and is told of a change by a note in the PR #13 description and a revision-log row in the plan.

**Status words.** `available` = built, tested in CI on the pin, in test mode; `available-with-constraints` = built, with a stated limit; `planned` = designed here, not built; `unresolved` = depends on a decision or an
answer not yet given; `not-authorized` = must not be used or switched on without an authorization that does not exist.

## 1. The contract table

| # | Item | SHA | Status | Constraint, or what is missing | Consumers (class) |
|---|---|---|---|---|---|
| 1 | `PaymentProvider` port, `ProviderError` kinds, `Money` (integer minor units), types | `7a80448` | available-with-constraints | Paystack's answers are documentation-based; no live deposit seen; **`ProviderTransaction.feeMinor` is optional and a zero fee is omitted (F-1): the port type changes to a required fee under the correction plan, not authorized** | P10 (implementation-required) |
| 2 | `PaystackProvider` and `FakeProvider` | `7a80448` | available-with-constraints | Paystack unproven by a deposit (conditions 1, 4); no transfer between accounts (`vaTransfer` false) | P10 |
| 3 | Signed webhook `POST /v1/webhooks/paystack`; stored raw, confirmed with Paystack, never trusted alone | `7a80448` | available-with-constraints | Real tunnel header unproven (D2a); raw bytes must reach the API unchanged | P15 (implementation-required), P13 (contract only) |
| 4 | Deposit credit path: `record_event`, once per `(provider, provider_tx_id)`, net of fee, Dr 1100 / Cr 2290 | `7a80448` | available-with-constraints | Balance and fee timing unproven (condition 4); **F-1: a missing or null fee is credited at the gross, correction planned and not authorized (`P9_FEE_CORRECTION_PLAN.md`)**; **gross and fee are not stored (F-2)**; **settlement semantics unresolved (item 9)** | P10 (for postings to or reliance on 1100) |
| 5 | Payment orders: `payments.payment_orders`, `create_order`, `claim_orders`, `record_order`, state machine with `unknown` | `7a80448` | available-with-constraints | Built and tested with the Fake; **no caller exists**; payouts are off and `not-authorized` (item 13); the hook P10 and P12 integrate through is **planned** (section 4) | P10, P12 (implementation-required) |
| 6 | The worker: `worker.ts`, claim, lease and claim-token pattern, provider-scoped claims, role `alphakolect_worker` | `7a80448` | available-with-constraints | One role today; the role matrix (D-07) is not written, so no lane may grant execute to it | P10, P11, P12, P15 |
| 7 | Role bootstrap and `packages/db/sql/checks/worker-role.sql` | `7a80448` | available-with-constraints | The check confirms absence of table privileges and memberships; **it does not yet reject excess function privilege** (section 6) | P15, P14 |
| 8 | Chart account 2290 and templates `wallet.received`, `platform.wallet_received` | `7a80448` | available | P6 owns the chart (D-06); P9's additions stand as built | P6, P10 |
| 9 | **Settlement-aware reconciliation (P9-35)** | none | **unresolved** | Not designed to a decision, not built. Source of settlement information is a question for the reviewer and Paystack (item 6 of the sent email). Section 3 | P10 (only work that posts to, relies on or changes 1100) |
| 10 | Definition of business account 1100 | none | planned | Defined in section 2 of this file, for the reviewer's confirmation; **gates P10 postings to 1100 only** | P10 |
| 11 | Wallet creation | `7a80448` | not-authorized | Off; held until Paystack's written reply (condition 3) and D2b's authorization | P10, P12, P13 |
| 12 | Customer Live wallets (`request_customer_wallets`) | `7a80448` | not-authorized | Executable by no running process; needs OPEN-12 and a migration | P11 |
| 13 | Payouts and any order that sends money out | `7a80448` | not-authorized | `PAYSTACK_PAYOUTS` off and refused in production; fee, stamp duty and late reversal posting are P10's and do not exist | P10, P11 |
| 14 | KYC and limits hook in the payment operation | none | planned | Defined in section 4; P12 builds the policy side against a double until P9 publishes it | P12 |
| 15 | Merchant and platform HTTP operations for wallets, receipts, findings; `openapi/v1.json` | `7a80448` | available-with-constraints | Wallet shows "being set up" while creation is off; no `x-while-suspended` classification yet (D-05) | P13 |
| 16 | Hostile-validation record | `47a0532` | available | Rows marked Gap are not yet tests | P14 |
| 17 | Live money, custody, production migrations | none | not-authorized | Conditions 8 to 13 of plan §16.4 | all |

**What would invalidate a pin:** a code change to anything in rows 1 to 8 (the reviewer's findings on PR #13 may cause one); Paystack's reply (items 3, 11); the P9-35 design (rows 4, 9, 10).

## 2. Account 1100 defined (D-08)

**Status: proposed definition, for the reviewer's confirmation. P10 must not infer the account's meaning from its number, and only P10 work that posts to, relies on or changes 1100 waits for this and for section 3.**

| Question (D-08) | Definition |
|---|---|
| What 1100 represents | In a business's ledger: **what AlphaKolect has confirmed Paystack received for that business, net of Paystack's fee, less what has since left it** (by payout or by a book transfer to the platform). It is a **claim on AlphaKolect's single Paystack balance**, recorded in software. It is not a bank account, and not the money being available to withdraw. In the platform's ledger: AlphaKolect's own share of that balance (subscription income received, P10). Both are asset accounts. |
| What raises it | One event today: a deposit **confirmed by Paystack's API and posted once** (Dr 1100 / Cr 2290 for the amount less the fee, P9-14). Later, by P10: the platform side of a subscription (`platform.subscription_received`, Dr 1100 / Cr 4100). |
| What lowers it | None built in P9. P10's: the business side of a subscription (`subscription.paid`, Dr 5100 / Cr 1100, a book entry with no provider call, owner Q5); a payout's amount, fee and stamp duty (condition 8, owner Q9). A customer's money is not in 1100 (customer wallets are `not-authorized`). |
| Before settlement | **1100 already includes the deposit**: the books credit on confirmation, Paystack's available balance may move only at settlement (T+1 per the DVA research). The delay is **not** hidden by delaying the entry and **not** corrected by adjusting the ledger. It is shown by a separate settlement state on the provider transaction (section 3). |
| How a delay is shown | `settlement pending` on each transaction and as a total next to the wallet. The reconciler reports a pending amount, and a difference only when the pending amount does not explain it. **Unbuilt; unresolved (item 9).** |
| How differences are detected and resolved | The reconciler compares Paystack's one balance (plus pending settlement) with the sum of every wallet's 1100, and records a finding. **It changes nothing automatically** (Q5): a person resolves a finding, and a correction is a person's manual ledger entry with a reason. The ledger is never adjusted merely to match a balance. |
| Reversals and refunds | A reversal or a changed status after confirmation is a **contradiction**: the wallet and entry stay, the transaction goes to `review` (plan §3.3, E1), and nothing is posted or reversed automatically. How a late reversal is posted is P10's (condition 13) and **unresolved**. No refund flow exists. |
| Which component is authoritative | Three records, never conflated (P9-38): **what was received**: Paystack's transaction, as stored in `provider_transactions` after confirmation; **who owns it**: the ledger (books), per business; **what can be withdrawn**: Paystack's settled, available balance. A webhook notification is a lead, not proof of any of these. |

**Open question for the reviewer.** I recommend 1100 stays a single account (credited on confirmation) with settlement tracked in P9's payments tables, so the chart (P6's, D-06) is unchanged. The alternative, a second "received, pending settlement" account moving to 1100 at settlement, is
cleaner for statements but needs a P6 chart addition and a second posting per deposit. I did not choose it for the reviewer.


## 2.1 Account 1100: the exact definition and the lifecycles (O-3; extends section 2)

**Status: `provisional`. Account 1100 stays a single account until P9-35 is resolved (O-3). It is not split without an accounting rationale and a migration plan (section 2.5). P10 keeps every posting to, or reliance on, 1100 gated until the reviewer approves this contract.**

**Classification [V in the P9 migrations at `7a80448`; P6 owns the chart].** An **asset** account in every ledger, with a **debit normal balance**, named "Business wallet" in a business's chart and "Platform wallet" in the platform's. The offset of a deposit is account **2290 "Money received, to classify"**, a liability-side holding account P9 added to both charts.

| Rule | Debit / credit |
|---|---|
| A confirmed Paystack deposit | **Dr 1100, Cr 2290**, for the amount **less the fee Paystack names** (P9-14), once per `(provider, provider_tx_id)`. Template `wallet.received` (business) or `platform.wallet_received` (platform) |
| The business classifies the money | Dr 2290, Cr the account the business chooses (its own accounts only, P9-11). **1100 is untouched** |
| A subscription (P10, internal) | Business: Dr 5100, Cr 1100 (`subscription.paid`). Platform: Dr 1100, Cr 4100 (`platform.subscription_received`). One transaction, two ledgers, through P6's posting core (section 7) |
| A payout (P10, `not-authorized`) | Cr 1100 for the amount **plus** the transfer fee and stamp duty Paystack takes (owner Q9, condition 8); the debit side is P10's with P6. Illustrative only |
| A correction | A person's manual entry with a reason; never automatic (Q5) |

**Two lifecycles, mapped.** The provider transaction lifecycle is what P9 **has**; the settlement lifecycle is what P9-35 would **add** and does not exist.

| # | Provider transaction lifecycle (built) | Settlement lifecycle (**proposed, unbuilt**) | Ledger effect | 1100 |
|---|---|---|---|---|
| S0 | Notification received and stored (`provider_events`, signed, a lead only) | none | none | unchanged |
| S1 | Confirmed through Paystack's API; provider transaction stored once; posted: the event is `credited` | `received` | **Dr 1100 / Cr 2290** (net) | **raised** |
| S2 | (the same transaction) | `settlement pending`: credited, Paystack's available balance not yet moved | none | unchanged |
| S3 | (the same transaction) | `settled`: the available balance includes it | none | unchanged |
| S4 | Money for no known wallet: stored `unmatched`, **not posted** | not tracked | none until a person resolves it | unchanged |
| S5 | A later answer contradicting the record (another status or amount, such as a reversal): the transaction goes to `review` | `disputed` | **none automatic** | unchanged until a person posts a correction |
| S6 | Resolved by a person | by that person | the person's entry | changes by it |

Settlement states live in P9's payments tables, **not in the ledger**. No ledger entry is made, delayed or adjusted because of a settlement state. The source that sets S2 and S3 (a Paystack field, a settlement report, or a rule of T+1) is undecided: it is P9-35's open question.


## 2.2 Worked examples, one per state

**Illustration, with invented amounts; not a test and not evidence.** Amounts in kobo (₦1 = 100). A deposit of ₦10,000.00 = 1,000,000. Paystack's fee is taken here as 1% (10,000), the published figure used for preliminary modelling only (P9-34); its allocation and any VAT are unconfirmed, and **Paystack's balance behaviour at settlement is assumed, not seen (condition 4)**.
The provider's available balance is written **A**, the provider's amount credited but not yet settled **P** (computed from P9's own settlement state), and the sum of every ledger's 1100 **Σ**.

| State | Ledger entries (business B; platform PL) | After: Σ | A | P | What reconciliation says |
|---|---|---|---|---|---|
| S0 notification arrives | none | 0 | 0 | 0 | nothing to compare |
| S1 confirmed | **B: Dr 1100 990,000 / Cr 2290 990,000** | 990,000 | 0 | 990,000 | A + P = Σ: **agrees** (today, with no settlement state: a difference of 990,000) |
| S2 settlement pending | none | 990,000 | 0 | 990,000 | agrees, shown as "990,000 pending" |
| S3 settled | none | 990,000 | 990,000 | 0 | agrees, nothing pending |
| Classified by the business | **B: Dr 2290 990,000 / Cr 3xxx (the account it picks) 990,000** | 990,000 | 990,000 | 0 | unchanged: 1100 is untouched |
| S4 an unmatched deposit of ₦2,000 (gross 200,000, fee 2,000, net 198,000) | none (stored `unmatched`) | 990,000 | 1,188,000 | 0 | A is 198,000 above Σ: **explained by the unmatched list**, not a difference. A person resolves it: then **B2: Dr 1100 198,000 / Cr 2290 198,000** |
| A subscription of ₦5,000 (500,000), P10 | **B: Dr 5100 500,000 / Cr 1100 500,000; PL: Dr 1100 500,000 / Cr 4100 500,000** | 990,000 | 990,000 | 0 | **Σ unchanged**: one share moved to another inside the same balance. Provider untouched |
| S5 a reversal reported after S1 (before any classification) | none by P9; the transaction goes to `review`, a finding opens | 990,000 | falls to 0 at the provider | n/a | **A + P is 990,000 below Σ: a difference**, recorded and shown, nothing changed. A person's correction **B: Dr 2290 990,000 / Cr 1100 990,000** restores equality |
| S5' the same reversal after classification | the person first reverses the classification (Dr chosen / Cr 2290), then the entry above | | | | the same difference until posted. **P10 decides** how a reversal that follows a payout is posted (condition 13) |
| A payout of ₦3,000 (300,000), illustrative, `not-authorized` | **Cr 1100 for 300,000 + the fee + the stamp duty (Paystack's figures)**; debit side P10's | falls by that total | falls by the same total at creation | | The books must post all three or the difference is permanent (this is why P9-22 keeps payouts off) |

**What the examples show.** A subscription never moves Σ. A deposit moves Σ at S1 and the provider's A + P at the same moment, because P is P9's own state, so the reconciler can tell "waiting for settlement" from "missing money". An unmatched deposit is in Paystack's balance and not in the books: today that also reads as a difference, and **the reconciler's rule must list unmatched money as an explained item** (2.3).

## 2.3 Reconciliation rules (proposed; unbuilt; P9-35)

1. **What is compared:** Paystack's one balance **A** against Σ (every ledger's 1100, businesses and platform), adjusted by items P9 itself can name: `A + P = Σ + U`, where **P** is credited-not-settled and **U** is unmatched money held at Paystack and not yet in the books. A payout in flight, once payouts exist, is another named item.
2. **A difference** is `A + P − Σ − U` not equal to zero. It is recorded as a finding and shown to the platform team at once; **nothing is changed automatically** (Q5). P and U are shown as amounts, never as findings.
3. **Staleness:** a transaction in P longer than a stated bound, or an item in U longer than a stated bound, raises its own finding. The bound is a decision for the reviewer and Paystack's settlement terms (not yet known).
4. **No answer from Paystack is not a difference**; the next pass compares again (as built).
5. The ledger is **never adjusted to match a balance**; a balance is never adjusted to match the ledger. A finding is resolved by establishing which record is wrong, and a correction is a person's entry with a reason.
6. **Authority:** what was received is Paystack's confirmed transaction record; who owns it is the ledger; what can be withdrawn is Paystack's available balance. A notification is proof of none of these.
7. **Gate on withdrawals:** nothing leaves on a ledger credit alone. The available check lives in the payout path (section 4), and is a P10 dependency only for work that sends money out.

## 2.4 Reversal and refund treatment

- A **reversal or a changed status after confirmation** is a contradiction: the wallet and entry stay, the transaction goes to `review`, nothing posts or unposts automatically (plan §3.3, E1; reviewer ruling 2: the review list is monitored so a reversal cannot hide because the aggregate happens to reconcile).
- A **correction** is a person's manual entry (the worked S5 and S5' rows), recorded with the finding it resolves.
- A **refund** to a payer: **no flow exists**. It would be a payout (external), therefore `not-authorized`, and P10's to define with the fee and stamp duty.
- A **payout reversed after success** (condition 13): unresolved, P10's.


## 2.5 One account with explicit settlement state, against a separate "received, pending settlement" account

**Status: comparison for the reviewer. No split is proposed.** The second option's account code is a placeholder (`1105`, **not an allocation**; the chart is P6's, D-06).

| | **A. Single 1100, settlement state beside the ledger (provisional choice)** | **B. 1100 plus a separate "received, pending settlement" account** |
|---|---|---|
| Entries per deposit | One at confirmation: Dr 1100 / Cr 2290 | Two: at confirmation Dr 1105 / Cr 2290; at settlement Dr 1100 / Cr 1105 |
| What the ledger says at S1 | The business has received 990,000 (a fact AlphaKolect has confirmed) | The business has received it, but it is not yet in the wallet |
| What moves the ledger | Only a confirmed provider transaction | A confirmed transaction **and** a settlement signal: the ledger would move on the provider's settlement report |
| Dependence on a settlement source | Only the reconciler and the withdrawal check depend on it; if the source fails the ledger is still right and the reconciler says "unknown" | **The ledger depends on it**: if the source fails or is wrong, money sticks in 1105 or is promoted to 1100 wrongly. This risks the rule that the ledger is never adjusted to match a provider |
| Statements | A business sees the full amount at once, with a "pending" figure beside it (from P9's state) | 1100 is exactly the spendable amount; the statement shows two balances |
| Σ and reconciliation | `A + P = Σ + U` (2.3) | `A = Σ(1100) + U` and `P = Σ(1105)`: simpler arithmetic, no separate P state, but still needs the settlement signal |
| Effect on P10 | P10 must not treat 1100 as spendable: it asks P9's available figure before a charge or payout. A subscription is an internal transfer and **does not need settlement** unless the reviewer rules it must (open point below) | P10 charges against 1100, which already means "settled": the gate is in the ledger. A subscription on a pending deposit has nothing in 1100 to draw on: **a business with only pending money cannot pay for its subscription** |
| Effect on P11 and others | None while customer wallets are `not-authorized` | A second account in every chart: new accounts and templates through P6, existing ledgers included |
| Cost to change later | Moving to B later needs a P6 chart migration and a one-off re-posting of any deposit then pending | Moving to A later needs the reverse |
| Cost now | Nothing: no deposit is live, so no data migration exists either way. **This is a cost note, not an argument to split** | A P6 chart addition and a second template, with the reviewer's checks of D-06 (uniqueness, direction, reversals, order) |

**Recommendation [R]: A, provisionally,** as the parent recorded. The reason is the dependence row: the ledger should record what AlphaKolect has confirmed, and a provider's settlement report should decide whether money can be withdrawn, not what the books say. **B is the right answer only if the reviewer wants the ledger itself to show spendable money,** and then it needs: an accounting rationale, the settlement source decided, P6's chart and template additions, a rule for a settlement signal that never arrives, and the migration order of `CROSS_PHASE_DECISIONS.md` §4.

### DECISION REQUIRED (product and accounting, not arithmetic): may a subscription draw on money that has not settled?

**Status: OPEN. NOT ADOPTED. Nobody has decided it, and the worked entries in 2.2 show arithmetic only, not policy** (reviewer, `CROSS_PHASE_DECISIONS.md` §9.5). It belongs to the owner and the reviewer, with P10 (billing) and P9 (what the ledger and balance can show). P9 sets out the options and their consequences. The same decision governs any later operation that spends a business's share.

**The five questions, and the options for each**

| Question | Option 1 | Option 2 |
|---|---|---|
| **Q-a. What does a business's 1100 mean?** | **Confirmed entitlement:** AlphaKolect has confirmed with Paystack that the deposit happened; the business is *owed* that share. It may be pending at Paystack | **Settled funds:** only money Paystack has made available counts as the business's share |
| **Q-b. May a subscription take effect before the deposit settles?** | **Yes**, against the ledger share: the book entry (Dr 5100 / Cr 1100; Dr 1100 / Cr 4100) posts at once | **No**: it waits until the deposit has settled; the business stays unpaid or in grace meanwhile |
| **Q-c. What if the deposit is reversed, refunded or never settles?** | The subscription stays posted and the business's 1100 can go **negative** (a debt of the business to AlphaKolect); platform income was recognised on money that did not arrive | Nothing was drawn, so nothing to unwind; the subscription is simply unpaid |
| **Q-d. May the same balance be spent twice in the meantime?** | Only if every operation reads the same figure. A payout or any spend would need the **available** amount (P9-35); a subscription would be the one operation allowed against the ledger share | Every operation reads one figure (settled), so no double spend between operations |
| **Q-e. How does reconciliation tell pending from settled?** | P9's settlement state beside the ledger (`P`, 2.3); 1100 includes pending money | The ledger itself separates them: the pending-settlement account of 2.5 option B, or a computed settled share from P9's state |

**Consequences of the combinations**

| | Subscription before settlement | Subscription only after settlement |
|---|---|---|
| **1100 means entitlement** (single account, 2.5 option A) | Fastest for the business. If a deposit later reverses, 1100 goes negative and P10 holds a **receivable from the business**; someone must resolve it (below). Needs a rule for a negative 1100 | Inconsistent unless P10 consults P9's settled figure for every charge. Safe, slower, and the ledger share shows more than may be used |
| **1100 means settled funds** (option B, or a computed settled share) | Not coherent: a subscription would draw on money not in 1100 | Simplest to explain and to reconcile; a business with only pending money cannot pay; needs P6's chart addition and a trustworthy settlement signal (2.5) |

**The three alternatives for a deposit that is reversed, refunded or never settles after a subscription was funded from it (CF-17).** Stated the same way P10 states them, so that the two documents describe one set of outcomes (register §10.4). **None is adopted.**

| # | Alternative | Ledger consequence | Conflict or cost |
|---|---|---|---|
| 1 | **The subscription stays posted and the business owes AlphaKolect** | 1100 goes **negative**: a receivable from the business; platform income stays recognised | **Conflicts with P6's non-negative invariant unless P6 approves it**; needs a rule for collecting or writing off, and the owner's acceptance of income on unsettled money |
| 2 | **The subscription is reversed and the invoice reopens** | A person's reversing entry (Dr 4100 platform / Cr 1100 platform; Dr 1100 business / Cr 5100 business, as P10 defines); 1100 stays non-negative | Needs P10's reversal and reopening path, and a person to resolve it; the business meanwhile may have had service |
| 3 | **A subscription cannot draw on unsettled money** | Nothing is drawn before settlement, so there is nothing to unwind and 1100 never goes negative | A business with only pending money cannot pay until it settles; needs a settled figure from P9 (P9-35) |

**Interim planning default (CF-17): alternative 3.** Until the reviewer, the ledger owner (P6) and the project lead decide the policy, **nothing is built that funds a subscription from money P9 has not marked settled.** It needs no negative balance and no automatic reversal. P10's hostile rows state what the charge does on **each** alternative, and not that "the charge stands".

**If 1100 goes negative (alternative 1 only), who resolves it.** Not the reconciler, which changes nothing (Q5). Proposed, for the reviewer: the negative is recorded as a finding for the platform team; P10 treats the business as owing and decides whether to collect, write off or restrict (a billing restriction under D-05 / O-1, the tenancy state P4 owns); the correction is **a person's** ledger entry with a reason. P9 provides the fact and the finding; **the treatment is P10's and the owner's, and unsettled**. If a deposit never settles, the same path applies, and Paystack's decision (the reply on settlement and custody, item 6 of the sent email) is an input not yet received.

**What each choice needs from P9 and P10**

- *Any option that reads settlement:* P9-35 resolved and built (settlement source decided, state tracked, bounds for staleness), and a settled or available figure P10 can ask for.
- *Entitlement with subscription before settlement:* a rule for a negative 1100 and for a reversal after a charge; P10's collection and restriction policy; the reconciler must still report the difference a reversal causes.
- *Settled-only:* either P6's second account or a computed settled share; P10's grace behaviour for a business with only pending money.

**Superseded for planning by CF-17 (29 November): the paragraph below was P9's earlier recommendation, which corresponds to alternative 1 and conflicts with P6's non-negative rule unless P6 approves. It is kept as the record of the reasoning, and is no longer the planning default (alternative 3 is).**

**Earlier recommendation (P9's, a recommendation only; NOT ADOPTED, no longer the default).** Keep the **entitlement** meaning for 1100 and let a subscription draw on the **ledger share**, but only where P10 has stated (a) how a reversal that leaves 1100 negative is collected, written off or restricted, and (b) that the owner accepts platform income being recognised on money that has not settled. **If the owner will not accept (b), the alternative is settled-only**, and that needs the settlement signal and, for the ledger to show it, P6's second account (2.5 option B). P9 does not recommend deciding this before Paystack's reply on settlement and custody, since the reply may make the question moot or harder. Until it is decided, **no lane may rely on either answer**: P10's postings to 1100 stay gated (O-3).

## 3. P9-35, settlement-aware reconciliation: **unresolved**

**Status: `unresolved`.** Not designed to a decision, not built, not authorized to build. What is known **[V in code at `7a80448`]**: the reconciler reads one Paystack balance and compares it with the sum of every wallet's 1100 (`worker-tasks.ts`, `perAccountBalance` false), so a credited-but-unsettled deposit
reads as a difference. What is not known **[A]**: whether Paystack's balance lags, which field names settlement, and whether the fee is taken at deposit (condition 4; item 6 of the sent email). What blocks it: the reviewer's choice of the settlement source (`P9_STATUS_AND_CLOSING_PLAN.md` §6, §11), D2c for the real behaviour, and
Paystack's reply. **Consequence for others:** P10 postings that post to, rely on or change 1100 wait; P10 billing design that does not depend on settlement continues (D-08). No phase may treat the reconciler's silence as proof that a balance is available.

## 4. The payment-order and credit-path hook (D-04): P9 is the sole owner

**Status: `planned`.** The contract is defined here for the reviewer to review; no code or migration is written. P10 and P12 integrate **through** it and **do not edit** `payments.create_order`, `record_order`, `record_event` or the claims in their own migrations. A change they need is a reviewed contract request to P9.

**As built [V]:** `create_order(from_wallet, to_wallet, to_bank, amount, reference, purpose, ledger, posting_template, posting_subjects)` is a definer function called by definer functions and tests only; no application role may execute it, and nothing creates an order in P9. `record_order` posts one ledger entry on success.

**Amended by O-2 (section 7): the "book transfer" kind below is withdrawn; this entry point covers payouts and external orders only.**

**The proposed operation, one P9-owned entry point** (name and signature to be fixed in review): *request a movement from a business's wallet*, with a purpose, of two kinds: a **book transfer** to the platform (a subscription; no provider call; two ledgers in one transaction) and a **payout** (a provider call; `not-authorized`). Inputs: the business, the source wallet, the destination, the amount in kobo, **a caller-supplied idempotency key** unique per purpose, subject and period (P10 supplies one per subscription and period, D-01), and the purpose with its posting template.

| Question (D-04) | Contract |
|---|---|
| Who owns what | P9: order creation, order state, provider confirmation, ledger posting, the availability check. P10: billing eligibility and the key. P12: the policy that says whether a limit allows it. P6: the templates. |
| Idempotency | The same key returns the same order and posts once. A repeat after an interrupted run finds the order and never makes a second. An `unknown` order is looked up, never resent (TA-8). |
| Available-amount check (P10's reservation, P10-14) | **A requirement P9 will own**, inside the one entry point, atomic with the insert: the wallet's share must cover the amount (and for payouts the fee and duty), **and** the available amount, not the ledger credit alone (P9-35). Until P9-35 is resolved the check can only be the ledger share, and the contract says so. |
| Policy (P12 KYC and limits) | Evaluated **in the backend operation, never the client**, **before** an order exists. What is evaluated: business, operation kind, amount, period totals. Which limits apply: the business's, as P12 defines. The result carries a version and a time and **does not carry over** to a later attempt. A policy change applies at the next order and never cancels an order already created. **Policy unavailable fails closed** (no order). The call is a narrow function P12 owns and P9 invokes inside its transaction **without a network call** (TA-9); P12 builds it against a contract double until P9 publishes this. |
| Suspension (D-05) | Classified by P10's table once published; until then the operation is refused for a suspended business **[R: fail closed]**. |
| Failure behaviour | Refused with a typed reason (`insufficient`, `limit`, `suspended`, `policy_unavailable`, `duplicate`); no partial order. |
| Tests P9 owns (CI) | Same key twice, concurrently; interrupted creation; insufficient share; the limit double returning allow, deny and unavailable; a refusal never leaves an order; tenant isolation; lock-order footprint. |
| Not in the contract | P10's billing schedule, P12's policy rules, any payout while off. |

## 5. Contribution to the role and privilege matrix (D-02, D-07; document owned by P15)

P9 supplies its rows; P15 owns the matrix; no lane grants execute to `alphakolect_worker` until it exists. **What P9 states today [V at `7a80448`]:**

| Role | What it has today | Intended for P9 |
|---|---|---|
| `alphakolect_app` (API) | Ten payments functions: the business's and the platform's reads and resolutions, `request_platform_wallet`, `store_event`. No table privilege | Unchanged. It must hold **no** worker function |
| `alphakolect_worker` | Ten payments functions (wallets, events, orders, reconciliation, findings). No table privilege, no membership, no create right | Unchanged for P9. P9's functions are for the **payments runtime** only |
| Payments runtime (D-02) | The Paystack key, the webhook signing secret, `WORKER_DATABASE_URL` | One credential set; never reaches the API (production refuses) |
| Platform runtime (P12: mail and storage) | Not a P9 matter | Must hold **no** payments function and no Paystack secret; the payments runtime holds no mail or storage credential |
| `alphakolect_jobs` (P15's proposal) | Does not exist | **Not approved** (D-02) until the matrix exists. If the two runtimes become two roles, P9's worker functions are granted to the payments role only |

Rows P9 asks the matrix to settle: (a) which functions each role may execute, per function, not per schema; (b) whether the two runtimes use two database roles or one role with different secrets (P9 recommends two: a job that sends mail has no business crediting wallets); (c) how a role is provisioned and its membership stripped in every environment (P9-27 is the pattern); (d) rotation and revocation; (e) which role the integration branch's tests use. P9 does not decide any of these alone.


### 5.1 Three runtimes (register §17.2, replacing the rows above where they differ)

**Decision (recommended; the project lead confirms).** Billing passes **do not run on `alphakolect_worker`**: billing needs no Paystack credential and must not share the payments boundary. **Three runtimes:**

| Runtime | Holds | Runs | Database role |
|---|---|---|---|
| **Payments** | the Paystack key and signing secret; **nothing else** | P9's worker: wallet creation (when on), event confirmation, order sending and lookup, reconciliation | `alphakolect_worker` (unchanged): P9's ten worker functions |
| **Platform** | relay, mail and storage credentials; **no Paystack key, no financial scheduled task** | P12's relay and delivery, mail, documents | a platform role (P12 and P15 name it); **cannot start a financial scheduled task** |
| **Core jobs** | **database credentials only** | billing passes (`billing.settle_merchant`, the run and the sweep), investment maturity, loan balance verification, retention purges, KYC scheduling (`jobs.run_scheduled_task`) | **a core-jobs role, a name for P15's matrix to fix**; **not** `alphakolect_worker` |

**Consequences for P9's contract.** (a) `billing.settle_merchant` is **not** granted to `alphakolect_worker`; it is granted to the core-jobs role. (b) §18.1's chain now reads: the core-jobs role calls `settle_merchant`; `alphakolect_app` calls only the `pay_now` wrapper; **no payments role and no platform role can call `settle_merchant` or `check_settled_share`**. (c) P9's ten worker functions stay on `alphakolect_worker` and are **not** granted to the core-jobs or platform roles. (d) `alphakolect_jobs` as a single name is not adopted. (e) The earlier row naming `alphakolect_worker` as the runtime of the KYC calls (§10) is the payments runtime only: `record_event` and `record_order` call `kyc.record_inflow` and `kyc.settle_outflow` inside P9's definer functions, on the payments runtime. P15 owns the role names and the provisioning.

## 6. The worker-role check, planned to validate per-role privileges (D-07)

**Status: `planned`; no code.** Today `worker-role.sql` confirms the role's attributes, memberships, absence of table, view and sequence privileges, no create right, and that it can connect. **It does not check function privilege at all**: it would pass if the worker or the API's role could execute a function it should not, or lacked one it needs. That is the gap D-07 names ("reject excess privilege, not only confirm sufficiency").

The revised check, once the matrix exists:

1. For **each role in the matrix**, the exact functions it may execute. The check reads `pg_proc` and the ACLs (effective privilege, including through `PUBLIC` and role membership) and fails on **any function not listed** and on **any listed function it lacks**, naming both, never a value or a password.
2. Cross-role: no function is executable by both `alphakolect_app` and a worker role unless the matrix lists it (today `store_event` is the API's alone among the worker's set).
3. No role has table, sequence or schema-create rights beyond the matrix; `PUBLIC` holds no execute on a payments function.
4. It stays read-only, prints no secret, and runs per environment; a second mode compares the deployed role names and the existence of their secrets with the matrix, which P14 verifies and P15 provisions.
5. **Tests** (CI, on a throwaway database): grant one extra function to each role and require the check to fail; revoke a needed one and require it to fail; add a membership; grant `PUBLIC` execute. A check that cannot fail is not a check.
6. The existing `function-grants.test.ts` inventory is the starting list; the matrix replaces it as the source, and the two must agree.

**Owner split.** Matrix and runtime mapping: P15. The grants for P9's own functions and the check's P9 rows: P9. Verification of deployed identities against actual grants: P14. P12's relay grants: P12.

## 6.1 The least-privilege check, stated as two-sided (D-07, CF-02)

**Label: WORK TO DO, NOT A CONTROL.** Today's `worker-role.sql` (at `7a80448` and unchanged since) does **not** reject excess function privilege. It is not described anywhere as a least-privilege check until the work below exists and its tests pass in CI on a named head.

| Side | The check must | Failing it means |
|---|---|---|
| **Positive** | Each role in the matrix can execute **every function it is listed for** (schema-qualified name, signature) | A listed function the role cannot execute: the runtime fails in production |
| **Negative, functions** | **No function outside the matrix is executable** by the role: not by direct grant, not through `PUBLIC`, not through any role it inherits from | An unrelated sensitive function executable by the worker, or a worker function executable by the API's role |
| **Negative, schema and tables** | No `CREATE` on any schema or the database; no `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` or `REFERENCES` on any table, view or sequence use beyond what the matrix lists (today none) | Any mutation privilege the matrix does not document |
| **Inheritance** | The role has **no membership** and no role is a member of it; effective privileges are computed with inheritance, never from direct grants alone | A broader privilege arriving through a membership |
| **Equality** | The **effective grants equal the documented matrix**: the matrix lists exactly what is granted, in both directions; a difference either way fails | A drift between the document and the database |

The check stays read-only, prints no password or connection detail, runs per environment, and is **tested in CI by making it fail**: one extra function granted to each role; a needed function revoked; a membership; `PUBLIC` execute; a table privilege; a schema-create right. A check that cannot be made to fail is not a check.
**Owners:** P9 the check and the bootstrap; P15 the runtime-to-role mapping and the matrix; P12 proposes its own functions' privileges (CF-02: the exact names of its three KYC functions are P12's to supply); P14 verifies the deployed identities against actual grants. No P9 or other function is granted to `alphakolect_worker` in any plan until the matrix is complete.

## 7. What P9 owns of the credit path (O-2): external provider-originated credits and payouts only

**Status: recorded, answering `CROSS_PHASE_DECISIONS.md` §8.4.** P9 owns **external provider-originated credits** (a confirmed Paystack deposit) and **the order and payout path**. P9 does **not** own every credit entry in the books.

| Operation | Class | Owner | Posting mechanism |
|---|---|---|---|
| Paystack deposit confirmed and credited | external payment credit | **P9** | `record_event`, through P6's posting core |
| Payout to an external bank account (`not-authorized`) | external payout | **P9** | `create_order`, `record_order` |
| Subscription book entry between two shares | internal ledger transfer | P10 | P6's posting core, directly |
| Billing charge against an internal wallet | billing internal posting | P10 | P6's posting core |
| Loan disbursement, investment maturity | domain financial posting | P11 | P6's posting core |

"Financial credit posting", in P9's contract, means the **external class only**. The posting core and its invariants are P6's; no domain adds a second posting mechanism, and P9 does not add one either: its postings use the core.

**P10's request R3 is confirmed on this basis [V: R3 as written in `P10_P9_CONTRACT_REQUESTS.md` on `feat/p10-billing-paystack`].** R3 asks whether a subscription may be posted directly by P10 as a book entry, outside the credit path and payment orders, and whether the reconciler's pooled sum is unchanged. P9 agrees to both, with two conditions:
1. **Atomic and balanced:** the business side (Dr 5100 / Cr 1100) and the platform side (Dr 1100 / Cr 4100) post in **one transaction**, so that Σ of every 1100 is never observed changed. A reconciler pass that read between two separate transactions would record a false finding.
2. **The key is P10's:** P10 owns the idempotency of a subscription per subscription and period (D-01); P9 does not see it.

**Supersession.** Section 4 of this contract (written before O-2) listed a *book transfer to the platform (a subscription)* as a kind the P9 entry point would take. **That kind is withdrawn.** The P9 hook (section 4) covers **payouts and external orders only**. A subscription does not go through it, and P10's reservation (its P10-14) stays withdrawn, as P10's revision 9 already says.

**Consequence for the available-amount check.** A subscription posts through P6's core and so passes no P9 gate. Whether it may draw on pending-settlement money is the open point in 2.5 (reviewer and P10). The available check P9 owns applies to the payout path only.


## 8. The P9 baseline: ancestry, commits since, superseded statements, locations and pins (O-4)

**Verified by me [V], 29 November 2026, with `git merge-base --is-ancestor` and `git log`:** `7a80448022bd88d4c34d99645b4066f0b18aaf9d` **is an ancestor** of `ec9c13172cf5fe2bb95808744c6ff2b241e6353d` (the head of PR #13 when I read it), and of `322135d`. **28 commits** lie between `7a80448` and `322135d` (this was also the parent's count), and **7 more** between `322135d` and `ec9c131` (all `docs(cross-phase)`). `git diff --name-only 7a80448 HEAD` lists **six files, all under `docs/architecture/`**: `CROSS_PHASE_DECISIONS.md`, `P9_CROSS_PHASE_CONTRACT.md`, `P9_DEPENDENCY_CONTRACT.md`, `P9_HOSTILE_VALIDATION.md`, `P9_IMPLEMENTATION_PLAN.md`, `P9_STATUS_AND_CLOSING_PLAN.md`. **No code, migration or test changed.**
**Consequence:** `7a80448` is a historical baseline whose code is unchanged in the current head. A review of `7a80448`'s code stands for the code at the current head; **a review of `7a80448` is not a review of the documents added since**, which are the dependency contract, the hostile-validation record, the status record and the cross-phase contract. The commits that added them are listed by `git log 7a80448..HEAD` on PR #13; the ones this lane made are `6da6c4e` to `322135d` plus the commits of this revision.

**Statements superseded by later decisions (recorded, not hidden):**

| Where | What it said | Now |
|---|---|---|
| `P9_DEPENDENCY_CONTRACT.md` §4 | The P9 entry point takes a "book transfer to the platform (a subscription)" | **Withdrawn** by O-2: section 7 |
| `P9_DEPENDENCY_CONTRACT.md` §2, "Open question for the reviewer" | Recommends 1100 stay single | Replaced by 2.5, with O-3's "provisional" |
| `P9_CROSS_PHASE_CONTRACT.md` §1 | The list of surfaces and their stability | Superseded by the statuses in section 1 of the dependency contract; its object inventory (§2) stands |
| `P9_CROSS_PHASE_CONTRACT.md` §5, P10 row | "P10 changes P9's functions (`create_order`, `record_order`, new order findings) by forward migrations on its own branch" | **Wrong after D-04:** P10 does not edit P9's credit path or orders; it makes a contract request to P9 |
| `P9_STATUS_AND_CLOSING_PLAN.md` §6 item 3 | Withdrawals gated on the available amount "is a gate on P10" | P9 owns the available check in the payout path (section 4) |
| `P9_IMPLEMENTATION_PLAN.md` §16.4 condition 4 | Settlement timing read as a question | P9-35 is `unresolved` and the reconciler is not settlement-aware (section 3) |

**Current document locations** (all on `feat/p9-paystack`, `docs/architecture/` unless stated): the plan `P9_IMPLEMENTATION_PLAN.md` (§16); the status record `P9_STATUS_AND_CLOSING_PLAN.md`; **the dependency contract `P9_DEPENDENCY_CONTRACT.md`** (the one downstream lanes pin); the object inventory `P9_CROSS_PHASE_CONTRACT.md`; the hostile-validation record `P9_HOSTILE_VALIDATION.md`; the readiness report `P9_LOCAL_READINESS_REPORT.md`; the money-flow matrix `P9_MONEY_FLOW_MATRIX.md`; the research `P9_PAYSTACK_DVA_RESEARCH.md`; the payout record `P9_PAYOUT_DEPENDENCY_RECORD.md`; the register `CROSS_PHASE_DECISIONS.md` (the parent's); the sent Paystack email's record `docs/business/P9_PAYSTACK_REQUIREMENTS_SENT.md`.

**P9's exact dependency pins as of this revision**

| Pin | Value | Used for | Class | What invalidates it |
|---|---|---|---|---|
| P9 code | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` | everything built (section 1 rows 1 to 8, 15) | implementation-required for P10, P15 | any code, migration or test change on this branch; the reviewer's findings on PR #13 |
| P9 documents | the head of PR #13 that carries this revision (reported in the PR comment and the lane's report, since a commit cannot name itself) | sections 2 to 8 | planning-only until the reviewer approves | any later commit to the contract files |
| Decision register | `ec9c131`, `CROSS_PHASE_DECISIONS.md` | D-01 to D-11, O-1 to O-4 | planning | a revision of the register |
| Base | `main` at `031e4db138c6955d16a17b27998c5dc54a26eb10` | the contract check | implementation | `main` moving |
| P10 | `feat/p10-billing-paystack`, request file `P10_P9_CONTRACT_REQUESTS.md` (R3 read; the others not re-read in this revision) | R3 confirmation | planning | P10 revising its requests |
| P6 | `20261023000100_ledger_core` (accounts and templates P9 uses) | 1100, 2290, 4100, 5100, templates | implementation | a chart change by P6 |

P9 depends on no other lane's code. It depends on P6 for the posting core and chart, P5 and P4 for sessions, permissions and tenancy status, and P15 and P14 only for operating and verifying the worker, as `P9_HOSTILE_VALIDATION.md` §6 states. **Downstream lanes re-pin only to a head the reviewer has seen**, and say so in the commit that re-pins.


## 9. Nested lock footprints P9 declares (CF-14)

**Status: `planned`. Nothing in `lock-plan.ts` has changed; the entries below are declared here, as the register's §10.1 asks the owner of the calling function to do, and go into `lock-plan.ts` only with the code, after authorization.** The category map is the register's §10.1 (18 payments, 19 billing, 20 loans, 21 investments, **22 limits and policy `kyc.*`**, 23 restriction rows, 24 documents, 25 support, 26 schedules and relay state, **27 outbox ingress and dedupe keys, the highest any producer reaches**, 28 delivery). Locks are taken in ascending category. For the ledger categories I use the guard's own (12 idempotency claim, 14 balance projections, 15 journal entries, 16 customer, 18 payments).

| Function | In `lock-plan.ts` today **[V, `packages/db/test/support/lock-plan.ts`, head `cc71cea`]** | Declared footprint, planned | What adds the new categories |
|---|---|---|---|
| `payments.create_order` | `planned: ['+18']` (one contested insert into `payment_orders`) | **18, then 22**, then the contested insert `+18` last (L3) | `kyc.decide_outflow` (P12) locks the business's usage row inside this transaction (P12's D7). The exact tokens and modes are set by running the guard on the branch tips |
| `payments.record_order` (order completion) | `['14:NKU', '18:NKU', '+15']` | **14, 18, then 22**, then `+15` | `kyc.settle_outflow` settles the reservation under the usage row |
| `payments.record_event` (a confirmed deposit) | `['14:NKU', '18:NKU', '18:W', '+15', '+18']` | **14, 18, then 22**, then `+15` and `+18`, and **27 last, only when an inflow that exceeds a limit enqueues** an event | `kyc.record_inflow` updates the usage row; `jobs.enqueue_event` (P12) takes 27, the highest, last |
| `payments.claim_*`, `store_event`, `record_finding` | unchanged | unchanged; none calls `kyc` or enqueues | |

**Differences I could not reconcile, stated rather than hidden.** (1) The register's order for `record_event` reads "12 to 15, 18, 22, then 27". **The plan at `cc71cea` shows no category 12 for `record_event`**; I have taken 14, 15 and 18 from the guard and not added 12. If the reviewer expects the idempotency claim (12), that is a question about the deposit's key, which P9 holds as a unique index on `(provider, provider_tx_id)`, not as a ledger claim. (2) The `+18` contested insert stays last per the guard's L3, which means 22 is taken **before** the insert; the register says "18 then 22", and the two agree only if 18 means the rows read and locked before the insert. Neither is proven by anything I ran. **The guard is not run here (tests run in CI only), and it is not treated as evidence until P-25 is understood (register §10).** The lock-plan edit, the migration and its test come after an authorization that does not exist.


## 10. The KYC call chain and the privileges that follow it (CF-15)

**Status: `planned`; P12 owns the functions, P15 the matrix, P9 the callers.** P9's definer functions call P12's three `kyc` functions; **the payments runtime and the API role therefore need no `EXECUTE` on any `kyc` function.**

| Caller (P9, `SECURITY DEFINER`, owned by the migrator) | Calls (P12, as the register's §10.2 gives the signatures) | Runtime that reaches the caller |
|---|---|---|
| `payments.create_order` | `kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text)` | none today: `create_order` has no grantee; the order path is planned (section 4) |
| `payments.record_order` | `kyc.settle_outflow(p_order_ref text, p_outcome text)` | `alphakolect_worker` (payments runtime) |
| `payments.record_event` | `kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text)` | `alphakolect_worker` (payments runtime) |

Because a definer function runs with its owner's rights, the owner path (the migrator) holds `EXECUTE` on the three, `PUBLIC` is revoked, and **no grant to `alphakolect_worker` or `alphakolect_app` is requested**. P15's matrix must remove any direct row. Fail-closed on policy unavailable (section 4) is inside the caller.

**Tests, to be written with the code (CI):**
- **Positive:** the P9 operation that reaches each `kyc` function runs under the role that is meant to run it, and the limit is evaluated or recorded (allow, deny, unavailable). A deposit through `record_event` runs `record_inflow`; a completed order runs `settle_outflow`.
- **Negative:** `alphakolect_worker` and `alphakolect_app` **cannot call any `kyc` function directly** (a direct call is refused with a permission error), and `PUBLIC` cannot. This is a row of the two-sided check (6.1): an excess function privilege rejected.
- **Chain:** removing the owner's `EXECUTE` makes the P9 operation fail closed, not silently skip the limit.

None is built or run; the signatures are P12's as quoted, and I have not read P12's functions. The matrix is incomplete until it lists P12's `jobs.*`, P10's billing functions, P11's maturity function, the API role beyond payments, the read-only role, the migrator and the operator (register §10.2): no one may claim that effective grants equal the approved ones before then.


## 11. Pins for P10 and P15, and what their trees lack (CF-13)

**Verified by me [V], 29 November 2026, with `git merge-base` against the remote heads:**

| Lane | Branch and head read | Merge-base with P9 | Behind P9 | Contains P9's code | Lacks |
|---|---|---|---|---|---|
| **P10** | `feat/p10-billing-paystack` `3cec97d` | **`7a80448`** (not `ae3e7cf`, not the current P9 head) | 59 commits of this branch's present head | yes: the code at `7a80448` | the dependency contract `P9_DEPENDENCY_CONTRACT.md`, the cross-phase contract `P9_CROSS_PHASE_CONTRACT.md`, the hostile-validation record `P9_HOSTILE_VALIDATION.md`, the status record `P9_STATUS_AND_CLOSING_PLAN.md`, the register `CROSS_PHASE_DECISIONS.md` and everything in it (searched its tree: none present) |
| **P15** | `feat/p15-infrastructure` `67f2e96` | **`7a80448`** | the same set | yes | the same documents |
| P11, P12, P14 | `89b29b8`, `1c1d6df`, `8ce7f8b` | `031e4db` (`main`) | the same set and the whole of Paystack's revision | **no**: they lack P9's revision-8 code too | the same documents, and the Paystack adapter, the worker and the migrations |

**What this means.** The code P10 and P15 build against is the code at `7a80448`, and it is **unchanged** in the current P9 head (the commits since are documents only, section 8). **What they do not have is the contract documents**, so a pin to "P9's contract" in their plans points at a file their own tree does not hold. Until a reviewed integration step brings them in (D-11, not yet allowed), each lane records in a commit **which P9 revision it relies on and states that the revision is not in its own tree**; nothing is rebased automatically and no branch structure changes (register §10.5).

**The pins P10 and P15 should record, as P9's proposal for the reviewer to confirm:**

| Pin | Value |
|---|---|
| Code | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` (in their tree) |
| Contract documents | `docs/architecture/P9_DEPENDENCY_CONTRACT.md` on PR #13 at the head the reviewer has seen (sections 1 to 11); **not in their tree** |
| Decisions | `CROSS_PHASE_DECISIONS.md` §8 to §10 on PR #13, at the same head |
| Sections each relies on | P10: 1100 (§2, provisional; its postings are gated), the hook (§4), the baseline (§8), the lock footprints (§9), the three alternatives (§2.5). P15: the role rows and the check (§5, §6, §6.1), the KYC call chain (§10), the worker assumptions (`P9_CROSS_PHASE_CONTRACT.md` §4) |
| What invalidates the pin | the reviewer's findings on PR #13 that change code; Paystack's reply; a settlement decision (P9-35); a revision of the register |


## 12. Three separate operations, not one generic transfer (reviewer, 30 November 2026)

**Status: recorded for the reviewer. The owner's confirmation of this reading is asked in `docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` and is unanswered; Paystack's reply is awaited on the points marked.** **No provider-level transfer between dedicated accounts is claimed to exist, and none is claimed to be free.** Paystack documents money leaving the balance only as a transfer to a bank account (`vaTransfer` is false in the adapter, `P9_IMPLEMENTATION_PLAN.md` §16.2). A direct transfer between two dedicated accounts is a question to Paystack, drafted and **unsent** in `docs/business/P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md`, to be sent only if Paystack's reply to the email sent on 28 November does not settle it.

| | (a) External funding of a customer's dedicated account | (b) Internal customer wallet to an Ajo or merchant destination | (c) Internal business wallet to the platform (subscription) |
|---|---|---|---|
| What it is | A person sends a bank transfer to their own account number | A change in AlphaKolect's books between two shares | A change in the books between a business's share and AlphaKolect's |
| Calls Paystack | **Yes: the only one that does** (notification, then confirmation by Paystack's API) | **No** | **No** |
| Paystack fee | **Yes: Paystack's own fee on the inbound transfer** | **None** | **None** |
| Moves between provider accounts | No: money arrives in the one balance | No | No |
| Owner of the operation | **P9** (external provider-originated credit) | the domain of the destination (P8/P11/P10), through P6's posting core | **P10**, through P6's posting core (O-2, §7) |
| Does `payments.*` take part | `record_event` posts it | **No** payment order, no provider transaction | **No** |
| Built today | For a **business's** wallet only (a business's dedicated account); the customer-wallet form is `not-authorized` (OPEN-12, §1 item 12) | **Not built** (customer wallets are off) | Planned by P10; gated by 1100 (§2) |

### (a) in detail: what the books show, none of it assumed

Every figure is **read from Paystack's confirmed transaction**, never typed, estimated or defaulted. **That is the rule the correction must establish, not what the code does today: a missing or null fee is read as zero and credited at the gross (finding F-1, `P9_FEE_CORRECTION_PLAN.md`).** Other unclear answers are `UNKNOWN_OUTCOME`.

| Item | Source | As built |
|---|---|---|
| Gross sent | `amount` of the confirmed transaction, kobo | Read from Paystack's response |
| Paystack's actual fee | `fees` of the same response, kobo | Read from the response (`feeMinor`), **never the published 1%** (that figure is for preliminary modelling only, P9-34) |
| Net credited | gross less fee | Credited: Dr 1100 / Cr 2290 for the net, once per transaction |
| **Deducted or added** | Not stated by Paystack in anything read | **Taken as deducted from the gross** (P9-14): the payer sends the gross, the wallet is credited the net. **Unproven** until a real test deposit (conditions 1 and 4, D2c) and Paystack's reply (item 5 of the sent email). If the fee is added on top by the payer, net equals the amount sent and the entries are the same with different figures |
| Who bears it | the owner | **Business wallet:** the business (owner Q2, 19 November). **Customer wallet:** the reviewer's reading is the customer; **the owner has not confirmed it** (Q5 of the new form). Either way **no separate fee entry is made**, since the books are credited the net |
| Settlement state | P9's state, unbuilt | Credited at once, available balance moves at settlement; shown as pending until then. **P9-35, unresolved** (§3) |

**Journal entries (a), as built for a business's wallet:** Dr 1100 (business) / Cr 2290 (business), net, template `wallet.received`. Entries for a **customer's** wallet are **not defined**: they belong with OPEN-12 and P6, and I do not invent account codes here. When defined they must keep the same rule: the net as Paystack states it, credited once, with no fee posted separately.

### (b) and (c): ledger only

| | Entries | Provider call | Fee | Effect on reconciliation (`A + P = Σ + U`, §2.3) |
|---|---|---|---|---|
| (b) | The destination domain's, through P6's core, balanced. **P9 does not define them** | none | none | Σ unchanged: a share moves inside one balance. If customer wallets exist, **Σ must include them**, which the reconciler does not do today (it sums business and platform wallets): a P9 change to be made with OPEN-12 |
| (c) | Business: Dr 5100 / Cr 1100. Platform: Dr 1100 / Cr 4100. **One transaction, two ledgers** | none | none | Σ unchanged |

**Wording the project must correct (reviewer, priority 4).** Any business-rules or plan text describing a wallet-to-wallet movement as if money moved between provider accounts is wrong in the model P9 builds. P9's own text: `P9_IMPLEMENTATION_PLAN.md` §3.5 and §16.6 already say a subscription is a book entry, which agrees; **`BUSINESS_RULES.md` was not read by me for this revision**, so I cannot say where its wording needs changing. The owner's confirmation (Q1 to Q4 of the form) is what lets the documents be reconciled.


## 13. Pins by path (historical: superseded by `CROSS_PHASE_PIN_REGISTER.md`)

**Verified by me [V]** with `git log -1 --format=%h -- <path>` on the branch at its state when this section was written. A pin is a document and the commit that last changed it, **not a branch head**: a later commit to another file does not move it. The two files this revision changed, the contract and the matrix, are pinned by the commit that carries this section, which a commit cannot name itself; it is reported in the PR comment and in the lane's report.

| Path (all on `feat/p9-paystack`) | Last changed by | Use |
|---|---|---|
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | the commit carrying section 13 | what downstream lanes pin |
| `docs/architecture/P9_MONEY_FLOW_MATRIX.md` | the commit carrying its §9 | scenarios and the three operations |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | `13f551a` | object inventory (§1 and §5 superseded in part, §8) |
| `docs/architecture/P9_HOSTILE_VALIDATION.md` | `379830e` | threat tables |
| `docs/architecture/P9_STATUS_AND_CLOSING_PLAN.md` | `47a0532` | status and remaining work |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `0225ce9` | plan revision 8 |
| `docs/architecture/P9_LOCAL_READINESS_REPORT.md` | `0dbcea5` | environment readiness |
| `docs/architecture/P9_PAYOUT_DEPENDENCY_RECORD.md` | `3433929` | what payouts need |
| `docs/architecture/P9_PAYSTACK_DVA_RESEARCH.md` | `a87c47f` | the research |
| `docs/architecture/P9_SANDBOX_IN_CI.md` | `ea0402a` | running the sandbox in CI |
| `docs/business/P9_PAYSTACK_REQUIREMENTS_SENT.md` | `1ab10a8` | the email sent on 28 November |
| `docs/business/P9_OWNER_PAYSTACK.md` | `1081e2c` | the owner's Paystack answers |
| `docs/business/P9_CUSTODY_CONFIRMATION_REQUEST.md` | `b22abf0` | custody request, not sent |
| `docs/business/P9_TRANSACTPAY_CLOSURE_CHECKLIST.md` | `c26b61d` | closure checklist, nothing done |
| `docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` | `2db8230` | the owner's confirmation of the wallet-flow reading, unanswered |
| `docs/business/P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md` | `3b0dec7` | unsent draft |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` (the parent's) | `9e44a16` | D-01 to D-11, §8 to §11 |
| `docs/architecture/CROSS_PHASE_HEAD_UPDATE.md` (the parent's) | `c94848f` | head update |
| `docs/architecture/CROSS_PHASE_REVIEW_PACKAGE.md` (the parent's) | `7511faa` | the review package |
| P9 code | `7a80448` (unchanged since; the commits after it are documents only) | everything built |

Pins in the earlier sections of this file that name a head (§8 and §11) are replaced by this table for any lane that wants a path-and-commit pin.


## 14. P9-35: settlement sources and the per-business settled share (X-08, X-09)

**Status: DESIGN, UNDECIDED, UNBUILT. Nothing here is adopted, authorized or in the code.** It answers the reviewer's request for the candidate sources, what each would prove, which is undecided and why, and a per-business figure derivable from **one** pooled provider balance. P10 needs it to return `awaiting_settlement`.

### 14.1 Three amounts, kept apart

| Amount | Meaning | Where it comes from | Scope |
|---|---|---|---|
| **L**, the confirmed ledger share | What AlphaKolect has confirmed Paystack received for the business, net of the fee, less what has left it: the balance of the business's **1100** | The books | per business (and the platform) |
| **S**, the settled share | The part of L that is backed by **settled** funds, and so may be withdrawn or relied on for an operation that needs settlement | **P9's own settlement state per transaction** (14.3), not the ledger and not the provider balance | per business |
| **A**, the provider's available balance | What Paystack says may be withdrawn from the one balance | Paystack (`GET /balance`) | **one pool**, the whole integration |

Paystack has one balance and **no per-business figure**, so **S cannot be read from A**. It is computed from P9's records, and A is used to **check** the sum of the S figures, never to derive one business's S. No amount stands in for another: L is not S, S is not A, and no ledger entry is made, delayed or adjusted because of S or A.

### 14.2 The candidate sources

| # | Candidate source | What it would prove | What it would not prove | Status |
|---|---|---|---|---|
| 1 | **A transaction's status** (the confirmation `GET /transaction/verify/{reference}` returns success) | That Paystack has accepted the payment. It is the credit trigger (S1) | **Nothing about settlement**: a successful transaction may be unsettled. Using it as proof of settlement is the error P9-35 exists to prevent | Built (credit only). **Rejected as a settlement source** |
| 2 | **A settlement report or settlement response**, listing the transactions of a settlement and its date, if Paystack offers one | That a named transaction was included in a settlement, and when: **the only candidate that proves settlement per transaction** | Whether the money is already in the available balance (a report can lead or lag the balance); completeness (a missing line is not proof of non-settlement) | **Not read or tried by P9.** Whether such a report exists for dedicated-account deposits, its fields and its lag are unknown [A] and are item 6 of the email sent on 28 November |
| 3 | **Another Paystack response**: a settlement-related field on the transaction object, or the balance response's own breakdown, if any | A field on the transaction would prove settlement for it; a balance breakdown would prove the pool's pending portion | A pool figure does not say **which** transactions are settled; a field's meaning is unseen | **Unseen:** no real deposit has been made (D2c), so no response with settlement data has been observed |
| 4 | **A T+1 rule** (a transaction settles the next business day, from Paystack's published terms) | Nothing: it is a **model**, not an observation. It gives an *expected* date | That settlement happened; it fails on a holiday, a hold, a changed schedule or a dispute | A rule published in Paystack's documentation (the DVA research); **may only set an expectation and a staleness bound, never mark a transaction settled** |

**Which is undecided, and why.** The source is **undecided**, because (i) no real deposit has been made, so no response containing settlement data has been seen (condition 4, D2c); (ii) Paystack's reply to item 6 of the sent email is awaited; (iii) the choice, and its staleness bound, is the reviewer's. **P9's recommendation [R, NOT ADOPTED]:** source 2 if Paystack offers a per-transaction settlement listing for these deposits, cross-checked at pool level by source 3's balance; source 4 only for the staleness bound; source 1 never. If no per-transaction source exists, a business's S cannot be proven and **S must stay 0 for any amount until the pool's A has risen to cover it and a person (or a rule the reviewer accepts) attributes it**: that case is conservative and slow, and it needs the reviewer's decision.

### 14.3 How S is computed

1. **State per transaction** in P9's payments tables, beside the transaction and not in the ledger: `pending` (credited, not settled), `settled` (source 2 or 3 says so), `held` (a contradiction or reversal reported: the `review` state of §2.1). A `settled_at` and the source's reference are recorded with the state.
2. For a business: **P** = the sum of its credited deposits (net) in `pending`; **D** = the sum in `held`. **S = max(0, L − P − D).**
   This is the **conservative rule**: spending consumes settled money first, so pending and held money is never treated as spendable. If L is smaller than P + D (spent more than settled; possible only after a reversal, or under alternative 1 of §2.5) S is 0 and the shortfall is a **finding**.
3. **The pool check:** the sum of every S (businesses and platform) plus **U** (unmatched money at Paystack, not yet in the books) equals **A**. **Extended by the reporting-lag item T in §19: `ΣS + U + T = A`.** A difference is a finding (§2.3), changing nothing.
4. **Lag.** S lags real settlement by the polling interval plus Paystack's reporting delay; the lag **only makes S smaller**, which fails safe. A source that is unavailable leaves S unchanged and the pass reports "unknown", never a guess.
5. **Who may read it:** one P9 definer function, `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint)` (§18.2): no login role may execute it, and only P10's definer function calls it, passing the merchant of the billing row it has locked (§18.1). It is the only way another phase reads these figures. (An earlier sentence here said the business comes from the caller's session or order and never from an argument; it is **superseded** by §18.1 and §18.2 and removed.)

### 14.4 What the interface returns to P10

| Result | When | P10's behaviour |
|---|---|---|
| `ok` | S is at least the amount asked | may proceed |
| **`awaiting_settlement`** | L is at least the amount asked, S is less | **not a suspension and not a failure:** the charge waits; the business is not restricted for it |
| `insufficient` | L is less than the amount asked | the ordinary shortage |
| `unknown` | the settlement source is unavailable or undecided | fail closed: treated as `awaiting_settlement`, never as `ok` |

Under the planning default (§2.5 alternative 3), **every operation that spends a business's share uses S**, not L.

### 14.5 How unmatched money and a late reversal appear

| Case | L | S | P / D | Pool check |
|---|---|---|---|---|
| A deposit credited, not settled (990,000 net) | 990,000 | 0 | P 990,000 | A + P covers it; no finding |
| It settles | 990,000 | 990,000 | P 0 | agrees |
| **Unmatched** deposit (198,000 net) | not in any business's L | not in any S | not in P or D | counted in **U**, so the pool check agrees; a person resolves it, and then it enters that business's L with the state the transaction already has (settled if it settled) |
| **A reversal reported after a subscription of 500,000** (L 490,000, deposit 990,000 now `held`) | 490,000 | max(0, 490,000 − 990,000) = **0** | D 990,000 | A has fallen; the shortfall (L − D < 0) is a **finding** for the platform team; **no automatic entry**. What happens to the subscription is the decision in 14.6 |

### 14.6 A late deposit reversal after a subscription charge (X-10)

**Register §17.1: the late reversal stays an open decision for the owner, P6 and the reviewer; no automatic negative balance and no automatic reversal is introduced by assumption.** Unchanged: the **three alternatives of §2.5** stand, none adopted: (1) the subscription stays posted and the business owes AlphaKolect (a negative 1100, which conflicts with P6's non-negative invariant unless P6 approves it); (2) the subscription is reversed and the invoice reopens; (3) a subscription cannot draw on unsettled money. **The reviewer, P6's owner and the project lead decide.** P10's recommendation is **alternative 2 (reverse and reopen)**; P9's planning default stays **alternative 3** (§10.4 of the register), which makes the question arise only if an unsettled deposit was drawn on. P9 states no preference between 1 and 2 beyond what 2.5 records, and holds the facts: the finding, the figures L, S, P and D, and the `held` state.


## 15. Planned tests the reviewer found missing (O4, O5, X-16)

**Status: `planned`. No test is written, no code changed. Each runs in GitHub Actions on PR #13 when authorized; none is run on a laptop.** A failing test of these is recorded as a finding, never weakened or skipped.

### 15.1 O4: an internal ledger movement never calls the Paystack adapter

| Part | Test | Fails if |
|---|---|---|
| Behaviour | A recording provider double (every method counts and **throws**) is injected into the application. An internal movement (b) or (c) is run through P6's posting core, and the test asserts **zero** adapter calls and **no** row created in `payments.payment_orders`, `payments.provider_transactions` or `payments.provider_events` | any adapter method is called, or any such row exists |
| Structure | An import-boundary test: only `modules/payments` and the worker may import the Paystack adapter or the provider port's implementation; P10 and P11 modules may not | a domain module imports the adapter |
| Negative control | The same test with a deliberately wrong operation that does call the double must fail (a test that cannot fail is not a test) | the control passes |

The operations under test belong to P10 (c) and the P8b/P11 destination domains (b); **P9 provides the double and the boundary test, and each of those lanes supplies its operation.** (b) cannot be tested before customer wallets exist.

### 15.2 O5: a fee that is missing, invalid or inconsistent never produces a credit

**Finding F-1 (verified by me, reading `apps/api/src/integrations/payments/paystack-provider.ts` at `7a80448`, unchanged since): the transaction lookup treats a `fees` field that is missing or `null` as a fee of `0`** (`const fee = data.fees === null || data.fees === undefined ? 0n : kobo(...)`). A response without a fee would therefore be **credited at the gross amount**, which is an **assumed fee of zero**, against the rule that no fee is assumed. This is recorded as a finding, **not changed here (docs only)**. Whether a null fee can legitimately mean "no fee" for a dedicated-account deposit is unknown and is for Paystack's reply and a real deposit (D2c); until then the conservative rule is not to credit.

| Test | Input | Expected |
|---|---|---|
| Fee **missing** | response with no `fees` | **no credit**; the event stays pending or goes to review; **F-1 makes this fail today** |
| Fee **null** | `fees: null` | no credit (same) |
| Fee **invalid** | negative, a decimal, a non-digit string, an object or array, a number beyond a safe integer, `NaN`, a string of more than 19 digits | no credit; refused as an invalid event |
| Fee **inconsistent with the response** | fee greater than the gross; a currency other than NGN; any further inconsistency a real response shows (to be added after D2c, from the real shape) | no credit |
| **Correct** gross, fee, net | **property-based:** random gross and fee with 0 ≤ fee ≤ gross | credited exactly `gross − fee`, in one balanced entry (Dr 1100 / Cr 2290), once; the pool's A rises by the same net in the stand-in |
| **No credit when the fee data is invalid** | each invalid case through the worker and `record_event` | zero journal entries, zero receipts, a finding or a retry, never a credit |
| Settlement | the net is credited as `pending` until settled (P9-35) | no ledger difference from the state |

### 15.3 X-16: the range rule for amounts, and its test in three places

**What each layer accepts today [V]:**

| Layer | Rule today |
|---|---|
| Provider parser `kobo()` (`paystack-provider.ts`) | a JSON number that is a safe integer (at most 2^53 − 1, 9,007,199,254,740,991) and not negative; or a string matching `^\d{1,18}$` (**up to 18 digits, leading zeros allowed**) |
| Wire contract `AmountMinor` (`packages/contracts/openapi/v1.json`) | a string matching `^(0\|[1-9][0-9]{0,18})$`: **up to 19 digits, no leading zero** |
| SQL (`amount_minor bigint`) | at most **9,223,372,036,854,775,807** (19 digits) |
| **Table `CHECK`** on `provider_transactions` and `receipts` | `amount_minor BETWEEN 1 AND 10000000000000`: **a fourth rule, 10^13 kobo (₦100 billion), and a minimum of 1, which is P6's shared money-range rule and not decided inside P9 (register §17.1)**, so a net of zero or above the ceiling makes `record_event` raise (`P9_FEE_CORRECTION_PLAN.md` §6, G-A) |

**Three differences, and one fact the reference does not state (the table `CHECK` is the third, found while reading the credit path).** The parser accepts 18 digits and the wire contract 19. **The wire contract's 19-digit pattern admits values from 9,223,372,036,854,775,808 to 9,999,999,999,999,999,999, which a `bigint` column cannot hold:** the wire contract alone would let an amount through that SQL rejects with an overflow error.

**The rule P9 will align to.** The **wire contract is the reference for the form** (a non-negative decimal digit string, **no leading zeros**, at most 19 digits). **The effective upper bound is the largest `bigint`, 9,223,372,036,854,775,807**, in all three places. The wire contract does not state that bound; **I ask P2 and P6 to add it to the contract**, since P6 will own shared arithmetic and P9 will not decide a bound alone. For a JSON number P9 keeps the stricter safe-integer limit, because a larger number has already lost precision. Until P6 publishes the shared module, **P9 changes no code**.

**Tests (CI, when authorized), in each place and across them:**

| Place | Boundary tests |
|---|---|
| **Parser** | `0`, `"0"`; `"00"`, `"01"` (leading zero: refused once aligned); `-1`; `1.5`; `"1.0"`; 18, 19 and 20 digits; `9223372036854775807` (accepted); `9223372036854775808` (refused); `9999999999999999999` (refused); a number above 2^53 − 1 (refused) |
| **TypeScript validation** (the contract schema and request validators) | the same strings, each accepted or refused identically, with the bound stated |
| **SQL** | `bigint` maximum stored and read back exactly; maximum plus one rejected in `record_event`, `create_order` and the posting core, with a clear error and no partial write |
| **Across all three (property-based)** | a random value in range round-trips through parser, validator and database unchanged; a random value out of range is refused **in every layer, never accepted by one and refused by another** |


## 16. Every P9 function: caller, owner, security context and grant (X-05)

**Status: read by me from migrations `20261028000200_payments_functions` and `20261119000100_payments_provider_scoped_claims` at `7a80448` [V]; the callers were read from the plan and the migrations' comments, not traced call site by call site [A where marked].** All 23 are `SECURITY DEFINER` (`template_accounts`, `reconcile_wallets` and `merchant_wallet` are also `STABLE`), with `PUBLIC` revoked. The function owner is the migrator role, **as I assume from the pattern [A: the owner is not stated in the migration text I read]**, and P9 is the **domain owner** of all 23: any change goes to P9 as a reviewed contract change. **There are 23 functions, not 22 as `P9_CROSS_PHASE_CONTRACT.md` §2 says**: that figure was my miscount, corrected there.

**The payments runtime** is `alphakolect_worker` (the worker process). **The API** is `alphakolect_app`.

| Function | Caller | Grant | What it does |
|---|---|---|---|
| `request_wallets(text)` | worker sweep | `alphakolect_worker` | requests a wallet for each active business of the provider (when creation is on) |
| `claim_wallets(integer, integer, text)` | worker | `alphakolect_worker` | claims one wallet to create, by provider (the 3-argument form replaced the 2-argument one in `20261119000100`, which was dropped) |
| `record_wallet_created(uuid, uuid, text, text, text, text)` | worker | `alphakolect_worker` | records the account a claim created, by claim token |
| `record_wallet_failed(uuid, uuid, text, integer)` | worker | `alphakolect_worker` | records a failed creation, retried or left failed |
| `claim_events(integer, integer, text)` | worker | `alphakolect_worker` | claims one stored event to confirm, by provider |
| `record_event(uuid, uuid, boolean, text, text, bigint, text, text, timestamptz, integer)` | worker | `alphakolect_worker` | credits a confirmed deposit once; matches, unmatched or review (calls `kyc.record_inflow` once planned, §10) |
| `claim_orders(integer, integer, text)` | worker | `alphakolect_worker` | claims one order to send or look up, by provider |
| `record_order(uuid, uuid, text, text, text, text)` | worker | `alphakolect_worker` | records an order's outcome and posts once (calls `kyc.settle_outflow` once planned) |
| `reconcile_wallets()` | worker | `alphakolect_worker` | reads each wallet's books for the reconciler (`STABLE`) |
| `record_finding(text, uuid, bigint, bigint, uuid, text)` (Option B; the last two default to null) | worker | `alphakolect_worker` | records a reconciliation difference, or an event's own finding |
| `refuse_event(uuid, uuid, text)` (Option B) | worker | `alphakolect_worker` | backs off an event whose answer cannot be recorded and records its finding; **there are now 24 functions and eleven granted to the worker** |
| `store_event(text, jsonb, text, text)` | API webhook handler | `alphakolect_app` | stores a signed notification as it arrived; the API's only write of this kind |
| `merchant_wallet(uuid)` | API | `alphakolect_app` | a business reads its wallet (by session) |
| `list_receipts(uuid, boolean, integer, timestamptz, uuid)` | API | `alphakolect_app` | a business lists money received (by session) |
| `classify_receipt(uuid, uuid, uuid, text, text, text, text)` | API | `alphakolect_app` | a business classifies a receipt to its own account |
| `platform_list_wallets(...)`, `platform_list_unmatched(...)`, `platform_list_findings(...)` | API, platform staff | `alphakolect_app` | platform reads (sensitive reads, one audit event per page) |
| `resolve_unmatched(...)`, `resolve_finding(...)` | API, platform staff | `alphakolect_app` | a person resolves unmatched money or a finding |
| `request_platform_wallet(uuid, text, text, text, text)` | API, super admin only | `alphakolect_app` | requests the Platform Live wallet once |
| `request_customer_wallets(text)` | **no runtime** | **none** (executable by no running process) | customer Live wallets: `not-authorized` until OPEN-12 |
| `create_order(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb)` | **definer functions and tests only** (the migration says so); **no caller exists in P9** | **none** | creates a payment order (payouts off). **The hook to be defined (§4) will be its only entry**; its call path is to be added to P15's matrix as "no runtime role; called by P9's definer entry point" |
| `template_accounts(uuid, text, jsonb)` | P9 definer functions (internal helper; **I did not trace each call site** [A]) | **none** | resolves the ledger accounts a template posts to, for locking before a post (`STABLE`) |
| `check_settled_share(uuid, bigint)` **(planned, not built)** | P10's definer function only, with the merchant it has locked (§18) | **none: no login role** | returns `ok`, `awaiting_settlement`, `insufficient` or `unknown` with L, S, P, D; **to be added to the matrix as "no runtime role; called by P10's definer function"** |

**Planned change, not authorized: under option B of the fee plan (`P9_FEE_CORRECTION_PLAN.md` §7) `record_event` takes gross and fee instead of a net amount, so its signature, the worker grant, `function-grants.test.ts`, `lock-plan.ts` and P15's row change together; and the claim functions' signatures (three arguments since `20261119000100`) are the ones P15's matrix must list, not the two-argument forms.**

**Three functions have no grant by design** (`request_customer_wallets`, `create_order`, `template_accounts`). **The matrix must list them as having no runtime grantee, and the check (§6.1) must fail if any runtime role can execute them.** That is the answer to X-05's "`payments.create_order` is missing": it belongs in the matrix as **no runtime role, caller P9's own entry point**, so that "missing" and "ungranted by design" can be told apart.

**Not in the table:** P12's `kyc.*` functions (the three P9 will call, §10), which P12 owns; and P6's posting core, which the P9 functions call.

## 17. Pins refreshed from `git log` (historical: superseded by `CROSS_PHASE_PIN_REGISTER.md`)

**Verified by me [V], 30 November 2026, on `feat/p9-paystack`, each from `git log -1 --format=%H -- <path>`.** Each pin says the document is **present** in the P9 branch; whether a given other lane's branch holds it is for that lane to state (P10 and P15 descend from `7a80448` and lack the documents added since, §11). This table **replaces the abbreviated pins of §13** (the same paths, now with full hashes and the changes since). The contract is pinned by the commit that carries this table, which a commit cannot name; it is reported in the PR comment and the lane's report.

| Path | Last commit changing it (full) | In the P9 branch |
|---|---|---|
| `docs/architecture/P9_MONEY_FLOW_MATRIX.md` | `9acfbe07e68772c70ffe504c68c7c70d92f2d3b9` | present |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | `a06e5f633bb36ed54fbf411dcd80262cd8cb1b83` | present |
| `docs/architecture/P9_HOSTILE_VALIDATION.md` | `ab1ec039221808ad1d9149832f0605dcc4a191c5` | present |
| `docs/architecture/P9_STATUS_AND_CLOSING_PLAN.md` | `47a05321d1acf6b756a503aed6fe1eb6010ac70e` | present |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `0225ce97d6df4d61ff5cc2eb1ece1f0cfc702726` | present |
| `docs/architecture/P9_LOCAL_READINESS_REPORT.md` | `0dbcea56d143685b756a7c8524d8eb8730a22d40` | present |
| `docs/architecture/P9_PAYOUT_DEPENDENCY_RECORD.md` | `3433929f0b7c6df729466fc9af9f6569bacd458b` | present |
| `docs/architecture/P9_PAYSTACK_DVA_RESEARCH.md` | `a87c47f275ce7e9f2d21f4a149683f7b8e95a0a6` | present |
| `docs/architecture/P9_SANDBOX_IN_CI.md` | `ea0402a9c68d06681161c60f7a51596b49fd0e4f` | present |
| `docs/business/P9_PAYSTACK_REQUIREMENTS_SENT.md` | `1ab10a84954f9bfcd5f898b9f02275a28b38c4cc` | present |
| `docs/business/P9_OWNER_PAYSTACK.md` | `1081e2cdc4dd42b108f401e3d4e4ed685294ac36` | present |
| `docs/business/P9_CUSTODY_CONFIRMATION_REQUEST.md` | `b22abf0fd9653cdce06f708709a28fca0ea85678` | present |
| `docs/business/P9_TRANSACTPAY_CLOSURE_CHECKLIST.md` | `c26b61d074e5f47cb564f1e96286bd8910c69188` | present |
| `docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` | `2db82309ad1d61d1ae139cf334f0972897af9e49` | present |
| `docs/business/P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md` | `3b0dec7832fb1fbb6aaef6d1bcc949b9a386c85c` | present |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `0d0341f0cab2e87be2233a79d094f3db20fe30b8` | present |
| `docs/architecture/CROSS_PHASE_HEAD_UPDATE.md` | `c94848fa185936d2d5d78cab744e5ce57a851a1b` | present |
| `docs/architecture/CROSS_PHASE_HEAD_UPDATE_2.md` | `70e0cd134b08a5635230fc9da46804737df5bf44` | present |
| `docs/architecture/CROSS_PHASE_REVIEW_PACKAGE.md` | `7511faa100ae2111bc4afe32da42e2859120b568` | present |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | the commit carrying this table | present |
| **P9 code** (`apps`, `packages`, `infrastructure`, `.github`, lockfile) | `2f567c700995d8cb3f70d34d2c541d9f7d268866` (an ancestor of `7a80448`; `git diff 7a80448 HEAD` over those paths is empty) | present |

**Pin for downstream lanes:** the code pin above; the contract documents at the head the reviewer has seen. A pin to a branch head is not used.


## 18. The settled-share function: signature, owner and privilege path (register §14.3)

**Status: `planned`; nothing is written. The signature is P9's and P10's to fix together; this is P9's proposal for the reviewer.** It is **not a general balance query.**

| | |
|---|---|
| Proposed signature | `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint) RETURNS TABLE (outcome text, confirmed_minor bigint, settled_minor bigint, pending_minor bigint, held_minor bigint)` |
| What it returns | `outcome` is one of **`ok`** (settled share at least the amount), **`awaiting_settlement`** (confirmed share at least the amount, settled share less: wait, never suspend, never fail), **`insufficient`** (confirmed share less than the amount), **`unknown`** (the settlement source is undecided, unavailable or stale: **fail closed**, never read as sufficient). The four amounts are L, S, P and D of §14 |
| Domain owner | **P9** (`payments` schema, S computed from P9's settlement state, §14.3) |
| Security context | `SECURITY DEFINER`, `search_path` fixed, owner the migrator **[A, as for the rest of P9's functions]**; read-only; **no provider call and no network** (TA-9) |
| **Subject** | The merchant comes **only from a trusted, locked billing row in a definer chain**: P10's definer function has locked its own subject row and passes **the merchant it read from that row**. There is no session argument and no value from a request. The function also checks that the merchant exists, is active and has an active wallet, and returns `unknown` otherwise |
| **Privilege path** | **No login role holds EXECUTE:** not `alphakolect_app`, not `alphakolect_worker`, not `PUBLIC`. **Only P10's definer function calls it**, through the owner path, as P9's functions call `kyc.*` (§10). A caller cannot name an arbitrary business |
| Lock footprint (to declare in `lock-plan.ts` with the code) | **called by P10 only after it holds the wallet row (18) and its billing row (19)** (register §16.1): P9's function takes **no new lock** (the wallet row is already held `FOR SHARE`; re-taking it is harmless), reads the merchant's transactions and the projection (14, already held by P10), and so passes through P10's footprint (`14, 18, 19, 23, 27`) without a lock out of order. To be confirmed by the guard in CI |
| Tests (CI, when authorized) | **Positive:** P10's definer function calls it for a locked merchant and gets each of the four outcomes (a settled deposit; a pending one; too little; the source unavailable). **Negative:** `alphakolect_app`, `alphakolect_worker` and `PUBLIC` are refused with a permission error; a merchant that is not locked by the caller cannot be passed by any role; an inactive merchant gives `unknown`. **Row of the two-sided check (§6.1):** an excess `EXECUTE` on it by any login role fails the check |

**What an internal charge does not do.** An internal charge calls no provider, **and that does not permit spending unsettled money**: under the planning default (§2.5, alternative 3) every operation that spends a business's share asks this function and proceeds only on `ok`. P10's document must say both everywhere.



### 18.1 The settled-share chain: who calls it, which subject, which locks, which role (register §15.2)

**Status: `planned`. P9's side is stated exactly; P10's side is quoted from P10's revision 9 on `feat/p10-billing-paystack` at `3cc3f91` [V], and the two are not yet reconciled (the open ordering point below).**

**The chain, with the role that can execute each link:**

| Link | Function | Security | Who may execute it |
|---|---|---|---|
| 1 | The core-jobs runtime's sweep and run call `billing.settle_merchant(merchant, trigger)` | P10's definer function, **the only code that posts a subscription** (P10 §6) | **the core-jobs role alone, not `alphakolect_worker`** (§5.1: billing passes do not run on the payments runtime) |
| 1b | A business's "pay now" calls `billing.pay_now`, a session-checked wrapper, which calls `settle_merchant` inside the request | P10's definer wrapper | `alphakolect_app` executes **the wrapper only**, not `settle_merchant` |
| 2 | `settle_merchant` calls **`payments.check_settled_share(p_merchant_id, p_amount_minor)`** | P9's definer function, read-only | **No login role.** Not `alphakolect_app`, not `alphakolect_worker`, not `PUBLIC`: it runs through the definer chain with the owner's rights |
| 3 | `check_settled_share` reads P9's own rows (the merchant's wallet, its transactions and their settlement state) and the books' 1100 projection | | none: it is not reachable except from link 2 |

**The one P10 function that calls it is `billing.settle_merchant`** (the pay-now wrapper reaches it through `settle_merchant`, never directly). No other function, in any phase, calls `check_settled_share`.

**How the billing subject is identified, and the merchant derived.** The billing subject is the business's billing row that P10's `settle_merchant` locks (P10 footprint: `14:NKU`, `18:S`, `19:S`, `19:NKU`, `+15`). **P9 does not accept a merchant from a request, a session or a worker's argument as authoritative:** `check_settled_share` takes the `merchant` that **P10's function read from the locked billing row**, and P9 then proves the rest itself: the merchant exists and is active, has an active wallet, and **the wallet row it locks belongs to that merchant.** If any check fails the result is `unknown`.

**Lock order, as ruled (register §16.1), and the sentence P9 and P10 share:** **P10 takes its locks in ascending order, the wallet (18), then its billing row (19), and only then calls `payments.check_settled_share`, passing the merchant from the locked billing row; P9's function re-checks that the merchant owns the wallet row it already holds `FOR SHARE`. The function is never called before both locks are held.** This is the register's wording, quoted; P10's own plan text was not yet visible to me on `feat/p10-billing-paystack` at `3cc3f91`, and P10 writes the same sentence. **The ordering conflict this section raised earlier is closed by that ruling.**

**What P9 does inside the call.** It re-checks that the merchant it was given owns the wallet row **already held `FOR SHARE`** by the calling transaction (taking the share lock again if it were somehow not held is harmless, and the result is `unknown` if the merchant does not own the wallet), then reads that merchant's transactions and settlement state and the books' 1100 projection (already held by P10, category 14). **P9 takes no new lock above 18.** Every writer of a settlement state or a reversal takes the same wallet row `FOR NO KEY UPDATE`, so a deposit cannot be marked held or settled between the calculation and the charge. **No result of `check_settled_share` is acted on unless both locks were held when it ran**, which is P10's duty and a test of P10's (below).

**What the function returns when information is incomplete or unavailable.**

| Situation | Result | What P10 does |
|---|---|---|
| The settlement source is undecided, has never answered, or is older than its bound | **`unknown`** | **fail closed: the same as `awaiting_settlement`**; never spendable funds |
| A deposit has no settlement state yet, or its report line is missing | counted **pending** | `awaiting_settlement` if confirmed L covers the amount and S does not |
| The merchant, wallet or billing identity does not check out | `unknown` | fail closed |
| S covers the amount | `ok` | proceeds (once a reviewer has decided the policy; under the planning default, alternative 3, only on `ok`) |
| L is below the amount | `insufficient` | the ordinary shortage |

**Never spendable funds from uncertainty.** Every doubt (an undecided source, a stale poll, a missing line, a held transaction) can only **lower** S or return `unknown`. No branch of the function raises S above what the settlement state proves.

**Tests (CI, when authorized):** positive: `settle_merchant` gets each outcome for a locked merchant; the wrapper path gets the same; negative: `alphakolect_app`, `alphakolect_worker` and the platform role cannot call `check_settled_share` directly, `PUBLIC` cannot, and `settle_merchant` cannot be called by the app, payments or platform roles; a merchant that does not match the locked billing row yields no charge; concurrency: a reversal committing while a charge runs either makes the charge see it or makes the reversal wait, never both unseen; a stale or missing source gives `unknown`.


### 18.2 The settled-share function, exact (register §17.2)

**P10 and P15 use exactly this and nothing else; every earlier description, including any `RETURNS text`, is removed.**

| | |
|---|---|
| **Signature** | `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint)` |
| **Returns** | `TABLE (outcome text, confirmed_minor bigint, settled_minor bigint, pending_minor bigint, held_minor bigint)`, **one row** |
| **Outcomes (exactly four; any other value is a defect)** | **`ok`**: settled share ≥ the amount. **`awaiting_settlement`**: confirmed share ≥ the amount and settled share < the amount; wait, never suspend, never fail. **`insufficient`**: confirmed share < the amount. **`unknown`**: the merchant, wallet or settlement source cannot be established, or the source is undecided or stale: fail closed, never spendable |
| **Evaluation order** | `unknown` first (identity or source), then `insufficient`, then `awaiting_settlement`, then `ok`, so a doubt can only lower the outcome |
| **Amount argument** | a whole number of kobo, at least 1 and within the shared range rule (P6); anything else returns `unknown` and raises nothing |
| **Domain owner** | P9 |
| **Security context** | `SECURITY DEFINER`, fixed `search_path`, read-only, no provider call |
| **Privilege path** | **no login role** (`alphakolect_app`, the payments role, the core-jobs role and `PUBLIC` all refused); called only by P10's `billing.settle_merchant`, through the definer chain, after P10 holds the wallet row (18) and its billing row (19) (§18.1) |

## 19. Reporting lag: the item T (register §14.3)

**Status: design, undecided, unbuilt.** The settlement source stays undecided (§14.2). **T is money Paystack has settled that the per-transaction report has not yet listed**: it is in the pool's available balance **A**, but no transaction can yet be marked settled for it.

**The identity.** `ΣS + U + T = A`, where ΣS is the sum of every settled share (§14.3), **U** is unmatched money held at Paystack and not in the books, and **T** is the reporting lag.

**Rules, so that T cannot become a place to hide a difference:**
1. **T is never part of U.** A recorded deposit is not unmatched: U is money no wallet claims, T is money the books already credit and the report has not yet confirmed as settled.
2. **T is bounded by what could explain it.** T is the residual `A − ΣS − U`, and it is admitted **only if `0 ≤ T ≤ ΣP`** (the pending credited deposits) **and each unit of it is old enough that a T+1 expectation says it is due.** A residual above ΣP, below zero, or not due is a **difference finding**, not T.
3. **T has an age.** The age is the time since the residual first became positive; it is shown as an amount with that age. **Older than the bound, T opens its own finding**, separate from a difference finding and from a pooled finding. The bound is the reviewer's to set from Paystack's settlement terms (not yet known).
4. **T+1 is an expectation, not proof.** It says when a transaction is due to settle and so when T becomes suspicious; it never marks a transaction settled and never lets T be admitted without the bound in rule 2.
5. **Nothing changes automatically** (Q5): T and its finding are shown; a person or a controlled reconciliation resolves them. S does not rise because T exists: **S rises only when the report lists the transaction**, so T is lag that fails safe (S stays low).

| Example | A | ΣS | U | ΣP | T |
|---|---|---|---|---|---|
| Deposit 990,000 credited, report not yet listed, Paystack's balance already shows it | 990,000 | 0 | 0 | 990,000 | **990,000** (admitted: within ΣP, due; shown with its age) |
| The report lists it | 990,000 | 990,000 | 0 | 0 | 0 |
| A residual of 1,200,000 with ΣP 990,000 | 1,200,000 | 0 | 0 | 990,000 | residual exceeds ΣP: **difference finding**, not T |
| Unmatched 198,000 beside a pending deposit | 1,188,000 | 0 | 198,000 | 990,000 | T = 990,000; U kept apart |



### 19.1 The reporting-lag lifecycle (register §15.3)

**Status: design, undecided, unbuilt.** A `T` item is a record in a table P9 would add by its own forward migration (not option B's); nothing exists.

**Lifecycle: `settled_unattributed` → `matched` → `resolved`.**

| State | Meaning | Entered when | Leaves when |
|---|---|---|---|
| **`settled_unattributed`** | Money the pool shows as settled (in **A**) for credited deposits whose **per-transaction report line has not yet arrived**. It is attributed to a **wallet** (the deposits are in the books) but to no named **transaction** yet | **It opens** when the pool check finds a residual `A − ΣS − U` that is positive and admissible (`0 ≤ T ≤ ΣP`, and due by the T+1 expectation, §19 rule 2). The item records its amount, the wallet or wallets whose pending deposits could explain it, the time it opened and the candidate transactions | a report line matches (below), or it is resolved by a person, or its age bound is passed (then a finding opens, and it stays) |
| **`matched`** | A report line names a transaction, and its gross, fee and net equal what P9 recorded | A line arrives that matches by provider reference **and** amounts (this is where option B's gross and fee are needed, §7.1) | the item's whole amount is matched: `resolved` |
| **`resolved`** | The item's amount is fully matched, or a person closed it with a reason | all candidate transactions settled, or a person's resolution | terminal |

**How it matches a report line.** By the provider's transaction reference, then by amounts: **gross, fee and net must all equal** the stored values. On a full match the transaction's state becomes `settled` and S rises by its net; T falls by the same amount, so `ΣS + U + T = A` stays true through the match.

| Situation | What happens |
|---|---|
| **A late report** | T stays `settled_unattributed`, ages and shows its age. S does not rise. Past the **age bound** (the reviewer's, from Paystack's terms) a **finding opens** for T, separate from a difference finding; T is neither cleared nor promoted to S. A report arriving later still matches, closes the finding with a note, and resolves the item |
| **A conflicting amount** | A line whose gross, fee or net differs from the record **does not mark the transaction settled**; the transaction goes to `review` (held), a finding opens naming it, and **T does not fall**. A person decides which figure is right; nothing is changed automatically |
| **A report that never arrives** | The age bound passes, a finding opens, and T stays; **it is never silently written off and never counted as settled**. A person resolves it with Paystack's own statement. Until then S excludes it, so nothing is spendable on its strength |
| **A line for a transaction P9 does not know** | Not matched to any item; recorded as an unattributed report line for a person, never creating a credit |

**How it sits in `ΣS + U + T = A`.** ΣS is the sum of every settled share (business shares and the platform's) **proven by report lines**; U is unmatched money; T is the unattributed settled residual. T is bounded by ΣP, so it cannot absorb a real shortfall.

**Why T differs from U.** **U is money in the pool that no wallet claims**: it is not in the books, and a person must decide whose it is. **T is money the books already credit to a wallet** (the deposit was confirmed and posted), which the pool shows as settled and **only the per-transaction report line is missing** to say which transaction it was. U needs an ownership decision; T needs a report. A recorded deposit is never U, and an unmatched one is never T.


### 19.2 T reworded: a heuristic and a candidate residual, not a match (register §17.1)

**This overrides any wording above that reads as if T were proven to be specific transactions.** `ΣS + U + T = A` is a **reconciliation heuristic**: that a residual falls inside the pending total ΣP **does not show that those deposits caused it.**

1. **T is a candidate residual.** The item records the **candidate wallets and the possible transactions** that could explain it, **and claims none of them as matched.** A transaction is matched **only** by a report line that names it with equal gross, fee and net (§19.1).
2. **T is non-spendable.** It never raises S, never counts toward `ok`, and never reaches any spend or charge. **S rises only on a matched report line.** If the report is late, S stays low and T ages.
3. **Other provider-side adjustments are named, so that none is absorbed into T.** Each of these changes Paystack's balance without being a deposit in the report, and **each is its own named reconciliation item or finding, never T:** a refund; a chargeback or dispute hold; a reversal in transit; a settlement hold or reserve; **the provider's fees and any VAT on them when collected at settlement rather than at the deposit**; a transfer's fee and the stamp duty on payouts (when payouts exist); a transfer in flight or reversed; rounding; a manual adjustment by the provider; and money from **other activity on the same integration** (another product, a test transaction). A residual that one of these could explain is **not admitted as T**; it is a difference finding naming the candidate adjustment.
4. **The bound on T stays** (`0 ≤ T ≤ ΣP`, due by the T+1 expectation), and its age bound and own finding. **T+1 is an expectation, not proof.**
5. **T is not a statement that money settled to a business.** It is a statement that the pool's available balance is above what the report accounts for, by an amount that pending deposits could, but are not shown to, explain.

## 20. Pins (register §14.4, X-20)

The parent's generated `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` is the pin register; **this lane cites it and does not keep a competing table.** **§13 and §17 of this file are historical and are no longer maintained: they cite older commits. Use the register, which the parent regenerates by path and last-change commit.** **The register lists P9's head as `239cef9b153af289b14b34033f6fa558a79ef1c0` and the contract's last-change commit as `9284bc6…`; both are older than this revision, and a lane relying on this section re-reads what changed since** (a path-level difference, not a head).

## 21. The ledger date of a deposit (F-8, decision X-2)

**Status: ruled by the register (§16.1); a later code change; nothing is written.** `payments.record_event` posts a deposit with the database server's `current_date`. **The ledger entry date for a deposit is the West Africa date from `util.wat_date`** (decision X-2, owned by P10: the WAT functions, approved with conditions as CF-04 option B).

| Part | Statement |
|---|---|
| The change | `record_event` passes `util.wat_date(<the moment of posting or the provider's paid time>)` instead of `current_date`. Which instant is the right one (the confirmation time or the provider's `paid_at`) is for the reviewer to state; P9 proposes **the provider's paid time**, because the date a business sees should be the date the money arrived, and falls back to the confirmation time only if the provider's time is unusable [R] |
| Dependency | `util.wat_date` is P10's migration and must be **present on the integration base before this change** (CF-04); P9 writes no WAT function of its own. The change rides with the option B migration of `record_event` if both are authorized |
| Boundary test (CI), with **controlled timestamps, never the machine's date** | a deposit confirmed at 22:59:59 UTC and one at 23:00:00 UTC (23:59:59 and 00:00:00 WAT) get **different** entry dates; one just before and after midnight UTC gets the same WAT date; the entry date never depends on the server's time zone setting; a replay of the same transaction keeps its first date |
| What it changes | the date on new entries only; **no posted entry is altered** |


### 21.1 Which instant, and the fallback is recorded (register §17.1); the ceiling is P6's

**The instant (recommended; for the reviewer): the provider's paid time** (`paid_at`), the business fact of when the money arrived; **the confirmation time only when the provider supplies none, and then the fallback is recorded.** **Found by reading [V]:** the adapter today does `new Date(paid_at ?? created_at ?? Date.now())` and, if the result is not a date, `new Date()`: **a missing or unusable time silently becomes "now", with no record of it.** So the fallback exists, unrecorded (**F-9**, `P9_HOSTILE_VALIDATION.md` §8). The correction: the answer carries **which source gave the instant** (`paid_at`, `created_at`, or `confirmation`) and the posting and the transaction record keep it, so a statement can say when the date was not the provider's.

**Boundary tests (CI), controlled timestamps only:** `paid_at` 22:59:59 UTC and 23:00:00 UTC give different WAT dates; `paid_at` absent uses `created_at`; both absent uses the confirmation time **and records that**; an unparseable value is refused or recorded as a fallback, never silently replaced; the date never depends on the server's time zone.

**The 10^13 kobo ceiling** (the table `CHECK` of §15.3) **is P6's shared money-range rule** (register §17.1): P9 does not decide it inside this lane, and a change of it is P6's.


## 22. What P9's contract depends on from P10, P12, P6, P15 (integration plan)

**Per `CROSS_PHASE_INTEGRATION_PLAN.md` (parent, 30 November 2026), which authorizes nothing.** Each item says what P9's text relies on, so that a change by the owner is known to reach P9.

| Dependency | Producer | What in P9's contract relies on it | If it changes |
|---|---|---|---|
| **`util.wat_date`** (and `util.wat_midnight`) | **P10**, its first migration (step 0a) | §21: the ledger date of a deposit; §21.1's boundary test | P9's date rule and test change; **P9 writes no WAT function** and makes no change until it is on the integration base |
| **`jobs.enqueue_event` and the outbox** (eight arguments, strict duplicate policy) | **P12** | §9: `record_event` takes lock category 27 last **when an exceeded inflow enqueues**; any event P9 produces is a P12 registry entry | P9's footprint and any event it enqueues |
| **The limit hook: `kyc.decide_outflow`, `kyc.settle_outflow`, `kyc.record_inflow`** | **P12** supplies the functions; **P9 owns the hook** (§4, §10) | §4 (order creation), §10 (the call chain), §9 (category 22) | the hook's signature, the categories, the fail-closed rule |
| **Lock category map 18 to 28 in the guard** | P12 (22, 24 to 28), P10 (19, 23), P11 (20, 21), P9 (18) | §9: P9's footprints | any category added or moved |
| **Shared money arithmetic and the range rule** (including the 10^13 ceiling and the 19-digit bound) | **P6** | §15.3, §21.1 | the parser, the validator and the `CHECK`s |
| **The posting core, chart and templates; the non-negative 1100 invariant** | **P6** | §2 (1100), §2.5, §7 (O-2) | P9's postings and the negative-balance alternative |
| **`billing.settle_merchant` and its locks** | **P10** | §18.1: the only caller of `check_settled_share` | the chain and its tests |
| **The role matrix, manifest and validator; the three runtimes** | **P15** with P9 and P14 | §5, §5.1, §6.1, §16 | every grant; the check |
| **Suspension classification of P9's operations (D-05, register §8.3)** | **P10** publishes the table | **P9 has not classified its own operations**: crediting a deposit is inbound money and must not be blocked by a restriction; payouts and orders are money-moving. P9 classifies them **after** P10 publishes the table | the operations' refusal under a restriction (**a gap I found: no P9 operation is classified yet**) |
| **The settlement source and the late-reversal policy** | P9 (source, undecided); owner, P6 and reviewer (policy, open) | §14, §14.6, §19 | `check_settled_share`, S, T |

**Pins:** the parent's `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` is the register; P9 keeps no table of its own (§20).

## 23. Every P9 operation classified for P10's suspension table (register §19)

**Status: P9's classification, from the function bodies and callers, for P10's table (`SUSPENSION_SEMANTICS.md` on `feat/p10-billing-paystack`) and P14's check against the code. Nothing is enforced yet: no restriction exists in P9's code.** Categories are P10's. Rows marked **[open]** are proposals for the reviewer.

| Operation | What the body does | Category | While restricted | Restriction lock |
|---|---|---|---|---|
| **Webhook storage** (`POST /v1/webhooks/paystack`, `payments.store_event`) | stores a signed notification; credits nothing | **S6a** provider-side ingestion | continue | none |
| **`payments.record_event`** (worker) | credits a confirmed deposit, or records it unmatched, ignored, review or invalid; writes the receipt and its finding | **S6a** | **continue, never blocked**: the money has arrived | none |
| **`payments.create_order`** | writes an order to send money out of a wallet; no caller in P9, payouts off | **S5** once payouts are enabled | refused, and a queued one deferred | `FOR SHARE` on the restriction row (23), after 18 and 22 |
| **`payments.record_order`** (worker) | records the provider's outcome of an order already permitted and posts it once | **S7** (register §19.2) | continue: the books must follow what the provider did | none |
| **`payments.classify_receipt`** | a business user posts Dr 2290, Cr an account of its own; no money moves between shares | **S6b** business-side bookkeeping of money already received **[open]** (the register notes it was marked S4 elsewhere; the body is bookkeeping of received money) | refused while restricted unless the owner allows | none |
| **`payments.resolve_unmatched`** | platform staff resolve unmatched or reviewed money; may post a credit | **S9** platform operations | not affected | none |
| **Worker findings** (`payments.record_finding`, including the event findings of Option B) and **`payments.reconcile_wallets`** | the platform's own reconciliation record | **S6a** | continue | none |
| Worker claims (`claim_events`, `claim_wallets`, `claim_orders`) | lease a row of the worker's own queue | with the operation each serves (events S6a; orders S7) | continue | none |
| **Wallet provisioning** (`request_wallets`, `record_wallet_created`, `record_wallet_failed`) | gives an active business the account it pays into; off today | **S2** subscription cure **[open]**: a restricted business needs wallet details to pay | continue | none |
| `payments.merchant_wallet` (business read) | wallet details and balance | **S2** | allowed | none |
| `payments.list_receipts` (business read) | money received | **S3** **[open]**: S2 if the owner counts receipts as wallet details | refused | none |
| `platform_list_wallets`, `platform_list_unmatched`, `platform_list_findings`, `resolve_finding`, `request_platform_wallet` | platform staff and Super Admin | **S9** | not affected | none |
| `request_customer_wallets`, `template_accounts` | no runtime caller; internal helper | not operations | n/a | none |

**This closes the gap recorded as F-10 only on paper**: the classification is proposed, nothing enforces it, and F-10 is not part of the authorized code.


## 24. What Paystack's 6 December reply changes in this contract

**Source:** `docs/business/P9_PAYSTACK_CORRESPONDENCE_STATUS.md` (the reply is **support's answer, not a compliance approval**; custody, the multi-business model, the identity of a business or cooperative, fee incidence and VAT are **unanswered**). **Condition 3 stays unmet. Nothing here is built, authorized or decided; wallets, deposits, payouts and any collection of identity details stay off.** Tags: **[V]** read in the code at this head; **[A]** an assumption.

### 24.1 Settlement mode: decided and known before any deposit

**What Paystack said.** Settlement is automatic, T+1. **By default all funds, fees included, are swept to the payout bank account**; only a requested **manual-payout** setting keeps funds in the **Paystack Balance** (withdrawable at will, still T+1 from collection).

**Why it matters.** Everything P9 designed assumes **one pooled Paystack Balance** that deposits enter and payouts leave: the reconciler (`worker-tasks.ts` reads `provider.getBalance()` and compares it with the sum of every wallet's 1100 [V]), the settled-share design (§14, A and ΣS + U + T = A), the payout path (a transfer is made from the balance, P9-22) and the custody questions. **By default that balance does not exist for deposits.**

| | **Mode M: manual payout (funds stay in the Paystack Balance)** | **Mode S: default (funds swept to AlphaKolect's bank account)** |
|---|---|---|
| Where deposited money sits | the Paystack Balance, one pool, after T+1 | AlphaKolect's own bank account, after T+1; **never in a Paystack Balance** |
| **A**, the provider's available balance (§14.1) | the pool: as designed. Whether it includes a deposit at once or at settlement is still unproven (condition 4) | **not the deposit pool**: the balance would not rise with deposits. **A is the wrong source** |
| What the reconciler does today [V] | compares A with Σ1100: as designed | **would record a difference for every deposit, for ever**, because A never rises: noise that hides a real shortfall |
| The reconciliation source | Paystack's balance (+ pending, §19) | **settlement and payout records from Paystack, and the credits on the payout bank account**: a bank-side source this design does not read and has no adapter for |
| Settled share S (§14.3) | marked by a settlement report line or the pool (sources 2, 3) | marked by the sweep (the report line or the bank credit); source 3 (the balance) cannot be used |
| Payouts through Paystack (P9-22) | a transfer from the balance: possible once fees and stamp duty are posted (P10) | **the balance holds nothing to transfer**: payouts through Paystack are not possible from deposits; any payout is a bank payment outside this system |
| Who holds the money in between | Paystack (a custody question for Paystack and a lawyer, condition 11) | AlphaKolect, in its own bank account (a different custody and regulatory position, **not assessed**) |
| What P9 supports **today** | the design above, unbuilt where marked | **nothing**: no setting, no reconciliation source, no bank statement reader |

**Required before any deposit, including D2c [R]:** (1) ask Paystack which mode applies to this account and how manual payout is requested (the one new question the parent noted); (2) the **owner and reviewer choose the mode** (`docs/business/P9_OWNER_SETTLEMENT_MODE.md`, unanswered; custody counsel is part of it); (3) the choice is written into the configuration and the plan. **P9 builds only for mode M.** Mode S needs a settlement setting (for example `PAYSTACK_SETTLEMENT_MODE`), a reconciliation that does not read the balance, and a bank-side source: a redesign, not a switch. **Until the mode is chosen, a live deposit would produce reconciliation findings the team could not trust.**

### 24.2 A phone number, validation and API-only creation

**What Paystack said.** To create an account the customer's **full name, phone number and email address** are required; for our category the customer **must be validated**; accounts are created **through the API only**. Whose identity validates a business or cooperative, and the API fields, are **not answered**.

**What the adapter does [V].** `createVirtualAccount` looks the customer up by an alias email on our own domain, creates it with `email`, `first_name` (the business or owner name, cut to 60) and `last_name` (a fixed word), **no phone**, then creates the account with the customer's code and `preferred_bank`: two synchronous steps, no validation fields.

**What it and the customer record would need (behind the owner's unanswered form `docs/business/P9_OWNER_DVA_CUSTOMER_DETAILS.md`):**

| Need | Today |
|---|---|
| The owner's decision to collect a phone, and what else, and why | **unanswered**; nothing is collected, and no mailbox of a person is used |
| A **person's** full name, phone and a real email for each account (the person validated: the business owner per the form's suggestion, or another) | none held for this purpose; the adapter uses a placeholder surname and our own domain's alias |
| Validation fields if Paystack requires them (a BVN, an account number and bank code), only after its written answer | none; **no identity form is designed** (P9-30) |
| A different flow: validation then assignment, **asynchronous** (the research §2: the result arrives by notification) | the adapter is synchronous and parses only the deposit notification; events for validation and assignment are not read |
| States for a wallet that is waiting for validation, or whose validation failed, and what the business is shown | a wallet is `provisioning`, `active`, `failed` or `closed`; no validation state |
| Where the details live: separate from wallets, encrypted at rest, with retention and consent | not designed; the privacy decision is the owner's |
| The worker's sweep requests an account only for a business with the details complete and validated | it asks for every active business when creation is on |
| Tests: the creation request with the phone, the asynchronous result, a failed validation, no value in a log | none |

**Wallet creation stays off** (P9-23); nothing above is built until Paystack answers and the owner answers.

### 24.3 B2B naming

**What Paystack said.** A B2B naming feature exists; it must be **enabled on the account**; the account name then reads `AlphaKolect / Customer Name`; creation passes a **`product_name`** and the business name in the customer's name fields. It does not relax validation. Length, characters, truncation and bank availability are unanswered.

**The adapter's gap [V]:** it passes **no `product_name`**, and it puts the owner's name in the first name and a fixed word in the last, which is the opposite of "the business name in the customer name fields". It is unproven for a validating account that overwrites names with a BVN's (P9-30, P9-21). **Plan only, until the feature is enabled:** pass `product_name` and the business name as Paystack states; the adapter's customer-creation test is updated with it; condition 6 of the plan stays open. The owner's form asks whether to ask Paystack to enable it (Q4).

### 24.4 Inbound Transfer Approval (Paystack-Titan only)

**What Paystack said.** On Paystack-Titan accounts only, the backend answers a **callback** to approve or reject an incoming credit (for example over a funding cap, a sender-name mismatch, a blocked customer). The callback contract, timeouts and the refund of a rejected transfer are unanswered.

**Recorded as an owner policy question, beside P12's decision.** P12 decided that an inflow limit **flags** money and never **refuses** it. Approval would let a platform **refuse before the credit**. That is a choice between two policies: **flag and let a person resolve it** (the current decision, nothing is refused, P9's unmatched and review paths), or **refuse at the door** (a new synchronous endpoint P9 does not have, with a failure behaviour when the callback times out, and a bank provider choice of Titan, which `PAYSTACK_PREFERRED_BANK` does not assume). **Not decided here.** The owner's form is `docs/business/P9_OWNER_INBOUND_APPROVAL.md` (unanswered). If refusal is chosen, P12's limit hook (§4) is the decision source and the callback is a P9 operation to classify and test.

### 24.5 The fee: still unanswered

Support documents **1% per incoming transaction, capped at ₦300**. It did not say whether the fee is taken from the transfer or at settlement, whether it can be passed to the sender, or whether VAT applies. **The decision stands: gross minus fee is not frozen as a table rule** (`P9_FEE_CORRECTION_PLAN.md` §7.2); the columns record what Paystack states, and the credited amount follows a recorded policy (v1, as built, is provisional). In mode S, "fees included" in the sweep suggests the fee may be settled with the sweep, not at the deposit: **unconfirmed**, and a reason not to assume.


## 25. The project lead's stated money model (6 December 2026): a record, not a confirmation

**Stated in chat by the project lead; the owner has not confirmed it** (`docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` is unanswered). The full table, the fee by size of funding and the product note are in `P9_MONEY_FLOW_MATRIX.md` §10. What it means for this contract:

- **Funding from an outside bank** is operation (a) of §12: the only operation that calls Paystack, the only one with Paystack's fee. The funding customer bears it: the wallet is credited the **net**, recorded as gross, fee and net (the columns of §15; the credit follows a provisional policy, §24.5). Built only for a business's wallet; a customer's wallet is `not-authorized` (§1).
- **The daily contribution from customer to merchant** is operations (b) and (c) of §12: a ledger movement inside AlphaKolect's own books, with **no Paystack call and no fee**. "Virtual accounts inside the system" means shares in the ledger, not Paystack dedicated accounts. **Test O4 stays the guard** (§15.1) and is **still planned, not written**.
- **Money out is not free**: a payout costs Paystack's transfer fee and the stamp duty, borne by the business (owner Q9), and depends on the settlement mode (§24.1). Payouts stay `not-authorized` (§1 row 13).
- **Nothing in this contract changes** because of the statement: it adds no operation, no account and no setting.
