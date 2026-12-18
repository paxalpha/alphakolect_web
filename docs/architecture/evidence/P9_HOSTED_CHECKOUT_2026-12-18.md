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
