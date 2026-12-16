# The reusable end-to-end financial invariant check

**Status:** a design for P14's independent validation (no code until the plan is approved). **It refines and replaces §4 of
`INTEGRATION_TEST_PLAN.md`** (the six-point "post-journey invariant check"); that section now points here. The check is called at
the **end of every journey that moves or records money**, and its absence from such a journey is a defect in the journey.
Phases own their own invariants; this is the **combined** check: the same eight questions asked after a whole chain that crosses
phases, which is where legacy defects such as the ₦2,500 over-credit appeared (inventory §0.3).

## 1. The eight checks

Each is asserted by a read-only query set run after the journey against the journey's database and the fake provider's record.
"Fails if removed" is the sabotage that must turn the check red; a check never seen to fail proves nothing.

| ID | The invariant | How it is asserted | Sabotage that must fail it |
|---|---|---|---|
| **FI-1** | **The business state changed exactly once.** The thing the journey did (a collection approved, a remittance confirmed, a withdrawal paid, a charge made, a deposit credited, a loan disbursed) happened one time: one state transition, one row with the expected status, no second approval | Count the rows or transitions per business key (collection id, remittance id, provider reference, subscription and period, loan id); each equals one | Make the operation run twice (replay the request, retry the job): a second state change appears |
| **FI-2** | **Every entry balances.** Each journal entry's debits equal its credits; the business's trial balance sums to zero; the platform ledger's too, where it was touched | `sum(debit) = sum(credit)` per entry and per ledger; the existing ledger constraint trigger is an independent control (the check reads, it does not rely on the trigger) | Insert an unbalanced entry past the trigger in a scratch database |
| **FI-3** | **The projection matches the ledger.** Every balance projection (customer savings, wallet 1100, fees, platform) equals the sum of its ledger lines; and the **three amounts** of settlement stay separate: confirmed share, settled share, provider available balance | Recompute each projection from lines and compare; `settled ≤ confirmed`; the sum of settled shares ≤ the provider's available balance | Edit a projection row directly; credit the settled share at confirmation |
| **FI-4** | **The provider's record agrees.** Where money crossed the provider: the provider transaction's **gross, fee and net** satisfy `net = gross - fee`; the credited amount equals the **net**; the fee is the one the provider **stated** (a missing, null, negative, decimal or inconsistent fee produced no credit and a finding, F-1); the fake provider's call record shows **no** call for an internal movement (O4) | Join the provider transaction to its entry and to the fake provider's record | Treat a missing fee as zero; make an internal movement call the provider |
| **FI-5** | **The outbox record exists.** Every event the journey's producers owe has exactly one outbox row with the registered name and version, the producer's subject and a dense per-subject sequence; none for a rolled-back change | Count outbox rows per (event name, subject, sequence); compare to the journey's expected events | Drop the enqueue from a producer; enqueue for a change that rolled back |
| **FI-6** | **A duplicate does not duplicate.** Replaying the whole journey step, a retried request with the same idempotency key, a repeated provider notification and a repeated enqueue with the same dedupe key produce **no** second entry, credit, event or message; a repeat with a different payload is refused | Repeat each step; compare counts to FI-1 and FI-5 | Remove the idempotency binding or the unique provider reference |
| **FI-7** | **A rollback leaves nothing.** A failure injected at each step of the chain (after the state change, after the entry, after the enqueue, at the audit write, between two ledgers) leaves **no** partial state: no state change without its entry, no entry without its event, no event without its state change | Fault injection per step; then FI-1 to FI-5 on the rolled-back state show zero | Commit one side outside the transaction |
| **FI-8** | **An unauthorized tenant cannot do or see it.** Business B (and an actor without the permission, a suspended actor, a platform user without the grant) cannot perform the journey's operation on A's data and cannot read its rows, entries, events, documents or audit records in any response, list, error or log; and the response for A's id equals the response for a missing id | The isolation and authorization matrices' pattern applied to each object the journey created; a second business read after the journey | Remove the tenant binding on one read |

All eight read without writing, run on synthetic data in CI, and print **no secret and no personal detail** (the leak sweep's check
is applied to the check's own output).

## 2. Which journeys call which checks

Journeys are those of `INTEGRATION_TEST_PLAN.md` §3. **x** = the check applies and must run; **-** = it does not apply to that
journey (and the plan says why in the cell's journey).

| Journey | FI-1 once | FI-2 balance | FI-3 projection | FI-4 provider | FI-5 outbox | FI-6 duplicate | FI-7 rollback | FI-8 tenant |
|---|---|---|---|---|---|---|---|---|
| J-01 A business is born (signup, wallet) | x | - (no entry) | - | x (wallet creation call recorded once, fake) | x | x | x | x |
| J-02 The owner builds the team | x | - | - | - | x | x | x | x |
| J-03 A customer joins | x | - | - | - | x | x | x | x |
| J-04 The daily cash cycle | x | x | x | - (cash) | x | x | x | x |
| J-05 Money out | x | x | x | - (cash) | x | x | x | x |
| J-06 A mistake (cancel, reverse) | x | x | x | - | x | x | x | x |
| J-07 Forget a customer | x | - | x (money records stay, nameless) | - | x | x | x | x |
| J-08 Money from outside | x | x | x | **x** (gross, fee, net; O5) | x | **x** (replay, out of order) | x | x |
| J-09 Two businesses at once | x | x | x | - | x | x | - | **x** (the point of the journey) |
| J-10 The platform's view | - | - | - | - | - | - | - | **x** |
| J-11 Live-wallet collection and repayment | x | x | x | **x** (and **O4**: zero provider calls for the internal move) | x | x | x | x |
| J-12 Billing and suspension | x | x | x | **x** (and **O4**; no draw on unsettled money; `awaiting_settlement`) | x | x | x | x |
| J-13 Loans | x | x | x | x (disbursement and the payout path, off) | x | x | x | x |
| J-14 Documents, notifications, KYC, support | x | - | - | - | x | x | x | **x** (cross-business document access) |
| J-15 The screens | n/a here: the browser journeys call FI-8 and read the API's state, P13 owns the screen assertions | | | | | | | |
| J-16 Cutover rehearsal | x (no second payout or credit after a restore) | x | x | x | x (no replayed mail) | **x** | - | x |

A journey that moves or records money and omits a financial check (FI-1 to FI-7) fails its review. A journey in a phase not yet built
is **designed, not implemented** until its phase merges.
