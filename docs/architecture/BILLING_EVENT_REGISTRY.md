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

## 4. Answers to P12's questions (P12 plan §19.4, P10-Q1 to Q9; P12 head `813f67e`)

| # | P12's question | P10's answer |
|---|---|---|
| Q1 | Is the naming convention final for every domain? | **The convention is the project's, set by the reviewer (CF-01): `<domain>.<subject>.<event>.vN`.** It supersedes P10's first draft, which P12 had adopted. Rename map in §1. P11 follows the same rule |
| Q2 | `invoice.issued` carries `version` but its identity is `merchant_id` + `billing_on` only; a re-issue would be suppressed | An invoice is never re-issued: a period row is immutable once written (plan §5.1), so one invoice per `(merchant_id, billing_on)`. The field was ambiguous, not the identity: it is the **price list's** version, renamed `price_list_version` |
| Q3 | A business suspended, restored, then suspended again for the same invoice date would not be told twice | Possible (for example after a reversal or a lifted exemption). **The identity now carries `suspension_seq`**, a per-business count held on the restriction record, so each suspension and its restore are distinct and stable across retries |
| Q4 | Payload key style | **snake_case**, as the codebase (`awaiting_price`, `price_minor`, `paid_on`) |
| Q5 | Recipients | The business notices (`upcoming`, `issued`, `paid`, `suspended`, `restored`, `reversed`, `waived`) go to the **owner and to staff holding `merchant.subscription.read`**. `invoice.held` goes to **platform staff holding `platform.billing.read`**. **No new permission is needed** |
| Q6 | Does P13 read events? | **No.** P13 reads billing **state** through the API; the outbox is not a read path for a page |
| Q7 | Are outbox events audit records? | **No.** Outbox events are never an audit record and are purged on P12's schedule; billing's audit events stay in P5's catalog |
| Q8 | The order among one invoice's events | `charge.upcoming` < `invoice.issued` < `invoice.paid` or `invoice.waived` or `invoice.held`. A `charge.reversed` supersedes the `invoice.paid` of the **same `charge_seq`** and returns the invoice to held; a later charge has a higher `charge_seq`, which starts a new chain. Suspension events order by `suspension_seq` |
| Q9 | Do `total owed` and `months owed` appear on the invoice? | **Yes, both** are on the Subscription and invoices pages (total of the non-held months, held months shown apart), so a template may state them |

**P12's classification questions (its §22.1)** are answered in `SUSPENSION_SEMANTICS.md` §4.

## 5. The envelope table (CF-16): one table for every billing event

**Proposed by P10; P12 confirms or corrects, and the two tables must be the same before either plan is final.** Applies to every event in §2. Names are closed (the reviewer's CF-16): they are not renamed again.

**Envelope fields supplied by the producer, identical for every event:**

| Field | Type | Required | Rule |
|---|---|---|---|
| `event_name` | string | yes | one of §2's canonical names | **[§6: the argument is the name without the version.]**
| `schema_version` | integer | yes | `1`; accepted versions at enqueue: `1` only | **[§6: a version is never encoded twice.]**
| `subject_ref` | string | yes | what the event is about, built by the producer: `invoice:<merchant_id>:<billing_on>` for invoice and charge events; `merchant:<merchant_id>` for subscription events |
| `sequence` | integer, ≥ 0 | yes | the producer's order **within one `subject_ref`**, no clock involved. Invoice subject: `(charge_seq - 1) * 100 + rank`, rank 10 upcoming, 20 issued, 30 paid, waived or held, 40 reversed. Merchant subject: `2 * suspension_seq - 1` for suspended, `2 * suspension_seq` for restored. A later event for the same subject always has a higher sequence | **[Withdrawn by §6: the sequence is the subject's next counter value; this formula is void.]**
| `dedupe_key` | string | yes | §2's key, joined with `:` and prefixed by the event name; stable across retries and re-deliveries |
| `occurred_on` | date `YYYY-MM-DD` (WAT, from `util.wat_date()`) | yes | not a timestamp |
| `payload` | object | yes | per event, below |

**Unknown fields in the envelope or the payload are rejected at enqueue** (P12's allow-list; the enqueue fails and the producer's transaction fails with it, so nothing is half emitted). **Consumers ignore unknown fields** so a later version can add one. A payload field of the wrong type is rejected at enqueue.

**Payload fields** (snake_case; `uuid` is the canonical lower-case text; `kobo` is a JSON integer, 1 to 9007199254740991):

| Event | Field | Type | Null | Required |
|---|---|---|---|---|
| all | `merchant_id` | uuid | no | yes |
| `billing.charge.upcoming.v1` | `billing_on` | date | no | yes |
| | `price_band` | string, one of `1-3`, `4-6`, `7-10`, `11-20`, `21+` | no | yes |
| | `agents_estimate` | integer ≥ 0 | no | yes |
| | `price_minor` | kobo | **yes** (null exactly when `awaiting_price` is true) | yes |
| | `awaiting_price` | boolean | no | yes |
| `billing.invoice.issued.v1` | `billing_on` | date | no | yes |
| | `price_list_version` | integer ≥ 1 | no | yes |
| | `price_band` | as above | no | yes |
| | `agents_counted` | integer ≥ 0 | no | yes |
| | `price_minor` | kobo | no | yes |
| `billing.invoice.paid.v1` | the `issued` fields, plus `charge_seq` (integer ≥ 1) and `paid_on` (date) | | no | yes |
| `billing.subscription.suspended.v1` | `suspension_seq` | integer ≥ 1 | no | yes |
| | `total_owed_minor` | kobo | no | yes |
| | `months_owed` | integer ≥ 1 | no | yes |
| `billing.subscription.restored.v1` | `suspension_seq` | integer ≥ 1 | no | yes |
| `billing.invoice.held.v1` | `billing_on` | date | no | yes |
| | `charge_seq` | integer ≥ 1 | no | yes |
| | `reason_code` | string, one of `faults`, `reversed`, `integrity` | no | yes |
| `billing.charge.reversed.v1` | `billing_on`, `charge_seq` | date, integer ≥ 1 | no | yes |
| | `amount_minor` | kobo | no | yes |
| `billing.invoice.waived.v1` | `billing_on` | date | no | yes |
| | `reason_code` | string, one of `exempt` | no | **optional** |

**The producing functions and their privilege.** Each event is enqueued by the billing function in this table, as the last acquisition of its transaction (category 27), by calling `jobs.enqueue_event`. **EXECUTE on `jobs.enqueue_event`:** the billing functions are `SECURITY DEFINER` and owned by the migrator, so they need it **as that owner**; P10 asks P12 and P15's matrix for that one row, `PUBLIC` revoked, and **grants nothing itself and gives the worker role no direct EXECUTE**.

| Event | Producing function |
|---|---|
| `charge.upcoming` | `billing.warn_upcoming` (a worker pass that runs once a day) |
| `invoice.issued` | `billing.run_business` |
| `invoice.paid`, `subscription.suspended`, `subscription.restored` | `billing.settle_merchant` |
| `invoice.held` | `billing.record_fault`, `billing.reverse_charge` (reason `reversed`), the integrity path of `settle_merchant` |
| `charge.reversed` | `billing.reverse_charge` |
| `invoice.waived` | `billing.set_exemption` |

**P11 has no billing event.** P11's events are its own and are not in this table.
