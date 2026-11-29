# Billing event registry (draft, with P12)

**Producer and owner of meaning:** P10. **Registry, outbox, relay, delivery:** P12. **Runtime:** P15. **Contract validation:** P14. Decisions D-03 and CF-01 (`CROSS_PHASE_DECISIONS.md` §2 and §8.1, at `ec9c131`). **Neither plan is final until P12's registry carries the same names, versions, identities and fields.** Nothing is built.

## 1. Rules

- **Convention, project-wide: `<domain>.<subject>.<event>.vN`**, lower case, dot separated, version in the name. A change of payload shape is a new version; a consumer ignores unknown fields and may reject unknown versions. **Rename map from P10's first draft** (so no rename is silent): `billing.charge_upcoming.v1` is now `billing.charge.upcoming.v1`; `billing.invoice_issued.v1` is `billing.invoice.issued.v1`; `billing.invoice_paid.v1` is `billing.invoice.paid.v1`; `billing.suspended.v1` is `billing.subscription.suspended.v1`; `billing.restored.v1` is `billing.subscription.restored.v1`; `billing.invoice_held.v1` is `billing.invoice.held.v1`; `billing.charge_reversed.v1` is `billing.charge.reversed.v1`; `billing.invoice_waived.v1` is `billing.invoice.waived.v1`. **P10 and P12 agree the final names**; a name changed after agreement is a new version, never an edit.
- **Two identifiers, never merged.** The **event id** identifies one instance of the event (a new UUID when the outbox row is written). The **deduplication key** identifies the logical effect that must not happen twice; it is built only from identifiers P10 owns, never from time, and **is stable across retries and re-deliveries: a new delivery attempt never creates a new key**.
- **Emission:** written **in the same transaction as the state change it describes**, through P12's published outbox interface. A rolled-back charge emits nothing; a replayed or retried charge emits nothing a second time. Until that interface exists, no billing notification is sent. **These events are not an audit record**: billing's activity-record events stay in P5's catalog.
- **Payload:** snake_case keys; identifiers, amounts in kobo, dates (`YYYY-MM-DD`, WAT), the version. **Never** a wallet balance, an account number, a person's name, or another business's data.
- **Retention:** P12's outbox schedule. P10's only requirement is that the dedupe state lives at least as long as a retry or a restore could redeliver the event (D-10).

## 2. The registry (every field required by CF-01)

| Canonical name | Producer | Consumer | Subject | Trigger (exact condition) | Schema version | Dedupe key | Payload v1 | Delivery policy | Owner of contract changes |
|---|---|---|---|---|---|---|---|---|---|
| `billing.charge.upcoming.v1` | P10 run | P12 (in-app, email to owner) | business | `next_billing_on` is exactly 7 days after today (WAT) and billing is on and the business is not exempt or deactivated | 1 | `merchant_id` + `billing_on` | `merchant_id`, `billing_on`, `price_band`, `agents_estimate`, `price_minor` or `awaiting_price` | P12's: retry; dropped after `billing_on`; superseded by `invoice.issued` for the same `billing_on` | P10 |
| `billing.invoice.issued.v1` | P10 run | P12 | invoice | a `periods` row with outcome `invoiced` is written | 1 | `merchant_id` + `billing_on` | `merchant_id`, `billing_on`, `price_list_version`, `price_band`, `agents_counted`, `price_minor` | P12's: retry; max age 7 days; superseded by `invoice.paid`, `invoice.waived` or `invoice.held` | P10 |
| `billing.invoice.paid.v1` | P10 settle | P12 | invoice | the charge commits and the invoice becomes `paid` | 1 | `merchant_id` + `billing_on` + `charge_seq` | as above plus `paid_on` | P12's: hold (a money receipt); max age 7 days | P10 |
| `billing.subscription.suspended.v1` | P10 settle | P12 | business | a billing restriction is raised (state `current` to `suspended`) | 1 | `merchant_id` + `suspension_seq` | `merchant_id`, `suspension_seq`, `total_owed_minor`, `months_owed` | P12's: in-app always, email; hold; priority; max age 3 days; **a suspended business still receives it** | P10 |
| `billing.subscription.restored.v1` | P10 settle | P12 | business | the billing restriction is lifted (`suspended` to `current`) | 1 | `merchant_id` + `suspension_seq` | `merchant_id`, `suspension_seq` | P12's: hold; max age 3 days; never delivered after a later `suspended` | P10 |
| `billing.invoice.held.v1` | P10 | P12 (platform staff only) | invoice | an invoice becomes held (faults or reversed) | 1 | `merchant_id` + `billing_on` + `charge_seq` + `reason_code` | `merchant_id`, `billing_on`, `reason_code` | P12's: staff in-app; retry; never to the business | P10 |
| `billing.charge.reversed.v1` | P10 | P12 | invoice | the Super Admin's reversal commits | 1 | `merchant_id` + `billing_on` + `charge_seq` | `merchant_id`, `billing_on`, `amount_minor` | P12's: hold; max age 7 days | P10 |
| `billing.invoice.waived.v1` | P10 | P12 | invoice | an exemption waives an invoice | 1 | `merchant_id` + `billing_on` | `merchant_id`, `billing_on` | P12's: hold; max age 7 days | P10 |

**Event id** for every row: assigned by the outbox when the row is written; P10 supplies none. **Recipients, content wording and what P10 reviews:** §3 and §4.

## 3. Content requirements P10 sets (P12 must follow them in templates)

- State the **exact amount in naira** and the **billing date**; never round or abbreviate.
- A suspension notice states the **total owed** and the months owed, both of which are on the invoices page; says nothing is owed beyond what is shown; points to the Subscription page; and does **not** include a wallet account number or balance.
- A held month is never described as the business's fault; the staff notice, not the business's, says why it is held.
- A restore notice confirms access is back and nothing else; a reversal notice names the invoice and states it is owed again.
- No notice includes a wallet balance, another business's name, or a figure not on an invoice.
- Wording is reviewed by P10's owner before a template ships; P12 does not invent billing language.
