# Subscription suspension: semantics and the operation-category classification

**Owner:** P10 (billing). **Status:** a draft for the independent reviewer (decision D-05, `CROSS_PHASE_DECISIONS.md` at `3965061`). **No lane adds `x-while-suspended` to its operations until this is approved and published.** Nothing here is built.

## 1. What suspension is

- **Cause.** Only one: a charge found the business's wallet short of what it owes for months not held (billing plan rev 9 §6.6, outcome `insufficient`). A fault, a missing wallet, a held month, a deactivation and a switch-off never suspend.
- **Scope: business-wide.** A suspended business is suspended for every audience that acts for it (owner, staff, agents, and, once they can sign in, customers). It is not per subscription (a business has one) and not per operation: **what differs per operation is the classification below**, not whether the business is suspended.
- **State.** `billing.merchant_billing.state = 'suspended'`, written only by billing functions in the transaction that causes it. **Open point O-1 for the reviewer:** D-05 names "the tenancy status P4 already owns" as the authoritative state, but P4's `tenancy.merchants.status` holds only `pending_verification`, `active` and `deactivated` **[V]** (rev 8 plan §3.1). Suspension and deactivation have different causes, people and ways back, so this plan keeps suspension in billing's own state and exposes it through one read function that `tenancy.assert_authority` calls, leaving P4's lifecycle untouched. If the reviewer prefers a `suspended` value in P4's status, that is a P4 change and a contract request to P4.
- **Reading it.** Without a row lock (a request already admitted completes; TA-12).

## 2. API, jobs, timing

| Question | Answer |
|---|---|
| Does it apply to API requests? | Yes, at the start of each request, in the API registry **and** in `assert_authority` |
| To jobs? | Yes, **at the start of each job and at each business-step boundary**, by the job's category (§4). A job that finds the business suspended and its category `defer` is not executed and not failed: it is left for a later pass and counted once, never retried in a tight loop |
| Default when a classification is absent | **Blocked** (API) and **deferred** (job): fail closed. Absence never means allowed |
| Does `x-while-suspended: allowed` mean "permitted"? | It means only "this operation is safe for a suspended business and needed to cure it or to meet an obligation". It never widens an operation's ordinary permission checks: a caller still needs the permission |
| At once, or at the next boundary? | **At the next operation boundary.** The commit that suspends a business does not abort a request or job already running |
| In-flight operations | A database transaction that has begun completes; nothing is rolled back by suspension. A multi-step operation checks again before its next step. A job queued before suspension is re-checked when it runs, not when it was queued |
| Money arriving | **Never blocked.** A deposit credited by P9 continues for a suspended business: it must be able to pay. Suspension never stops a credit |

## 3. What a suspended business may read

Owner and staff: their session and sign-in/out; the subscription (state, price, billing date, amount owed, held months shown apart); the invoices and their attempts; the Live wallet's details for loading it; "pay now". **Nothing else** (owner Q13, 11 November 2026): not customers, collections, books or reports. Agents: sign in/out and the session only. Platform: unaffected.

## 4. Operation-category classification (the table other lanes use)

Each operation, in the API or a job, belongs to exactly one category. A lane classifies its operations by choosing the category; the category fixes the value.

| Category | Examples | API value | Job value |
|---|---|---|---|
| **S1 Identity and session** | sign in and out, refresh, session, membership selection | allowed | n/a |
| **S2 Subscription cure** | subscription and invoice reads, pay now, wallet details | allowed | n/a |
| **S3 Business reads of its records** | customers, collections, books, reports, loans | blocked | n/a |
| **S4 Business writes** | create or edit customers, packages, collections, loans, staff, settings | blocked | n/a |
| **S5 Customer-visible money movement initiated by the business or its customers** | payouts, transfers, wallet-funded payments, disbursements | blocked | defer |
| **S6 Inbound money and its bookkeeping** | deposit credit, reconciliation, receipts, provider events | not an API operation of the business | **continue** |
| **S7 Obligations to the platform or the law** | retention, audit, the suspension and restore notices themselves, billing's own jobs | n/a | **continue** |
| **S8 Business-effect scheduled jobs** | a loan maturing, interest accrual that changes what a customer owes or is paid, scheduled reports or emails sent for the business | n/a | **defer**, except pure record-keeping the lane argues is an obligation (S7), decided by the reviewer |
| **S9 Platform operations** | platform staff and Super Admin routes | not affected | not affected |
| **S10 Customer reads and writes** (when customer sign-in exists) | a customer's balances, actions | reads allowed, writes blocked (`423`, "Please contact the company.") | n/a |

**How lanes use it.** P11 classifies loan and investment operations and maturity jobs (S4, S5, S8, S3); P12 classifies notification, report and policy operations (S7 for the suspension notices, S8 for scheduled business reports); P13 maps UI states to responses; P9 confirms S6. **Until this table is approved and published, no lane adds the extension**, and an unclassified operation is blocked or deferred at runtime.

## 5. How P10 rolls it out

1. This document is reviewed and approved.
2. P10 publishes the table (it is this section) and implements the database flag and the read function.
3. Each lane classifies its own operations against it, in its own plan.
4. Only then does the registry's build check turn on, so that a missing classification fails the build for every lane at once. Until then the runtime default (blocked or deferred) is the only enforcement.
