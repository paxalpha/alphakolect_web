# P9 sandbox refund lifecycle

Draft PR #53 starts from the accepted sandbox rehearsal at
`393c9c0a05bb94f1ce225d5382b3c4ffffce71dd`. The prior ₦250 rehearsal and the
isolated checkout journal remain as recorded in [the sandbox checkout evidence](P9_SANDBOX_CHECKOUT_JOURNAL.md).

## Storage and authorization

The additive migration introduces tenant-scoped refund and refund-event tables.
Composite foreign keys bind a refund to its checkout and a history entry to its
refund. The refund UUID generates the stable Paystack reference
`ak-refund-<uuid>`. A separate unique index binds each verified Paystack ID to
one refund. The refund stores the actor, reason, exact amount and currency, and
the digest of its idempotency key. The event history captures each accepted
transition, version, actor and timestamp in the same transaction as the change.

The SQL entry points reuse the owner-only `merchant.checkout.test` permission.
They recheck the session and authority after obtaining the existing lock prefix.
Application, worker, readonly and PUBLIC roles have no direct table privileges.
Reservation locks the parent checkout, counts all refunds, and changes
the parent's reservation version so a concurrent reservation with a stale
transaction snapshot cannot overrun the capture. Identical requests return the
same refund before checking remaining capacity. A changed request with the same
key is refused.

## State transitions

| State | Entry evidence | Financial effect |
| --- | --- | --- |
| Requested | Authorized reservation committed | Reserves part of the captured amount |
| Dispatching | A caller committed the one-time dispatch claim | Retries only look up the same reference |
| Submitted | Paystack acknowledged the POST | Refund still awaits provider verification |
| Pending, processing, needs attention | Verified test-mode refund matched by reference, provider ID, checkout, amount and currency | No reversal |
| Failed | Verified provider failure | No reversal. The amount remains reserved because Paystack can retry an existing refund |
| Processed | Verified final processing | Accounting is pending |
| Accounting posted | Reserved for a future atomic posting linked to the refund | Outside this increment |

The adapter uses Paystack's reference filter to recover the numeric refund ID,
then fetches the provider record by ID. Missing lookup results leave the durable
claim available for another lookup. The service never resubmits automatically,
including when a crash might have happened before the POST. A late POST
acknowledgement returns the stored state if a lookup has already advanced the
refund. Paystack's `updatedAt` is required for verified observations and stored
with the refund and its history. The row lock protects the comparison and write.
Older observations have no effect, and equal timestamps replay the same status
or report conflicting evidence. A newer observation of the same status advances
the timestamp so a later lookup cannot apply evidence from before it. Local
dispatch and acknowledgement commands still use the refund version. Verified
processed status is final. A failed refund remains eligible for lookups on its
existing reference so that a verified provider retry can advance it. Failed or
uncertain lookups cannot create financial effects.
[Paystack refund API](https://paystack.com/docs/api/refund/)

## Local refund API and worker

Set `PAYSTACK_TEST_REFUNDS_ENABLED=true` for the loopback, non-production test
checkout configuration with a Paystack test key and `PAYMENT_PROVIDER=disabled`.
Start the existing API and worker entry points against the disposable database.
The worker needs its own `WORKER_DATABASE_URL`. The API uses
`merchant.checkout.test`, which is owner-only. Cookie-authenticated writes use
the registered CSRF and idempotency checks.

- `POST /v1/merchant/payments/test-checkouts/{checkoutId}/refunds` reserves and
  requests a refund. Retry with the original reason, amount and idempotency key.
- `GET /v1/merchant/payments/test-checkouts/{checkoutId}/refunds` lists stored
  refunds in descending UUID order using `limit` and the returned `nextBefore`.
- `GET /v1/merchant/payments/test-refunds/{refundId}` reads the stored refund
  without making a provider request.

The worker claims one due refund per pass. The database stores attempts, the
next lookup time, the last outcome and an expiring lease. Workers only look up
the existing reference. Misses and timeouts back off from 30 seconds to one
hour, with at most 12 automatic looks. The API exposes `needs-review` after
exhaustion and keeps capacity reserved. The owner can repeat the original
request to reconcile by reference. A worker finding verified evidence uses the
same provider ID and timestamp checks as an authenticated retry. Worker history
entries have no requesting actor. A late worker cannot write using an expired
or replaced lease.

Verified processed refunds keep accounting pending. A checkout with a managed
refund cannot use the older full-reversal journal path. The historical hosted
rehearsal still exercises that path for a checkout with no managed refund.
Posting links still require separate work. Production posting requires approved
treatment for spent funds, fees, failed refunds, and reversal linkage.

## Notifications and operator recovery

- `POST /v1/webhooks/paystack/test-refunds` shares the local sandbox opt-in.
  It verifies the signature over the captured bytes with the test integration
  key and commits the body digest and allowlisted refund metadata before
  acknowledging. The inbox excludes customer details and signatures.
- A matching checkout reference, refund reference and amount can bring a due
  lookup forward. Notifications cannot change refund status, alter a lease,
  or replenish the retry budget. Duplicate bodies are stored once. Paystack
  can supply the AlphaKolect refund reference in `reference` while
  `refund_reference` is null. Other unmatched notifications remain stored and
  the periodic worker continues polling existing refund references.
- `POST /v1/platform/payments/test-refunds/{refundId}/requeue` requires
  `platform.payments.resolve`, a reason, and an idempotency key. It resets
  lookup scheduling for an exhausted refund after any lease expires. The
  operator, note and request ID commit with the requeue receipt. Repeating the
  same key replays the receipt. A changed note conflicts.

Neither endpoint calls Paystack or posts accounting. The existing worker
still verifies queried evidence by reference and provider update time. The
local test suite simulates signed deliveries. It makes no Paystack dashboard
or provider webhook configuration changes.

### Read-only Paystack sandbox recovery rehearsal

On 18 December 2026 the test integration returned no webhook endpoints and no
recorded `refund.processed` webhook events. It did return the existing test refund
`19688643` for NGN 250 as processed. Both reference lookup and numeric ID lookup
returned the same refund. Paystack omitted `updatedAt` and supplied
`refunded_at` at `2026-12-18T03:15:07.000Z`. The adapter accepts that timestamp
only for verified processed evidence when `updatedAt` is absent.

With `PAYSTACK_REFUND_RECOVERY=run`, a Paystack test key and
`PAYMENT_PROVIDER=disabled`, the opt-in test reconstructs the exhausted refund
in disposable PostgreSQL. Two locally signed webhook fixtures yield one inbox
row. An authorized operator requeues the lookup. The worker then makes two
real sandbox GETs, records the processed outcome and leaves accounting pending.
The test rejects all outbound methods other than GET. Provider-origin webhook
delivery and replay remain unverified because there was no event to resend.

### Temporary endpoint rehearsal

Run the opt-in `receives and replays a genuine Paystack test refund notification`
case in `apps/api/test/payments/test-refund-api-worker.test.ts` with disposable
PostgreSQL, `PAYSTACK_REFUND_WEBHOOK=run`, a Paystack test key and
`PAYMENT_PROVIDER=disabled`. Set `PAYSTACK_REFUND_WEBHOOK_CHECKOUT` to the
reference of an unrefunded NGN 250 synthetic test capture. The case checks the
environment, the synthetic customer prefix and the existing refund list before
it registers an endpoint.

Set `PAYSTACK_REFUND_RECEIVER_ORIGIN` to the approved project-controlled HTTPS
origin and `PAYSTACK_REFUND_RECEIVER_PORT` to the loopback port reserved for the
rehearsal proxy. The approved receiver must forward only
`POST /v1/webhooks/paystack/test-refunds` through project-controlled transport
to that port. It must preserve the body bytes and signature headers, replace
any incoming `X-Paystack-Source-IP` with the verified connecting address, and
keep payloads and signatures out of logs. Other paths must return an empty 404.
The local proxy enforces Paystack's source allowlist and the application
verifies the signature. The test starts no public tunnel.
Once Paystack confirms a signed ping, the case submits one refund through the
authenticated merchant API. It checks the genuine refund event and its Paystack
resend against the same checkout, verifies the inbox deduplicates that delivery,
and checks that operator requeue and client retry make no second refund POST.
The case deletes its test registration and closes its local listeners on exit. If execution stops
after a submission, use the printed refund reference for read-only recovery.
Set `PAYSTACK_REFUND_WEBHOOK_REPLAY` to the recorded test event ID to attempt
provider delivery again using the same refund. This mode refuses every refund
POST and exercises operator requeue even if Paystack cannot replay the event.
For the combined R8 rehearsal, use checkout
`01a28702-93e1-792e-abd5-e6edc5ddb53d` and event
`6b2581430eb4b3fe765fa755`. It requires two signed acknowledgements for the
same digest, one inbox entry, two refund GETs after operator requeue, and
stored processed evidence for refund `19700088` at
`2026-12-18T19:15:07.000Z` with accounting pending and no journal effect.
The combined run is pending receiver approval and configuration.

#### Infrastructure approval and preflight

Review the [dedicated nginx vhost](../../infrastructure/server/nginx/alphakolect-r8-sandbox.conf.example).
The project owner approved **`127.0.0.1:14081`** for the webhook-only proxy
on the isolated sandbox host with the rehearsal process and disposable PostgreSQL.
Infrastructure still needs to confirm that the port is free on that host.

The project owner approved **`https://r8-webhooks-sandbox.alphakolect.com`**
as the R8 sandbox origin. Infrastructure still needs to confirm domain control,
publish the DNS record, assign the isolated host and configuration owner, and
provision the certificate and proxy. The nginx example retains its placeholder.

| Check | Status |
| --- | --- |
| Sandbox hostname | Approved by the project owner. Configuration owner and host assignment are pending. |
| Public DNS | Blocked by `NXDOMAIN`. Google and Cloudflare public resolvers both returned no A record with DNS status 3. Publish the record and verify consistent public resolution. |
| Deployment | Pending. Confirm that the dedicated vhost forwards only `POST /v1/webhooks/paystack/test-refunds` to `127.0.0.1:14081`. |
| Public TLS | Unverified. The HTTPS probe stopped at DNS resolution before contacting a receiver. |
| Signed forwarding | Pending. Verify raw-body and signature-header preservation end to end, trusted source handling, and rejection of unrelated paths and methods. |
| Genuine replay | Pending. No temporary Paystack endpoint has been registered for this run. |

The candidate passed `nginx -t` and local TLS with a disposable certificate in
an isolated nginx 1.31.2 container. The probes returned empty 404s for health,
GET on the webhook path, and query-string and encoded path variants. POST from
an unlisted source returned 403. Public TLS and signed forwarding still need
verification on the approved sandbox host.

After provisioning, capture the following preflight evidence before registering
a Paystack test endpoint.

1. **Public DNS and TLS.** Resolve the approved hostname from an external
   client and confirm it reaches the isolated sandbox ingress. Connect by
   hostname with certificate verification enabled. Check the certificate name,
   chain, and expiry. Confirm `GET /health` returns an empty 404 over HTTPS.
2. **Route and source restrictions.** Confirm that `127.0.0.1:14081` is
   available, run `nginx -t` against the rendered config, and verify the
   matching POST is the only route forwarded to that port. Wrong methods,
   unrelated paths, and query variants must return 404. A matching POST from an
   unlisted peer must return 403, including with a caller-supplied
   `X-Paystack-Source-IP`. Confirm the effective config derives the forwarded
   source from the verified TLS peer.
3. **Signed forwarding.** In a disposable preflight copy of the vhost, allow
   only the controlled fixture sender. Send synthetic requests through TLS to
   the webhook-only proxy and sandbox verifier. Compare the raw-body digest
   before and after forwarding and verify both signature headers arrive
   unchanged. A valid signed fixture must receive HTTP 200. A changed body or
   invalid signature must be refused without creating an inbox record.
   Confirm access logging is off and effective proxy and app logs exclude
   bodies, signatures, and credentials. Discard the fixture copy and verify
   the receiver's effective allowlist before any Paystack registration.

After all pending checks pass, run the archived-event rehearsal with
`PAYSTACK_REFUND_RECEIVER_ORIGIN` set to the approved origin and
`PAYSTACK_REFUND_RECEIVER_PORT=14081`. Until then, leave temporary endpoint
registration and the genuine replay pending. The rehearsal registers and
removes its temporary test endpoint.
Both Paystack dashboard test fields stay blank. Record the signed ping, duplicate
acknowledgements, one inbox row, two refund GETs, zero refund POSTs and accounting
pending. Remove the temporary vhost and disposable resources after the run.

On 18 December 2026 Paystack created temporary test endpoint `WHK_c2c0ed38` and
the isolated API returned HTTP 200 to its signed ping. One refund POST reserved
NGN 250 for the synthetic checkout. Paystack assigned refund `19700088` and
generated event `6b2581430eb4b3fe765fa755` (`refund.pending`). The follow-up
lookup had no `updatedAt` and the original run ended before a successful refund
delivery was verified.

A second temporary endpoint, `WHK_14655ea9`, received two genuine signed
deliveries of that same archived event, each acknowledged with HTTP 200.
The body digest was identical on both deliveries and the inbox contained one
row. Paystack accepted the replay with `events` containing the event `id` and
destination `webhook_url_code`. An authorized operator requeued the reconstructed
refund, and the worker looked up the same provider reference. The lookup was
unavailable for reconciliation, so the refund remained submitted with capacity
reserved and no accounting effect. The replay rehearsal sent zero refund POSTs.
Both temporary endpoints were removed. The recorded event payload confirmed that
the caller reference can be in `reference` even when `refund_reference` is null.

### Same-reference completion for refund 19700088

Paystack returned one matching test refund for
`ak-refund-01a28a80-ebf2-7510-a085-24f082d058b9`. Both the reference lookup
and refund ID lookup agreed on `processed` and
`refunded_at=2026-12-18T19:15:07.000Z`. Both omitted `updatedAt`.

The GET-only rehearsal reconstructed the original checkout
`01a28702-93e1-792e-abd5-e6edc5ddb53d` and an exhausted refund in disposable
PostgreSQL. An authorized operator requeued the lookup. The worker made exactly
two Paystack requests, GET by the original reference and GET by refund ID.
It stored ID `19700088` and the provider's processed timestamp. The refund
became `processed` with accounting `pending`. The NGN 250 refund fully consumed
the checkout's NGN 250 capacity. The rehearsal sent zero refund POSTs.

## Platform investigation

`GET /v1/platform/payments/test-refunds` lists refunds across merchants in
descending ID order. The detail route adds the original checkout amount
and status, the accepted provider ID and timestamp, and the latest lookup
outcome, attempt count and due time. Its cursor pages through state changes,
matching signed notification receipts and audited requeues.

The database enforces `platform.payments.read` under the platform membership
lock and commits a sensitive-read audit record before returning results.
Platform requeue still requires `platform.payments.resolve`. Neither reader
contacts Paystack or exposes raw webhook bodies, signatures, session values or
idempotency keys. A notification row represents a unique body digest and
reports whether that body advanced lookup scheduling. Repeated deliveries of
one digest remain one receipt. Notifications lacking a refund reference cannot
be attributed to an individual refund. Inbox retention and alert ownership
remain separate operational decisions.

## Files in this increment

- Database migration and schema
  `packages/db/prisma/migrations/20261218000500_test_checkout_refunds/migration.sql`
  and `packages/db/prisma/schema.prisma`.
- Database inventories and guards
  `packages/db/test/function-grants.test.ts`,
  `packages/db/test/lock-order-guard.test.ts`,
  `packages/db/test/migrations.test.ts`,
  `packages/db/test/row-level-security.test.ts`,
  `packages/db/test/support/lock-analysis.ts` and
  `packages/db/test/support/lock-plan.ts`.
- Provider and service
  `apps/api/src/integrations/payments/provider.ts`,
  `apps/api/src/integrations/payments/paystack-provider.ts` and
  `apps/api/src/modules/payments/test-refunds.ts`.
- Tests
  `apps/api/test/payments/test-refunds.test.ts` and
  `apps/api/test/locks/transaction-classes.test.ts`.
- Review brief `docs/architecture/P9_SANDBOX_REFUND_LIFECYCLE.md`.
