# Paystack hosted test card verification

The rehearsal used draft PR #53 at `78079b57a711143af17c79136d2d088cd90308f6`, with `PAYMENT_PROVIDER=disabled` and the sandbox test key. The test initialized a card-only checkout with a synthetic email, then completed it in desktop Chrome using [Paystack's published successful test card](https://paystack.com/docs/v2/developer-tools/integration/test-payments).

| Check | Observed result |
| --- | --- |
| Original and verified reference | `ab1ce416-8438-4895-9e33-ba2f6aa39a76` |
| Hosted checkout | TEST indicator before submission, then “Payment Successful” for NGN 250 |
| Provider verification | HTTP 200, domain `test`, channel `card`, transaction status `success` |
| Adapter verification | `verifyTestCheckout` returned `successful` for the original reference and 25,000 kobo in NGN |
| Provider fee | 375 kobo |
| Paid at | 2026-12-18 02:09:09 UTC |

This run initialized through Paystack's API and verified through AlphaKolect's adapter. The separate opt-in checkout intent test on PR #53 exercises reservation and lost-response recovery through the authenticated API. This card rehearsal made no wallet or ledger changes.

## Authenticated intent and hosted payment after a lost response

The subsequent rehearsal ran `apps/api/test/payments/test-checkout.test.ts` with `PAYSTACK_HOSTED_CHECKOUT=pay`, `PAYMENT_PROVIDER=disabled`, the sandbox key and a disposable PostgreSQL database. A signed-in owner sent the initial API request. The test deliberately discarded Paystack's accepted initialization response, while retaining the hosted link only in the test harness so the operator could open the card page. The API returned the reserved intent as `unconfirmed` with no checkout link.

Desktop Chrome displayed “Payment Successful” for NGN 250 after submitting Paystack's published test card. Retrying the authenticated request with the original key and amount returned `successful` for `01a286f6-7f45-78f3-8f2b-e60837bf5e4f`, the same reference reserved before the lost response. A second retry returned the same result. The harness counted one provider initialization and two verification calls, and the database held one intent, zero wallets and zero journal entries for the fixture merchant.

The recovery check covers confirmation of a payment on the original reference. If initialization loses its response before the caller receives a checkout link, the application can verify the reference but cannot recover that link. The out-of-band link above is for this rehearsal only.
