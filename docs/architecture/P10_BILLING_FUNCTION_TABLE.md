# Every billing function: one table for P15's matrix

**From:** P10 (billing). **For:** P15's role and runtime matrix and manifest, and P14's catalogue checks. **Status:** a plan; nothing is built, **no grant is written** (D-07). Signatures are proposals until a migration exists. This version **replaces the one at `2ec391e`**, whose looping `*_pass` functions were a design error (plan rev 9 §23.24). **Readers of the earlier version at `53833ac` (including P15 matrix section 4A.7): see plan section 23.26 for the row-by-row mapping.**

**Owner and security context, the same on every row:** owned by **the migrator**; **`SECURITY DEFINER`**; `search_path` fixed to `pg_catalog, pg_temp`; **`REVOKE ALL … FROM PUBLIC`**. **"Owner path only"** means no login role holds EXECUTE. **Roles** (register §19): `alphakolect_core_jobs` (database only) and `alphakolect_app` (the API). **The loop over businesses is in the worker process; every call below is its own transaction.** Lock tokens are those of `lock-plan.ts`.

## 1. Called by the core-jobs worker (EXECUTE to `alphakolect_core_jobs`, nothing else)

| # | Signature | Owner / security | Caller | Runtime | Grant path | Lock footprint | State |
|---|---|---|---|---|---|---|---|
| 1 | `billing.due_businesses(p_limit integer) RETURNS TABLE (merchant_id uuid)` | migrator / definer | the run loop | core jobs | core jobs | none | read only |
| 2 | `billing.run_business(p_merchant_id uuid) RETURNS text` | migrator / definer | the run loop | core jobs | core jobs | `19:NKU, +19, +27` | writes a period, moves `next_billing_on`, enqueues `billing.invoice.issued` |
| 3 | `billing.sweep_candidates(p_limit integer) RETURNS TABLE (merchant_id uuid)` | migrator / definer | the sweep loop (60 s) | core jobs | core jobs | none | read only |
| 4 | `billing.held_retry_candidates(p_limit integer) RETURNS TABLE (merchant_id uuid)` (**the hold retry**) | migrator / definer | the hourly retry loop | core jobs | core jobs | none | read only |
| 5 | `billing.warn_candidates(p_limit integer) RETURNS TABLE (merchant_id uuid)` | migrator / definer | the daily warning loop | core jobs | core jobs | none | read only |
| 6 | `billing.settle_due(p_merchant_id uuid, p_trigger text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)`; accepts `run`, `sweep`, `retry` only | migrator / definer | the run, sweep and retry loops | core jobs | core jobs | as row 10; after a caught fault `19:NKU, 19:NKU, +27` | calls row 10 in a sub-transaction; row 11 on a fault |
| 7 | `billing.warn_upcoming(p_merchant_id uuid) RETURNS text` | migrator / definer | the warning loop | core jobs | core jobs | `19:NKU, +27` | enqueues `billing.charge.upcoming` |
| 8 | `billing.verify_charges() RETURNS integer` (hourly) | migrator / definer | the check loop | core jobs | core jobs | `+19` | writes `billing.charge_findings`, once per cause |

**What a compromised core-jobs role could do with these:** ask billing to issue, warn or take **what a named business already owes**, from its own wallet to the platform, at the invoiced price. It chooses no amount, no destination and no price, and cannot hold, reverse, waive or switch anything.

## 2. Owner path only (no login role)

| # | Signature | Owner / security | Called by | Lock footprint | State |
|---|---|---|---|---|---|
| 10 | `billing.settle_merchant(p_merchant_id uuid, p_trigger text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)` | migrator / definer | rows 6 and 13 | `14:NKU, 18:S, 19:S, 19:NKU, 19:NKU`, then `payments.check_settled_share`, `[23:NKU, +23 only to raise or lift]`, `+15, +27` | two postings per invoice; invoices paid; restriction raised or lifted; events |
| 11 | `billing.record_fault(p_merchant_id uuid, p_billing_on date, p_code text) RETURNS void` | migrator / definer | rows 6 and 13, after the sub-transaction rolls back | `19:NKU, 19:NKU, +27` | counts a fault; may hold an invoice |
| 9 | `billing.post_invoice_locked(p_merchant_id uuid, p_billing_on date) RETURNS void` | migrator / definer | row 10 | `+15` (all other rows already held) | the two postings of one invoice |

## 3. Called by the API (EXECUTE to `alphakolect_app`; each takes the session and calls `assert_authority`)

| # | Signature | Permission | Lock footprint | State |
|---|---|---|---|---|
| 13 | `billing.pay_now(p_session_id uuid, p_idempotency_key text, p_fingerprint text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)` | `merchant.subscription.pay` | `2:S, A3:NKU, 7:S, 12:NKU`, then row 10's (row 11's after a caught fault) | as row 10; the idempotency record |
| 14 | `billing.reverse_charge(p_session_id uuid, p_merchant_id uuid, p_billing_on date, p_reason text, p_idempotency_key text, p_fingerprint text) RETURNS text` | `platform.billing.switch` | `A1:S, 12:NKU, 14:NKU, 18:S, 19:NKU, 19:NKU, +15, +27` | reverses two entries; holds the invoice |
| 15 | `billing.release_hold(p_session_id uuid, p_merchant_id uuid, p_billing_on date, p_reason text) RETURNS text` | `platform.billing.switch` | `A1:S, 19:NKU, 19:NKU` | clears a hold |
| 16 | `billing.set_enabled(p_session_id uuid, p_enabled boolean, p_vat_treatment jsonb) RETURNS text` | `platform.billing.switch` | `A1:S, 19:NKU, 19:NKU, +19` (switch-off also lifts restrictions: `23:NKU, +27`) | the switch and its history |
| 17 | `billing.record_release_approval(p_session_id uuid, p_condition text, p_evidence text) RETURNS text` | `platform.billing.switch` | `A1:S, 19:NKU, +19` | an approval |
| 18 | `billing.set_exemption(p_session_id uuid, p_merchant_id uuid, p_reason text) RETURNS text`; `billing.lift_exemption(p_session_id uuid, p_merchant_id uuid) RETURNS text` | `platform.billing.switch` | `A1:S, 19:NKU, 19:NKU, +19` (setting: `[23:NKU]` if it lifts a restriction, `+27`) | exemption; waived invoices |
| 19 | `billing.create_price_list(p_session_id uuid, p_starts_on date, p_tiers jsonb) RETURNS text`; `billing.withdraw_price_list(p_session_id uuid, p_price_list_id uuid) RETURNS text`; `billing.set_custom_price(p_session_id uuid, p_merchant_id uuid, p_price_minor bigint) RETURNS text` | `platform.billing.prices` (the first two), `platform.billing.custom_price` | `A1:S, 19:NKU, +19` | prices |
| 20 | `billing.merchant_subscription(p_session_id uuid) RETURNS jsonb` | `merchant.subscription.read` | none | read |
| 21 | `billing.list_invoices(p_session_id uuid, p_limit integer, p_after_billing_on date DEFAULT NULL) RETURNS TABLE (billing_on date, outcome text, state text, price_minor bigint, agents_counted integer)` | `merchant.subscription.read` | none | sensitive read, audited once per page |
| 22 | `billing.platform_businesses(p_session_id uuid, p_limit integer, p_after_merchant_id uuid DEFAULT NULL) RETURNS TABLE (merchant_id uuid, state text, owed_minor bigint)`; `billing.platform_list_invoices(p_session_id uuid, p_merchant_id uuid, p_limit integer, p_after_billing_on date DEFAULT NULL) RETURNS TABLE (billing_on date, outcome text, state text, price_minor bigint, agents_counted integer)` | `platform.billing.read` | `A1:S` | read |
| 23 | `billing.platform_preview(p_session_id uuid, p_limit integer, p_after_merchant_id uuid DEFAULT NULL) RETURNS TABLE (merchant_id uuid, billing_on date, agents integer, price_minor bigint)` | `platform.billing.read` | `A1:S` | read |
| 24 | `billing.platform_status(p_session_id uuid) RETURNS jsonb` | `platform.billing.read` | `A1:S` | read |

## 4. Notes

- **Events** (each function enqueues only its own types through `jobs.enqueue_event`, owner path, category 27 last): row 2 `billing.invoice.issued`; row 10 `billing.invoice.paid`, `billing.subscription.suspended`, `billing.subscription.restored`; rows 11 and 14 `billing.invoice.held`; row 7 `billing.charge.upcoming`; row 14 `billing.charge.reversed`; row 18 `billing.invoice.waived`.
- **Footprints with `23` or `27`** depend on K1 to K3 and on P12's outbox; until then those steps are not built (plan §23.25).
- **Not in this table:** `util.wat_date`, `util.wat_midnight` (no grant); `jobs.enqueue_event` and `payments.check_settled_share` (other owners; owner path); the tenancy restriction functions.
