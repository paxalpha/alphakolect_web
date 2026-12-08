# P9 Option B: prepared for independent review

**Prepared:** 4 December 2026, P9 lane. **Authorization:** register `CROSS_PHASE_DECISIONS.md` §19 and §19.1 (the narrow code change, disposable databases only). **Nothing here is approved, merged, deployed or applied to any shared or live database; no provider was called.** The author does not sign off their own work: this is for the independent reviewer.

## 1. What to review, and the CI evidence

| | |
|---|---|
| Range | `git diff 274db89 ff472ea -- apps packages` (18 files, 925 insertions, 102 deletions); later commits on the branch are documents |
| Reviewed head | `ff472ea989169bbe43d9641c2219a6de79e50f47` |
| CI | run 47021788741: success, 3 of 3 jobs. **Read from its log:** contracts 105 tests (8 files); database 938 (49 files), including `lock-order-guard.test.ts` (41) and `payments-gross-fee.test.ts` (24); API 2208 passed and 3 skipped (66 files; the skipped are the Paystack sandbox block); concurrency 38 (5 files) |
| History | two failed runs before it (47020065532 on `d79c0ff`; 47020929131 on `becd9c4`), causes and corrections in `P9_FEE_CORRECTION_PLAN.md` §9.1 and §9.2. Neither was re-run |

## 2. Per file

| File | Change |
|---|---|
| `integrations/payments/deposit-fee.ts` (new) | The one rule for a deposit's fee: gross 1 to 10^13; fee stated, whole, non-negative, **not zero**, not above the gross; net at least 1. Refusals carry a short reason and no value |
| `integrations/payments/provider.ts` | `ProviderTransaction.feeMinor` is **required**; `ProviderError` gains an optional `reason` |
| `integrations/payments/paystack-provider.ts` | A deposit into a dedicated account gets its fee through the rule; a missing or null fee is never zero. Other channels are not credited and need none |
| `integrations/payments/fake-provider.ts` | Every simulated deposit states its fee (no default); `stateFee` gives any raw answer; answered through the same rule |
| `modules/payments/worker-tasks.ts` | Records gross, fee and credit (**credit = gross less fee, a provisional policy**); a refused or unrecordable answer is refused with `refuse_event` under the claim; a stuck event's finding names it |
| migration `20261130000100_payments_gross_and_fee` | Section 3 |
| `prisma/schema.prisma` | The new columns and the event relation |
| Tests | the test that read a null and a zero fee as the same is **replaced**; adapter, fake and worker cases; `payments-gross-fee.test.ts` (the migration over money recorded before it, in a database of its own); existing confirmations pass a gross and a fee; grant inventory, lock plan, transaction inventory |

## 3. The database change

- **`payments.provider_transactions`:** `gross_amount_minor`, `provider_fee_minor`; both null on older rows (nothing backfilled); checks: both or neither, gross 1 to 10^13, fee 0 to gross. **No `amount_minor = gross - fee` constraint.**
- **`payments.reconciliation_findings`:** `provider_event_id`, `event_key` (provider and reference, or the row id), `reason`; one open finding per scope, wallet and event key. The old shared event marker rows stay.
- **No ledger entry, line, balance or receipt is changed** (asserted over recorded money).

| Function | Signature after | Grant |
|---|---|---|
| `payments.record_finding` | `(p_scope text, p_wallet_id uuid, p_provider_minor bigint, p_books_minor bigint, p_event_id uuid DEFAULT NULL, p_reason text DEFAULT NULL) returns text` | `alphakolect_worker` |
| `payments.record_event` | `(p_event_id uuid, p_lease_token uuid, p_found boolean, p_provider_tx_id text, p_account_number text, p_gross_amount_minor bigint, p_provider_fee_minor bigint, p_amount_minor bigint, p_currency text, p_status text, p_occurred_at timestamptz, p_max_attempts integer) returns text`; unusable figures: writes nothing, returns `invalid:<rule>` | `alphakolect_worker` |
| `payments.refuse_event` (new) | `(p_event_id uuid, p_lease_token uuid, p_reason text) returns text`: `refused`, `stale`, `duplicate` or `not_found` | `alphakolect_worker` |

All `SECURITY DEFINER`, fixed `search_path`, `PUBLIC` revoked. 24 payments functions; eleven granted to the worker.

## 4. Lock footprints

| Function | Planned in `lock-plan.ts` | Which run covers it |
|---|---|---|
| `refuse_event` | `18:NKU`, `18:W`, `+18` | `lock-order-guard.test.ts`, enforcing mode, in run 47021788741 on `ff472ea` (the same guard failed the earlier shape in run 47020065532) |
| `record_event` | unchanged: `14:NKU`, `18:NKU`, `18:W`, `+15`, `+18` | the same |
| `record_finding` | unchanged: `18:W`, `+18` | the same |

**Owner's statement (P9) on `refuse_event`:** it locks one `provider_events` row (`FOR NO KEY UPDATE`), updates it, then through `record_finding` updates at most the one open finding of that payment or inserts it, the contested insert last. Two refusals of two stored rows of one payment each hold only their own event row; the second insert waits on the unique index and does nothing. **[A]** The foreign key from a finding to its event takes a key share on a row already held; the guard does not model foreign-key locks, and I have no race test of two refusals at once: **a gap for the reviewer.** P-25 (an intermittent failure of a lock analysis) is unrelated and still open.

## 5. Rolling deployment: the old signature is dropped

**There is no compatibility window.** The migration drops the 10-argument `record_event`.

| Combination | What happens |
|---|---|
| **Old worker, new database** | Every confirmation calls a function that no longer exists; the exception ends `confirmEvents`, so **that pass also never reaches `settleOrders`**. Nothing is credited or lost: notifications stay stored. Each claim raises the event's `attempts`, so after the rollout an event the provider does not know can be rejected at its first look. The reconciler's 4-argument `record_finding` still resolves |
| **New worker, old database** | The 12-argument `record_event` and `refuse_event` do not exist; the same stall |
| **API, either way** | Unaffected: it calls neither (`store_event` and the platform lists are unchanged) |

**Required order [R]:** stop the payments worker, apply the migration, deploy the new worker, start it. Notifications keep arriving and wait. This is P15's to sequence; it has not been exercised. The migration takes short exclusive locks (two `ALTER TABLE`s with checks that read existing rows, and a unique index rebuilt without `CONCURRENTLY`); no live data exists.

**P10 and P15** build on copies of the earlier P9 code in their branches; their CI merges with the current base. P10 must integrate this signature in its own base before implementation.

## 6. Behaviour the reviewer should judge

1. When the database itself refuses figures, the refusal is a **second transaction** under the same claim (the lock order forbids the finding inside `record_event`). A crash between leaves the event claimed; nothing is credited.
2. **Any** exception from `record_event`, a passing database error included, opens a `record_failed` finding at once. Safe, but it can be noisy. **No test forces this branch.**
3. A refused event is never `rejected`: it is retried, at most hourly, until the answer is usable or a person acts. Its finding stays open even after a later success.
4. **An explicit zero fee is refused** until Paystack confirms. A genuine zero-fee deposit would wait with a finding and show as a reconciliation difference.
5. `platform_list_findings` and the API contract are unchanged: **the platform list does not show a finding's event or reason.**
6. Older rows are compared on amount only for contradictions, and are never filled in.

## 7. Not included

**F-9** (a missing provider time silently becomes "now") and **F-10** (no P9 operation is enforced under the suspension rule) are **not** in this change: plans only, `P9_F9_F10_CORRECTION_PLANS.md`. **F-11** (shutdown log order): the logger change is **not** on this branch and is not authorized. Also not included: the settlement source and settled share (P9-35), the fee policy table, anything that switches wallets or payouts on.
