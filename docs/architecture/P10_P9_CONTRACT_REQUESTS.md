# P10 contract requests to P9

**From:** P10 (billing). **To:** P9 (payments, decisions D-04 and D-08, `CROSS_PHASE_DECISIONS.md` at `3965061`). **Status:** requests for P9 to answer in its dependency contract. P10 edits no P9 object and relies on none of these until P9 marks it `available`. Baseline read: `7a80448`.

## 1. Withdrawn: the reservation

Rev 8 proposed that `payments.create_order` reserve an outbound amount against the wallet's projection (its P10-17). **That change is withdrawn, not transferred to P9.** Under the Paystack design a subscription creates no payment order and calls no provider, so nothing needs reserving. P10 does not modify `payments.create_order` or the credit path.

## 2. Requests

| # | Request | Why P10 needs it | Gates |
|---|---|---|---|
| R1 | **Define account 1100** (D-08): what it represents for a business and for the platform; which events raise and lower it; its state before settlement and how a delay is shown; how differences are detected and resolved; how reversals and refunds appear; which component is authoritative for each balance. Mark P9-35 `unresolved` until done | P10 must not infer 1100's meaning from its number | **Only P10 work that posts to, relies on or changes 1100** (§23.5 of the plan): the charge, its sufficiency check, the sweep, "pay now", the upcoming charge's `walletShort`, reversal |
| R2 | A **read contract for wallet status**: `payments.live_wallets` columns and status values (`provisioning`, `active`, `failed`, `closed`), who may change them, and whether a status change is lockable by a reader (P10 takes the two wallet rows `FOR SHARE`, category 18) | The charge requires both wallets active | The charge |
| R3 | **Confirm the posting path for an internal transfer between two shares.** P10 posts a subscription directly through the ledger core (`post_template_locked`) as a book entry; it does not use the credit path or a payment order. Does P9 agree this is outside "financial credit posting", and that the reconciler's pooled sum is unchanged by it | D-04 says P9 owns credit posting; this is not a credit but P10 will not assume | The charge |
| R4 | State that the reconciler's pooled comparison covers active wallet rows only, and will keep doing so, or say what replaces it (settlement-aware) | A charge between two wallets keeps the sum equal only if both are included | The reconciler test (plan §13) |
| R5 | Tell P10 when the wallet read route, `payments.live_wallets`, `reconcile_wallets()` or the worker harness change | The plan's impact assessment (§15.3) | n/a |
| R6 | Pin P10 may cite as **planning-only** (a): P9 plan §16 at `7a80448`; as **implementation-required** (b): the objects in R2 and R4, at `7a80448`, until P9 publishes a reviewed contract SHA with statuses | The pin policy (decisions §5) | n/a |
| R7 | **A per-business settled figure** (CF-17, planning default alternative 3): the amount of a business's 1100 that P9 has marked settled, its source (a Paystack field, a settlement report, a T+1 rule) and its lag | The sufficiency check reads settled share until the reviewer, the ledger owner and the lead decide otherwise | The charge, `pay_now`, the sweep |

## 3. What P10 asks of nobody

No grant to `alphakolect_worker` (D-07: none until the role matrix exists); no change to the webhook, claims, orders or adapter; no change to P9's role bootstrap.
