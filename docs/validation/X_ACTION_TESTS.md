# Cross-phase tests for the reviewer's actions X-01 to X-03, X-09, X-10, and the record of X-16

**Status:** designs for P14's independent validation, from `CROSS_PHASE_DECISIONS.md` §12 (read at `0d0341f`). **None of the functions
below exists yet** (P10, P12 and P9's settlement work are documents), so **every test here is class 3 (designed, not implemented)**
in the register's classification (§10), and X-10 is class 4 (open). **P14 writes no code until the plan is approved.** Each test
states the trigger, path, invariant, evidence tied to an exact SHA (to be added when it runs), and the **sabotage** that must make it
fail; a test not seen to fail under its sabotage is not evidence. Findings go to the owner named; P14 fixes none.

## 1. X-16 recorded: the money primitive and its range rule

| Field | Record |
|---|---|
| Action | **X-16** Money arithmetic and range rule |
| Proposed owner | **P6** shared arithmetic and rounding: one SQL function set and one TypeScript module. P2 keeps the wire format. P13 is presentation-only. P9, P10, P11 follow |
| Basis | The D-09 inventory (register §11): owners of the *types* exist (P2 `packages/contracts/src/primitives.ts` from `223289a`; P0 `apps/api/src/platform/money.ts` from `3106e1f`); no phase owns arithmetic or rounding; rounding exists once, in SQL (`(amount_minor * fee_rate_bp) / 10000`, P8) |
| **The range mismatch** | **18 versus 19 digits.** The provider parser `kobo()` in `apps/api/src/integrations/payments/paystack-provider.ts` (P9 branch, lines 85 to 88; the file was last changed by `3a162bb75459df9bf68c46b61b0a6500baeacee7`) accepts a string of **1 to 18 digits** (or a safe-integer JSON number); the wire contract `AmountMinor` allows up to **19 digits** (an exact digit string of bigint kobo, bounded by zod and documented in the OpenAPI as "at most 19 digits"). A 19-digit amount passes the contract and is refused by the provider parser |
| Decision to be applied (reviewer, §12.2) | **The wire contract is the reference**; the three places are aligned to it and **tested in all three** (the provider parser, TypeScript validation, SQL) |
| Test (designed) | One table of boundary amounts (0, 1, the 18-digit maximum, the first 19-digit value, the bigint maximum, the first value above it, a leading zero, a sign, a decimal point, an exponent, a JSON number above 2^53, a negative) run through **all three** validators; each must give **the same accept or reject**. A rounding table (fee basis points on awkward amounts) must give the same result in SQL and in the TypeScript module. Sabotage: change the parser's limit to 18 again and the test must fail |
| Blocks | P10's price, VAT and fee arithmetic and P11's interest and instalments: they do not start on a private rounding rule |
| Owner phases | P6 (helper), P2 (wire), P9 (the parser), P10, P11 |

## 2. X-01 to X-03: the outbox contract

**The contract under test (X-01):** `jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)`; registry key (name, version) written `name.vN` in documents, **never encoded twice**.

| ID | Test | Trigger / path / invariant | Sabotage that must fail it |
|---|---|---|---|
| **T-X1a** (signature) | The catalogue holds **exactly one** function named `enqueue_event` in `jobs`, whose argument list equals the eight above in order, with the stated return type; no four- or six-argument overload exists | A producer or doc using another signature / `pg_proc` / one contract | Add a four-argument overload: the test fails |
| **T-X1b** (name and version) | No registered event name ends in a version suffix (`.vN`); a call whose name contains one is refused; the version appears only as the integer argument | A version encoded twice / registry / (name, version) is the key | Register `x.created.v1` with version 1: fails |
| **T-X1c** (grant) | A billing producer function can call it; **`alphakolect_worker` and `alphakolect_app` cannot call it directly** (SQLSTATE 42501); `PUBLIC` has no EXECUTE | Direct call from a runtime / grants / only producers enqueue | Grant EXECUTE to the worker: fails |
| **T-X2a** (duplicate, same payload) | Same dedupe key and the **same canonical payload** returns the **first** event id with `outcome = 'duplicate'`; key order, whitespace and equivalent number formatting in the payload do not make it different | A retry / enqueue / one event per key | Compare raw text instead of canonical form: a reordered payload becomes a conflict, the test fails |
| **T-X2b** (strict conflict) | Same key, **different canonical payload**: raises the **dedicated integrity error**; the **producer's transaction rolls back**, so the business change it made is **absent** afterwards | A buggy producer / enqueue / a state change never commits without its event | Make the function count the conflict and return: the state change would commit; the test fails |
| **T-X2c** (rejections) | Unknown event name; unsupported version; a missing required field; a field of the wrong type (a string for an integer, a negative amount); an **unknown producer field**; a mismatched merchant or subject: each raises, nothing is enqueued, and the producer's change rolls back | Malformed envelopes / validation against the registry / strict at enqueue, ignored fields at consumers only | Accept unknown fields: fails |
| **T-X2d** (race) | Two producers enqueue the same key at once: with the same payload both get one event id; with different payloads **exactly one** wins and the other raises | Concurrency / the dedupe key's unique index / one winner | Remove the unique key: both insert, fails |
| **T-X3a** (cross-tenant) | A producer acting for business A **cannot enqueue for B**: the merchant is taken from the **locked subject row** the producer changes, never a request value; a request naming B's subject while the session is A's is refused (no event, no change) | A cross-tenant call / producer → enqueue / entitlement comes from the locked row | Take the merchant from an argument: fails |
| **T-X3b** (consistency is not entitlement) | `p_merchant_id`, the payload's merchant and the merchant in `subject_ref` must all match or the call raises; **and** a consistent triple for another tenant is still refused when it does not come through a producer holding the locked row (the direct call is refused by T-X1c) | A forged but self-consistent triple / direct call / matching is a check only | Remove the grant check: a forged triple enqueues, fails |
| **T-X3c** (sequence) | The per-subject sequence is read under the producer's row lock and the next one required: a **gap**, a **repeat** and a **regress** are each refused; two concurrent events on one subject get distinct, gapless sequences; the first is the stated start | Out-of-order or concurrent events / enqueue / strict per-subject order | Accept any non-negative integer: gap passes, fails |
| **T-X3d** (restore) | After a restore (H-26), the sequence and dedupe state are recovered with the outbox so a re-presented event is a duplicate, not a new event | A restored outbox / relay / at-least-once with durable dedup | Clear dedupe state on restore: a replay is delivered, fails |

Owners: P12 (function), P10 and P11 (producers; P11 only if it states events), P9 (the worker's refusal), P15 (grants, restore).
**Evidence today:** none (the function is not built; P10 still states four and six arguments in places, P12 eight). The cross-phase
observation that these two documents differ is the reviewer's, verified by the parent.

## 3. X-09 and X-10: settlement and late reversal

**Three amounts kept apart (X-08):** the **confirmed ledger share** (credited at confirmation), the **settled share** (the part the
provider has settled), and the **provider's available balance**. A fourth thing is never done: **the ledger is never adjusted merely
to match a balance.**

| ID | Test | Trigger / path / invariant | Sabotage that must fail it |
|---|---|---|---|
| **T-X9a** (three amounts) | For every business, `settled_share ≤ confirmed_share`; the sum of settled shares across all businesses and the platform is **≤ the provider's available balance** (and equals it when nothing is pending); property-based over random sequences of deposits, settlements and reversals with the fake provider | Settlement lag / P9 → ledger / the three amounts never conflated | Credit the settled share at confirmation: fails |
| **T-X9b** (the lag) | A deposit confirmed at t raises the confirmed share at t and the settled share **only when the settlement event arrives** (the fake provider's schedule, T+1 in the model); the lag and its source are recorded per deposit | Delay / settlement source / settled share has a stated, approved source | Settle immediately: fails |
| **T-X9c** (source of truth) | A forged or replayed settlement notification **cannot raise** the settled share; it is confirmed with the provider like a deposit | An attacker or retry / settlement ingestion / settlement is as hostile-tested as a deposit | Trust the notification body: fails |
| **T-X9d** (billing consequence) | P10 with confirmed money that is not yet settled returns **`awaiting_settlement`**, never a suspension and never a restriction row; the business is not restricted on that account alone; when the settlement arrives the charge proceeds once | A subscription charge while unsettled / P10 reads the settled share / no suspension on unsettled money | Charge on the confirmed share: a reversal later leaves the books short (T-X10), fails |
| **T-X9e** (no balance-matching) | No code path posts a ledger entry whose purpose is to make the books equal the provider's balance; a difference raises a **finding** for the platform team (P9-35) | A difference / reconciler / differences are explained, not absorbed | Add an adjusting entry: the guard over ledger posting purposes fails |
| **T-X10a** (late reversal after use) | A deposit is **reversed after** a subscription charge (and after a withdrawal) consumed it, using the fake provider's reversal event: the books show a **visible adjusting entry** or a recorded finding; nothing silent; **account 1100 is never negative** unless P6 has approved that exception (§10.4 alternative 1); the invoice and restriction states equal the ledger | A provider reversal / P9 → P6 → P10 / the books equal the provider after a reversal | Ignore the reversal event: fails |
| **T-X10b** (each alternative) | For each of the three alternatives of H-37 the expected entries are written down identically in P9's and P10's documents and tested: (1) the subscription stays and the business owes (1100 negative, needs P6's approval); (2) reversal and a reopened invoice; (3) **no draw on unsettled money** (the planning default) | The policy / charge → reversal / one stated outcome, same in both documents | Implement an unstated outcome: fails |
| **T-X10c** (settled money reversed) | Even under alternative 3, a **settled** deposit reversed later is a provider reversal of money that was safe to spend: the treatment (finding, adjustment, recovery from the business) is the stated one; P9 condition 13 (a payout reversed after success) is the same family and is tested with it | A late chargeback or reversal of settled money / P9 → P10 / defined, not improvised | Treat as an error and drop: fails |

Owners: P9 (settled share, its source, lag, the reversal events), P10 (`awaiting_settlement`, the charge), P6 (the non-negative rule).
**Class:** T-X9a to T-X9e are **designed, not implemented** (the settled-share figure and its source are not yet approved, X-08);
**T-X10a to T-X10c are open** until the reversal policy is decided (the reviewer, the ledger owner and the lead).

## 4. Two cross-checks of P9's own tests (O4, O5)

P9 adds two tests the reviewer found missing; P14 keeps an independent equivalent in the journeys:

| ID | Assertion | Sabotage |
|---|---|---|
| **T-O4** | An **internal ledger movement** (a customer's Ajo contribution, a business's subscription) makes **zero** calls to the Paystack adapter: the fake provider's call counter is unchanged | Make the movement call the provider: fails |
| **T-O5** | A **missing, invalid or inconsistent provider fee** never produces a credit; gross, fee and net are checked, and an inconsistent triple is a finding | Credit gross when the fee is missing: fails |

These support the owner's wallet-flow confirmation (`BUSINESS_RULE_WALLET_WORDING.md`): they test the model, not a provider transfer
that the model says does not happen.

## 5. Tests for F-1 (the missing fee) and F-2 (net-only storage)

Designed from decisions §14.1 and §14.2. **Plan only: the correction's code is not authorized**, so these are class 3 (designed, not
implemented). F-1 is the reviewer's **critical** ruling. The existing test `no fee is no fee` (`apps/api/test/payments/paystack-provider.test.ts:223`
at P9 `c0cd988`) **encodes the defect and is replaced, not supplemented**: a green run of the old test is evidence of the defect.

| ID | Test | Sabotage that must fail it |
|---|---|---|
| **T-F1a** (each invalid fee: no credit, a finding at once) | For a verified deposit whose `fees` is **absent**, **null**, **negative**, a **decimal**, the **wrong type**, an **unsafe number**, **greater than the gross**, or with the **wrong currency**: **no ledger credit**; the event stays **pending** and retries (it is **not** reported as `NOT_FOUND`, since the provider knows the money, and **not** silently discarded); an **explicit finding opens at once**, not after the attempt threshold | Treat an absent fee as zero (the current behaviour): the credit appears, the test fails |
| **T-F1b** (a stated zero) | `fees: 0` is accepted **only if Paystack's written reply permits a provider-confirmed zero**; until that reply exists the test asserts the stricter behaviour (the stated-zero case is also an incomplete answer) and says why. The adapter keeps "said zero" apart from "said nothing" through the whole path (adapter, worker, `record_event`) | Collapse "zero" and "absent" in the worker again (`feeMinor ?? 0n`): fails |
| **T-F1c** (the replaced test) | The old assertion that `fees: null` and `fees: 0` give the same result is **removed**; the replacement asserts they differ | Restore the old assertion: the replacement test fails |
| **T-F1d** (the fake provider) | `FakeProvider` keeps the same distinction, so journeys cannot pass on a fake that is more lenient than the adapter | Make the fake default a missing fee to zero: fails |
| **T-F1e** (the invariant) | After any J-08 run, **FI-4** holds: credited amount = gross − stated fee, and no credit exists whose fee was not stated | Remove the fee requirement: FI-4 fails |
| **T-F2a** (gross, fee, net recorded; **the equality constraint is conditional**: not frozen until Paystack confirms the fee incidence, `EXECUTABLE_TESTS.md` §8.1) | **If option B is authorized** (a migration adds `gross_minor` and `fee_minor` to `payments.provider_transactions` with a check `amount_minor = gross_minor - fee_minor`): every recorded deposit stores all three; the check rejects a row where they disagree; a row cannot be inserted without them. **If only option A**: the test asserts the net-only limitation is **documented** and that no statement or report match is claimed | Insert a row with inconsistent figures: the CHECK must refuse |
| **T-F2b** (statement match) | A funding statement for a business built from the stored rows lists gross, fee, net, who bears the fee and the settlement state, and a fake **settlement report** (gross and fees per transaction) matches it row for row; a difference is a finding | Store only the net (today): the match cannot be produced, the test fails |
| **T-F2c** (who bears the fee) | The owner's decision on who bears the fee (deducted or added) is **recorded per deposit** and the credited amount follows it; the test does not assume the answer: it asserts the recorded rule is applied | Ignore the rule: fails |

Owner: P9. Evidence today: none. Until the reviewer authorizes the correction, deposits, wallets and payouts stay off and **no
document may describe a deposit as correctly credited**.
