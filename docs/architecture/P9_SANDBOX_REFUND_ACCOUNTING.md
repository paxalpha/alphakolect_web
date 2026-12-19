# P9 sandbox refund finality and accounting decisions

The project owner approved the sandbox finality rule below for design.
The sandbox posting template is pending accounting review. This specification
requires owner and accounting approval before posting.
It governs the isolated sandbox journal. Production settlement, balances,
fees and reversals require separate accounting policy and approval.

## R5 reservation release

Keep requested, unresolved and provider-processed principal counted against the
capture. The default for a failed refund is also to keep its reservation.
Paystack documents a retry path and refund states, but its public contract does
not guarantee irreversible finality from a failed response, a non-retriable
flag, a webhook or an empty lookup.
[Paystack refund API](https://paystack.com/docs/api/refund/)
[Paystack refund states](https://paystack.com/docs/payments/refunds/)

Required release evidence is authenticated written confirmation from Paystack
that the exact sandbox refund and capture cannot execute or retry. It must bind
the integration environment, refund ID, caller reference, capture reference,
currency and principal. Store a restricted evidence pointer and its immutable
digest. Require different operators to propose and verify the release.
Both actions require platform payment resolution permission. Authenticate and
retain evidence outside free-text notes. Any missing or contradictory evidence
keeps the reservation in place.

A release starts at
`POST /v1/platform/payments/test-refunds/{refundId}/finality`. The first
operator supplies the case reference, provider refund ID, written-evidence digest
and reason. The second uses
`POST /v1/platform/payments/test-refunds/{refundId}/finality/{confirmationId}/verify`
after independently checking the provider correspondence outside AlphaKolect
and computing its digest. The platform retains the case reference and digest,
not the original correspondence. Both actions require an idempotency key.
Neither action contacts Paystack.

Review and release lock authorization, then the capture and the refund.
The database rejects verification if the recorded provider evidence changes
between proposal and verification. Release updates the capture's reservation
version in the same transaction as the verifier's receipt. A replay returns
the original receipt. A contradictory later observation freezes new
reservations and dispatch on that capture. The investigation timeline exposes
the proposal, independent verification, and first conflicting observation.
Provider history and accounting state remain separate.

The actual release of a Paystack reservation requires authenticated provider
correspondence for that refund. Synthetic fixtures exercise control behavior.

## R6 sandbox posting template

| Decision | Proposed treatment |
| --- | --- |
| Capture link | Reference the original immutable credit by tenant, checkout and journal entry ID. Require that original credit and bind it to the same sandbox currency. |
| Full refund | Debit sandbox checkout proceeds and credit sandbox provider clearing by the verified principal. |
| Partial refund | Use the same debit and credit for the exact refund principal. Retain a separate posting per refund. The sum of posted refund principal cannot exceed the original credit. |
| Spent funds | The sandbox accounts are non-spendable. Any production debit to spendable balances requires a separate policy for insufficient funds and recovery. |
| Provider fees | Exclude fees from the principal posting and preserve provider fee evidence separately. Production fee recognition and settlement adjustments require separate templates. |
| Provider failure | No provisional reversal. Preserve the refund and its evidence. |
| Provider verification | Require recorded processed evidence, accepted provider ID and timestamp, the same tenant and capture, and a separately authorized accounting operation. |
| Idempotency | One database-enforced posting per refund. A matching retry reads the same posting even if the initial response was lost. |
| Atomicity | Lock the capture and then refund, check original credit and cumulative cap, and commit ledger pair, audit record and accounting status in one transaction. |
| Legacy reversal | The legacy checkout-wide reversal and refund-specific reversals are mutually exclusive for a capture. |

When provider verification succeeds, accounting stays pending until the separate
operation commits. A posting error leaves accounting pending and permits a
safe retry. A posted refund still consumes its capture capacity.

R7 acceptance requires concurrent full and partial posting tests, missing
capture and conflicting legacy reversal refusal, audit and journal rollback,
cross-tenant and permission checks, exact replay and no production-ledger
changes. A synthetic sandbox rehearsal should verify the journal link and
provider evidence separately.

## R6 sign-off record

| Sign-off | Disposition | Evidence to record |
| --- | --- | --- |
| Accounting approver | Pending | Name, role, reviewed commit, date, written decision, and any conditions for each decision group below. |
| Project owner | Pending for posting | Name, reviewed commit, date, and written scope approval after accounting review. |
| R7 implementation | Blocked | Separate authorization after the approved accounting specification is recorded. |

Ask the accounting approver to accept or return changes for these decision groups.

- **Posting basis.** Approve the original sandbox credit as the anchor and
  verified processed principal as the sole amount posted. Refund `19700088`
  supplies a processed NGN 250 example. Its current rehearsal ends with
  accounting pending.
- **Account pair and cumulative cap.** Approve the debit and credit above.
  A NGN 250 credit followed by the full NGN 250 reversal nets to zero across
  the pair. In a separate synthetic example, NGN 100 and NGN 50 refunds
  against NGN 250 leave NGN 100 of the original pair. Store each posting
  against its refund and the same original credit.
- **Fees, timing and exceptions.** Approve exclusion of fees and spendable
  balances from this template. Pending and failed provider outcomes have no
  posting. Missing or conflicting original evidence leaves accounting pending
  for investigation. Amount or linkage errors require a separately reviewed
  correction procedure.
- **Approval and reconciliation control.** Identify which accounting role may
  authorize postings and which role reviews mismatches. Require evidence of the
  refund ID, capture, currency, principal, and accepted provider timestamp.
  Reconcile posted totals and audit receipts to the original credit and
  verified refunds. Record the approver and written sign-off before enabling
  the operation.

The approved R5 finality rule covers reservation release only. Accounting
sign-off, production-ledger treatment, settlement and spendable balances
remain open. [Same-reference refund evidence](P9_SANDBOX_REFUND_LIFECYCLE.md#same-reference-completion-for-refund-19700088)
