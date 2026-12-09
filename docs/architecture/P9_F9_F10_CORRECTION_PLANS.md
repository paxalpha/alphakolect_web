# P9 correction plans for F-9 and F-10 (plans only)

**Prepared:** 4 December 2026. **No code, no migration, nothing authorized.** Findings as recorded in `P9_HOSTILE_VALIDATION.md` §8. Tags: **[V]** read in the code at `ff472ea`; **[R]** a recommendation.

## F-9: a missing or unusable provider time silently becomes "now"

**The defect [V].** `paystack-provider.ts`, the transaction lookup: `new Date(paid_at ?? created_at ?? Date.now())`, and `new Date()` when the result is not a date. Nothing records which instant was used. The value is stored as `provider_transactions.occurred_at`. The ledger entry is dated by `current_date` in `record_event`, not by that instant.

**The rule (register §17.1 and §16.1).** The deposit's date is the West Africa date (`util.wat_date`) of **the provider's paid time**; the confirmation time only when the provider supplies none, **and the fallback is recorded**.

| Step | Change |
|---|---|
| 1. Port | `ProviderTransaction` carries `createdAt` **and its source**: `paid_at`, `created_at` or `confirmation`, required |
| 2. Adapter | `paid_at` if it parses; else `created_at` if it parses; else the confirmation time. An unparseable value is skipped to the next, never turned into "now" without saying so. The fake states a source and can omit or corrupt each time |
| 3. Database (forward migration) | `provider_transactions.occurred_source text`, checked against the three values, **null on older rows** (unknown, not inferred) |
| 4. `record_event` | takes the source; posts the entry with `util.wat_date(p_occurred_at)` in place of `current_date` |
| 5. Visibility | a deposit dated by `confirmation` is visible to the platform team. [R] as a field on the platform list when that contract is next changed; no finding per deposit |

**Depends on:** `util.wat_date` from P10's first migration being on the integration base; P9 writes no WAT function. **Rolling deployment:** `record_event`'s signature changes again, with the same stop-migrate-start order as Option B (`P9_OPTION_B_REVIEW.md` §5). [R] carry steps 3 and 4 in one migration.

**Tests (CI), with controlled timestamps only:** `paid_at` at 22:59:59 and 23:00:00 UTC give different WAT dates; `paid_at` absent uses `created_at`; both absent or unparseable uses the confirmation time and records it; the date does not depend on the session's time zone (run with two settings); a repeat keeps the first date and source; older rows keep null and their entries are untouched; lock plan and grant inventory updated.

**For the reviewer:** whether a deposit with no provider time at all should be credited with the fallback [R: yes, the money arrived] or held; whether a paid time far from the confirmation time (a stated bound) should open a finding.

## F-10: no P9 operation is enforced under the suspension rule

**The gap [V].** P9's operations are classified on paper only (`P9_DEPENDENCY_CONTRACT.md` §23). No restriction exists in the code; P9's routes carry no classification; nothing checks one.

**Depends on, none of which exists yet:** the reviewer's approval of the classification; P10's operation-category table; the restriction record and `FOR SHARE` on its row (category 23), with P4's and P5's approval of their changed objects (K1 to K8); P-30 (the classification checked against the code).

| Operation | Category | P9's change when its dependencies exist |
|---|---|---|
| Webhook storage, `record_event`, `refuse_event`, `record_finding`, `reconcile_wallets` | S6a | **none that blocks**; a test that a restricted business's deposit is still credited and its receipt written |
| `create_order` | S5 | the order function takes `FOR SHARE` on the restriction row after 18 and 22 and refuses while restricted; a queued order is deferred |
| `record_order` | S7 | none; a test that an order already sent is recorded and posted while restricted |
| `classify_receipt` | S6b [open] | refused while restricted through the authorization path P5 owns; no second restriction check in P9 |
| `resolve_unmatched`, `resolve_finding`, platform lists, `request_platform_wallet` | S9 | none; a test that platform staff are not blocked |
| Wallet provisioning (`request_wallets` and its records) | S2 [open] | none if ruled a cure; else the sweep skips restricted businesses |
| `merchant_wallet`; `list_receipts` | S2; S3 [open] | the contract's explicit classification on each route (D-05: an unclassified operation is refused once the check is on), set when P10 publishes the table |

**Tests (CI):** for each row, restricted and unrestricted; both race directions for `create_order` against a restriction being applied (K7); the registry build fails if a P9 route has no classification; the lock-order guard passes with category 23; tenant isolation unchanged.

**Order of work [R]:** nothing before P10's table and the restriction record are approved and on the integration base; then the route classifications; then `create_order`'s lock, which matters only once payouts can be switched on.

**For the reviewer:** the three rows marked open.
