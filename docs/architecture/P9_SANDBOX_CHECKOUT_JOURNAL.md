# Sandbox checkout journal

The owner-only test checkout route verifies Paystack's reference, test domain, currency, amount and status before recording an outcome. A confirmed success writes a balanced pair for the gross amount to the isolated `payments.test_checkout_journal`. It debits sandbox provider clearing and credits sandbox checkout proceeds. The reported provider fee stays on the intent as evidence. The sandbox journal has no connection to spendable balances, merchant books or settlement reports.

When verification later reports `reversed`, the journal records an equal and opposite pair linked to the original credit. This is the reversal of the synthetic posting. This flow sends no refund request and has no partial-refund or production accounting policy. A reversal first observed without a prior credit records the provider status and leaves the journal empty. [Paystack transaction status documentation](https://paystack.com/docs/payments/verify-payments/)

The writer locks the intent, rechecks its version and authority, and commits the status and journal entry in one transaction. Each tenant and intent can have one credit and one reversal. The reversal's foreign key binds the original entry to the same tenant, intent and amount. A provider retry, concurrent request or lost API reply cannot create a second entry. The application, worker and reporting roles have no direct table access.

The migration backfills existing successful sandbox intents and leaves historical reversed intents alone because their earlier state is unavailable. It leaves live payments disabled and introduces no live payment or refund endpoint.

## Full-refund sandbox rehearsal

Paystack accepted a single sandbox refund for NGN 250 on checkout `01a2871a-4c79-701c-88fe-04bd1727321d`. The first run observed refund `19688643` as `pending` and the checkout as `reversal-pending`. Polling timed out before processing finished, and the disposable database was removed.

A later read by Paystack refund ID confirmed `processed`, domain `test`, NGN 250, the original checkout reference, and refund reference `ak-refund-01a2871a-4c79-701c-88fe-04bd1727321d`. Paystack's transaction lookup confirmed `reversed`. In this sandbox, fetching by the refund ID returned HTTP 200 and using the caller's refund reference in the same path returned HTTP 401. [Paystack Refund API](https://paystack.com/docs/api/refund/)

The opt-in test uses `PAYSTACK_HOSTED_CHECKOUT=reconcile-refund`, `PAYSTACK_HOSTED_CHECKOUT_REFERENCE`, `PAYSTACK_HOSTED_REFUND_ID`, a test key and `PAYMENT_PROVIDER=disabled`. It reconstructs the pre-refund fixture in a fresh database, checks the processed refund using a read-only lookup, and sends concurrent authenticated requests followed by a retry. The sandbox journal contains one original credit and one opposite entry linked by ID. The rehearsal does not preserve the first run's database or submit another refund.
