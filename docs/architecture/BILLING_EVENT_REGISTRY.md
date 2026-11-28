# Billing event registry (draft, with P12)

**Producer and owner of meaning:** P10. **Persistence, retry, delivery:** P12 (outbox, relay, templates). **Runtime:** P15. Decision D-03 (`CROSS_PHASE_DECISIONS.md`, `3965061`). **Neither plan is final until the names below match P12's registry.** Nothing is built.

## 1. Rules

- **Naming:** `billing.<subject>_<past tense>.v<N>`, lower case. A change of payload shape is a new version; consumers must ignore unknown fields and may reject unknown versions.
- **Emission:** an event is written **in the same transaction as the state change it describes** (billing's function inserts it into P12's outbox, once P12 publishes that interface). A rolled-back charge emits nothing; a replayed or retried charge emits nothing a second time. Until P12's outbox exists, billing writes only its activity-record events (audit); the two are different things.
- **Dedupe identity** is part of each event: consumers dedupe on it, and P12 stores it durably (D-10). It is built only from identifiers P10 owns, never from time.
- **Payload:** identifiers, amounts in kobo, dates, the version. **Never** a wallet balance, an account number, a person's name, or another business's data.
- **Delivery policy and templates:** P12's. **Billing-specific wording:** P10 reviews (§3).

## 2. The registry

| Event | When | Subject | Dedupe identity | Payload (v1) | Consumers | Delivery |
|---|---|---|---|---|---|---|
| `billing.charge_upcoming.v1` | the run sees `next_billing_on` is 7 days away (Q7) | business | `merchant_id` + `billing_on` | merchant id, billing date, price band, estimated agents, price (kobo) or `awaitingPrice` | P12 (email), P13 (page) | P12 policy |
| `billing.invoice_issued.v1` | an invoice is written | invoice | `merchant_id` + `billing_on` | merchant id, billing date, version, band, agents counted, price (kobo) | P12 | P12 |
| `billing.invoice_paid.v1` | the charge commits | invoice | `merchant_id` + `billing_on` + `charge_seq` | as above plus `paidOn` (WAT date) | P12 | P12 |
| `billing.suspended.v1` | state `current` becomes `suspended` | business | `merchant_id` + the invoice date that caused it | merchant id, total owed (kobo), months owed | P12 | P12 |
| `billing.restored.v1` | state `suspended` becomes `current` | business | `merchant_id` + the paying charge's last `billing_on` + `charge_seq` | merchant id | P12 | P12 |
| `billing.invoice_held.v1` | an invoice is held (faults, or reversed) | invoice | `merchant_id` + `billing_on` + `charge_seq` | merchant id, billing date, reason code | P12 (staff notice, not the business) | P12 |
| `billing.charge_reversed.v1` | the Super Admin reverses a charge | invoice | `merchant_id` + `billing_on` + `charge_seq` | merchant id, billing date, amount (kobo) | P12 | P12 |
| `billing.invoice_waived.v1` | an exemption waives an invoice | invoice | `merchant_id` + `billing_on` | merchant id, billing date | P12 | P12 |

## 3. Content requirements P10 sets (P12 must follow them in templates)

- State the **exact amount in naira** and the **billing date**; never round or abbreviate.
- A suspension notice states the **total owed**, says nothing is owed beyond what is shown, and points to the Subscription page; it does **not** include a wallet account number (the page shows it behind sign-in).
- A held month is never described as the business's fault; the notice for staff, not the business, says why it is held.
- A restore notice confirms access is back and nothing else; a reversal notice names the invoice and states it is owed again.
- No notice includes a wallet balance, another business's name, or a shortfall figure that was not on the invoice.
- Wording is reviewed by P10's owner before a template ships; P12 does not invent billing language.

## 4. What P12 owes back

The matching names and versions in P12's registry, durable dedupe by the identity above, a documented delivery policy per event, and a duplicate-delivery test after a restore (D-10). Where a name or identity differs, this registry and P12's are reconciled before either plan is final.
