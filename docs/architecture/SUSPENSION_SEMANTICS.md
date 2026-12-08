# Subscription suspension: semantics and the operation-category classification

**Owner of the semantics:** P10 (billing). **Owner of the restriction record and its evaluation:** the tenancy domain (P4's `tenancy.set_merchant_status` area) and P5's `tenancy.assert_authority`. **Status:** a draft for the independent reviewer (D-05 and O-1, `CROSS_PHASE_DECISIONS.md` §2 and §8.3, at `ec9c131`). **No lane adds `x-while-suspended` to its operations until this is approved and published.** Nothing here is built.

## 1. What suspension is

- **Cause.** Only one: a charge found the business's wallet short of what it owes for months not held (plan rev 9 §6.6, outcome `insufficient`). A fault, a missing wallet, a held month, a deactivation and a switch-off never cause it.
- **One authoritative state, in the tenancy domain (O-1, answered).** Suspension is **a restriction record** in the tenancy domain, evaluated through `tenancy.assert_authority` and enforced by every domain through that path. **No domain keeps a contradictory copy.** Billing's own `merchant_billing.state = 'suspended'` is **billing's lifecycle fact and the cause**, written in the same transaction that raises the restriction; **authorization never reads it**. It exists because billing's own rules (what is owed, what is held) depend on it. The two are changed together by one billing function and tested to agree (a consistency check lists any disagreement).
- **The restriction record** (owned by the tenancy domain; P10 supplies the billing rows):

| Field | Billing restriction |
|---|---|
| restriction id | a new id |
| business | the merchant |
| **type** | `billing` (other types: compliance, identity, risk, administrative, security, belong to their own origin authorities) |
| **scope** | the operation categories blocked (§4): by default every category except those marked allowed or continue; stored as the list of **blocked** categories so a new category added later is blocked until classified |
| status | `active`, `lifted` or `expired` |
| effective time | the commit time of the suspending charge attempt |
| expiry | none (a billing restriction ends only when it is lifted by a successful charge, a switch-off, or an exemption) |
| issuing authority | billing (domain `billing`) |
| audit reference | the activity event of the suspending attempt |
| `suspension_seq` | the count of billing restrictions for this business; used in billing's events (registry §2) |

- **Scope per operation category, not one universal Boolean.** A business is restricted; what a restriction blocks is decided by each operation's category (§4).
- **Raised and lifted by billing only through the tenancy domain's functions** (a contract request to P4 and P5's owners: apply and lift a restriction of a given type and scope, and read active restrictions in `assert_authority`). They are modified only by reviewed forward migration. **Lock category (proposal for the owners):** restriction rows are taken **after** billing's category 19, as a new last category, so a charge's footprint stays ascending (14, 18, 19, then the restriction). `assert_authority` reads without a row lock.
- **Reading it.** Without a row lock (a request already admitted completes; TA-12).

## 2. API, jobs, timing

| Question | Answer |
|---|---|
| Does it apply to API requests? | Yes, at the start of each request, in the API registry **and** in `assert_authority` |
| To jobs? | Yes, **at the start of each job and at each business-step boundary**, by the job's category (§4). A job that finds the business restricted and its category `defer` is not executed and not failed: it is left for a later pass and counted once, never retried in a tight loop |
| Default when a classification is absent | **Refused** (API) and **deferred** (job): fail closed. Absence never means allowed |
| Does `x-while-suspended: allowed` mean "permitted"? | It means only "safe for a restricted business and needed to cure it or to meet an obligation". It never widens an operation's ordinary permission checks |
| At once, or at the next boundary? | **At the next operation boundary.** The commit that raises the restriction does not abort a request or job already running. **Operations already queued are re-checked when they run**, not when they were queued |
| In-flight operations | A database transaction that has begun completes; nothing is rolled back by suspension. A multi-step operation checks again before its next step |
| Money arriving | **Never blocked.** A deposit credited by P9 continues for a restricted business: it must be able to pay |

## 3. What a suspended business may read

Owner and staff: their session and sign-in/out; the subscription (state, price, billing date, amount owed, held months shown apart); the invoices and their attempts; the Live wallet's details for loading it; "pay now". **And one action** (8 December 2026): staff recording a loan repayment in cash the customer has already handed over, audited like any repayment. **Nothing else** (owner Q13, 11 November 2026): not customers, collections, books or reports. Agents: sign in/out and the session only. Platform: unaffected. (D-05 lists history, statements, support and identity review as things a restricted business may be allowed; for a **billing** restriction the owner's Q13 answer limits it to the above plus the suspension notice, and anything more is refused, D-13; the one added action is D-14's.)

## 4. Operation-category classification (the table other lanes use)

Each operation, in the API or a job, belongs to exactly one category. A lane classifies its operations by choosing the category; the category fixes the value.

| Category | Examples | API value | Job value |
|---|---|---|---|
| **S1 Identity and session** | sign in and out, refresh, session, membership selection | allowed | n/a |
| **S2 Subscription cure** | subscription and invoice reads, pay now, wallet details | allowed | n/a |
| **S3 Business reads of its records** | customers, collections, books, reports, loans | refused | n/a |
| **S4 Business writes** | create or edit customers, packages, collections, loans, staff, settings | refused | n/a |
| **S5 Customer-visible money movement initiated by the business or its customers** | payouts, transfers, wallet-funded payments, disbursements | refused | defer |
| **S6a Provider-side ingestion** | deposit credit, reconciliation, the receipt row ingestion creates, provider events | not an API operation of the business | **continue** (never blocked) |
| **S6b Business-side bookkeeping of money already received** | an agent or staff recording cash already in hand (`savings.record_collection`) | **no lock** (no spendable share moves); admission by the audience rule: **refused** while restricted, with one exception: staff recording a cash loan repayment already received is allowed (D-14) | n/a |
| **S7 Obligations to the platform or the law** | retention, audit, the suspension and restore notices themselves, billing's own jobs | n/a | **continue** |
| **S8 Business-effect scheduled jobs** | a loan maturing, interest accrual that changes what a customer owes or is paid, scheduled reports or emails sent for the business | n/a | **defer**, except pure record-keeping the owning lane argues is an obligation (S7), decided by the reviewer |
| **S9 Platform operations** | platform staff and Super Admin routes | not affected | not affected |
| **S10 Customer reads and writes** (when customer sign-in exists) | a customer's balances, actions | reads allowed, writes refused (`423`, "Please contact the company.") | n/a |
| **S11a Suspension and restore notices** | reading the notice that says the business is suspended and why, and the restore notice | allowed (**in force**: it follows the owner's Q13 answer) | n/a |
| **S11b Support, announcements, invoice documents, identity review** | opening and reading a support ticket, announcements and FAQs, reading invoice documents, reading a KYC tier and submitting an identity request | **refused** (decided, D-13, P9 plan §16.15, under the user's standing rule: the form's own suggestion) | n/a |

**How lanes use it.** P11 classifies loan and investment operations and maturity jobs; P12 classifies its operations (below); P13 maps UI states to responses; P9 confirms S6. **Until this table is approved and published, no lane adds the extension**, and an unclassified operation is refused or deferred at runtime.

## 5. How P10 rolls it out

1. This document is reviewed and approved, with the tenancy owners' acceptance of the restriction contract.
2. P10 publishes the table (this section) and, with P4 and P5's owners, implements the restriction record, the apply and lift functions and the evaluation in `assert_authority`.
3. Each lane classifies its own operations against it, in its own plan.
4. Only then does the registry's build check turn on. Until then the runtime default (refused or deferred) is the only enforcement.

## 6. Answers to P12's classification questions (P12 plan §22.1)

| P12 operation | Category and value |
|---|---|
| Notification list and mark read | S11a for the suspension and restore notices, **allowed (in force)**; any other notice: S11b, refused (D-13) |
| Delivery of a suspension notice by the relay | A job, S7, **continue**: notices about suspension and restore are exempt from deferral; a job queued before suspension is re-checked when it runs, and these continue |
| Support: open a ticket, reply, read | S11b, **refused (D-13)** |
| Documents: upload | S4, **refused**. Signed read of its own invoices: S11b, **refused (D-13)** |
| KYC: read tier; submit a request | S11b, **refused (D-13)** |
| Announcements and FAQs, read | S11b, **refused (D-13)** |
| Limit calls (P12 §18) | Not a business operation; they follow the classification of the payment operation that calls them |
| Platform-staff operations | S9, **not affected** |

**S11b is refused (D-13).** A billing-suspended business may use, beyond the Q13 list, only the notice that says it is suspended and why (and the restore notice), plus the one action of D-14 (staff recording a cash loan repayment already received). D-13 is a decision under the user's standing rule of 7 December 2026, **not the owner's answer or signature**; form J1's answer line stays blank. The reviewer is still asked to confirm the category.

## 7. Register §15: the permit point for money, and cash repayment

- **The permit point for an S5 operation is a lock, not a check.** The admission check (`assert_authority`, `is_category_blocked`) reads the restriction **without a lock** and turns a restricted business away early. An **S5 money-moving operation** additionally takes **`FOR SHARE` on the merchant's `tenancy.restriction_state` row** (category 23), after its own domain locks and before any outbox enqueue (27), reads `blocked_categories`, refuses if S5 is blocked, and **holds the share lock until commit**. `apply_restriction` and `lift_restriction` take the row `FOR NO KEY UPDATE` (the same conflict with `FOR SHARE` as `FOR UPDATE`; P5's L1). A suspension therefore **waits for that business's in-flight S5 operations**, and an S5 operation that starts after it sees the restriction. This replaces §2's "in-flight transactions complete" for S5 operations only: for every other operation it stands. Detail, cost and tests: plan rev 9 §23.17.
- **The state row** exists from the moment the merchant exists (created with it, backfilled for existing merchants) so there is always a row to lock.
- **Staff-recorded cash repayment while suspended** (P11's question): **allowed for a billing restriction.** Ruled by the lead on 8 December 2026 under the user's standing rule (P9 plan §16.15, D-14, on `feat/p9-paystack`): the owner had delegated it ("I go with what you recommend best", 30 November). It is **S6b** (business-side bookkeeping of money already received): audited like any repayment, naming who recorded it; no restriction lock, since no spendable share moves. Repaying from a customer's savings stays **S5** (refused), reversing a repayment stays **S4** (refused), and agents stay blocked. Other restriction types are not covered by this ruling.
- **S11b is refused (D-13);** the original Q13 scope is in force, plus D-14's one action.

## 8. Register §16: named job classifications

| Operation | Owner | Category | Job value | Permit point |
|---|---|---|---|---|
| `investments.mature_investment` | P11 | **S8** business-effect job | **defer while restricted** | `FOR SHARE` on the merchant's `tenancy.restriction_state` row (category 23), after P11's category-21 locks and before the outbox enqueue (27) (§7) |
| `investments.list_due_maturities` | P11 | S7 (read-only listing for the scheduler) | continue | none |
| `loans.verify_balances` | P11 (scheduler-called through `jobs.run_scheduled_task`) | S7 (read-only check) | continue | none; P11 classifies, this is P10's proposal |
| `billing.run_pass`, `sweep_pass`, `warn_pass`, `settle_merchant` | P10 | S7 (billing's own jobs; settle is the cure) | **continue** | none: a restriction must not block the charge that lifts it (entry points renamed: `run_business`, `settle_due`, `warn_upcoming`, `verify_charges`; plan 23.24) |

Whether pure record-keeping at maturity may continue for a restricted business remains the reviewer's ruling (S8's exception).

## 9. Register §17: the settlement exception, and the existing S5 operations

- **`billing.settle_merchant` is an intentional S7 exception.** It moves a business's own share to the platform, which is an obligation to the platform and **how a billing restriction ends**. It is **not blocked by** a restriction and takes **no `FOR SHARE`** on the restriction state row; where it **raises or lifts** a restriction it takes the row **`FOR NO KEY UPDATE`** (category 23, after 19), which serializes it with every S5 operation. A restriction that blocked the charge that lifts it could never end, and a share-then-update upgrade in one transaction would deadlock against another. Tests and reasons: plan rev 9 §23.19.
- **The functions that post to the ledger or create a payment order today** are classified, each from its body, in plan rev 9 §23.21 (which replaces the earlier list). The share-lock candidates are `savings.approve_remittance`, `savings.move_savings`, `ledger.post_manual_entry` and `ledger.reverse_entry` (conservative, pending P6) and `payments.create_order` (when payouts are enabled). `savings.record_collection` (S6b) and `savings.cancel_collection` (S4) take no lock. The forward migrations that add `23:S` (K9) are **deferred** until P14 has verified the list.
- **Inbound money** (`payments.record_event`) is S6 and continues: money arriving is never blocked. At P9's `ff472ea` an answer it cannot record goes to the new `payments.refuse_event`, which posts nothing; it is provider-side ingestion too (S6a) and continues.

## 10. Register §19: two rules, kept apart

**(A) Admission** is decided by the audience and the owner's Q13 answer: an agent may only sign in and out and read its session; the owner and staff may use S1, S2 and the suspension notice (S11a); everything else is refused. **(B) The lock** (`FOR SHARE` on the restriction state row) is taken only by an operation that moves spendable share (S5). **The category label decides only (B).** A label with no lock (S4, S6b) never means an operation is allowed for a restricted business: an agent's `savings.record_collection` is S6b, takes no lock, and is **refused** because an agent is refused entirely. `payments.classify_receipt` is **S4** (a merchant classification among its own accounts; it refuses 1100 as a target), distinct from **S6a** (the provider-side ingestion that creates the receipt). The per-function evidence is in plan rev 9 §23.21.
