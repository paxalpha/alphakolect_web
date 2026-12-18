# Sandbox checkout journal

The owner-only test checkout route verifies Paystack's reference, test domain, currency, amount and status before recording an outcome. A confirmed success writes a balanced pair for the gross amount to the isolated `payments.test_checkout_journal`. It debits sandbox provider clearing and credits sandbox checkout proceeds. The reported provider fee stays on the intent as evidence. The sandbox journal has no connection to spendable balances, merchant books or settlement reports.

When verification later reports `reversed`, the journal records an equal and opposite pair linked to the original credit. This is the reversal of the synthetic posting. This flow sends no refund request and has no partial-refund or production accounting policy. A reversal first observed without a prior credit records the provider status and leaves the journal empty. [Paystack transaction status documentation](https://paystack.com/docs/payments/verify-payments/)

The writer locks the intent, rechecks its version and authority, and commits the status and journal entry in one transaction. Each tenant and intent can have one credit and one reversal. The reversal's foreign key binds the original entry to the same tenant, intent and amount. A provider retry, concurrent request or lost API reply cannot create a second entry. The application, worker and reporting roles have no direct table access.

The migration backfills existing successful sandbox intents and leaves historical reversed intents alone because their earlier state is unavailable. It leaves live payments disabled and introduces no live payment or refund endpoint.
