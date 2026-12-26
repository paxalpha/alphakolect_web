# P12 implementation plan — platform services

**Status: revision 3 (2026-11-29), a draft for the independent reviewer. No code exists and none starts until the reviewer rules and the project lead authorises implementation. Not approved for production or for any identity collection.**

| | |
|---|---|
| Lane | `docs/architecture/lanes/P12_LANE.md` (orientation only; this plan is the authority for P12) |
| Branch / PR | `feat/p12-platform-services`, draft PR #16, base `main` |
| Base | Current main candidate `bc6d2f96b94083497c33be42c5c5f44946b6b829`; approval pending. See [Batch 1 review baseline](#1211-batch-1-review-baseline-and-dependency-evidence). |
| Inputs | `RESTRUCTURING_MAP.md` P12 row, §7.2 item 6 (scheduled purge), §8 (provider choices); `TARGET_ARCHITECTURE.md` §13 KYC, §14 notifications, §15 documents, §19, §20, §22, §27 (S7); `TARGET_ARCHITECTURE_REVIEW.md` TA-10, TA-11, section E (P12: outbox retries, poison messages, retention, alerts); `BUSINESS_RULES.md` 3, 9.1, 11; ADR-14 D1, D12; ADR-16 (audit, sensitive reads); the P5, P7, P9, P10 and P11 plans (what each hands to P12); `CURRENT_SYSTEM_INVENTORY.md` §1.16, §1.17 and the support, KYC and tier rows; the code in `apps/api/src/platform/email.ts` and `smtp-email-sender.ts` |
| Exit (RESTRUCTURING_MAP) | Upload tests (type, size, signed-URL expiry); a limit-enforcement test |

## 1. Scope

**In P12** (the map's row, plus two items the map and the business rules place here that the lane note omits, marked ★):

1. **The transactional outbox and the relay** that delivers it: events written in the same database transaction as the change, delivered by the worker with leases, retries, poison handling, retention and alerts (§4.1, TA review section E).
2. **Notifications:** in-app notifications per recipient and an email channel through a port, with versioned templates (§4.2).
3. **The email provider port:** the existing `EmailSender` kept as the port, a provider adapter behind it, delivery tracking, bounce and complaint suppression (§4.3). The provider itself is not chosen yet (map §8: the son, with the owner's approval).
4. **Private documents:** private object storage, upload through a quarantine, validation, signed expiring access after an authorisation check, audit of every platform-staff read (§4.4).
5. **KYC tiers and limits as a framework:** tiers and their limits as data, a request lifecycle and review by platform verification staff, a limit check that payments call. **No identity data is collected** (§4.5).
6. **Support:** tickets, messages, internal notes, assignment, lifecycle (§4.6). ★ **Announcements and FAQs** (BR 9.1 keeps both; the map assigns them to no phase): planned here as part of support, as a question (Q5).
7. ★ **The scheduler**, and from the map's §7.2 item 6 ("P12, 2026-10-18") the monthly audit-purge reminder and its two alerts (a requested copy awaited; a copy waiting 7 days for the owner). **The built purge cannot be started by a worker** (it is bound to the operator's machine), so P12 reminds and alerts and does not run it (§4.7, Q-R2).

**Not in P12:**

- Any collection of BVN, NIN, a government ID image, a selfie, a date of birth or an identity-bearing document. See §1.1.
- Customer KYC (OPEN-13): it needs Paystack's written answer first (P9 condition 3).
- SMS and push (TARGET_ARCHITECTURE §14 says "later"). P7's plan mentions "SMS sign-in (P12, with notifications)"; that conflicts with §14 and is recorded as a discrepancy and a question (D3, Q8).
- Billing emails' content and invoice PDFs are P10's *needs*; P12 supplies the mechanism and the generic invoice-document purpose, P10 owns the templates' wording and the trigger (§11).
- Production provider accounts, DNS (SPF, DKIM, DMARC), bucket creation, and the storage and email credentials: owner-held, P15 deploys them. P12 ships code against a local stand-in and tested adapters.
- Loan documents' business rules (P11), and the legacy `uploads/` directory (nothing is migrated; BR 1.1, TARGET_ARCHITECTURE §25).

### 1.1 What stays gated, and what that means for the framework

The lane's gate holds: no BVN or other identity collection until Paystack answers in writing what a dedicated account requires (P9 condition 3) and the owner approves a privacy form. The plan keeps that gate **structural, not a promise**:

- The document **purpose registry** is a closed list in code. Every purpose that would hold identity material (`kyc_government_id`, `kyc_selfie`, `kyc_proof_of_address`, `kyc_business_certificate`) is **registered disabled**: no route accepts it, and a test fails if an enabled purpose's name or field matches the identity list.
- A tier's **requirements** are rows; the rows P12 seeds name no identity item. A KYC request in P12 can carry only *evidence of enabled purposes*, and none is an identity document.
- The review flow and the limit check are exercised in tests with a **test-only purpose** that the production registry does not contain.
- Lifting the gate is a later, separately reviewed change: enabling a purpose, a privacy form approved by the owner, the retention rule (Q4), and the reviewer's ruling.

**Restated for the final round (register §14): real identity collection is structurally off.** There is **no BVN, no NIN, no government ID, no selfie, no proof-of-address image, no date of birth and no identity number** anywhere in P12: not in a column, a route field, a requirement row, a template or a log. It stays off **until all four of these are true, in this order of evidence: (1) Paystack's written reply on what a dedicated account requires (P9 condition 3); (2) the owner's approval of a privacy form; (3) an approved retention policy for the data (Q4 and the form); (4) an explicit decision, by the reviewer and the project lead, to enable one purpose.** No plan approval and no CI result substitutes for any of the four.

**How a generic upload cannot become an identity route:**

1. **Closed purposes.** An upload must name a purpose from the closed registry; there is no free-text or default purpose, and an unknown purpose is refused before a row exists. The only enabled purposes are `support_attachment`, `invoice` (system-written) and `announcement_image`; the four identity purposes and `loan_supporting_document` are registered **disabled** and are enabled only by a reviewed change (the fourth condition).
2. **A purpose is not a content type.** Enabling or refusing a purpose does not depend on what the bytes show; the system cannot recognise an identity document in an image. So the control is not detection but **what is requested and where it can be put**: no route, form, template or requirement asks for an identity document, and the KYC requirements seed names none.
3. **No identity requirement can be satisfied.** A KYC `document` requirement can reference only an **enabled** purpose, and none of the enabled purposes is an identity purpose, so with the production registry no identity evidence can be attached to a KYC request.
4. **A schema and registry test** fails the build if any enabled purpose, seeded requirement, column, contract field or template name matches the identity list (BVN, NIN, passport, licence, voter, selfie, date of birth, ID number and the like).
5. **The residual risk, stated plainly.** A person can still **choose to attach a photo of an ID to a support ticket** (`support_attachment` takes PNG, JPEG and PDF). The system cannot stop that and does not pretend to. Controls: the ticket form and the staff guidance say that identity documents are not requested or accepted through support; staff are told to ask the person to remove it and not to copy it elsewhere; the `support_attachment` retention is short and set by the owner (Q4); the platform-staff read of an attachment is an audited sensitive read; and any occurrence is treated as a privacy incident for the data-protection adviser (Q10). **This does not make support an identity channel**; it is an unavoidable property of letting people attach files, recorded so the reviewer can judge it.

## 2. What exists (verified against the tree at `031e4db`, 2026-11-28)

| Area | State |
|---|---|
| Email | `apps/api/src/platform/email.ts`: the `EmailSender` port, `InMemoryEmailSender`, and `Mailer.dispatch`, which sends in `setImmediate` after the caller's commit, logs the template name only, and **does not retry** ("best effort until the P12 outbox"). `smtp-email-sender.ts`: the SMTP adapter (nodemailer; Mailpit locally). `config.ts`: `SMTP_URL`, `MAIL_FROM`. `apps/api/test/email.test.ts` covers the port and the no-body logging. |
| Callers of `Mailer.dispatch` | Six: `identity/accounts.ts:162` (verification), `identity/password-flows.ts:99` (reset), `platform/staff.ts:139` (account setup), `tenancy/invitations.ts:131,133` (invitation), `customers/service.ts:272` (app invitation). **Every one carries a single-use link with a raw token.** This matters for the outbox (§4.1, R1). |
| Worker | `apps/api/src/worker.ts` runs `PaymentsWorker` as role `alphakolect_worker`, polling every 30 s with leased claims in the payments rows (P9-1; pg-boss was rejected at the P9 build because it needs rights the app role must not have). The worker role may call only its own SECURITY DEFINER functions. |
| Database | Schemas `kyc`, `support`, `notifications`, `documents`, `jobs` exist (baseline migration) and are **empty**: no model, table, grant or function. The pattern to follow is P9's: tenant tables with RLS and an app policy, the app role holding no table privilege, narrow SECURITY DEFINER functions, per-role EXECUTE grants. |
| Authorization | P5's closed permission catalog, `assert_authority`, the closed audit-event catalog with field allowlists, sensitive-read class, authorization-matrix and permission-catalog tests. P12 adds permissions and audit events through these, never around them. |
| Documents / storage | **Nothing.** No storage config, no object-store client, no MinIO in `infrastructure/compose.yaml`, no upload library in `apps/api/package.json`. |
| KYC / limits | **Nothing** in the new tree. P9's plan says "KYC limits (P12, enforced in payments when built)". |
| Support | **Nothing** in the new tree (the `support/` directory under `apps/api/test` is test helpers, not a module). |
| Legacy | `support_tickets`, `ticket_messages`, `announcements`, `faqs`, `wallet_tiers` (`level, name, dailyLimit, maxBalance, fee, requirements`), `wallet_upgrade_requests`: **0 rows each** (inventory §1.8, §1.17, G9). Uploads were multer to a public static directory with no limits; 16 sample ID and loan files sit in `legacy/current-system/backend/uploads/` (SEC-10: a security-track purge, not P12). Mail was two nodemailer transporters on the shared VPS, SPF `~all`, no DMARC, no queue, no templates, no SMS. |
| CI | One workflow, `ci.yml`: format, lint, OpenAPI check, typecheck, `pnpm test`, `pnpm test:concurrency`, build, boot check; the contract breaking-change check; gitleaks over history. The Postgres service is the only container. |

### 2.1 Discrepancies and gaps found while recovering (recorded, not resolved by assumption)

| # | Finding | Handling |
|---|---|---|
| G1 | The lane note says "Opened: 29 November 2026"; the repository's clock and the P9 documents say 28 November. | Cosmetic; the lane note's date is corrected in a separate commit only if the reviewer wants. |
| G2 | `TARGET_ARCHITECTURE` §14 and §20 say the outbox relay is a **pg-boss** job. P9-1 (built, on `main`) rejected pg-boss: leases in the domain's own rows, a polled `worker.ts`. TA-11 also says `jobs` belongs to infrastructure. | **Follow P9-1** (E3). `jobs` holds P12's generic lease and schedule tables. §14 and §20 need a dated note on the P12 build. |
| G3 | BR 9.1 keeps **announcements and FAQs**; the map's P12 row does not name them. Legacy has both tables, empty. | In P12 under support (§4.6), a question (Q5). |
| G4 | `RESTRUCTURING_MAP` §7.2 item 6 puts the **scheduled audit purge** in P12; the lane note omits it. | Added to scope (§4.7). |
| G5 | P7's plan says SMS sign-in belongs to P12; `TARGET_ARCHITECTURE` §14 says SMS is "later". | Out of P12 (D3); Q8 asks whether the owner wants it before launch. |
| G6 | `TARGET_ARCHITECTURE` §13 lists **KYC documents (IDs)** as the point of the documents service; the lane's gate forbids identity collection. | Documents are built generically; identity purposes are registered disabled (§1.1). |
| G7 | The limit model has **inflow** limits and a **maximum balance**, but money arriving by bank transfer cannot be refused by AlphaKolect. | A real design gap: §4.5.4, Q3. |
| G8 | ~~Three lanes edit `payments.create_order`~~ **Superseded by D-04 (rev 3):** P9 alone owns `create_order`, the credit path and order state. P12 owns the KYC and limits **policy** and a contract (§18); P9 publishes the hook that calls it. | §18; no P12 edit to any `payments` object. |
| G9 | `identity` emails carry raw single-use tokens; an outbox row holding one in clear text would put a credential at rest in a table that is retained and readable by a worker role. | §4.1 R1: encrypt or defer; the identity emails move last. |

## 3. Decisions: established, recommended, assumed, asked

Four kinds, kept apart so the reviewer can see what is binding.

### 3.1 Established (already decided in an approved document; P12 follows)

| # | Decision | Source |
|---|---|---|
| E1 | Outbox pattern: the domain event is written in the **same transaction** as the change; a worker delivers. | TARGET_ARCHITECTURE §14; TA-10 ("audit and outbox writes join the transaction"; no network call while a transaction is open) |
| E2 | Email through a **transactional provider** on a sending subdomain with SPF, DKIM and DMARC, not the shared VPS Exim. Templates versioned; no secrets or OTPs in logs. | §14, §22, §27 |
| E3 | The worker is a second entry point of the API, runs under a worker identity (the role is named by P15's role matrix, D-02 and D-07; until it exists none is granted), claims work with leases (`FOR NO KEY UPDATE SKIP LOCKED`), one row at a time, and calls only narrow functions. **No pg-boss.** | P9-1, P9-R1, P9-R3 (on `main`); TA-11 |
| E4 | Private object storage, upload by pre-signed request with a size and MIME allow-list, a `documents` row (owner, tenant, purpose, checksum), access by a **short-lived signed GET after an authorisation check**, never served from the API filesystem; an optional malware scan job. | §15, S7 |
| E5 | Merchant tiers with limits (daily and monthly inflow and outflow, maximum balance) **as data**; `kyc_requests` with documents reviewed by **verification** platform staff; approval changes the tier; **limits are enforced in payments before a payment order is created.** | §13 |
| E6 | Platform staff see a business's customer or money records only with a granted permission; every platform-staff read of private data is a **sensitive read** with its own audit event. | BR 3; BR-3 in P5; ADR-16 |
| E7 | No identity data: no BVN, NIN, ID image, selfie or similar until Paystack answers in writing and the owner approves a privacy form. | the lane gate; P9 condition 3, P9-23 |
| E8 | The activity record keeps 2 years (D9) and is purged by `audit:purge`; money records are never deleted (BR 11.1, 11.2); a customer's personal details are removed on request but money records stay (BR 11.3). | BR 11; §16 |
| E9 | The provider choices for email and storage are the son's, with the owner's approval. | map §8 |
| E10 | Anti-enumeration: a request for an unknown and a known account take the same time and give the same answer (D12). | ADR-14 D12 |
| E11 | NGN only; WAT for dates and for the day and month boundaries of limits (ADR-11), **through P10's `util.wat_date` and `util.wat_midnight` (§5.2)**. | §18; register §9.6 |
| E12 | Every shared interface, database change, ledger rule and security boundary is reviewed before another lane integrates it; every test runs in CI on the PR. | lane note |

### 3.2 Recommended and recorded (choices that would go to the project lead; the standing instruction takes the recommended option, and the reviewer may overrule)

| # | Decision | Recommended | Why |
|---|---|---|---|
| D1 | The relay's engine | Rows with leases in `jobs.outbox_events` and a `claim` function, polled by `worker.ts`; the loop gains a second task beside `PaymentsWorker`. | E3; one pattern, no new rights for any role. |
| D2 | Events and deliveries are separate | An outbox event says *what happened* (a closed event type plus ids). A **dispatcher** turns an event into zero or more **deliveries** (an in-app row, an email) by rules in code. | A new channel or a template fix does not need a new event; retry and poison handling are per delivery, not per event. |
| D3 | SMS and push | Not built; the channel column and the port shape allow them later. | §14 "later"; each needs a provider, consent and a privacy form. |
| D4 | Storage API | S3-compatible: an object-store port over the S3 API (AWS SDK v3, pinned), with **MinIO in local compose and in CI** as the stand-in. | E4; keeps the provider choice open (Q2) without a rewrite. |
| D5 | Upload path | Two keys. The client uploads to a **quarantine** key through a pre-signed POST policy (`content-length-range`, `Content-Type`, the key fixed by the server). A validation job reads the object, checks size, sniffs the type from the bytes, computes SHA-256, and only then copies it to its final key and marks the row `available`. | A MIME header and a file name are chosen by the client; only the bytes are evidence. |
| D6 | Signed GET lifetime | 60 seconds by default, never over 300; issued per request after the policy check; `Content-Disposition: attachment`; the signature binds the key and the response headers. | A leaked link is useless almost at once. |
| D7 | Limit counting | A per-subject, per-window **usage row locked `FOR UPDATE`** inside the transaction in which P9 creates the order, **after payments (18) and in lock category 22** (§5.1); reserve at creation, settle or release when the order ends. | Two concurrent orders must not each pass a limit the pair exceeds. |
| D8 | Outflow versus inflow | **Outflow limits block** (payouts, transfers between wallets) at order creation. **Inflow limits and the maximum balance cannot refuse money** AlphaKolect does not control; they **flag**: the credit is recorded, the business is marked over-limit, verification staff are notified and may restrict outflows until review. The subscription charge (business to platform, P10) is **exempt** from outflow limits. | G7: refusing a bank transfer is not available to us. Q3 asks the owner. **Owner-confirmed 30 Nov 2026 (§14.3).** |
| D9 | Template engine | Code-defined templates, one module each, with a zod schema for their parameters, plain text first (HTML arrives with the provider), the version stored in the delivery row; no third-party templating engine. | Smallest surface; typed parameters; snapshot-testable. |
| D10 | Outbox payloads | Ids and a small allow-listed parameter set only. No personal details beyond the recipient's address, no amounts beyond what the template needs. A guard test over the event catalog, as P7 did for audit summaries (TA-14). | E8; keeps the outbox out of the personal-data retention problem. |
| D11 | Retention | In-app notifications 90 days after read (180 unread); delivery and outbox rows 30 days after a terminal state; poison rows 90 days. | Bounded growth; none of this is a money record. Q4 confirms with the owner. **Owner-confirmed 30 Nov 2026 (§14.3).** |
| D12 | Permissions added | `merchant.support.create`, `merchant.support.read`, `merchant.kyc.read`, `merchant.kyc.request`, `platform.support.read`, `platform.support.manage`, `platform.kyc.read`, `platform.kyc.review`, `platform.kyc.tiers.manage`, `platform.documents.read_private`, `platform.notifications.operate`. | §6.1. Each goes through the P5 catalog and the matrix tests. |

### 3.3 Assumptions (stated, unverified; each has a way to be checked)

| # | Assumption | Checked by |
|---|---|---|
| A1 | The email provider offers a signed delivery webhook (delivered, bounced, complained) and an idempotency key on send. | its documentation once chosen. Until then the port treats a send as `accepted`, `rejected` or `unknown`, as P9 does for money. |
| A2 | The chosen storage supports POST-policy uploads with `content-length-range` and a presigned GET with response-header overrides. | Q2. MinIO and S3 do; others differ. If not, validation after upload (D5) still holds and the size is enforced by the validator. |
| A3 | P9 publishes its hook and dependency contract before anything of P12's limit policy is wired in. | P9's contract; §18.7. |
| A4 | A limit check needs only the business, the direction, the order kind, the amount and the window's totals. | the hook's contract once P9 publishes it; Paystack's own account limits are separate and unknown (Q3). |
| A5 | An upgrade request needs no second reviewer (no maker-checker, as OPEN-6's default). | Q6. **Owner-confirmed 30 Nov 2026 (§14.3).** |
| A6 | Order volume is small enough that a locked usage row per subject is no contention problem. | the concurrency suite in CI (§9). |
| A7 | A 30-second poll is acceptable latency for email and notifications. | Q8; the interval is a constant. **Owner-confirmed 30 Nov 2026 (§14.3).** |

The questions for the owner are in `docs/business/P12_OWNER_PLATFORM_SERVICES.md` (§14).

## 4. Design

### 4.1 The transactional outbox and the relay

**What it does.** A domain change that must cause a notification writes an **outbox event** in the same transaction (E1). The worker's relay claims events, the dispatcher turns each into deliveries, and delivery attempts are tracked. Nothing leaves the process while a transaction is open (TA-10).

**Writing an event.** A function `jobs.enqueue_event` (exact signature and contract in §6.5), executable only by the **producer functions** (definer functions owned by the migrator: P12's own, P10's billing functions, P9's `record_event` through `record_inflow`) and callable only inside the caller's transaction; **no runtime role gets `EXECUTE`** (§19.6, CF-16):

- `event_type` must exist in the closed event catalog (`jobs.event_types`, seeded by migration, one row per type with its payload allow-list). An unknown type or a payload key outside the allow-list raises. This is the same discipline as the audit catalog (ADR-16).
- `merchant_id` is taken from the session context for tenant events (the caller cannot name another business), and is null for platform events.
- Dedupe keys are unique within the authorized tenant or platform namespace and event name/version. An identical retry returns the original event ID (§6.5 and §12.1.2).
- The module services call it through a thin TypeScript `Outbox.enqueueWithin(tx, …)`, mirroring `AuditLog.recordWithin(tx, …)`. A static guard (as P5's writer guard) fails a build that inserts into `jobs.*` any other way.

**Claiming and relaying.** `jobs.claim_events(limit, lease_seconds)`, owner-only in Batch 1 (runtime grant and dispatcher are later work): selects due events `FOR NO KEY UPDATE SKIP LOCKED`, sets `lease_until`, increments `attempts`, returns a bounded batch with claim tokens bound to the current epoch (§12.1.2). The dispatcher runs in the worker, in TypeScript, because rendering and the provider call are not database work; it records its result through `jobs.record_event_dispatched(event_id, deliveries[])` in one short transaction, which inserts the delivery rows and marks the event `dispatched` atomically. A dead worker's lease expires and another claims the event: a delivery is created at most once per `(event_id, rule_id, recipient_id)` (a unique key), so a repeat dispatch adds nothing.

**Deliveries.** J-04 stores a fresh token and the running epoch with each delivery lease. Each delivery has its own row and state (§4.2, §4.3), claimed and retried on its own lease. An email provider call is **outside every transaction**, with a timeout shorter than the lease.

**R1 — the raw-token problem (G9).** The six existing emails carry a raw single-use token in their link. Identity stores only token hashes (D12 of ADR-14), so the raw value exists only in memory and in the sent message. An outbox that holds the message holds a credential at rest. Options, with the recommendation:

| Option | Effect |
|---|---|
| (a) Leave the six on `Mailer.dispatch` in P12 and move only new notifications to the outbox | Smallest risk; keeps today's best-effort delivery for sign-in-critical mail, which the user can ask for again (resend, forgot). **Recommended for the first release of P12.** |
| (b) Move them, encrypting the parameter set with a key held outside the database (`secret-box`, MFA-key pattern), erasing the encrypted body at the first terminal state and at most 1 hour after enqueue | Gives retries for the critical mail; adds key management and a crash window; needs the reviewer's explicit ruling on the credential-at-rest exposure. |
| (c) Regenerate the token at send time inside the worker | Moves credential minting into the worker role: refused (it would give the worker the power to mint sign-in links). |

The plan builds (a), and designs the outbox payload and the delivery row so (b) is a later, reviewed change. A decision for the reviewer (Q-R1).

**Failure model** (the TA review's "retries, poison messages, retention and alerts"):

- **Retry:** exponential backoff with jitter: 30 s, 2 min, 10 min, 1 h, 6 h; a delivery has at most 6 attempts and at most 24 h of life for a time-sensitive template (a template declares its own `max_age`). A permanent provider rejection (invalid address, a suppressed address) ends at once with no retry.
- **Poison:** an event or delivery that exhausts its attempts, or whose rendering throws, moves to `dead`, keeps its error **code** (never the body or the provider's free text, which can echo the address or a link), and raises an alert (below). A dead row is retained 90 days and can be **re-queued only by a platform operator** with `platform.notifications.operate`, as an audited action.
- **Unknown outcome:** a timeout after the request was sent is `unknown`, not `failed`. With an idempotency key at the provider (A1) the retry is safe; without one the delivery is retried **at most once** and marked `possibly_duplicated`, because a duplicate email is a smaller harm than a lost reset link. (The decision is per template: money-notice templates may never duplicate; they stay `unknown` for a person to look at.)
- **Alerts:** the relay exposes counts to the existing pino logs and the P15 alerting: events older than 5 minutes undispatched, deliveries `dead` in the last hour, the oldest unclaimed due row, suppressed-address rate. P12 emits the structured log lines and a read function; the alert rules and the pager are P15's.
- **Retention:** terminal rows are deleted by a purge task in the scheduler (§4.7), never by hand, 30 days after the terminal state (D11). The task deletes in bounded batches and records its count.
- **Ordering:** none promised across events. A template must be correct if delivered late or twice.
- **Backpressure:** the relay's batch size and a per-recipient cap (a recipient may receive at most N emails per hour from the system; excess is held and coalesced, not dropped) protect the provider's reputation and a recipient from a loop.

**What the worker may do.** `alphakolect_platform` gets EXECUTE on `jobs.claim_events`, `record_event_dispatched`, `jobs.claim_deliveries` and `record_delivery_result` (the full list is §20.6), and nothing else on `jobs`; **the purge functions are internal and run only inside the scheduler's entry point on the core-jobs runtime** (§20.5). It reads no business data: a delivery row carries the rendered-at-send parameters it needs (D10), so the worker never queries a tenant's tables. A test proves the worker role cannot select from any tenant table and cannot call an API function.

### 4.2 Notifications

**Two channels in P12:** in-app and email. Each is a **delivery** (D2) with a recipient, a template and a state.

**Recipients.** An identity in an audience (merchant owner or staff, platform staff, agent, customer), or an address for a pre-account email (an invitation). A notification to a membership is addressed to the **identity**, so it is not lost if the membership changes; a read checks the caller's current audience and tenant.

**Dispatch rules** (code, one table in `notifications/rules.ts`; closed; the canonical names, fields and policies are in §19.1, which governs): an event type maps to channels, a template, and a recipient resolver. Examples the plan commits to for P12, all new (none replaces the six existing emails, R1):

| Event | Recipients | Channels |
|---|---|---|
| `support.ticket.opened.v1` | platform staff with `platform.support.manage` | in-app |
| `support.message.added.v1` | the ticket's requester, or its assignee | in-app, email |
| `support.ticket.status_changed.v1` | the requester | in-app |
| `kyc.request.submitted.v1` | platform staff with `platform.kyc.review` | in-app |
| `kyc.request.decided.v1` | the business's owner | in-app, email |
| `kyc.limit.exceeded.v1` (flag, D8) | the owner; staff with `platform.kyc.review` | in-app, email to staff |
| `document.upload.rejected.v1` | the uploader | in-app |
| `announcement.published.v1` | the merchants it targets | in-app |
| `ops.audit_purge.copy_awaited.v1`, `ops.audit_purge.copy_waiting_7d.v1` | the super admin | in-app, email |
| `ops.delivery.dead.v1` | staff with `platform.notifications.operate` | in-app |
| `ops.kyc_usage.mismatch_found.v1` | kyc scheduler entry point | operators (in-app) | business count | `kyc.recheck_usage` finds usage that differs from reservations | 1 | the run date + task | in-app; `retry`; informational |
| `ops.verification.mismatch_found.v1` | verification scheduler task | operators (in-app) | check name | a P11 or P6 verification returns a difference count above zero | 1 | check name + the run's WAT date | in-app; `retry`; informational |

P10's billing events are in §19.3 and enter the same catalog by reviewed change (`jobs.event_types`, `rules.ts`). **P11 states no events** (§19.2); loan notices wait for a P11 event design (§20.3).

**In-app.** `notifications.notifications`: recipient identity, audience, tenant (null for platform), type, title and body from the template, `read_at`, `created_at`. Routes (contract, §6.2): list (cursor-paginated, newest first, an `unread` filter), unread count, mark one read, mark all read. A person sees only their own. No notification holds a link with a credential, a full account number, or an amount beyond the template's allow-list.

**Preferences.** None in P12 for *transactional* mail (verification, reset, security and money notices cannot be turned off, as is normal). Opt-out applies only to non-transactional categories (announcements by email); the table has the column, the route is deferred to the first non-transactional email (Q4).

**Templates** (D9): `notifications/templates/<name>.ts` exports `{ id, version, params: zod schema, subject(params), text(params), maxAge }`. A change to wording is a new version; deliveries record the version used. The test suite renders each template with fixture parameters against a **snapshot**, checks no template contains a token-shaped string (the redaction patterns in `logger.ts`), and checks every template's parameter schema is a subset of its event's allow-list.

### 4.3 The email provider port

**The port stays.** `EmailSender.send(message)` keeps its shape and gains an optional `idempotencyKey` and a richer result: `{ outcome: 'accepted' | 'rejected' | 'unknown', providerMessageId?, code? }`, so a send is never reported as success on a mere socket close. `InMemoryEmailSender` and `SmtpEmailSender` adapt to it; the existing `Mailer` keeps working for R1 option (a) and is marked as the legacy path in a comment.

**The provider adapter** is written when the provider is chosen (E9, Q1). Until then P12 builds and tests: the port, the in-memory adapter, the SMTP adapter against Mailpit (local only), and a **stand-in provider** (a small HTTP fake in the test harness) that models accepted, rejected, timeout, rate limit and a signed webhook, so the delivery state machine is proven without a real account. No real provider call is made in CI.

**Delivery tracking.** `POST /v1/webhooks/<provider>` (no session, like P9's webhook): the **signature is verified on the exact bytes** before storing, a body cap and a rate limit apply, an unsigned or badly signed request is refused with 401 and stored nowhere (the P9-15 pattern), and the event updates the delivery by `providerMessageId` idempotently (`delivered`, `bounced_hard`, `bounced_soft`, `complained`). A webhook for an unknown message id is stored as an orphan and counted, not applied.

**Suppression.** `notifications.suppressions(address_hash, reason, created_at)`: a hard bounce or a complaint suppresses the address for **non-transactional** mail permanently, and for transactional mail until the person asks again from the app (so a typo in an address does not lock a real user out of resets). The address is kept as a hash plus the domain, not in clear (the delivery row already holds it for 30 days). A suppressed send ends `rejected` with code `SUPPRESSED`, no provider call.

**Sending identity.** From address on a dedicated subdomain (`mail.alphakolect.com` in the target; Q1), Reply-To absent for system mail, a `List-Unsubscribe` header for non-transactional only. SPF, DKIM and DMARC records are owner-held DNS and P15's checklist; P12 documents the exact records needed once the provider is chosen and refuses to enable the production adapter without `MAIL_PROVIDER` config present (the same refuse-to-boot rule as §22).

**Logs.** Logs carry the template id, version, delivery id and outcome code only: never the address, subject, body or the provider's error text (the existing `email.test.ts` rule, kept and extended to the new code).

### 4.4 Private documents

**What a document is.** A row in `documents.documents` for one stored object: owner (an identity), tenant (null for platform-owned), a **purpose** from the closed registry, a state, a size, a verified content type, a SHA-256, the object key, and timestamps. The row is the authority; the object has no meaning without it.

**Purpose registry** (code and a seed table, closed): each purpose declares its allowed content types, maximum size, who may upload, who may read, a retention class, and whether it is `enabled`. P12 enables:

| Purpose | Types | Max | Upload | Read |
|---|---|---|---|---|
| `support_attachment` | PDF, PNG, JPEG | 5 MiB | the ticket's requester or the assigned staff | the ticket's participants |
| `invoice` (P10's generated PDF, written by the system) | PDF | 2 MiB | the system only (no client upload route) | the business's owner and staff with billing read; platform finance |
| `announcement_image` | PNG, JPEG | 1 MiB | platform staff with announcements | everyone it targets, through a signed GET like any other |

Registered **disabled**: `kyc_government_id`, `kyc_selfie`, `kyc_proof_of_address`, `kyc_business_certificate`, `loan_supporting_document` (P11's lane enables it by its own reviewed change, and decides whether an ID may be in it). A disabled purpose is refused at the request, and a test enumerates the registry and fails if an identity purpose is enabled (§1.1).

**The upload, step by step (D5).**

1. `POST /v1/…/documents` with `{ purpose, fileName, contentType, size, sha256? }`. The service checks the purpose is enabled, the caller may upload it, the declared size and type are allowed, and a per-identity open-upload cap (5) and rate limit hold. It writes a row `pending_upload`, generates the key `quarantine/<uuid>`, and returns a **pre-signed POST policy** with `content-length-range`, the exact `Content-Type`, the fixed key, and a 5-minute expiry. The file name is stored as metadata only, sanitised (no path separators, control or bidi characters, at most 120 characters); it is never part of a key or a header.
2. The client uploads straight to storage. The API never proxies the bytes.
3. `POST …/documents/{id}/complete` (or a storage event if the provider supports one; the plan assumes **no** event and polls): the row becomes `uploaded` and a **validation task** is queued in the outbox/jobs.
4. **Validation** (worker, bounded memory, streams): `HEAD` the object and compare the size to the row and to the purpose's limit; read the first bytes and **sniff the type** from magic numbers (PDF `%PDF-`, PNG, JPEG; anything else rejected, including a declared PDF that is another type); for images decode the header and refuse absurd dimensions (a decompression bomb) and strip nothing (the object is stored as received, but never *rendered* by us); for PDFs refuse files with an encryption dictionary, embedded launch actions or JavaScript (a simple token scan, not a parser), and a page count over the purpose's cap; compute SHA-256 while streaming and compare it to a client-supplied hash if one was sent. On pass: **copy** to `documents/<tenant>/<uuid>`, delete the quarantine object, set `available`. On fail: delete the quarantine object, set `rejected` with a **reason code** (never file contents), and queue the `document.rejected` notification.
5. **Malware scanning** is an optional stage between steps 4 and 5, behind a port with a no-op adapter and a `scan_status` column (`not_scanned`, `clean`, `infected`, `scan_failed`). P12 builds the port and the state; **a scanner is not chosen** (Q2, a cost and hosting question) and until one exists `scan_status` stays `not_scanned`, which the signed-read path **does not hide**: the documents UI and the support staff see it. The plan says plainly that, without a scanner, a validated document is a validated *format*, not a verified *safe* file, and `Content-Disposition: attachment` with `nosniff` is the control.
6. **Orphans:** a `pending_upload` or `uploaded` row older than 1 hour is expired by the scheduler; the quarantine object is deleted and the row set `expired`. A storage lifecycle rule on the quarantine prefix (24 h) is the backstop, documented for P15.

**Reading.** `POST …/documents/{id}/access` (not a GET, so a link is never cached or logged by a proxy as a read): the service loads the row **through a function that checks authority under the same rules as every other read** (purpose's read rule, tenant, branch where relevant), requires state `available`, and returns a **signed GET URL** valid 60 seconds (D6) with `response-content-disposition=attachment`, `response-content-type` fixed to the verified type, and `x-content-type-options: nosniff` set on the object. Every access writes an audit event: `document.access_issued` for the owner or a participant (best-effort class), and **`platform.document_read` as a sensitive read for any platform staff** (E6), atomic with the issue, so a signed URL never exists without its record. The URL itself is never logged and never stored.

**Deletion.** There is no user delete in P12 (an attachment is a record). Removal comes from (a) a rejected or expired upload, (b) BR 11.3 anonymisation, which marks a customer's documents `erased` and deletes their objects while the rows stay as tombstones, and (c) the retention class's purge once the owner sets it (Q4). Object deletion is a worker task with a confirmed result; a failure leaves the row `erasing` and is retried, so a document is never "deleted" in the database while its object remains.

**Storage layout and keys.** One bucket, **private**, no public ACL, versioning off in P12 (so deletion deletes), server-side encryption on, access only through the service identity. Keys are random UUIDs under a tenant prefix; the prefix is for the operator's convenience, **not** an authorisation boundary (authorisation is the row and the function). Bucket policy, region and the service credentials are P15's; the config is `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` (validated at startup, secrets never logged, rotation in the §22 runbook). In production the API refuses to boot without them when documents are enabled.

**Local and CI.** MinIO joins `infrastructure/compose.yaml` and the CI job as a service container with CI-only credentials, so the upload tests run the real POST-policy and presigned-GET code against an S3-compatible server, not a mock (expiry is tested against real signatures; §9).

### 4.5 KYC tiers and limits (the framework; no identity data)

**4.5.1 Tiers as data.** `kyc.tiers`: a code, a name, a rank, and the limits: per-transaction outflow maximum, **daily and monthly outflow** totals, **daily and monthly inflow** totals, **maximum balance**; each nullable (null = unlimited), in minor units (`bigint`, NGN). Tiers are versioned: a change creates a new `kyc.tier_versions` row and the old one stays, so a past decision can be explained. Editing is `platform.kyc.tiers.manage` (the super admin by default), audited, takes effect for **new** checks only. **P12 seeds no real numbers**: the migration seeds one tier `unverified` (rank 0) and it is seeded **blocked** (every outflow limit 0), because null means unlimited and an unfinished tier must not be unlimited. The owner supplies the real figures and tier names (Q3). A system whose tiers are all at 0 is safe and visibly unfinished; one that defaults to unlimited is not.

**4.5.2 Subjects and assignment.** In P12 the only subject is a **business** (`kyc.subject_tiers`: merchant, current tier version, since, by whom, why). Customers are a later subject (OPEN-13); the column is `subject_type` plus `subject_id`, but a check allows `merchant` only until the customer gate lifts. A new business starts at `unverified`.

**4.5.3 Requests and review.** `kyc.requests`: a business owner asks to move to a higher tier.

- Lifecycle: `draft → submitted → in_review → approved | rejected | needs_info`; `needs_info → submitted`; `draft | submitted | needs_info → withdrawn`. Each transition is a database function that checks the actor, the state and the row, and writes its audit event atomically (the P5 atomic class).
- **Requirements** are rows (`kyc.tier_requirements`: tier, a code, a kind of `document` or `attestation`, an `enabled` flag). The seed names **no identity item**; an attestation is a statement the owner ticks (for example "the business details on file are correct"), not data about a person. A request lists which requirements it satisfied; a requirement of kind `document` can reference only a document of an **enabled purpose** (§1.1), so with today's registry no document requirement can be satisfied, and the tests use the test-only purpose.
- **Review:** a person with `platform.kyc.review` claims a submitted request (`in_review`, one reviewer at a time, a lease so an abandoned review returns to the queue after 24 h). They may read the request's documents (a sensitive read, E6), approve, reject with a reason code and optional note, or ask for more information. **The reviewer cannot be the requester's own identity** (a platform person who is also a member of the business). Approval calls `kyc.assign_tier`, which moves the business to the target tier version, writes the audit event, and emits `kyc.request_decided`.
- A business has at most one open request. A rejected request may be resubmitted as a new request after a cool-down (24 h) so a loop does not flood the queue.
- The reviewer's note and reason codes are internal; the business sees only the decision, a reason code's plain-language text, and what is missing.

**4.5.4 Enforcement in payments (E5, D7, D8).** This is the interface P9 and P10 meet (§11.2).

`kyc.decide_outflow(merchant_id, operation_class, amount_minor, order_ref)` (the exact signatures are in §18 and §20.1; this section keeps the behaviour): called by **P9's order creation, inside P9's transaction**, after the order's own checks and before the order is written. P12 edits nothing in `payments`. It:

1. loads the business's current tier version;
2. exempts classes the rules name: the **subscription charge** (business to platform, P10) is exempt from outflow limits (D8; Q3 asks the owner). It is the only exemption: any other is a decision for the reviewer, never added in code quietly;
3. locks the usage rows `(merchant, window)` for the day and the month, in WAT (E11), `FOR UPDATE`, in a fixed order (day then month) so two callers cannot deadlock;
4. for an **outflow**, checks per-transaction, daily and monthly totals; if any would be exceeded, **refuses** with a stable error code `LIMIT_EXCEEDED` and the *name* of the limit (never the other limits' values) so the order is not created; otherwise adds the amount to `reserved` and records the reservation against `order_ref`;
5. for an **inflow** (recorded by `kyc.record_inflow(merchant_id_from_row, amount_minor, event_ref)`, a sibling function that **P9's worker calls from its credit path**, so it is executable only by P9's definer functions (§20.1, CF-15), takes the business from the credited row, and is idempotent on `event_ref`), it never refuses: it records the credit against the usage row and, if a limit or the maximum balance is passed, sets the business's `over_limit` flag, writes the audit event and emits `kyc.limit_exceeded` (D8). While `over_limit` is set, outflows beyond the cap `restricted_outflow_minor` (default 0) are refused until a reviewer clears the flag. Clearing is an audited `platform.kyc.review` action.

`kyc.settle_outflow(order_ref, outcome)`: when the order ends, a **succeeded** order turns `reserved` into `used`; a **failed or cancelled** order releases the reservation; an `unknown` order (TA-8) keeps its reservation until the provider answers, so a timeout can never open headroom for a second try. Both functions are idempotent on `order_ref`.

A reservation row per order makes the totals **rebuildable**: a nightly check (the scheduler) recomputes each business's day and month totals from the reservations and compares them to the usage rows, as the ledger's projection check does, and alerts on a mismatch.

**What P12 cannot prove alone:** that P9's real payout path calls `decide_outflow`. Payouts are off (`PAYSTACK_PAYOUTS` defaults off on the Paystack branch, PR #13) and the first outflow, the subscription, is exempt. P12 therefore proves the check against `create_order` with the fake provider and a test order kind, and the **integration is a gate item for whichever lane first turns a non-exempt outflow on** (§11.2, §13).

**4.5.5 Reads.** A business's owner and staff with `merchant.kyc.read` (added with the permission list, §6.1) see their tier, the limits that apply, today's and this month's use, and any open request. Platform staff with `platform.kyc.read` list requests and businesses by tier. Limits shown to a business are the business's own only.

### 4.6 Support (tickets, announcements, FAQs)

**Who talks to whom.** A business's owner, or staff holding `merchant.support.create`, opens a ticket **to the platform**. Platform staff with `platform.support.read` or `.manage` answer. Agents and customers have no ticket in P12 (they contact their business; Q7). A ticket is the requester business's record: tenant-scoped, RLS on, and a business never sees another's.

**Lifecycle.** `open → in_progress → waiting_on_business → resolved → closed`; `resolved → open` (the requester replies, within 14 days), `closed` is final after 14 days in `resolved` (a scheduler task). Every transition is a database function with an audit event. Category (`billing`, `wallet`, `account`, `kyc`, `other`) and priority (`normal`, `urgent`; urgent is set by staff only) are closed lists.

**Messages.** `support.messages`: ticket, author identity and audience, body (plain text, 1 to 5,000 characters, never rendered as HTML; the web escapes it), `internal` flag, attachments (documents of purpose `support_attachment`, at most 3 per message). **Internal notes** are visible to platform staff only; the read functions filter on audience in SQL, and a test reads a ticket as the requester and asserts no internal row is returned. Editing and deleting a message are not offered (a record; a mistake is corrected by a following message).

**Assignment and queues.** `platform.support.manage` assigns a ticket to a staff member or takes it. A list for staff by status, assignee and age. No SLA clock, no auto-assignment in P12.

**Abuse limits.** At most 5 open tickets per business, 20 new tickets and 60 messages per business per day, and a per-identity rate limit through the existing rate-limit helper. A message to a closed ticket opens none: it is refused with a code that names the next step.

**Privacy.** A ticket body can contain anything a person types, including account numbers. The audit summary carries ids and the category only (TA-14); notification text for a reply says "you have a reply on ticket <short id>", never the message body; the email for a reply carries a link to sign in, never the text. Ticket retention follows Q4; the owner decides it, and until then tickets are kept (nothing deletes them).

**Announcements and FAQs (G3, Q5).** `support.announcements` (title, body, audience filter of all merchants or a list, `publish_at`, `expires_at`, author) and `support.faqs` (question, answer, order, published). Authors need `platform.support.manage`. Merchants read published, unexpired announcements and FAQs; publishing an announcement emits `announcement.published`, which fans out an in-app notification per business owner **by a bounded, batched dispatcher task**, never one transaction for all. Announcements carry no personal data. This is the smallest reading of BR 9.1 and is built last in the sequence so it can be cut without touching the rest.

### 4.7 The scheduler, and the audit purge it runs (G4)

**A scheduler is a table, not a daemon.** `jobs.schedules(task, cron_like, next_run_at, lease_until, last_result)`: a few fixed rows, claimed by the worker with the same lease pattern as everything else (E3), so two workers never run the same task and a missed run is picked up late rather than lost. The worker loop gains `runDueTasks()` beside the outbox and the payments passes.

**Tasks P12 registers:**

| Task | Cadence | Does |
|---|---|---|
| `outbox.purge` | daily | deletes terminal outbox, delivery and expired in-app rows past retention (D11), in batches |
| `documents.expire_uploads` | every 15 min | expires stale `pending_upload` and `uploaded` rows and deletes quarantine objects |
| `documents.erase` | every 15 min | deletes the objects of `erasing` rows, retrying |
| `support.close_resolved` | daily | closes tickets 14 days after `resolved` |
| `kyc.release_stale_reviews` | hourly | returns a review idle over 24 h to the queue |
| `kyc.recheck_usage` | nightly | recomputes limit totals from reservations and alerts on a mismatch (§4.5.4) |
| `audit.purge_due` | the first working day of each month | notifies that the purge is due and raises the two alerts of map §7.2 item 6; **does not run the purge** (see below) |
| `investments.list_due_maturities` then `investments.mature_investment` | daily after WAT midnight, then hourly until a run lists nothing | calls P11's two entry points (§20.3); one schedule row for the pair, same enablement rule |
| `loans.verify_balances` | once per WAT day, after WAT midnight | P11's check; counts only (§20.5). **The schedule row is `enabled = false` until every dependency of the §20.5 row is approved**, and flips with the catalog row in one reviewed migration |

Every task is started through the one runtime-facing entry point `jobs.run_scheduled_task`; the KYC tasks through the one KYC entry point `kyc.run_scheduled` (§20.2); no runtime role calls a task function directly.

**The audit purge, precisely (G4, and a contradiction found).** The map says `audit:purge` "runs on the owner's chosen frequency once a job runner exists" (§7.2 item 6). **The built command cannot be started by the worker.** `apps/api/src/modules/audit/purge-host.ts` binds every purge command to the operator's own machine and account (a per-account kernel lock, a named pipe or abstract socket) and **refuses on another platform and inside a container**, because the report copy is written to the operator's machine (P5 plan §8.6 item 1). A containerised worker is exactly what it refuses. So the scheduler cannot "run the purge" without redesigning a reviewed, closed P5 interface.

The plan therefore does **only what fits the built design**, and records the rest as a decision for the reviewer and the project lead (Q-R2):

1. **Scheduled, in P12:** `audit.purge_due` (monthly, first working day): a notification to the super admin and the operator that the purge is due, with the command to run; and the two alerts the map names, derived from the purge's own request and handover rows through one narrow worker-readable function: a requested copy is awaited (so the run **must not** delete meanwhile, which the purge already enforces) and a copy has waited 7 days for the owner's receipt (O21). The scheduler only reads state and notifies; it deletes nothing.
2. **Not in P12:** an unattended purge run. It would need either a host-bound scheduled task on the operator's machine (an operations choice, not API code) or a P5 redesign allowing a service identity to write the report copy to storage the owner reads. That redesign, if wanted, is a separate reviewed change (map §7.2 item 6 amended, the P5 interface change goes to the reviewer first, §11.2) and the documents service could be its storage.

"First working day" needs a calendar rule: the plan uses Monday to Friday in WAT and treats a public holiday as a working day, so a due notice can arrive on a holiday and nothing else follows from it (Q9 asks whether that is acceptable).

## 5. Data model

Conventions (TARGET_ARCHITECTURE §19, as P9 follows): snake_case, UUIDv7 keys, `timestamptz`, `bigint` minor units with `char(3)` currency where money appears, `CHECK`s for every enum and for amounts, **composite tenant foreign keys**, RLS enabled with an app policy on every tenant table, the app role holding **no table privilege** (functions only), forward-only migrations generated from the Prisma schema with the policies, grants and functions as hand-written SQL. Six migrations, each reviewed with its tests, in the order of §12.

| Schema | Table | Holds | Tenant | Written by |
|---|---|---|---|---|
| `jobs` | `event_types` | the closed catalog: name, version, envelope and payload field types, `superseded_by`, owning module |
| `jobs` | `subject_sequences` | `subject_ref`, `last_sequence`: the dense per-subject sequence (§6.5) | — | migration only |
| `jobs` | `task_catalog` | the scheduler's allow-list: task, kind, destructive, bound, gate, restriction class, owner, enabled (§20.5); changed only by migration |
| `jobs` | `schedule_run_subjects` | the subject ids a list task returned under one lease, so a per-subject task can act only on them (§20.5) |
| `jobs` | `outbox_events` | `id`, `event_type`, `merchant_id` (null for platform), `payload` (allow-listed), `dedupe_key`, `state` (`pending`, `dispatched`, `dead`), `attempts`, `lease_until`, `lease_token`, `created_epoch`, `claimed_epoch`, `due_at`, `error_code`, timestamps; scoped event identity and separate durable dedupe (§12.1.2) | RLS | owner-only functions in Batch 1 |
| `jobs` | `schedules` | task, cadence, `next_run_at`, `lease_until`, `last_result`, `last_run_at` | — | migration seeds; worker functions |
| `notifications` | `deliveries` | `id`, `event_id`, `rule_id`, `recipient` (identity id, or an address for pre-account mail), `channel` (`in_app`, `email`), `template_id`, `template_version`, `params` (allow-listed), `state` (`pending`, `sending`, `sent`, `delivered`, `rejected`, `unknown`, `bounced`, `dead`), `attempts`, `lease_until`, `lease_token`, `claimed_epoch`, `provider_message_id`, `error_code`, `max_age_at`; unique `(event_id, rule_id, recipient)` | RLS | dispatcher function; worker functions; the webhook function |
| `notifications` | `notifications` | the in-app row: recipient identity, audience, `merchant_id` (null for platform), type, title, body, `read_at` | RLS | dispatcher; read and mark-read functions |
| `notifications` | `suppressions` | address hash, domain, reason, `created_at`, cleared by the person | — | webhook function |
| `notifications` | `provider_events` | raw signed provider events, kept 30 days, with `orphan` | — | webhook function |
| `documents` | `documents` | owner identity, `merchant_id` (null for platform), `purpose`, `state` (`pending_upload`, `uploaded`, `available`, `rejected`, `expired`, `erasing`, `erased`), `declared_size`, `size`, `declared_type`, `content_type`, `sha256`, `scan_status`, `object_key`, `file_name` (sanitised), `reason_code`, timestamps | RLS | document functions; worker validation functions |
| `documents` | `purposes` | the registry: purpose, allowed types, max size, `enabled`, retention class | — | migration only |
| `kyc` | `tiers`, `tier_versions` | tier, rank, name; per version: the six limits in minor units, `valid_from` | — | `platform.kyc.tiers.manage` function |
| `kyc` | `subject_tiers` | the business's current tier version, `over_limit`, `restricted_outflow_minor`, history in `subject_tier_history` | RLS | `assign_tier`, flag functions |
| `kyc` | `tier_requirements` | tier, code, kind (`document`, `attestation`), `purpose` (nullable), `enabled` | — | migration only |
| `kyc` | `requests`, `request_items` | the request, its state and lease, requirements satisfied, document ids, decision, reason code, reviewer | RLS | transition functions |
| `kyc` | `usage`, `reservations` | per business and window (day, month; WAT) `used` and `reserved`; one reservation per order, with state | RLS | `decide_outflow`, `settle_outflow` |
| `support` | `tickets`, `messages` | as §4.6; `message_attachments` link to documents | RLS | ticket functions |
| `support` | `announcements`, `faqs` | as §4.6; targeting in `announcement_targets` | announcements: audience-scoped | staff functions |

**Not stored anywhere in P12:** a BVN, NIN, date of birth, ID number, selfie, a person's photo, an account number of a customer, a message body in an outbox or delivery row, a signed URL, a raw token (R1 option a), a provider's error text.

**RLS and roles.** `alphakolect_app` reads and writes only through functions; each tenant table's policy compares `merchant_id` to the session's business. The platform runtime's role (pending the role matrix) is granted EXECUTE on the worker functions of §4.1, §4.3, §4.4, §4.5 and §4.7 and no table privilege; the functions that act on a tenant row take the business **from the row**, never from an argument (TA-11, P9-R1). `alphakolect_readonly` gets no access to `notifications.deliveries`, `documents.documents.file_name`, `support.messages`, or `kyc.requests` notes, as it is denied the audit record's IP columns today.

**Indexes** that the plan commits to because queries depend on them: `outbox_events (state, due_at)` partial on `pending`; `deliveries (state, due_at)` partial; `notifications (recipient, read_at, created_at desc)`; `documents (merchant_id, purpose, state)`; `usage (merchant_id, window_kind, window_start)` unique; `reservations (order_ref)` unique; `tickets (merchant_id, state, updated_at desc)`; `tickets (assignee, state)`. Each is justified in its migration's header.

**Reversal.** Migrations are forward-only (as the repository's). A rollback is the previous release tag with the new tables unused, which is safe because every new route is additive and every table is new; one exception is `create_order`, which gains a call (§11.2) and is therefore gated behind a switch (`KYC_LIMITS=off|enforce`, default **off** until the owner supplies real tier figures).

### 5.1 Lock categories (revision 3e, register §10.1, CF-14)

The project's lock-order guard (`packages/db/test/support/lock-analysis.ts`, P5 plan §7.2) is the authority. It maps **tables** to numbered categories, requires every transaction to take its waiting locks in ascending category, and treats a lock on or a write to a table **with no category** as a finding. At `031e4db` it knows 0 to 18. **The map below is the single source until the guard's own map is edited by reviewed change (register §10.1); a lane may not claim a number outside it.** Revision 3d had claimed 23 for documents, which collided with P10's restriction rows; **P10 keeps 23 and P12 renumbers upward.**

| Category | Tables | Owner |
|---|---|---|
| 18 | payments | P9 |
| 19 | billing | P10 |
| 20, 21 | loans, investments | P11 |
| **22** | limits and policy: `kyc.tiers`, `kyc.tier_versions`, `kyc.requests`, `kyc.request_items`, `kyc.subject_tiers`, `kyc.usage`, `kyc.reservations` | **P12** |
| 23 | restriction rows (tenancy) | P10 |
| **24** | documents: `documents.documents` | **P12** |
| **25** | support: `support.tickets`, `support.messages`, `support.message_attachments`, `support.announcements`, `support.faqs` | **P12** |
| **26** | schedules and relay state: `jobs.schedules`, `jobs.schedule_run_subjects`, `jobs.relay_state` (`jobs.task_catalog` is read-only data, no lock) | **P12** |
| **27** | outbox ingress and dedupe keys: `jobs.subject_sequences`, `jobs.dedupe_keys`, `jobs.outbox_events` (in that order within 27). **The highest any producer reaches; every producer enqueues last** | **P12** |
| **28** | delivery side: `notifications.deliveries`, `notifications.notifications`, `notifications.suppressions`, `notifications.provider_events` | **P12** |

**Within 22, in this order:** tiers, tier versions, requests, request items, subject tiers, usage (**the day row, then the month row**), reservations.

**Every transaction that takes category 22, and what it holds before and after.** The calling-function footprints in the first three rows are **a request to P9, not a fact**: P9's lock plan (`lock-plan.ts` at `ae3e7cf`) gives `payments.create_order` only `+18` and does not yet declare nested footprints. **The owner of the calling function declares its footprint** (register §10.1): P9 states, in its dependency contract and then in `lock-plan.ts`, the footprint of `payments.create_order`, `record_order` and the order completion, and `payments.record_event`. P12 states what its own functions take, and what it asks P9 to declare.

| Transaction | Held before 22 | Takes in 22 | After |
|---|---|---|---|
| `kyc.decide_outflow`, called from **P9's `payments.create_order`** (**requested footprint: 18, then 22**) | `assert_authority`'s identity and tenancy categories (1 to 10), the idempotency record (12), ledger rows (13 to 15) if P9 posts in the same transaction, then **payments (18)** | subject tier (read, `FOR SHARE`), usage day, usage month (`FOR UPDATE`, in that order), the reservation insert | nothing; no enqueue |
| `kyc.settle_outflow`, called from **P9's `record_order` and the order completion** (**requested: 18, then 22**) | the same, with the order and provider rows (18) | the reservation, then usage day, usage month | nothing |
| `kyc.record_inflow`, called from **P9's `payments.record_event`** (**requested: 14, 18, 22, then 27** when an exceeded inflow limit enqueues; §18.9) | 14 (the projections of the credit), 18 (the event, then the transaction and receipt inserts) | subject tier, usage day, usage month; sets `over_limit` | **27**: enqueue `kyc.limit.exceeded.v1` when flagged. P9 takes nothing below 27 after it |
| Review: claim, approve, reject, ask for information | 1 to 10 | request, items, subject tier (on approve) | **27** enqueue |
| Tier edit and clearing a flag | 1 to 10 | tier and version rows; subject tier | **27** on clearing |
| Nightly `kyc.recheck_usage` | nothing | usage rows, `FOR SHARE`, day then month, one business at a time | **27** on a mismatch |
| `kyc.policy_status` | nothing | no lock (a plain read) | |

**Rules that follow.** (1) No `kyc` function locks a `payments` row or any category below 22 that the caller did not already hold, so P12 never takes 18 after 22. (2) No `kyc` function writes a category above 22 before its own 22 work is done. (3) P10's own footprint, stated by P10, is a charge as `14, 18, 19, 23, 27` where it raises a restriction and enqueues: P12 ends at 27 for every producer, which is why 27 is the highest a producer reaches. (4) Other producers' enqueue footprints (P7's customers at 16, P10 billing, P9) are the producers' to state; P12 states only that **the enqueue is the last statement of a producer's transaction and takes 27**.

**Producers.** The producers that enqueue are P12's own functions, P10's billing events, and P9's `record_event` (through `record_inflow`). **P11 states no events and is removed from the producer list.** P11's plan hands P12 two things, recorded as requests, neither accepted here: notifications of due and overdue instalments (a P11 read, `GET /v1/merchant/loans/overdue`, "the read the P12 notifications will use") and a **nightly run of `ledger.verify_projections` and `loans.verify_balances`**, which P11 calls "P12's obligation" (P11 plan §13). Either would need P11 to state events and their footprint, or a P12 pass that calls a P11 or P6 function from the platform runtime, which the role matrix does not allow today. P12 has not agreed to either; they are questions to P11 and the reviewer (§19.7).

**Claim-style functions take no category inside a business transaction.** `jobs.claim_events`, `jobs.claim_deliveries`, `documents.claim_validation`, `documents.claim_erasure` and `jobs.claim_schedule` are never called from a domain transaction. Each runs alone in its own short transaction, selects **one row** `FOR NO KEY UPDATE SKIP LOCKED` (which never waits and is not counted as a waiting acquisition), and writes only to the claimed row and to categories **above** it (a claimed event at 27 then deliveries at 28). They hold no category while a business transaction is open, and a business transaction never waits on them.

**Pre-build step.** Before any P12 migration is written, run the lock-order guard against the tips of `main` and the P9, P10 and P11 branches with P12's categories added to the map, and record each tip SHA and the result in the commit that adds the first P12 table. **The guard is not treated as reliable evidence while P-25 (the intermittent `transaction-classes.test.ts` failure) is unresolved** (register §10); a clean guard run is necessary and not sufficient, and category numbers are not a substitute for the owners declaring their footprints.

### 5.2 The WAT business date (register §9.6, X-2)

ADR-11 fixes the zone (Africa/Lagos, UTC+1, no daylight saving). Register §9.6 decides that **one named, `STABLE` database function** returns the WAT calendar date for an optional timestamp (default `now()`), so tests pass controlled instants. **P10 creates it first, by forward migration, and names it in its plan; P12 calls it and writes none of its own.**

**Dependency (class b, implementation-required), pinned to P10's head `3cec97d`** (`docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` §23.12, build step 0a): `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` (`STABLE`) and `util.wat_midnight(p_date date) RETURNS timestamptz` (`IMMUTABLE`), created by **P10's first migration**. P12 calls them and writes none. **No P12 migration that needs the date is written until that migration is on a head the reviewer has seen**; until it merges, P12's tests may stub the two names only in the test harness, never in a P12 migration.

**Where P12 uses the date, all through that function and no other expression:**

| Rule | Use |
|---|---|
| Limit windows (§4.5.4, §18) | the day window's `window_start` is `util.wat_date(order instant)`; the month window's is the first of that WAT month, taken from the same date; the window's end is `util.wat_midnight` of the next date; all stored |
| Retention and expiry (D11, §21) | the thresholds (90 and 180 days, 30 days, `dedupe_ttl`, 14 days to close a resolved ticket) are interval arithmetic on stored `timestamptz` instants; where a rule is stated as a **calendar day** (a ticket closing 14 days after `resolved`, an announcement's publish and expiry dates), the day is the function's WAT date |
| Scheduler (§4.7) | "the first working day of the month" and "daily" are evaluated on the function's WAT date; Monday to Friday is the WAT weekday of that date; a task's `next_run_at` is stored as an instant |
| Audit-purge reminder | the month key `YYYY-MM` of `ops.audit_purge.due.v1` is the WAT month |

**No inline `AT TIME ZONE` business-date expression appears in any P12 function, test helper or migration**, and a static check in the guard suite fails the build on one in a P12 file (a defect, per the register).

**Boundary tests, with controlled instants** (the function takes the instant as an argument, so nothing waits for midnight): for the day window and for the month window, the instants 23:59:59 and 00:00:00 WAT, **and the UTC instants either side** (22:59:59 UTC and 23:00:00 UTC on the same calendar day, which are the WAT times above): an order at 22:59:59 UTC counts in the earlier WAT day, one at 23:00:00 UTC in the next; the same at a month end, including 28 February and 31 December; a reservation created before the boundary and settled after it stays in the window it was reserved in. The scheduler's first-working-day rule is tested across a month boundary and across a Friday to Saturday boundary by the same method. These tests are written against the function once it exists and run in CI.

## 6. Interfaces

### 6.1 Permissions and audit events (through the P5 catalog; no side doors)

New permissions (D12), each added to the closed catalog with a description the owner can read and to the matrix tests:

| Permission | Audience | Gives |
|---|---|---|
| `merchant.support.create` / `merchant.support.read` | owner, staff | open a ticket and reply / read the business's tickets |
| `merchant.kyc.read` / `merchant.kyc.request` | owner, staff | see tier, limits, use / start, edit and submit a request (the owner by default) |
| `platform.support.read` / `platform.support.manage` | platform staff | read tickets / assign, reply, set priority, publish announcements and FAQs |
| `platform.kyc.read` / `platform.kyc.review` / `platform.kyc.tiers.manage` | platform staff | list requests and tiers / claim, decide, clear a flag / edit tiers and limits |
| `platform.documents.read_private` | platform staff | read a document **in the context of a ticket or a request they may already read** (never a bare document list) |
| `platform.notifications.operate` | platform staff | see delivery health, re-queue a dead delivery |

The super admin holds the platform ones; other staff only as the super admin grants them, person by person (BR 3, as P5 built).

New audit events (closed catalog, per-event field allowlists, ids and codes only): `support.ticket_opened`, `support.ticket_status_changed`, `support.message_added` (atomic); `kyc.request_submitted`, `kyc.request_decided`, `kyc.tier_assigned`, `kyc.tier_changed`, `kyc.limit_exceeded`, `kyc.flag_cleared` (atomic); `document.access_issued` (best effort); `platform.document_read` (**sensitive read**, atomic with the issue); `document.rejected`; `platform.delivery_requeued`; `platform.announcement_published`. Refusals (`LIMIT_EXCEEDED`, a disabled purpose) are best-effort failure events.

### 6.2 Routes (contracts in `packages/contracts`, OpenAPI regenerated, the breaking-change check applies)

All under `/v1`, grouped by audience (§17); error codes are stable; money routes keep `Idempotency-Key` (none of these move money).

| Route | Audience | Purpose |
|---|---|---|
| `GET /merchant/notifications`, `GET …/unread-count`, `POST …/{id}/read`, `POST …/read-all` | merchant (all roles), agent, customer, platform (own namespace) | in-app notifications |
| `POST /merchant/documents`, `POST …/{id}/complete`, `POST …/{id}/access`, `GET …/{id}` | merchant; platform for platform-owned | upload request, completion, signed read, status |
| `GET /merchant/kyc`, `POST /merchant/kyc/requests`, `PATCH …/{id}`, `POST …/{id}/submit`, `POST …/{id}/withdraw` | merchant | tier, limits and use; requests |
| `GET /platform/kyc/requests`, `POST …/{id}/claim`, `…/approve`, `…/reject`, `…/request-info`, `GET /platform/kyc/tiers`, `PUT …/{code}`, `POST /platform/kyc/subjects/{id}/clear-flag` | platform | review and tiers |
| `GET/POST /merchant/support/tickets`, `GET …/{id}`, `POST …/{id}/messages` | merchant | support |
| `GET /platform/support/tickets`, `POST …/{id}/messages`, `…/assign`, `…/status`, `…/notes` | platform | support |
| `GET /merchant/announcements`, `GET /merchant/faqs`; `POST/PUT /platform/announcements`, `…/faqs` | merchant read; platform write | announcements, FAQs |
| `GET /platform/notifications/health`, `POST …/deliveries/{id}/requeue` | platform | operations |
| `POST /webhooks/<email-provider>` | none (signature) | delivery events |

Every new route is declared in the route registry and so enters the **route-parity**, **authorization-matrix** and **tenant-isolation** tests automatically; a route without a declaration fails the build (the existing `authorization-declarations.test.ts`).

### 6.3 Internal interfaces (the ones other lanes meet; each reviewed before integration, E12)

1. `Outbox.enqueueWithin(tx, { eventType, merchantId?, payload, dedupeKey })` and the closed `jobs.event_types` catalog (P10, P11, P7 add events through it).
2. `EmailSender` with the richer result, and the template contract (§4.2, §4.3).
3. `kyc.decide_outflow`, `kyc.settle_outflow` and `kyc.record_inflow` (§4.5.4, §18, §20.1), called by **P9's** order, completion and credit code; P12 edits none of it.
4. The documents service's `requestUpload`, `registerSystemDocument` (for P10's invoice PDFs, no client route) and `issueAccess`, and the purpose registry (P11 enables its purpose here).
5. The scheduler: `jobs.schedules` rows, the reviewed allow-list `jobs.task_catalog` and the one runtime-facing entry point `jobs.run_scheduled_task` (§20.5; core-jobs runtime, §20.6). P10's billing run and P9's reconciler stay in their own passes; moving them under the scheduler is a later cleanup, not a requirement.

### 6.4 Configuration (validated at startup with zod; a missing secret refuses to boot, §22)

`MAIL_PROVIDER` (`smtp` | the chosen provider's name | `memory` for tests), its credentials and webhook secret; `MAIL_FROM`; `STORAGE_*` as in §4.4; `DOCUMENTS` (`off` | `on`); `KYC_LIMITS` (`off` | `enforce`); `OUTBOX_POLL_MS`, `OUTBOX_BATCH`, per-recipient email cap. **Per runtime (§20.6):** the platform runtime carries the `MAIL_*` and `STORAGE_*` variables and refuses to start with any `PAYSTACK_*` variable; the core-jobs runtime carries **neither mail nor storage nor Paystack variables** and refuses to start if one is present; the payments runtime carries no mail or storage variable. In production `MAIL_PROVIDER=smtp` pointing at anything but a provider is refused, `DOCUMENTS=on` without storage is refused, and **`KYC_LIMITS=off` is refused whenever a non-exempt outflow switch (`PAYSTACK_PAYOUTS`) is on**. Only the platform runtime needs the mail and storage settings; no worker runtime ever shares the API's database credentials (P9 ruling 4).

### 6.5 The `jobs.enqueue_event` contract (register §11 priority 2; §12.1 X-01 to X-03)

One exact contract, for P10, P15's matrix and the guard. **The eight-argument signature below is the canonical contract** (X-01): P10 states it and drops its shorter descriptions.

| | |
|---|---|
| **Signature** | `jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)` |
| **Name and version** | the registry key is the pair (name, version), written `name.vN` **in documents only**; **a version is never encoded twice.** `p_event_name` is therefore the name **without** the suffix (`billing.invoice.paid`) and `p_schema_version` is `1`. P10's envelope table, which writes `event_name` as `billing.invoice.paid.v1` beside `schema_version = 1`, encodes it twice; P10 corrects that (question P10-N8 below). A name that ends in `.v<digits>` is rejected |
| **Owner, security** | owned by the migrator; `SECURITY DEFINER`; fixed `search_path`; language plpgsql; `REVOKE ALL … FROM PUBLIC` |
| **Intended callers** | **the producing domains' own definer functions**, as the **last statement** of their transaction: P10's six billing functions, P12's own functions, and `kyc.record_inflow`. **Not the worker, not the API, not any runtime role.** A worker pass that produces an event (`billing.warn_upcoming`) calls P10's definer function and the enqueue happens inside it |
| **EXECUTE grant** | **none to any role.** The callers are migrator-owned, so the owner's implicit privilege is the only one; `proacl` holds the owner entry and nothing else |
| **Lock category** | **27**, the last acquisition of a producer's transaction, after every producer category (18, 19, 20, 21, 22, 23, 24, 25, 26). Within 27: `jobs.subject_sequences`, then `jobs.dedupe_keys`, then `jobs.outbox_events`. It takes nothing in 28 |
| **Order of checks** | Verify the event, producer and locked subject binding. In category 27, take `FOR NO KEY UPDATE` on an existing sequence row, then read the scoped dedupe record without a locking clause. Return an identical committed result or refuse a conflict before checking the submitted sequence. On a miss, validate the next sequence and finish any existing-row counter update before the first contested insert. Follow the insert order in §12.1.2. |
| **Duplicate dedupe key (X-02, strict outbox)** | In the authorized namespace, identical canonical content returns the original `event_id` with `outcome = 'duplicate'`, including after the event row is purged. Different canonical content raises `JOBS_DEDUPE_PAYLOAD_CONFLICT` and rolls back the producer, sequence and enqueue. See §12.1.2 for the identity, equality and retention contract. |
| **Duplicate event id** | the producer never supplies one; the outbox assigns a UUIDv7 primary key. A forced duplicate insert (RC-3, harness only) fails on the key and changes nothing |
| **Rejections (all raise; the producer's transaction rolls back and the business change is never committed without its event)** | unknown event name; unsupported or non-integer version; a missing, unknown or wrongly typed envelope or payload field; a merchant mismatch (below); a subject mismatch; the integrity error above; a sequence that is not the next (below) |
| **The consistency check is not proof of entitlement (X-03)** | Tenant events require a non-null merchant matching the locked subject, subject reference, payload and API tenant session when present. The trusted producer derives it from its locked subject. Platform events require an explicitly catalogued platform event and an approved platform producer using the platform subject namespace. Null merchant alone grants no authority. |
| **The per-subject sequence (X-03)** | One counter per namespace and subject. All producers for that key serialize on the same existing authoritative subject row before entering category 27. Lock an existing counter `FOR NO KEY UPDATE` and change only its counter value for a fresh event. If absent, the subject lock protects first-event creation and the first counter is inserted at 1. Replay performs no counter write and rollback preserves the previous sequence. |
| **Supersession (replaces the rank-encoded scheme)** | with dense sequences the **catalog**, not the number, says what supersedes what: `jobs.event_types.superseded_by` lists event names, and a pending delivery is dropped as `superseded` when an event of one of those names with a **higher sequence** exists for the same `subject_ref`. From P10's registry: `charge.upcoming` is superseded by `invoice.issued`, `invoice.paid`, `invoice.waived`, `invoice.held`; `invoice.issued` by `invoice.paid`, `invoice.waived`, `invoice.held`; `invoice.paid` by `charge.reversed`; `subscription.restored` by a later `subscription.suspended`. This is decided from the outbox rows alone |
| **Tests (CI)** | *Positive:* a producer definer function enqueues and the row, dedupe key, `subject_ref` and `sequence` are as expected. *Negative:* the worker role, `alphakolect_app`, `alphakolect_readonly`, a fresh role and `PUBLIC` each get `permission denied` calling it directly and through `SET ROLE`. *Catalogue:* `proacl` has only the owner; `prosecdef`; `proowner` is the migrator; fixed `search_path`. *Duplicates:* same key and payload returns the first id; **same key with a different payload raises `JOBS_DEDUPE_PAYLOAD_CONFLICT` and leaves no event, no dedupe row and no producer state change.** *Rejections:* unknown name; unsupported version; a name carrying `.vN`; missing, unknown and wrongly typed fields; each raises and rolls back. *Cross-tenant:* a producer acting for business A cannot enqueue for B (the three values disagree, or the subject row belongs to A), per producer. *Sequence:* a **gap**, a **repeat** (a different event with a used number) and a **regress** are each refused; a retry of a committed step is a duplicate, not a repeat; the first event must be 1. *Rollback:* a rolled-back producer leaves no event, no dedupe row and no sequence advance. *Lock order:* the guard shows 27 last in every producer. *Static:* each producer calls it only with its own event names (§19.6 item 5) |

**The eventual outbox tests (register §19, kept in one list so none is dropped).** Each is a pass-and-fail pair in CI against the real function, and a failing hostile case is a finding, never weakened:

| # | Test | Proves |
|---|---|---|
| O-1 | **Same key, same payload** | the first event is returned with `outcome = 'duplicate'`; nothing new is written (RC-4) |
| O-2 | **Same key, different payload** | `JOBS_DEDUPE_PAYLOAD_CONFLICT` is raised and the producer's transaction rolls back: no event, no dedupe row, no business change |
| O-3 | **Tenant binding** | a producer acting for business A cannot enqueue for B: mismatched `p_merchant_id`, payload merchant or `subject_ref`, a differing API tenant session, and the per-producer cross-tenant case |
| O-4 | **Dense sequence** | first event is 1; a gap, a repeat (a different event with a used number) and a regress are refused; a retry of a committed step is a duplicate, not a repeat |
| O-5 | **Producer authorization** | the three runtime roles, `alphakolect_app`, the read-only role, a fresh role and `PUBLIC` are denied a direct call and through `SET ROLE`; only migrator-owned producer definer functions reach it; the static check that each producer names only its own events |
| O-6 | **Rollback** | a rolled-back producer leaves no event, no dedupe row and no sequence advance; a rejected enqueue leaves no business change |
| O-7 | **Lock ordering** | the lock-order guard shows category 27 as every producer's last acquisition (`jobs.subject_sequences`, then `jobs.dedupe_keys`, then `jobs.outbox_events`); two-connection cases for concurrent producers of one subject; the guard is not treated as evidence until P-25 is resolved |

## 7. Security and privacy

| # | Threat | Control | Proved by |
|---|---|---|---|
| S1 | Public or guessable files (audit S7) | private bucket; random keys; no listing; no route returns bytes; reads only by a signed GET after a function-checked authority | a test that the bucket denies an unsigned GET and a GET with a wrong or expired signature |
| S2 | A hostile upload: wrong type, oversized, a decompression bomb, a script in a PDF, a polyglot | quarantine, byte sniffing, size by `HEAD`, dimension caps, PDF token scan, `attachment` + `nosniff`, never rendered by us; scanner port (Q2) | fixtures: a `.png` that is an HTML file, a 6 MiB file for a 5 MiB purpose, a 20,000-pixel-square PNG, a PDF with `/JS`, a zero-byte file |
| S3 | A client lies about type or size | the policy fixes both at the store; the validator trusts only bytes and the store's own length | the same fixtures through a policy-bypassing upload |
| S4 | A signed URL leaks or is replayed | 60-second life; per request; bound to the key and headers; the URL never logged or stored; each issue audited | an expiry test against real signatures; a log-capture test |
| S5 | Another business reads a document or ticket (IDOR) | RLS plus the function's authority check; the tenant-isolation matrix over every new route with another business's ids returns 404 | the generated matrix |
| S6 | Platform staff reads private data without grant or trace (BR-3) | `platform.documents.read_private` only in the context of an object they may already read; every read a sensitive-read audit event, atomic with the issue | a test that a staff member without the permission gets 404 and that a read with it leaves exactly one event |
| S7 | Support or KYC internal notes leak to the business | audience filter in SQL; tested | a read as the requester asserts zero internal rows |
| S8 | The outbox holds credentials or personal data | allow-listed payloads; no body in any row; R1 keeps raw tokens out; a guard test over the catalog and a redaction test over every template | the guard and the snapshots |
| S9 | A spoofed delivery webhook marks mail delivered or suppresses an address | signature on the exact bytes before storing; 401 and no row when it fails; orphan events not applied | tests with a valid, a forged, a replayed, and an unsigned request |
| S10 | Email abuse: the system is used to spam a person, or a loop sends endlessly | per-recipient hourly cap with coalescing; per-template rate; resend limits stay at ADR-14 D12's 3 per hour | a loop test |
| S11 | Enumeration through timing or content (D12) | enqueue is a same-shape insert whether or not the account exists; delivery is outside the request; the answer is generic | a timing-shape test is not reliable in CI, so: a test that both paths run the same code path and write a same-shape row (R1 option a leaves the existing path untouched) |
| S12 | A worker role is used to read tenant data | it holds no table privilege; its functions act on the row they claim | a role-privilege test (as P9's) |
| S13 | A limit is raced (two orders pass together) | the locked usage row (D7) | the concurrency suite: N parallel orders at a limit of N−1 produce exactly N−1 |
| S14 | A limit is bypassed by an `unknown` order | the reservation holds until resolved | a test with a timeout outcome |
| S15 | Support text is rendered as HTML (XSS) | plain text only; the web escapes; subject and body length-capped | a contract test refuses markup-bearing control characters; a P13 obligation to escape |
| S16 | A file name is used for path traversal or header injection | sanitised to metadata; never in a key or header | fixtures with `../`, CR/LF, RTL override characters |
| S17 | Ticket or KYC data is kept forever by accident | retention classes per purpose and per table; the purge tasks; Q4 | scheduler tests with an advanced clock |

**Privacy position.** P12 stores: recipients' email addresses for up to 30 days in delivery rows (and permanently as a hash in suppressions); notification text without personal detail; ticket text, which is whatever a person writes; documents of the three enabled purposes; tiers and limits, which are business data. It stores **no identity-document or biometric data**. The plan treats NDPA 2023 (the Nigeria Data Protection Act) as the governing law for the privacy form that must precede any identity collection: lawful basis, minimisation, retention, cross-border storage (the storage region, Q2), and the data subject's rights are the headings that form must cover. This is a planning note, not legal advice; whether a data-protection officer or a registration with the regulator is needed is a question for the owner and counsel (Q10).

**Secrets.** Email provider keys, the webhook secret, storage keys and the encryption key for R1 option (b), if ever adopted, live only in the deployment secret store; `.env.example` lists names; startup validation refuses to boot without them where the feature is on; rotation steps go in the §22 runbook as part of the P12 closure; gitleaks keeps scanning, and the stand-in keys in CI are visibly CI-only strings (the existing pattern).

## 8. Failure and retry, in one place

Detail is in §4; this table is the reviewer's checklist. "Lease" means the P9-R3 rule: one row at a time, a lease shorter than the work, a call with an effect starts only if it can end within the lease.

| Failure | Result | Recovery |
|---|---|---|
| The API crashes after the business transaction, before any mail | none lost: the event is in the same transaction (E1) | the relay claims it |
| The API rolls back | no event exists | nothing to send |
| A worker dies holding a lease | the row is unclaimed after `lease_until` | another worker claims; the unique delivery key makes a repeat harmless |
| The provider times out | delivery `unknown` | retried once with the provider's idempotency key (A1), else once and marked `possibly_duplicated` per template policy |
| The provider rejects permanently (invalid, suppressed) | `rejected` with a code | no retry; a hard bounce suppresses |
| The provider is down for hours | deliveries stay `pending` with backoff | retried until `max_age`; then `dead` and an alert; a time-sensitive template (a reset link) is dropped as expired, not sent late |
| Rendering throws (a template bug) | the delivery is `dead` at once | alert; a fix and an audited re-queue |
| A webhook is lost | a delivery stays `sent` rather than `delivered` | harmless; a nightly task marks `sent` rows older than 7 days `delivered_unconfirmed` |
| Storage is down during an upload | the client's upload fails, the row expires in an hour | the client asks again |
| The validator crashes mid-file | the row stays `uploaded` | the lease expires; another validates; validation is idempotent (copy then delete, in that order) |
| The copy succeeds and the delete of quarantine fails | an orphan quarantine object | the 24-hour lifecycle rule and the orphan sweep |
| A signed URL is requested for a row being erased | refused: the state is not `available` | none |
| `decide_outflow` fails (a lock timeout) | the order is not created and the caller gets a retryable error | the client retries with the same idempotency key |
| An order's outcome is lost | its reservation stays | the order's own `unknown` resolution (TA-8) settles it; the nightly recheck alerts on drift |
| The scheduler is down | tasks run late, not twice | the first pass after recovery runs each due task once |

**Poison handling summary:** an item that cannot succeed is parked `dead` with a code, counted, alerted, never retried automatically, and re-queued only by an audited human action.

## 9. Tests

Every test runs in GitHub Actions on PR #16, and every claim in a report is made only from the result on the exact head (lane rules). Local runs are minor checks only. Existing suites stay green. New files follow the repository's layout under `apps/api/test/` and `packages/db/test/`.

| Area | What is proved |
|---|---|
| **Outbox (db)** | an event enqueued in a rolled-back transaction does not exist; a duplicate `dedupe_key` makes one; an unknown type or a payload key outside the allow-list raises; the app role cannot select or insert directly; the worker role cannot select any table and cannot call an API function; a claim skips a leased row; two concurrent claimers never get one row (concurrency suite); a lease that expires is reclaimed; an exhausted delivery goes `dead` |
| **Dispatcher** | each rule resolves its recipients and channels; a repeated dispatch creates no second delivery; the dispatcher writes no personal detail beyond the address (guard over the catalog) |
| **Email port** | the richer result; the in-memory, SMTP (Mailpit-free: a local SMTP stub in the test) and stand-in provider adapters; no log line contains an address, subject, body, link or provider text (extends `email.test.ts`) |
| **Delivery state machine** | accepted, rejected, unknown, rate limit, hard bounce, complaint, suppression, backoff schedule, `max_age`, per-recipient cap with coalescing |
| **Webhook** | valid, forged, unsigned, replayed, oversized, orphan |
| **Templates** | a snapshot per template; the redaction scan; schema subset of the event allow-list |
| **In-app** | own-only reads; cursor pagination; mark read; cross-business and cross-audience matrix |
| **Documents (against MinIO in CI)** | the S2 and S3 fixtures; an expired POST policy and an expired GET both refused by the store; a wrong content type refused at the store; the byte-sniff rejects a renamed file; the registry test (no identity purpose enabled; a test-only purpose is absent from the production registry); an upload cap and rate limit; access audit exactly once per issue; a platform read without the permission is 404; erasure deletes the object before the row says `erased`; an orphan sweep |
| **KYC** | tier versions immutable; assignment audited; every request transition legal and illegal; a reviewer cannot be the requester; one open request; a stale review returns; the tier seed is blocked, not unlimited |
| **Limit enforcement (the exit test)** | a business at tier T with outflow limit L: an order below L passes; one that crosses L is refused `LIMIT_EXCEEDED` naming only the limit hit; the day and month windows roll at WAT midnight and month start (tested at 23:59:59 and 00:00:00 WAT); N parallel orders at a limit of N−1 create exactly N−1; a failed order releases; an `unknown` order holds; the subscription kind is exempt; an inflow past a limit is recorded and sets `over_limit`, never refused; `KYC_LIMITS=off` makes no check; production refuses `off` with payouts on; the nightly recheck finds a planted mismatch |
| **Support** | lifecycle legality; internal notes never reach the requester; caps and rate limits; attachments of the right purpose only; the audit summary carries no body; reply notification carries no body |
| **Announcements** | publish window; targeting; the bounded fan-out creates one notification per owner once |
| **Scheduler** | a due task runs once across two workers; a missed run runs once on recovery; `audit.purge_due` notifies and deletes nothing; the two purge alerts fire from the purge's own request and handover rows |
| **Authorization and isolation** | the existing matrix, route-parity, permission-catalog, declarations and tenant-isolation tests extended by the new routes and permissions, with a **job case** (TA-11's request) |
| **Contract** | OpenAPI regenerated and checked; the breaking-change check passes (all additions); the typed client round-trip |
| **Config** | the refuse-to-boot cases of §6.4 |
| **BR traceability** | each business rule P12 touches (3.1, 9.1, 11.2, 11.3, 11.4) has a named test |

**CI changes the plan needs (workflow edits, reviewed like code):** a MinIO service container with CI-only credentials; the new env variables; nothing else. The concurrency suite (`pnpm test:concurrency`) gains the claim, reservation and limit cases and must keep its current runtime budget (P9 recorded a 29-second suite and a memory limit on the local machine: the cases are kept few and small).

## 10. Acceptance criteria

P12 is **technically complete** when every item below is true on one head of PR #16, with the CI run for that exact head read and quoted. Each item names its evidence.

| # | Criterion | Evidence |
|---|---|---|
| AC1 | An event enqueued with a change survives a crash of the API and is delivered once; one rolled back is never delivered | outbox and dispatcher tests (§9) |
| AC2 | A delivery that cannot succeed ends `dead` with a code and an alert line, and only an audited operator action re-queues it | delivery state-machine tests |
| AC3 | No outbox, delivery, log or audit row holds a message body, a raw token, a signed URL or a provider's free text | the guard, redaction and log-capture tests |
| AC4 | The email port has a tested SMTP adapter, an in-memory adapter, and a stand-in provider with signed delivery events; a forged or unsigned event changes nothing | webhook tests. **The production provider adapter is not an AC**: it waits for Q1 |
| AC5 | In-app notifications are listed, counted and marked read only by their recipient | isolation matrix |
| AC6 | An upload cannot become `available` unless its bytes pass the sniff, size and dimension checks; an oversized, mistyped, bomb or script-bearing fixture is rejected; the store itself refuses an over-length or wrong-type upload | upload tests against MinIO (the map's exit: type, size) |
| AC7 | A signed read lives at most the configured seconds, is refused after expiry by the store, and every issue leaves exactly one audit event, a sensitive-read event for platform staff | expiry and audit tests (the map's exit: signed URL expiry) |
| AC8 | The production purpose registry enables no identity purpose; no route, field or table in P12 can hold a BVN, NIN, ID image or selfie | the registry test and a schema scan test over column names |
| AC9 | Tier versions are immutable; a request moves only through legal transitions; approval changes the tier atomically with its audit event; a reviewer cannot review their own business | KYC tests |
| AC10 | `decide_outflow` refuses an outflow past a limit with `LIMIT_EXCEEDED`, never refuses an inflow, is exact under concurrency, honours WAT windows, holds for `unknown`, and exempts the subscription kind | the limit-enforcement tests (the map's exit: limit enforcement) |
| AC11 | **Revised (D-04):** P12's side of the limits contract (§18) is built and proved against a **contract double** that behaves as P9's hook will; the real call is P9's. AC11 names the open item "P9 hook published and wired" in the closure, with the P9 SHA and the evidence P9 provides | the contract-double suite; §18; P9's own test of its hook |
| AC12 | A ticket is visible only to its business and the platform staff granted it; internal notes never reach the business | support tests |
| AC13 | The scheduler runs each due task once across workers; `audit.purge_due` reminds and alerts and deletes nothing | scheduler tests |
| AC14 | Every new route and permission is in the registries and passes route-parity, authorization-matrix, permission-catalog and tenant-isolation tests, with a worker-role case | the extended suites |
| AC15 | OpenAPI is regenerated; the contract breaking-change check passes; gitleaks passes; format, lint, typecheck, test, concurrency and build pass | CI on the head |
| AC16 | The plan's decisions (§3), the runbook entries (rotation, provider switch, dead-letter handling, storage lifecycle rules) and the closure record are written | documents in the PR |
| AC17 | The hostile scenarios of §17 each have a named CI test shown to fail against a broken control, listed with the head SHA and run that evidenced them | §17.9 |
| AC18 | The lock-order guard passes with every P12 table in its category (22, 24 to 28; 23 is P10's) and no P12 function locks out of order; the pre-build run against the P9, P10 and P11 tips is recorded with their SHAs | the guard's suite in CI; §5.1 |
| AC19 | **No runtime role holds `EXECUTE` on any `kyc` function, on `jobs.enqueue_event`, or on any internal function of §20.2; each role's effective executable set equals its row once P15's matrix names the roles; `jobs.enqueue_event` follows the strict contract of §6.5 (duplicate, payload conflict, sequence gap, repeat and regress, cross-tenant) and `kyc.run_scheduled` is reachable only through `jobs.run_scheduled_task`** | the negative privilege tests of §6.5, §20.1, §20.2a; catalogue tests |
| AC20 | **The three runtimes hold exactly their rows of §20.6** (platform: relay, delivery, document work; core jobs: the scheduler's three entry points; payments: none); the platform role cannot call `jobs.run_scheduled_task`; the core-jobs role cannot call any relay, delivery or document function; each runtime refuses to start with another runtime's credentials; **`jobs.task_catalog` and the `CASE` agree in both directions**, every destructive row has a bound, a gate and a recorded count, `least(p_batch, max_per_run)` is applied, and `mature_investment` refuses an id the same lease's list did not return | the role tests of §20.6, the catalog tests of §20.5 |

## 11. Dependencies, pinned commits and cross-lane interfaces

### 11.1 Dependencies

| Depends on | State at 2026-11-28 | Pinned |
|---|---|---|
| P5 audit and authorization foundation | closed; `feat/p5-authorization-audit` is an ancestor of `main` (verified) | on `main`, base `031e4db` |
| P9 payments (the worker pattern, `payments.create_order`, the order states, the webhook pattern) | TransactPay version **merged** in `main`. P9's **dependency and cross-phase contracts now exist** at `cc71cea` (hook `planned`); they are not in P12's tree. P9 Paystack code is PR #13 (`7a80448` is an ancestor of its current head) | `031e4db` (merged code); `cc71cea` (contracts); see §22.2 |
| P10 billing (its reservation change to `create_order` is now a contract request to P9, D-04; owns billing event meaning and wording) | plan, event registry and the WAT functions at `3cec97d`; unmerged; its tree descends from P9 `7a80448`, not from the current contracts | `3cec97d` |
| P11 loans and investments (a documents purpose for loan papers; loan-decision notifications) | **P11's plan now exists** at `89b29b8`; it states **no events** and makes two requests of P12 (§19.7) | `89b29b8` |
| Email provider and storage provider (E9) | **not chosen** | Q1, Q2 |
| Paystack's written answer on identity | requested 2026-11-28, **reply awaited** (`docs/business/P9_PAYSTACK_REQUIREMENTS_REQUEST.md` on the Paystack branch) | gates identity collection only |

### 11.2 Interfaces shared with other lanes (reviewed before anyone integrates, E12)

| Interface | Owner of the change | Other lanes affected | Rule |
|---|---|---|---|
| ~~`payments.create_order` gains `decide_outflow`~~ **Superseded (D-04):** P9 publishes a hook in `create_order` and the credit path that calls P12's policy functions (§18) | **P9** owns the hook and every edit to `payments`; P12 owns the policy functions and `kyc.*` | P9, P10 (billing asks P9 for a charge) | P12 edits **nothing** in `payments`. P12 ships the policy side and a **contract double**; the wiring is P9's change, reviewed by both. Re-pin to a head the reviewer has seen once P9 publishes the hook |
| `jobs.event_types` and `notifications/rules.ts` | P12 owns; P10 and P11 add rows | P10, P11, P7 | additions by reviewed change; the P12 guard tests apply to them |
| Documents purpose registry | P12 owns; P10 writes invoices, P11 enables a purpose | P10, P11 | a purpose is enabled only by a reviewed change with its retention class |
| `worker.ts` | shared entry | P9 (`PaymentsWorker`), P10 (billing run) | P12 adds passes without changing P9's; a test starts the loop with each pass failing in turn to prove one pass's failure does not stop another |
| The audit purge's entry point | P5 | none | unchanged (§4.7); a change is a reviewed P5 interface change |
| `.github/workflows/ci.yml` | shared | all lanes | the MinIO service and env additions are one small change, reviewed with the first documents commit |
| `packages/contracts` | shared | all | additions only; breaking-change check |

**What P12 does not assume of P9:** the shape of the hook or of `create_order` after the Paystack change. §18 states what P12 needs from the hook; P9's published contract decides how it is called.

## 12. Sequence and commits

The order is dependency-first, each step a migration with its tests, or a small group of commits, never padded (lane rule 4). **No step starts before the reviewer rules on this plan and the project lead authorises implementation.**

| Step | Content | Why here |
|---|---|---|
| 0 | **Lock-order guard check** (§5.1): the guard run against the tips of `main` and the P9, P10 and P11 branches with P12's categories 22 and 24 to 28 added; each tip SHA and the result recorded | before any P12 table exists |
| 1 | Outbox: `jobs` tables and functions, `Outbox.enqueueWithin`, event catalog, tests; **no grant to any runtime role until the role matrix (§20.4)** | everything else emits events |
| 2 | Scheduler: `jobs.schedules`, `jobs.task_catalog`, `jobs.run_scheduled_task`, the retention purge tasks for the outbox (§20.5) | later tasks register here as reviewed migration rows |
| 3 | Email port: the richer result, the stand-in provider, delivery state machine, templates module, suppression | before any real notification |
| 4 | Dispatcher, deliveries, in-app notifications and their routes | the first consumer of 1 to 3 |
| 5 | Delivery webhook and its tests | needs 3 |
| 6 | Documents: purposes, tables, the object-store port, MinIO in compose and CI, upload, validation, signed access, audit, erasure | independent of 3 to 5; needs 1 and 2 for its tasks |
| 7 | Support: tickets, messages, notes, lifecycle, routes, notifications | needs 4 and 6 |
| 8 | KYC: tiers, versions, requests, review, `subject_tiers`, reads | needs 4 and 6 |
| 9 | Limits: `decide_outflow`, `settle_outflow`, usage, reservations, nightly recheck, the contract double | needs 8; **no `create_order` edit** |
| 10 | Announcements and FAQs | last; can be cut |
| 11 | Purge reminder task and its two alerts | needs 2 and 4 |
| 12 | **Removed from P12 (D-04).** The wiring of the limits policy into payments is P9's, as a hook P9 publishes; P12's side is step 9 (policy functions and the contract double) | P9's published hook; reviewer ruling on the contract (§18) |
| 13 | Runbook entries, `.env.example`, the closure record | last |

Each step's own plan note (files, migration name, tests) goes in its first commit, and every step ends with its CI run read. Steps 1 to 5 can be reviewed as one batch, 6 alone, 7 to 11 as another, since a reviewer's time is a cost too; the reviewer may say otherwise.

### 12.1 The first slice, and what waits (register §14)

**The first slice P12 may build once the plan is approved and the project lead authorises it: the outbox foundation.** It is chosen because it depends on no open owner decision, no provider, no other lane's unmerged code, and no role name.

| In the first slice | Detail |
|---|---|
| Step 0 | the lock-order guard check with P12's categories added (§5.1), recorded with the tip SHAs, **before any table** |
| Migration 1 | `jobs.event_types` (the catalog, seeded with P12's own events only), `jobs.subject_sequences`, `jobs.dedupe_keys`, `jobs.outbox_events`, `jobs.relay_state`; relay state initially held; use the map reviewed at Step 0 |
| Functions (manifest rows J-01, J-02, J-07, J-13, J-14) | `jobs.enqueue_event` (§6.5), `jobs.claim_events`, `jobs.relay_state`, `jobs.purge_terminal` (**outbox rows only** in this slice), `jobs.purge_dedupe_keys`, **created and granted to no role**. Dispatch, completion, delivery records and delivery retries are deferred. |
| Test harness | a P12 harness producer definer function standing in for P10; the harness role created by the test harness only |
| Tests (all in CI) | RC-1 to RC-7 and RC-12 (§19.5); the full §6.5 list: strict duplicate, dedupe payload conflict, cross-tenant, sequence gap, repeat and regress, rollback, the negative privilege tests for every role, the catalogue test, the lock-order guard showing 27 last; the replay tests of §21.3 that need no relay |
| Not in it | any grant to a runtime role, the dispatcher, deliveries, the email port and any provider, documents, storage, KYC, support, announcements, scheduler wiring or automatic purge, the webhook |

**Entry conditions, all of them, before the first commit of code:**

1. The independent reviewer's verdict approving P12's plan for this slice, and the project lead's authorization of implementation.
2. Wave 0's **lock-order guard map** with categories 26 and 27, by reviewed change, and **P-25 resolved or its risk accepted by its owner**: until then a green guard is not evidence.
3. Step 0 run and recorded: the guard against the tips of `main`, P9, P10 and P11, with each SHA.
4. The project lead approves the exact implementation base after reviewing the current-main candidate and dependency evidence in §12.1.1. Any later landing requires its own review and green CI.
5. The signatures of manifest rows J-01, J-02, J-07, J-13 and J-14 accepted by the reviewer, with the eight-argument contract unchanged by P10, P9 or P15.
6. CI needs nothing new (the existing PostgreSQL service); no provider, storage, mail, role grant, identity data or other lane's unmerged code.

**Where this sits in the integration plan** (`CROSS_PHASE_INTEGRATION_PLAN.md` at `dcf5a27`, §2): the outbox and `jobs.enqueue_event` with **the strict duplicate policy** (same key and payload returns the first event; same key and a different payload raises `JOBS_DEDUPE_PAYLOAD_CONFLICT`; a rejected enqueue rolls back the producer) is a **wave-1 foundation**, built after wave 0 (the WAT functions, P6's arithmetic, the guard's category map with P-25 fixed) and before P10's billing and P11, which both emit or schedule through it. The first slice itself needs from wave 0 only the guard's category map (26 and 27) and a guard that is trustworthy evidence (P-25); it needs no WAT function, no role, no provider. The integration branch of D-11 starts at the start of wave 1.

**What waits, and for what:**

| Waits | For |
|---|---|
| Grants to any runtime role; the relay running in `worker.ts` | P15's approved role and runtime matrix (§20.4); the platform role's name |
| The dispatcher, deliveries, in-app notifications and their routes | the first slice merged; the templates module is code only and can follow without a provider |
| Email provider adapter and webhook | the owner's Q1 and the provider's written capabilities (A1) |
| Documents and storage | Q2 (storage and scanner); the CI MinIO service |
| KYC tiers and requests | Q3 (tier names and figures), Q6; no identity data in any case |
| Limit functions wired into payments | P9's hook published as `available` (§18.7) and P9's lock plan declaring the nested footprints |
| Any limit window, retention rule or scheduler rule that needs the WAT date | P10's `util.wat_date` and `util.wat_midnight` migration merged and on the integration base |
| The P11 maturity row in the scheduler | the scheduler (step 2) and P15's matrix row for P11's two functions |
| Support, announcements and FAQs | Q5 and Q7; S11b for any business operation while restricted |
| The audit purge reminder | the scheduler and P12's registry rows only; the purge itself stays an operator command |
| Identity collection | all four conditions of §1.1 |

### 12.1.1 Batch 1 review baseline and dependency evidence

**Disposition.** This section supersedes the historical base and relevant Batch 1 dependency notes in §22.2. Draft [PR #16](https://github.com/paxalpha/alphakolect_web/pull/16) at `05935cffc9e92cdb4ad00fa607807f1552a8e2c2` is the historical source snapshot. `49f2b29ea2affd4b96b361b603e90fec6cc4ccc1` reconciled the plan. The supplied independent review targeted `25ef00448d3ab67285e2e100d0d5f4c111ee4003`, which only added Gitleaks fingerprints after that reconciliation. Its merge base with current main is `cc6d387087a38961da72d3f2edb33f24bc16d32d` (94 ahead, 288 behind at comparison). `031e4db` is the earlier plan baseline. Use current main `bc6d2f96b94083497c33be42c5c5f44946b6b829` as the comparison and implementation-base candidate. The project lead must approve the exact base after review. The documentation branch stays on its existing history.

| Input | Verified reference | Batch 1 dependency |
| --- | --- | --- |
| Main | `bc6d2f96b94083497c33be42c5c5f44946b6b829`. The worker entry point, email port, bootstrap roles and audit purge host exist. | Existing PostgreSQL and guard baseline. Worker wiring, email and audit purge integration are later scope. |
| P9 | Draft [#53](https://github.com/paxalpha/alphakolect_web/pull/53) at `8f1eaf972b73655a6bf31e310f8a43549ae0dee6`. Dependency contract last changed at `c67cd0c4c11205fa0f398cbe00240aff58140432`; cross-phase contract at `a06e5f633bb36ed54fbf411dcd80262cd8cb1b83`. The historical Paystack branch tip `99830db4ef9b91274c1e60a5226a7ea70ab35d54` is already an ancestor of main. | The limit hook is still described as planned. The P9 pins are planning and comparison inputs. Batch 1 calls no P9 hook and requires no provider adapter, checkout or settlement implementation. |
| P10 | Billing recovery draft [#14](https://github.com/paxalpha/alphakolect_web/pull/14) at `93538aca7ef3c5420f7c49ba3be07cae895f4c47`. Billing plan last changed at `32454f73cf31fbae6d61644f5a20585b8fe8f965`; registry at `2aa2e7b1e4fde55dd2d02e2bda74098bb30b8c3f`. Restriction D0 draft [#52](https://github.com/paxalpha/alphakolect_web/pull/52) at `0391569ee8b312cb31b13bfbdb92c222a15f889a`. | Registry and restriction semantics are planning inputs. Registry annotations call for a separate event name and version and withdraw the rank-encoded sequence. Confirm the producer-by-producer dense sequence allocation and locked tenant source before adopting P10 producers. Batch 1 uses a harness producer and requires neither the WAT migration nor restriction implementation. D0 requires its own written decisions. |
| P11 | Draft [#15](https://github.com/paxalpha/alphakolect_web/pull/15) branch at `bd952035f2bd9386f61c1573c58926483ce33942`. Plan last changed at `b7cd0c0380c7fb20c1666675fe7f363bd2e84e7f`; Slice A gate record at the branch tip. | Scheduler-only `loans.verify_balances` and maturity integration are later dependencies. P11 categories 20 and 21 remain catalogue comparison inputs. Slice A remains blocked. |
| P15 | Infrastructure branch at `e16de7672e9ca29a5cd14b68d35ef4df9369b8cb`. Runtime matrix last changed at `602c07fdd3d2807cfd4afd297881d1e659fbd1ad`. | Its J1/J11 entries describe proposed runtime access only. Its J7 scheduler is later work. Reconfirm the exact pin at base approval. |

**Lock-order evidence.** [PR #24](https://github.com/paxalpha/alphakolect_web/pull/24) merged the P-25 catalogue-read fix into the candidate main. Its analysis and classification blobs are `f7b916f2f2e289cb97b22eece0cedcccb602de69` and `41304c583003262e9eadf41e62bb7fda1dc64ac2`. Main's executable map reaches category 18. [P14's pinned evidence](https://github.com/paxalpha/alphakolect_web/blob/6225a7dc6ad10b2c97af049995637f5c74483c09/docs/validation/P25_LOCK_CATALOGUE_EVIDENCE.md) records a disposable tree `8161241392c7ba9ba8c03990ba9a18261e9ba8a7` with WAT, settlement and platform grants, 205 classified functions and zero guard findings. It does not cover P10 categories 19 and 23, P11 categories 20 and 21, or P12 categories 26 and 27. P-25 stays open at 53/50 qualifying attempts. Independent closure review and an approved combined catalogue are outstanding.

**Step 0 remains pending.** Review the category 26 relay-state modes and category 27 outbox acquisitions, including the sequence, dedupe and event row and index waits. Check that writers take category 27 last, relay paths acquire 26 before 27 where both are involved, and that bounded purge does not introduce an opposing order. Record the accepted lock map and guard inputs at the exact main, P9, P10 and P11 revisions selected above. Record executable findings separately from planned footprints for functions absent from those trees. Capture the exact combined tree and schema coverage, including how future `jobs` functions will be brought into the executable guard. Review the evidence and record the required P-25 disposition before treating Step 0 as passed.

**Independent review request.** At this reconciliation head, rule on the candidate base and each comparison pin, the category 26/27 map and evidence gaps, and §12.1's J-01, J-02, J-07, J-13 and J-14 scope. Confirm tenant-bound dedupe and canonical payload equality, resolve J-02's stale-epoch contract, and reconcile future J-02/J-07 runtime grants with owner-only invocation in this slice. Verify that J-13 is outbox-only and J-14 preserves the dedupe TTL and hold safeguards. Record acceptance, required changes, or blockers against the exact reviewed SHA. Technical acceptance and project-lead authorization are separate gates. Paystack remains paused, live payments stay off, and draft PRs remain unmerged.

### 12.1.2 Independent review corrections for Batch 1

The supplied independent review at `25ef00448d3ab67285e2e100d0d5f4c111ee4003` requests changes. It accepts the five-function boundary in principle. The review was supplied outside GitHub. This revision proposes corrections for second review. Implementation approval is pending.

**R1 · Tenant-safe identity and replay.** Tenant dedupe identity is `(event_name, schema_version, merchant_id, dedupe_key)` with a non-null merchant. Platform events have their own explicit catalog scope and separate uniqueness on `(event_name, schema_version, dedupe_key)` within platform scope. Enforce the two scopes with separate unique constraints or partial unique indexes and enforce the matching nullability. Apply the authorized scope to the lookup and counter before touching or returning existing data. Canonical equality covers scope, name, schema version, merchant, subject, sequence, occurrence date and JSONB payload. Preserve an equality representation under the event catalog's data rules for the full dedupe window, with a stable version and canonical encoding if a digest is used. The producer derives its authority from the locked subject. Claim authority and the later protected execution boundary remain separate from enqueue authority.

**R1 · Recommended JSONB replay rules for review.** After catalog validation, compare the payload with PostgreSQL `jsonb` equality alongside every envelope field above. For the same authorized key and otherwise identical envelope, `{"a":1,"b":2}` and `{"b":2,"a":1.0}` must replay the original event ID without advancing sequence. Array order, string versus number and missing versus explicit JSON null remain distinct. Treat those differences as payload conflicts. Raw JSON and `jsonb::text` hashes can disagree for equal values. A digest optimization must preserve these semantics and confirm equality against retained evidence.

Reject duplicate object member names at every nesting level, including equivalent escaped names, before any parser or conversion discards duplicates. For example, reject `{"outer":{"a":1,"\u0061":2}}` before enqueue even on a retry. The producer must enforce this at raw JSON intake because J-01 receives `jsonb` after duplicate names have collapsed. Test that rejection leaves the producer, sequence, dedupe and outbox unchanged.

**R1/R5 · J-01 lock reconciliation.** All producers for a scoped subject must share a single canonical, pre-existing subject-row lock. Take it before category 27 and hold it through commit. Confirm that different producer entry points for the same subject use that same row. In category 27, lock an existing counter `FOR NO KEY UPDATE` (keys remain immutable), then perform an ordinary, non-locking read of the authorized dedupe key. Under the approved read-committed path, read after the subject lock in a separate statement so that a committed predecessor's result is visible. An identical replay returns the original ID, including after outbox purge, before checking or advancing sequence. A different canonical envelope fails. On a miss:

1. On an existing counter, check and write the next sequence while the counter row is already locked. When the counter is absent, require sequence 1 and insert the initialized row with value 1 as the first insert.
2. Insert the dedupe record, then the outbox row. The two approved scoped unique constraints arbitrate concurrent same-key requests across different subjects. Translate only a collision on the applicable dedupe constraint to `JOBS_DEDUPE_PAYLOAD_CONFLICT` and rethrow so the producer, counter and event all roll back. The subject lock serializes identical retries through the read path. No collision handler returns an ID or acquires another row lock.
3. Take no further waiting row lock after the first contested insert and no lower-category lock after category 27. Inspect FK checks, triggers and indexes for implicit waits and record them on the exact schema. A serialization failure, if surfaced, requires retry of the whole producer transaction.

Draft [#55 at `c6ac959a0b22411f6e8865846d781e72953a6772`](https://github.com/paxalpha/alphakolect_web/commit/c6ac959a0b22411f6e8865846d781e72953a6772) supplies catalogue probes for both revised paths and keeps the negative L1/L3 controls. The probes exercise the analyser on PostgreSQL function definitions. They do not establish the actual producer lock, constraint behavior or contention on an installed outbox. The reviewed map, exact combined tree and real two-connection same-subject and cross-subject conflicts remain required.

**R2 · Claim protocol.** J-02 keeps its two arguments and existing return shape. Require non-null integer limits of 1–100 events and 1–300 seconds. Under a category 26 `FOR SHARE` lock on relay state, fail if held or recovering and capture the committed running epoch. The immutable `created_epoch` records provenance only. Claim due pending rows cleared for processing (§21.2), regardless of creation epoch, in category 27 using `FOR NO KEY UPDATE SKIP LOCKED`. Atomically record the running epoch in `claimed_epoch`, a fresh opaque `lease_token`, `lease_until` and the incremented attempt count. A current, unexpired lease cannot be reclaimed. An expired lease, or one invalidated by a later epoch after authorized recovery, can be replaced with a fresh token. A later hold changes the epoch under a conflicting category 26 row lock. Release keeps the new epoch and never revalidates old tokens. Future state transitions must validate running state, equality of `claimed_epoch` and the current relay epoch, matching token and unexpired lease atomically before mutation. Batch 1 exposes no such transitions or runtime caller and performs no network work inside the claim transaction. A test-only owner harness may set and release holds and exercise stale-token fencing.

**R3/R4/R7 · Purge and activation.** J-13 deletes only bounded, eligible terminal outbox rows past the 30-day threshold. Pending, currently claimed, held and recovery rows are preserved. J-14 deletes only expired keys with no corresponding outbox row. A key keeps its original event ID and canonical equality evidence independently of the event row, with no cascading delete. Persist expiry from first successful commit using the event type's policy. Evaluate 400 days as the proposed default and retain the existing minimum of billing period plus 90 days where applicable. Each producer must fit its retry horizon inside the accepted TTL. Replay after expiry and key removal is outside the dedupe guarantee. Both functions reject null or out-of-range batches (1–5,000), return a count and hold category 26 `FOR SHARE` for the running-state check and the entire category 27 deletion. Apply row eligibility and the caller limit during deletion. J-13 takes no category 28 locks. J-14 acquires dedupe keys before any waiting outbox acquisition. Check implicit row and index waits through the guard. The relay starts held with no runtime access. Use the owner harness for both running and held cases. Automatic purge, scheduler wiring, delivery retention and operator hold/release/restore (J-16–J-18) are deferred. Operational activation requires a later review.

**R5 · Proposed lock footprints and executable evidence.** Category 27 is last for J-01. Use the counter-lock, non-locking replay read and insert order above. J-02 takes category 26 shared before category 27 claim locks. J-07 takes category 26 shared and reads only state and epoch. J-13 and J-14 take category 26 shared before category 27; a hold or release takes a conflicting category 26 lock and cannot race a claim or purge after its state check. Before coding, review the authoritative map and run Step 0 against the exact combined tree and §12.1.1 pins. Report the installed schemas, actual waits and planned footprints separately. Once executable functions exist under separate authorization, require PostgreSQL tests with separate connections and real transactions for concurrent same-subject and first-event producers, same key across tenants and independent platform namespace, concurrent claims, epoch rollover and stale tokens, claim versus hold, purge versus hold and claim, and replay after outbox deletion. Record privilege denials, migration install/upgrade and recovery checks on the approved candidate. A design description is not Step 0 evidence.

**R6 · Grants.** All five functions are owner-only in Batch 1. No PUBLIC or runtime EXECUTE, including app, worker, platform, core jobs, operator, read-only and an arbitrary role. Verify effective privileges directly and through role membership. J-02 platform access and J-07 platform/operator read access are per-function future proposals under P15 review. J-01, J-13 and J-14 retain owner paths. No automatic task scheduling or worker invocation is enabled by the migration.

**Review disposition.** Request a second exact-head review of these corrections and the stated bounds. P-25 remains open. The reviewed guard mapping, acceptance of the Step 0 rehearsal in §12.1.3, accepted dependency pins and exact base, and project-lead coding authorization are outstanding. P10/P4/P5 decisions remain required for the real producer and protected-execution integrations. Paystack remains paused, live payments remain off, and accounting posting remains blocked.

### 12.1.3 Step 0 catalogue rehearsal for independent review

The §12.1.1 inputs were checked against the proposed #55 map at `c6ac959a0b22411f6e8865846d781e72953a6772`. These are local Git **tree** IDs after test overlays. The branch heads remain the input pins. Each run used a fresh loopback PostgreSQL 16.15 database and Vitest 3.2.7. Counts cover migration SQL files and entries in the lock plan's CLASSES map.

| Input | Tested tree | Migrations | Classes | Guard | Concurrent DDL |
| --- | --- | ---: | ---: | ---: | ---: |
| Main with #55 | `d2990f5754d0784c5f0e7f45dc9b1fe46e2cf60b` | 60 | 198 | 42/42 | 2/2 |
| P9 #53 | `a087d8050436a2f49727c29a07bf4786c3f962e7` | 69 | 210 | 42/42 | 2/2 |
| P10 #14 | `82fad8e6453b518e9373de07ebb2d1a848cdfca9` | 58 | 193 | 42/42 | absent |
| P10 #52 | `6942891a1914cffb6838ee783b45308c63b3b6b1` | 60 | 198 | 42/42 | 2/2 |
| P11 #15 | `c66e0551e527177f261e9d593bf412e4853eaa5d` | 58 | 193 | 42/42 | absent |
| Extended P14 candidate | `06473dad63d400e9994d52652319428dc68e84b0` | 72 | 217 | 42/42 | 2/2 |

**Reproduction.** In separate disposable trees, apply the main-to-#55 diff under `packages/db/test` by three-way application, retaining each lane's classifications and existing controls. For #14 and #15 first substitute main's `test/support/lock-analysis.ts` to include #24's catalogue-read fix. Both lack the concurrent DDL suite and the two second-factor migrations added since their planning baseline. #52 and #55 with the map applied have identical database package contents.

For the extended tree start at the local P14 candidate in §12.1.1 (tree `361dc3b349e1bec98f894262be1c28a1f8faac84`). Before adding #55, overlay only the main-to-#53 changes in `packages/db` under `prisma/migrations`, `test/lock-order-guard.test.ts`, `test/support/lock-analysis.ts` and `test/support/lock-plan.ts`. Retain both settlement and refund classifications and both merchant-scope exemptions at the two lock-plan conflicts, settlement first. Check the resulting lock-plan blob `2abf639471f43f0c3251a266f45ccdd464b39e2f` and migrations tree `65c38fb4b5088b94e42a46d5b068ffeaa648f95f`. From the DB package run Vitest on `test/lock-order-guard.test.ts` and, where present, `test/lock-analysis-concurrent-ddl.test.ts`.

**Limits.** The guard scans identity, tenancy, audit, util, ledger, customers, savings, payments and jobs. Categories 26/27 are rollback-only probes. The combined rehearsal covers the existing WAT, settlement, platform grants and sandbox migration definitions without provider calls. It cannot prove missing billing, restriction, loan or outbox implementations. Require independent acceptance of the tree and map, verify real producer, FK, trigger, index and purge waits when available, and keep P-25 open. These runs add no qualifying CI attempts and grant no runtime access or implementation authority.

## 13. Closure and release

**Closure of the build** is AC1 to AC17 on a head, the CI run read, and the independent reviewer's gate verdict recorded; AC11's open item (P9's hook wired) may stay named open. As in P5 to P9, the project lead records the closure; the lane never signs off its own work.

**A phase can be complete while its release is blocked.** The release blockers, none of which the lane can lift:

| Blocker | What lifts it |
|---|---|
| No production email provider | Q1 answered; the adapter built and its stand-in contract run against the provider's sandbox; SPF, DKIM, DMARC published (P15) |
| No production storage | Q2 answered; the bucket, policy, lifecycle rules and credentials (P15) |
| No scanner | Q2; until then `scan_status` stays visibly `not_scanned` |
| No real limit figures | Q3; `KYC_LIMITS=enforce` only with owner-approved tier values |
| Identity collection | Paystack's written answer, the owner's privacy form, a retention rule (Q4), the reviewer's ruling, then a separate change enabling a purpose and its requirements |
| The limits hook in payments | P9 publishes and wires it (D-04); until then limit enforcement is off and production refuses `KYC_LIMITS=off` with payouts on |
| An unattended purge | not planned (Q-R2) |
| Alert rules and paging | P15 consumes the lines and counts P12 emits |

## 14. Questions

### 14.1 For the owner

**Answered on 30 November 2026** (§14.3). Still open for the owner: **the level names and every naira figure** (Q3: no suggestion was stated and none is inferred; follow-up form `docs/business/P12_OWNER_TIER_FIGURES.md`), the email and storage provider choices the son proposes (Q1, Q2), and the document retention that belongs in the privacy form (Q4). An action for the project lead: ask the data-protection adviser (Q10).

### 14.2 For the reviewer and the project lead (the standing instruction takes the recommended option unless the reviewer rules otherwise)

| # | Question | Recommended |
|---|---|---|
| Q-R1 | Raw single-use tokens and the outbox (R1) | (a): the six identity emails stay on `Mailer.dispatch` in P12; new notifications use the outbox. (b), encrypted bodies erased within the hour, only by a later reviewed change |
| Q-R2 | The scheduled audit purge cannot run in a worker (§4.7) | P12 reminds and alerts only; an unattended purge is a separate P5 interface change if the owner wants it |
| Q-R3 | ~~`create_order` is edited by three lanes~~ | **Resolved by D-04:** P9 owns it; P12 builds the policy side against a contract double |
| Q-R4 | Notes on `TARGET_ARCHITECTURE` §14 and §20 (G2): pg-boss is not used | a dated note under both, in the first implementation commit |
| Q-R5 | Event and notification catalog ownership across lanes | P12 owns the catalog and the guard tests; other lanes add rows by reviewed change |
| Q-R6 | Whether announcements and FAQs are P12 (G3) | yes, last, cuttable; the owner decides in Q5 |
| Q-R7 | Where the platform's operational alerts go before P15 | structured log lines and a read function only |

### 14.3 Owner decisions recorded (30 November 2026)

**The source.** `docs/business/P12_OWNER_PLATFORM_SERVICES.md`, committed exactly as the owner left it (`18ff847`): Mayowa Edward Fadahunsi, 30 November 2026, answered Q1 to Q10 with "I go with your suggestions" and added the note "I go with all your suggestions and recomendations" (the owner's spelling is kept). **Each question on the form states its own suggestion, so each answer is explicit** for what the suggestion states. Where a question states no suggestion for a particular item, **nothing is inferred**: it is listed below as still open. The note covers the form's suggestions; it does not decide the reviewer's and project lead's questions (Q-R1 to Q-R7, §14.2).

| Q | The suggestion the owner accepted | Decision recorded | Still open, or an action it creates |
|---|---|---|---|
| **Q1** email service | the son chooses between the usual services (Postmark, Amazon SES, Resend) on price and delivery record, tells the owner, the owner approves; emails come from a sub-address such as `mail.alphakolect.com` | **the process and the sending sub-address are decided; the provider is not.** E9 and A1 stand | the son's choice and the owner's approval of that choice; the provider's written capabilities (A1) |
| **Q2** storage and scanning | a standard private file store from a major provider, chosen by the son and approved by the owner, in a region he proposes with the reason; scanning added when a scanner is chosen, and until then the system **says plainly that a file has been checked for its format only** | **decided**, including the plain statement (§4.4, step 5 and the `scan_status` the interface shows) | the provider, region and scanner choices; the region's reason goes to the data-protection adviser (Q10) |
| **Q3** tiers and limits | (a) start with two levels and add more later; (b) an in-limit or highest balance never blocks a deposit: it is recorded, the business is marked over its limit, the owner and verification team are told, and outflows stay limited until review; (c) the subscription is never blocked by a level limit | **(a), (b) and (c) are decided** (D8 is now the owner's decision, not a recommendation) | **the level names and every naira figure: the form stated no suggested figures and the owner gave none, so none is inferred.** Tiers stay seeded at zero, `KYC_LIMITS` stays `off`, and a follow-up form asks for them (`docs/business/P12_OWNER_TIER_FIGURES.md`) |
| **Q4** retention | in-app messages 90 days after read (180 unread); send records 30 days (without their text); tickets and messages kept until the owner decides otherwise; attachments kept with their ticket; level-request documents to be set in the privacy form before any is collected | **D11 is confirmed for in-app and send records; tickets and attachments are kept until the owner says otherwise** | the document retention (in the privacy form, before any identity collection). **A finding, below:** attachments kept with a ticket are kept for as long as the ticket |
| **Q5** announcements and FAQs | build them now, last, as a small part of support | **decided**: step 10, built last (§12) | none |
| **Q6** who approves a tier move | one verification-team member decides, recorded by name, the owner is told | **decided: no second reviewer (A5 resolved)** | none |
| **Q7** who can open a ticket | the business owner and staff the owner allows; agents and customers contact their own business | **decided**: `merchant.support.create` for owner and permitted staff; no agent or customer ticket route | none |
| **Q8** speed and text messages | a minute is fine; no text messages before launch | **decided**: a 30-second poll is accepted (A7 resolved); SMS and SMS sign-in are out (G5 closed) | none |
| **Q9** the monthly purge | remind and warn by email and in the app; the operator runs the clean-up by hand; a working day is Monday to Friday, public holidays count as working days | **decided as §4.7 designed** (Q-R2's recommended option is the owner's choice) | none |
| **Q10** data protection | ask a data-protection adviser to check the privacy form before any identity document is collected, and to say whether AlphaKolect must register or name a data-protection officer | **decided**, and it becomes **condition (2) of §1.1's identity gate** | **an action nobody has taken:** someone must ask the adviser; it is a project-lead action, not a P12 build step |

**Effect on the first slice (§12.1): none.** The outbox foundation depends on no owner decision; Q4's confirmation of the 30-day terminal-row retention is the proposed outbox eligibility threshold for `jobs.purge_terminal`. **What the answers unblock and what they do not:** the support, documents and announcement designs now have their owner rules; email, storage and the limit figures still wait (Q1, Q2 and Q3 above).

**Effect on hostile validation (§17).**
- **G4, G7 (retention) and S17:** the owner's figures are now the tested thresholds; the retention clock tests use 90, 180 and 30 days and "kept until the owner decides" for tickets.
- **A new finding (G8).** Q4 keeps an attachment as long as its ticket. §1.1 item 5 had relied on a short attachment retention to limit a stray identity photo attached to a ticket; **the owner's answer leaves it kept indefinitely.** Mitigation proposed, not decided: an audited operator action that deletes one attachment's object on a privacy incident (the document states `erasing` then `erased`, §4.4), and the adviser's view (Q10). Until decided the residual risk stands as written in §1.1.
- **H2 (support abuse):** Q7 removes agent and customer ticket entry points, so the abuse surface is the business owner and permitted staff only.
- **B6 (KYC):** Q6 confirms no two-person rule; the self-review refusal (reviewer is not the requester's own identity) is unchanged.
- **E1 and C2 (email):** unchanged until the provider is chosen.

## 15. Self-review, risks and revision log

### 15.1 Risks

| Risk | Effect | Mitigation |
|---|---|---|
| The provider's capabilities differ from A1 and A2 | idempotency, signed events, POST policies | the port and the validator do not rely on them; the contract tests are rerun against the real sandbox when chosen |
| The lanes' interfaces move under P12 (G8) | rework of §4.5.4 | pinned SHAs, the contract double, step 12 last |
| A scanner is never chosen | a validated format is not a safe file | the plan says so; `attachment`, `nosniff`, no rendering; `not_scanned` is visible |
| Limits default to zero and block the wrong thing | a business cannot withdraw | `KYC_LIMITS=off` until Q3; the subscription is exempt |
| The worker loop becomes a bottleneck | slow mail | one pass failing never stops another; the interval is a constant; a pass is bounded by its batch |
| Support text holds sensitive data | privacy exposure | plain text, no body in notifications or audit, retention by the owner (Q4), the privacy form before documents |
| The plan is large | review fatigue | batches in §12; sections 4.6 (announcements) and step 10 are cuttable |

### 15.2 What this revision has *not* verified

- The behaviour of `create_order` after P9's Paystack change and P10's reservation (read-only knowledge of the merged signature only; the branches' code was not read for this plan).
- Any provider's or storage's actual features (A1, A2).
- Whether P5's Part 2 retention design touches the notification or document tables (nothing in P5's plan names them; to be confirmed at the first migration review).
- P11's plan was read only at §25.1 (the scheduler contract) and where it names P12; its other sections (loans, instalments, the loan documents purpose) were not read for this plan.
- **CF-03, not P12's and not understood:** on head `f2f28b5` attempt 1 of run 46228214842 failed `apps/api/test/locks/transaction-classes.test.ts` (`lock-analysis.ts:452`, a function definition read as null) and attempt 2 passed. P12 changed only documents. The root cause is **unconfirmed**; the register (§8.6) assigns it to the lock analysis's owner through P14. P12 does not treat a green re-run as an explanation, does not skip or weaken the test, and its own new database tests must not share mutable function state with it (they run against the same disposable database: a P12 migration must not drop or replace a function another suite reads).
- Local test runs: none. Nothing in this plan has been run; CI on this PR covers format, lint, typecheck, the existing tests, build, the contract check and the secret scan against these documents only.

### 15.2a Status, and what remains unconfirmed with P15's matrix (register §17)

**Direction accepted by the reviewer; the plan is conditional and not implementation-ready.** Items still open on P15's side or between P12 and P15 (P15's matrix `663a387`, rows read in the register's terms): (1) the **API role's P12 functions** (matrix row 2): P12 has now given proposed names (§20.7), which P15 must take and which are final only in each migration; (2) **J1 to J15** are marked `[U]` proposals read at P12 `06840f2`: the entry-point list has since changed (§20.2, §20.5, §20.6), so P15 re-reads; (3) the **scheduler allow-list** is described in the matrix as a static `CASE`: it is the reviewed table `jobs.task_catalog` (§20.5); (4) the **runtime split** for `jobs.run_scheduled_task`: adopted here (§20.6), to be confirmed in the matrix; (5) the **monitor's function** (row 12): P12 proposes `jobs.relay_health`; (6) the **operator's findings read** for `loans.read_balance_findings` and `ledger.verify_projections` signature: P11 and P6; (7) **`alphakolect_app` beyond payments**, **the migrator** and **the validator** (P-22): P15's; (8) the matrix's own approval and the credentials: not approved (the three runtime role names are decided, register §19; `alphakolect_operator` and `alphakolect_monitor` are proposed). P12 cannot show effective grants equal the approved ones until those rows are filled and the validator runs; the plan says so rather than claiming it.

### 15.3 Revision log

| Rev | Date | Change |
|---|---|---|
| 1 | 2026-11-28 | First complete draft for the independent reviewer |
| 2 | 2026-11-28 | §16 cross-phase architecture (every dependency classified planning-only or implementation-required, ownership of shared services) and §17 hostile validation with AC17, both at the parent's and reviewer's request |
| 3 | 2026-11-29 | Orders from `CROSS_PHASE_DECISIONS.md` (`3965061`): D-04, D-02, D-07, D-03, D-10, D-05; §18 to §22; see §22.3 |
| 3a | 2026-11-29 | §19.3 and §19.4: P10's billing events and the mismatches found; P12 event names adopt P10's form |
| 3b | 2026-11-29 | Second reviewer assessment (register §8, `ec9c131`): canonical event convention restored and every event given the full field set (§19); P10's names kept with structure-correct forms asked (§19.3, §19.4); registry contract tests (§19.5); the three limit functions by exact name (§20.1); confirmation of no edit of `payments` (§18.8); suspension state per O-1 (§22.1); CF-03 noted (§15.2) |
| 3c | 2026-11-29 | P10's revised registry (`048936d`) taken verbatim under P10's names; six differences asked of P10; the recipient resolver (§19.3, §19.4, §20) |
| 3d | 2026-11-29 | Lock categories 22 to 27 claimed (renumbered in 3e), the transactions that take them listed, the guard check before build (§5.1, register §9.1 X-1); billing rows confirmed on P10's final names |
| 3e | 2026-11-29 | Reviewer verdict (register §10, `cc71cea`): lock map renumbered to 22, 24 to 28 with P10 keeping 23 and P9 asked to declare nested footprints (CF-14); no direct EXECUTE on the three kyc functions, with signatures and tests (CF-15); the envelope table and producer EXECUTE rule (CF-16); the suspension summary limited to Q13 and S11a (CF-18); stale statements fixed and the pins table with exact heads (CF-13); P11 removed from producers |
| 3f | 2026-11-30 | Reviewer's 30 Nov verdict (register §11, `9e44a16`): the `jobs.enqueue_event` contract in full (§6.5); P10's envelope adopted as the one table with P12's corrections (§19.6); every `jobs.*` function with caller, grant and lock category (§20.2); pins by path and last-change commit (§22.2) |
| 3g | 2026-11-30 | Reviewer's way-forward (register §12, `0d0341f`): strict duplicate policy with the conflict counter withdrawn, consistency not entitlement, a dense sequence rule, the version never encoded twice (X-01 to X-03, §6.5, §19.6); scheduler and relay reach internal functions only through named `jobs` entry points (X-06, §20.2); P11's requests accepted or declined (X-07, §20.3); pins by full path hash with present or absent (X-20, §22.2) |
| 3h | 2026-11-30 | Register §14 and §15: P11's actual entry points and retry, doubled-run and lease behaviour in the allow-list (§20.3); the one KYC scheduler entry point `kyc.run_scheduled` (§20.2a); identity collection restated as structurally off (§1.1); the first slice and what waits (§12.1); the eleven platform-runtime decisions for P15 (§20.4); pins re-read from `git log` (§22.2); a whole-plan re-read fixing stale text (§4.2, §19.2, §15.2); P11 withdraws the nightly verification request; the owner's answers recorded (§14.3, `18ff847`) and a follow-up form for the tier figures |
| 3i | 2026-12-01 | Register §16: the scheduler's allow-list table with every task, its bound, gate and kind (§20.5), both P11 maturity functions by name, `loans.verify_balances` scheduler-called (P11 correcting), one requeue path, maturity S8 with the restriction share lock; pins re-read from `git log` at P9 `075c59c`, P10 `29958ec`, P11 `99f42a4`, P15 `3537658` |
| 3j | 2026-12-01 | Register §17: `loans.verify_balances` as a mutating S7 scheduler task (§20.5, §19.7); `deferred_restricted` as a successful deferral (§20.3); three runtimes with the scheduler and every money-posting or purging task on core jobs (§20.6, §20.4, §16.4); the API-role function names (§20.7); P11 names confirmed at `d9ad774`; the strict outbox as a wave-1 foundation (§12.1); status and what remains unconfirmed with P15's matrix (§15.2a); pins at P9 `dcf5a27`, P10 `87a2aaf`, P11 `d9ad774`, P15 `663a387` |
| 3k | 2026-12-03 | Register §19.3: `loans.verify_balances` in one representation (eleven tasks named identically by the dispatcher, the `CASE` and `jobs.task_catalog`; disabled until named dependencies; counts only; detail in P11's protected functions); the decided role names `alphakolect_worker`, `alphakolect_platform`, `alphakolect_core_jobs`; `deferred_restricted` kept as a successful deferral; the eventual outbox test list (§6.5); P9 and P11 pins refreshed |
| 3l | 2026-12-04 | The function manifest, 73 functions (`P12_FUNCTION_MANIFEST.md`, §20.8); P9's Option B read: the inflow amount, key and footprint, and three open points (§18.9); the first slice corrected and its entry conditions stated (§12.1); pins refreshed |


## 16. Cross-phase architecture statement (added in revision 2, at the parent's request)

A pinned SHA records which version P12 relies on; it does **not** put that code on this branch. P12 branches from `main` (`031e4db`), which holds P0 to P8 and the **TransactPay** P9. It lacks P9 Paystack (PR #13), P10 (`3cec97d`) and P11 (`89b29b8`), and none of the current P9 contracts (`cc71cea`) is in this tree. This branch's structure is not changed by this plan; the exact pins are in §22.2.

### 16.1 Every dependency, classified

(a) = planning-only: P12 cites its documents, decisions or contracts and builds nothing against it. (b) = implementation-required: P12's code needs its interfaces, migrations, types or services.

| Dependency | Class | What exactly, from which SHA | Integration strategy |
|---|---|---|---|
| P5 audit and authorization | **(b)** | On `main` `031e4db`: the closed permission catalog and its tests, `assert_authority`, the closed audit-event catalog and writer guard, the sensitive-read class, the route registry and the authorization-matrix, route-parity, declarations and tenant-isolation tests; the purge's request and handover rows (read-only, §4.7) | Nothing to wait for. Additive migrations through the same catalogs |
| P3, P4 identity and tenancy | **(b)** | On `main`: identities, merchants, memberships and roles, session context, the rate-limit helper (`identity/rate-limits.ts`), `secret-box`; the `Mailer` and its six call sites | Nothing to wait for |
| P9 TransactPay (merged) | **(b)** | On `main`: `worker.ts`, the lease pattern (P9-1, P9-R3), the `payments` schema and order states as *context*. P12 reads nothing in `payments` and edits nothing in it | Steps 1 to 11 need only the worker entry point and the lease pattern. **Database roles for P12's passes wait for the role matrix (D-02, D-07, §20)** |
| P9 Paystack (PR #13; code `7a80448`; contracts `cc71cea`) | **(a)**, until P9's hook is `available` | the signed-webhook pattern (P9-15), the `PAYSTACK_PAYOUTS` and `PAYSTACK_WALLET_CREATION` switches, the identity gate (P9-23, condition 3). **(b) later:** the hook | P12 builds against a contract double; re-pins to the hook's SHA once the reviewer has seen it |
| P10 billing (`3cec97d`) | **(a)**, apart from the WAT functions (b) | the billing needs; billing meaning, event names and language are P10's (D-03); the registry (§19). The order kind marking a subscription charge reaches P12 only through P9's hook contract (§18) | P12 provides `Outbox.enqueueWithin`, the registry, the templates engine and the invoice document purpose; P10 adds its events by reviewed change |
| P11 loans and investments (`89b29b8`) | **(a)** | P11's plan exists and states no events. Needs P12 might serve: a loan-paper documents purpose, due and overdue notices, a nightly verification run (§19.7) | P11 enables its purpose and adds events by reviewed change; the nightly run is an open question |
| P7 customers | **(a)** | The SMS sign-in remark and customer KYC (OPEN-13) are cited, built by nobody in P12 | none |
| P13 frontend, P15 infrastructure | **(a)** | P13 consumes the contracts and must escape support text. P15 provides the bucket, DNS, secrets, alert rules and deploys the worker | contracts from P12; runbook entries from P12 |
| Paystack's written answer on identity | gate | arrives after 28 Nov; only gates enabling an identity purpose | none for P12's build |

**Consequence for sequencing.** Steps 1 to 11 of §12 depend only on `main` as it is, apart from the role matrix for their database identity (§20). They can be built and tested with nothing from P9 Paystack, P10 or P11. P12 has no step that edits another phase's objects.

### 16.2 What P12 owns

**Database.** Schemas `jobs` (`event_types`, `outbox_events`, `schedules`), `notifications` (`deliveries`, `notifications`, `suppressions`, `provider_events`), `documents` (`documents`, `purposes`), `kyc` (tiers, versions, subject tiers, requirements, requests and items, usage, reservations), `support` (tickets, messages, attachments, announcements, FAQs). Functions in each, and the new grants to `alphakolect_app` and, once the role matrix exists, to the platform runtime's role. P12 touches **no table** of another phase. Its only edits to another phase's objects are step 12's two function edits.

**API contracts added** (§6.2): notifications, documents, merchant and platform KYC, merchant and platform support, announcements and FAQs, platform notification health, and one webhook, `POST /v1/webhooks/<email-provider>`. All additive, so the breaking-change check applies and should pass.

### 16.3 Shared services: one owner each, and what could be duplicated

| Shared thing | Owner | Decision | Duplication risk and handling |
|---|---|---|---|
| The `EmailSender` port, `InMemoryEmailSender`, the SMTP adapter and `Mailer` (built in P3) | **P12** from now | P12 extends the port; `Mailer` stays as the legacy path (R1) | Other lanes must not add a second sender; they call the outbox |
| The **outbox** and the event catalog | **P12** | the only transactional outbox | P9 and P10 must not build their own notification tables. P9's order and event rows are *work queues*, not notifications, and stay in `payments` |
| The **job runner** | **Split, stated plainly.** `worker.ts` is the shared process entry point and is **P9's file**. P12 adds *passes* to it and owns `jobs.*`, the schedule table and the scheduler | P9's `PaymentsWorker` leases stay in the payments rows. P12 does **not** migrate them into `jobs`; P12 does not run payments work | The lease-claim pattern is repeated, not shared code: **a small `leaseClaim` SQL convention** documented once in P12's migration header and referenced, not a shared library. If P10's billing run needs a schedule it may register a row in `jobs.schedules` once P12 is merged; before that it uses its own pass |
| The in-app notification list | **P12** | one list for every audience | the web must not build a second one |
| The documents service | **P12** | every upload and every signed read goes through it | P10 invoices and P11 papers use `registerSystemDocument` and a purpose; no other lane touches storage |
| Rate limiting | P3 (`identity/rate-limits.ts`) | P12 uses it | P12 adds no second limiter |
| Audit | P5 | P12 uses it | no side log |
| Webhook intake pattern | P9 (Paystack) | P12 copies the **pattern** (signature on exact bytes, store, 401) for its one webhook | a second implementation of the same discipline, on purpose; if P9 extracts a shared helper later, P12 adopts it |

### 16.4 Worker and deployment assumptions

- The worker image is shared; **P12's passes run under two of three runtime identities** (§20.6): the **platform** runtime (relay, mail, storage) and the **core-jobs** runtime (database only: the scheduler and every task that posts money or purges data), both distinct from the payments runtime (Paystack key), per D-02 and register §17.2. The role's name and grants are set by P15's role matrix; until it exists P12 names none and grants none. The API never holds worker credentials (P9 ruling 4).
- P12's passes add **mail, storage and (later) scanner credentials** to the worker's environment. The worker therefore holds the storage key, which the API also needs; they are separate keys with separate rotation.
- Multiple worker replicas are safe by design (leases, unique keys). Zero replicas stops delivery, validation, expiry and the scheduler; P15 alerts on the lag counts P12 emits.
- Clock: tasks use database time and WAT for calendar rules (E11).
- The outbound network: the worker needs egress to the email provider and the object store only.
- Storage: one private bucket, a quarantine prefix with a 24-hour lifecycle rule, server-side encryption; owner-held DNS records for mail. All P15.
- CI: one MinIO service container; no provider account, no third-party call.


## 17. Hostile validation (added in revision 2, at the reviewer's request)

**Rules.** Every test here runs in GitHub Actions on PR #16 against synthetic data, with MinIO and a stand-in provider as the only services: no production, no third-party system, no real provider or storage account, no deployment. Docker is used only for minor local checks. **A failed hostile test is a finding, recorded and fixed in the control; the test is never weakened, skipped or loosened to pass.** The same rule applies to every row of §9.

**Evidence rule.** No test exists yet. Each row's *Evidence* column therefore says two things. *Now:* the fact at `031e4db` that makes the risk real (or the absence that makes it open). *At closure:* the named test, read from the CI run of the exact head SHA that is quoted in the closure record. A row is "evidenced" only by that run, never by this plan.

**Reading the severity.** *Sev* is the harm if the control fails (H: money, credentials or another business's data; M: a business's own data or service; L: nuisance). *Lik* is how likely an attacker or a fault reaches it given the entry point (H: any signed-in user or any network caller; M: needs a role, a race or a fault; L: needs an insider or a provider failure). Each row gives its reason in a few words.

Owner column: the phase that owns the control. "P12" means built and tested here; "P12 + Pn" means P12 provides the control and Pn must call it correctly.

### 17.1 A. Input hostility: uploads and payloads

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik, why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Storage and reviewers' machines | Signed-in business user | `POST /merchant/documents` then the store | an enabled purpose | upload an HTML or executable renamed `.png`, or a PDF with `/JS` or `/Launch` | POST policy fixes type; validator sniffs bytes; PDF token scan; `attachment` + `nosniff` | row `rejected` with a code; quarantine object deleted; nothing reaches `available` | fixtures in the documents suite against MinIO | Now: legacy took any file to a public directory (inventory §1.17). At closure: documents suite | P12 | H / H: any user, trivial to try |
| A2 | Storage cost, validator | Same | the store | an open upload | exceed the size by lying in the request, or by uploading past the policy | `content-length-range` in the policy; `HEAD` size check against row and purpose | store refuses, or row `rejected` | oversize fixtures through a policy-bypassing client | as A1 | P12 | M / H |
| A3 | Validator memory | Same | image or PDF body | none | decompression bomb, 20,000 × 20,000 PNG; a PDF with a huge page count | dimension and page caps read from headers before decode; streaming | `rejected`; validator bounded; worker survives | bomb fixtures with a memory-capped child | At closure | P12 | M / M |
| A4 | Object keys, headers, other files | Same | file name field | none | `../../x`, CR/LF, RTL override, 10 KB name | name stored as sanitised metadata only; keys are UUIDs; name never in a header | name normalised or refused | name fixtures | At closure | P12 | H / M: traversal would be severe, but keys never carry the name |
| A5 | Another purpose's rules | Same | purpose field | a disabled identity purpose exists | request `kyc_government_id` or an unknown purpose | closed registry; disabled purposes refused before a row exists | 4xx with a code, no row | registry test; enumeration test | Now: no registry exists. At closure: registry test | P12 | H / M: the gate itself |
| A6 | Identity data gate | Developer or user | any field or column | none | a column, route field or purpose that can hold BVN, NIN, ID or selfie data | schema scan over column and field names; registry test; no such requirement seeded | the build fails | scan test over Prisma schema, contracts and registry | At closure | P12 | H / L |
| A7 | Notification and email text | Another user, or an upstream bug | event payload, template params | an event type exists | an unknown key, a script or newline in a parameter, an oversized value, a malformed JSON | `enqueue_event` allow-list and type check; zod per template; subject and text built from typed params; header injection impossible because params never enter headers | enqueue raises (the caller's transaction fails visibly); dispatcher marks the delivery `dead` with a code | payload fuzz fixtures; header-injection fixtures | Now: `EmailMessage.subject` is a free string at six call sites. At closure: dispatcher and template suites | P12 | M / M |
| A8 | Support ticket display | Business user | ticket body and subject | `merchant.support.create` | stored XSS or oversized text | plain text, length caps, control characters refused; web escapes (P13 obligation) | 4xx | contract test; P13 obligation recorded in §11 | At closure; P13 to prove escaping | P12 + P13 | M / H |
| A9 | Provider webhook | Network attacker | `/webhooks/<provider>` | the URL is known | oversized, malformed, replayed or forged bodies | body cap, signature on exact bytes, 401 and nothing stored on failure | refused | forged, unsigned, replayed, oversized cases | Now: P9's webhook pattern is the model (P9-15). At closure: webhook suite | P12 | H / H: public, unauthenticated |

### 17.2 B. Identity, authorization, tenant isolation

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B1 | A document | Business B's user | `POST …/access` or `GET …/{id}` | knows or guesses A's document id | read A's document | RLS plus the function's authority check; the answer is 404, not 403 | 404 | the generated tenant-isolation matrix over every new route, plus a direct case | Now: no documents. At closure: matrix | P12 | H / M: ids are UUIDv7, not secret, so the check must hold alone |
| B2 | A signed URL | Anyone who sees a URL | the store | a URL was issued to A | reuse after expiry; reuse by another person; alter the key or a header | 60 s life; signature binds key and response headers; per-request issue; not logged or stored | store refuses | expiry against real MinIO signatures; altered-key and altered-header cases; log-capture | At closure | P12 | H / M: a URL in a browser history or a log is the realistic leak |
| B3 | Platform-staff reads | A staff member | `access` on a business's document | without `platform.documents.read_private`, or outside a ticket or request they may read | read a business's papers directly | permission plus context rule; sensitive-read audit atomic with the issue | 404; no URL | with and without the permission; exactly one audit event per issue; the issue fails if the audit write fails | At closure | P12 on P5's class | H / L |
| B4 | A ticket | Business B | ticket routes | none | list, read or reply to A's ticket; learn that it exists | RLS; 404 for another business's id; counts and lists scoped | 404 | the matrix, plus a count-leak check | At closure | P12 | H / M |
| B5 | Internal notes | The requester | ticket read | internal notes exist | read platform-only notes | audience filter in SQL | none returned | requester read asserts zero internal rows, including via a message list and an attachment link | At closure | P12 | M / M |
| B6 | KYC request and tier | Business user | request and review routes | a request exists | approve their own request; a platform person who is also a member reviews their own business; edit tier figures | permission checks; reviewer ≠ requester's identity; `platform.kyc.tiers.manage` only | refused with a code | role matrix; self-review case | At closure | P12 | H / L |
| B7 | In-app notifications | Another user | list and read routes | none | read or mark another person's notification; a stale membership reads after removal | recipient is the identity; audience and tenant re-checked on read | 404 | matrix; removed-member case | At closure | P12 | M / M |
| B8 | The worker's reach | A compromised worker | database | the worker role's credentials | read tenant tables or call an API function | no table privilege; functions act on the claimed row | permission denied | role-privilege test (as P9's) | Now: roles as built in P9 (`roles.sql`). At closure: P12 role test | P12 + P9 | H / L |
| B9 | Authorization drift | A developer | new route | none | add a route without a declaration or permission | declarations and route-parity tests fail the build | CI red | the existing tests extended | Now: `authorization-declarations.test.ts` on `main`. At closure: CI | P12 on P5 | M / M |

### 17.3 C. Concurrency and idempotency

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik |
|---|---|---|---|---|---|---|---|---|---|---|---|
| C1 | No duplicate notification when an **upstream operation is retried** (e.g. P10 retries a billing step that produces a notice) | A retry, a double click, a crashed-then-restarted job | `Outbox.enqueueWithin` | the upstream step is not idempotent in itself | the same business fact enqueues twice | `dedupe_key` is **required** and must be **derived from the business fact** (invoice id and template, ticket id and message id), never random or time-based; unique within the authorized tenant or platform namespace and event name/version; an identical replay returns the first event | one event, one delivery | replay the producer twice, with the first run committed, and again with the first rolled back; a **lint-style guard** that every `enqueueWithin` call passes a key built from ids | Now: `Mailer.dispatch` has no key, so a retried step sends twice. At closure: outbox suite; **P10 must prove its own producer's key** in its tests | P12 + P10, P11 | M / H: retries are normal |
| C2 | Exactly-once-or-safe-duplicate semantics | A crash between provider accepting and the row updating | the relay | none | the provider sent the mail, the worker died before recording | delivery states `unknown`; retried with the provider idempotency key when available; per-template `duplicate_policy` of `retry` (resets, verification: a duplicate is safe) or `hold` (anything stating money: never auto-retried, a person looks) | no silent loss; at worst one duplicate of a safe template | crash injection between send and record, for each policy | At closure | P12 | M / M |
| C3 | Two workers | Normal operation | the claim | two replicas | both claim the same row | `FOR NO KEY UPDATE SKIP LOCKED`, lease, unique delivery key | one wins | concurrency suite with N claimers | Now: P9's pattern on `main`. At closure | P12 | M / M |
| C4 | Limit totals | A user with many parallel requests | `decide_outflow` | a limit of L | N parallel orders each below L whose sum exceeds it | locked usage row, fixed lock order | exactly the allowed number pass; a lock timeout is retryable | N parallel at limit N−1 | At closure; **needs step 12** | P12 + P9, P10 | H / M |
| C5 | Limit totals under `unknown` | A timeout | order end | an order is `unknown` | resubmit to use the headroom | reservation held until the provider answers | refused | timeout case | At closure; step 12 | P12 + P9 | H / M |
| C6 | Tier changes | Two reviewers | `claim`, `approve` | one request | both decide | lease and state checks | second gets a conflict | concurrent decide case | At closure | P12 | M / L |
| C7 | Document state | Two validators, or a client calling `complete` twice | validation | none | double copy, delete before copy | idempotent order: copy, then delete; state compare-and-set | one result | double-validate and crash-between cases | At closure | P12 | M / M |

### 17.4 E. Provider hostility

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik |
|---|---|---|---|---|---|---|---|---|---|---|---|
| E1 | Delivery | Provider outage or rate limit | the adapter | none | hours-long outage | backoff with jitter; `max_age`; bounded batches | pending, then `dead` with an alert; a reset link is dropped as expired, not sent late | stand-in provider with outage and 429 | At closure | P12 | M / M |
| E2 | Sender reputation, recipients | Bounces, complaints, typos | provider events | a hard bounce arrives | keep mailing a dead or complaining address | suppression, with a person-initiated clear for transactional mail | `rejected` `SUPPRESSED`, no provider call | bounce and complaint cases | At closure | P12 | M / H |
| E3 | Delivery state | Provider (or an attacker) | webhook | duplicate or out-of-order events | `delivered` after `bounced`; the same event twice | state ordering rules; idempotent on provider message id; orphans counted, not applied | no regression of state | duplicate and reordered events | At closure | P12 | L / M |
| E4 | Provider answer is wrong | Provider | send result | none | accepts but never delivers; replies with 200 and an error body | the port treats only an unambiguous accept as `accepted`; anything else `unknown` | not marked `sent` | ambiguous answer fixtures | At closure | P12 | M / M |
| E5 | Provider echoes personal data in errors | Provider | error text | none | an error string holding an address or link | only a code is stored and logged | no echo | log-capture and row-content test | Now: `smtp-email-sender.ts` errors are caught by name only in `Mailer`. At closure | P12 | M / M |
| E6 | Storage outage or wrong answer | Storage | validator, reads | none | store down, partial object, a delete that fails | states `erasing`/`uploaded` retried; no row says deleted while the object remains | retry and alert | store-down and delete-fails cases | At closure | P12 | M / M |

### 17.5 F. Worker hostility

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik |
|---|---|---|---|---|---|---|---|---|---|---|---|
| F1 | Relay | A poison event or delivery | the claim | one item always throws | blocks the queue | per-row claim; attempts cap; `dead` with a code; a poison row never blocks later rows | parked, alert | a throwing template and a throwing rule | At closure | P12 | M / M |
| F2 | Relay | Crash mid-send | the process | none | killed after claim, before or after the call | lease expiry; C2 | reclaimed | kill-and-restart in a child process (as P9's suite does) | Now: `payments-worker-child.ts` exists on `main`. At closure | P12 | M / M |
| F3 | Worker loop | One failing pass | `worker.ts` | P9's pass throws | stops P12's passes, or the reverse | each pass in its own try/catch (as today's loop for payments) | the other passes still run | each pass failing in turn | Now: the loop has one try/catch around two payments calls. At closure | P12 + P9 | M / M |
| F4 | Backlog | A flood of events, a long outage | the relay | many pending | starves urgent mail; exhausts the provider's quota | batch size; per-recipient cap with coalescing; priority for security templates over announcements | oldest-first within priority; lag counted | backlog fixture; priority test | At closure | P12 | M / M |
| F5 | Scheduler | Worker down or clock skew | schedules | none | tasks run twice or never | database time; lease; first pass after recovery runs once | late, not duplicated | two workers; missed run | At closure | P12 | L / M |
| F6 | Retention tasks | A bug | purge tasks | none | delete a live row | state-qualified deletes only, bounded batches, counts recorded | stops on an anomaly | clock-advanced tests; a live-row-untouched test | At closure | P12 | H / L |

### 17.6 G. Privacy

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 | Logs and errors | Anyone with log access | pino, error envelopes | none | an address, body, link, signed URL or provider text in a log or response | template id, version, ids and codes only; redaction list extended; error envelope carries a code | no leak | log-capture across every new path, including failures | Now: `email.test.ts` proves it for `Mailer` only. At closure | P12 | H / M |
| G2 | The outbox and deliveries | A reader of the tables | rows | none | credentials or personal data at rest | allow-listed payloads; no body; R1 option (a); 30-day retention; no read grant to the readonly role | none stored | catalog guard; row-content scan | At closure | P12 | H / M |
| G3 | Emails | The recipient or a forwarder | the message | none | a reply body, an amount or an account number in mail | notification and email text carry ids and generic words; support replies say "you have a reply" | none | snapshot and pattern scan of every template | At closure | P12 | M / M |
| G4 | KYC data | The system | any KYC field | none | collect more than needed, keep it forever | no identity fields exist; tier data is business data; documents of enabled purposes only; retention class per purpose | none | A5, A6; retention clock tests | At closure | P12 | H / L |
| G5 | **Identity collection before Paystack answers** | A developer or a requirement row | purposes, requirements, forms | none | enable an identity purpose, seed an identity requirement, or add a BVN field "for later" | closed registry disabled; no requirement seeded; schema scan; a change that enables one needs the reviewer and an approved privacy form | CI red | A5, A6; a test that fails if any enabled purpose or seeded requirement matches the identity list | Now: nothing exists, so the gate holds. At closure: those tests. Paystack's written answer is still awaited (P9 plan, sent 28 Nov) | P12 | H / L |
| G6 | Erasure (BR 11.3) | A customer's request | anonymisation | documents or tickets exist | personal data kept after erasure | `erasing` then `erased`; objects deleted first | retry and alert | erasure suite; object-gone check | At closure; customer erasure is P7's rule, P12 supplies the document side | P12 + P7 | M / L |
| G7 | Retention | Time | tasks | none | tables grow unbounded | D11 tasks; the owner's Q4 | alert on table age | clock-advanced tests | At closure | P12 | L / M |

### 17.7 H. Abuse

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | Sev / Lik |
|---|---|---|---|---|---|---|---|---|---|---|---|
| H1 | Recipients and sender reputation | An attacker | any route that causes mail | none | trigger mail to a victim in a loop (resend, support reply, invitations) | existing resend limits (3 per hour, D12) kept; per-recipient hourly cap with coalescing; per-template caps | excess held and coalesced, not sent | loop test | Now: the six call sites rely on route rate limits only. At closure | P12 | M / H |
| H2 | Support desk | A business or script | ticket routes | none | thousands of tickets or messages; huge attachments | 5 open tickets, 20 tickets and 60 messages a day per business; per-identity rate limit; attachment caps | 429 with a code | caps tests | At closure | P12 | M / H |
| H3 | Storage | A user | upload requests | none | open thousands of uploads and never finish | 5 open uploads per identity; 1-hour expiry; sweep; lifecycle rule | refused or expired | cap and sweep tests | At closure | P12 | M / H |
| H4 | Notifications | A producer bug or announcement | fan-out | a large audience | one transaction for every business; a flood in the inbox | bounded batched fan-out; one notification per owner per announcement | batches resume | fan-out test | At closure | P12 | L / M |
| H5 | The relay | A burst of legitimate events | queue | none | starves security mail | priority classes | security mail first | priority test | At closure | P12 | M / M |
| H6 | The database | A heavy list route | list routes | none | unbounded list or count | cursor pagination, filter allow-lists (§17 of the architecture) | capped page | pagination tests | At closure | P12 | L / M |

### 17.8 Who owns the shared controls

- **The outbox, its idempotency rule and the event catalog: P12.** Producers (P10, P11, P7, P9) own the correctness of the key they pass and must test it (C1).
- **The job runner:** `worker.ts` is P9's file and P9's loop. P12 owns `jobs.*`, its own passes and the scheduler; neither phase owns the other's passes, and F3 is tested by both.
- **Signed access, validation and the purpose registry: P12.** Callers pick a purpose and never touch storage.
- **Limit checks: P12 owns the functions and their tests; P9 and P10 own calling them** (C4, C5 are open until step 12).
- **Authorization and audit classes: P5.** P12 uses them and adds events and permissions only through the catalogs.

### 17.9 Acceptance addition

**AC17.** Every row of §17.1 to §17.7 marked "P12" or "P12 + Pn" has a named test in CI, and the test is shown to fail against a deliberately broken control (a test-local broken stand-in for the control, run in CI; no throwaway commits, and no test is ever weakened), and the closure record lists each row with the head SHA and the CI run that evidenced it. Rows that depend on step 12 (C4, C5) are listed as open until it is built. A hostile test that fails is a recorded finding and the control is fixed.


## 18. The P9/P12 limits-policy contract (revision 3, decision D-04)

**Ownership.** P9 owns payment-order creation, provider state, confirmation and credit posting, and so owns **the hook**: where a limit decision is requested and what is done with the answer. P12 owns the **policy** (tiers, versions, limits, usage, flags, reviews) and the functions that answer. Enforcement is in the backend operation, never in a client. P12 edits no `payments` object; P9 calls P12's functions from its own code. Until P9 publishes the hook, P12 builds and proves its side against a **contract double** and a shared case list (§18.6).

### 18.1 The calls P12 provides

| Call | Made by | When | Returns |
|---|---|---|---|
| `kyc.decide_outflow(merchant_id, operation_class, amount_minor, order_ref)` | P9, inside the transaction that creates the order | before the order row is written | `allow` or `deny`; on allow a `reservation_id` and the `policy_version`; on deny a code and the **name** of the limit hit (never others' values) |
| `kyc.settle_outflow(order_ref, outcome)` | P9, in the transaction that ends the order | `succeeded`, `failed`, `cancelled` (an `unknown` order calls nothing) | the reservation turns into use, or is released. Idempotent on `order_ref` |
| `kyc.record_inflow(merchant_id, amount_minor, balance_after_minor, event_ref)` | P9, in or beside the credit-posting transaction | after a credit is confirmed | `ok` or `flagged`; **never a refusal**. Idempotent on `event_ref` |
| `kyc.policy_status(merchant_id)` | P9 or the API | reads | tier, version, `over_limit`, the limits the business may see |

The merchant is **always taken from P9's row** (the wallet debited or credited), never from a request. The two decision calls are one operation each, so a check and its reservation cannot be separated by a race (D7).

### 18.2 What is evaluated

- **Operation classes** are a closed list owned jointly: `payout_external`, `wallet_transfer_out`, `subscription_charge` (**exempt**, D8), `deposit_in`. P9 names the class of each of its operations; **an unknown class is refused (fail closed)**. A class P9 later adds needs a reviewed addition to the list.
- **Outflow limits:** per transaction, per WAT day, per WAT month. **Inflow limits and the maximum balance** are flags (§4.5.4), evaluated from `amount` and the `balance_after_minor` that **P9 supplies**; what that balance means (settled, available, or ledger) is P9's definition (D-08, P9-35), and P12 uses the figure it is given and records which kind P9 declared.
- **Which tier:** the business's current `subject_tiers` row at the instant of the call.

### 18.3 Staleness

A decision is valid **only inside the transaction that asked for it** and carries the `policy_version` it used; the reservation stores that version. P9 must not cache a decision, reuse it for another order, or ask earlier than order creation. A decision never "expires": it is either inside its transaction or it is not a decision. A reservation that outlives its order's lifecycle (a created order never confirmed or cancelled) is found by P12's nightly recheck and reported to P9; **P9 settles it**, because only P9 knows the order's fate.

### 18.4 A policy change while an operation is in progress

- A tier assignment or a limit edit applies to decisions made **after it commits**. A reservation already granted is **not revoked or re-evaluated**; it counts toward use.
- Lowering a limit below current use refuses new outflows and leaves existing orders alone.
- Setting `over_limit` or a restriction does not cancel an order in flight. Whether P9 holds a not-yet-submitted order is **P9's decision**, taken from `policy_status`.
- An `unknown` order keeps its reservation until P9 resolves it (TA-8).
- Tier edits are audited, versioned and never rewrite history (§4.5.1).

### 18.5 When the policy is unavailable: fail closed

| Situation | Outflow | Inflow |
|---|---|---|
| The call errors, a lock times out, the business has no tier row, the class is unknown, the policy version cannot be read | **deny** with the retryable code `POLICY_UNAVAILABLE`; no order is created | the credit is **still posted** (money that arrived cannot be refused); P9 retries `record_inflow` from its own queue and P12 counts calls pending |
| `KYC_LIMITS=off` | `allow` with `policy_version` null, recorded as **unenforced**, never silent | recorded, no flag |
| `KYC_LIMITS=enforce` and tiers still at their zero seed | every non-exempt outflow is denied `LIMIT_EXCEEDED` (the safe unfinished state) | recorded |
| Production with `KYC_LIMITS=off` and a non-exempt outflow switch on | refuses to boot (§6.4), a P9 and P12 shared startup check | |

### 18.6 The contract double and the shared case list

P12 publishes, in its own tests, **one case list** both sides run: CT-1 allow below limit; CT-2 deny at the limit and name only that limit; CT-3 exemption of `subscription_charge`; CT-4 unknown class denied; CT-5 day and month windows at WAT boundaries; CT-6 N parallel decisions at limit N−1 yield N−1; CT-7 settle idempotent; CT-8 `unknown` holds; CT-9 inflow never refused, flag set past a limit; CT-10 `record_inflow` idempotent on `event_ref`; CT-11 policy unavailable denies an outflow and not an inflow; CT-12 a policy edit does not revoke a granted reservation; CT-13 off mode is recorded unenforced. The **double** implements the same signatures with scripted outcomes so P9 can build its hook without P12's tables; P12's real functions must pass the same list. When P9 publishes its hook the same list is run against the wired code in P9's CI.

### 18.7 What P12 needs from P9 (stated, not assumed)

The hook's call sites and transaction; the class names; the balance definition passed to `record_inflow`; that P9 settles every reservation it creates; P9's own retry of `record_inflow`; and the SHA and status (`available`, `available-with-constraints`, `planned`, `unresolved`, `not-authorized`) of each, in P9's dependency contract. **Update (CF-13):** P9's dependency contract now exists (`P9_DEPENDENCY_CONTRACT.md` at `cc71cea`, hook row 14, status `planned`, and a typed refusal list of `insufficient`, `limit`, `suspended`, `policy_unavailable`, `duplicate`). It is **not in P12's tree**. P12's codes `LIMIT_EXCEEDED` and `POLICY_UNAVAILABLE` (§18.5) correspond to P9's `limit` and `policy_unavailable`; **the final spelling is P9's**, and P12 adopts it when the hook is `available`. Until then P12 treats the hook as `planned`.

### 18.8 Confirmation: P12 edits nothing in `payments`

Confirmed against this revision (`docs/architecture/P12_IMPLEMENTATION_PLAN.md`): the plan holds **no edit of `payments.create_order`**, of the credit path, of `payments.record_event`, or of any object in the `payments` schema, in any step or migration. The only objects P12 creates are in `jobs`, `notifications`, `documents`, `kyc` and `support`. The three limit functions are **called by P9's code**; whether and where P9 calls them is P9's published hook. Earlier mentions (revision 1 and 2: step 12, G8, AC11) are superseded and have been rewritten; a search of the plan for `create_order` finds only statements that P9 owns it, statements of what P12 needs from P9's hook, and the superseded markers in the revision history. P12's tests call its functions through the test harness, never through a `payments` function.

### 18.9 After P9's Option B (`598c93b`, migration `20261130000100_payments_gross_and_fee`)

Read in this lane from the migration, the dependency contract and the lock plan. P12 edits and calls none of these functions; what changed for the limits contract:

| Point | As built by P9 | What it means for §18 |
|---|---|---|
| `payments.record_event` | **twelve arguments**: gross (`p_gross_amount_minor`), fee (`p_provider_fee_minor`) and what the books credit (`p_amount_minor`, the net); it can return `invalid:<rule>`, writing nothing | **`kyc.record_inflow`'s `p_amount_minor` is the net credited.** It is called only where the transaction is recorded as `credited` to a **business** wallet (the path that writes the receipt): **not** for `invalid:`, `pending`, `rejected`, `stale`, `duplicate`, `review`, `ignored`, `unmatched`, `held` (a customer wallet; customers are not a P12 subject) or the platform wallet |
| `payments.refuse_event` (new) and `payments.record_finding` (now six arguments) | an unrecordable answer is backed off with one finding per event | neither concerns the limit hook; a refused event moves no money, so there is nothing to record. Earlier text of this plan states no signature for either |
| The idempotency key of an inflow | several events can name one provider transaction, and a refused event is retried | **`p_event_ref` is the provider transaction identity**, the same key the ledger posting uses (`payments.tx.<provider>.<provider_tx_id>`), **not** the `provider_events` id |
| Lock footprint | `record_event` locks the projections (14), then the event (18), then makes its contested inserts | replaces "12 to 15, 18" in §5.1: **requested footprint 14, 18, then 22, then 27**, with `record_inflow` after the receipt insert. P9 still declares no such nested footprint |
| P9's classification (§23 of its contract) | `payments.create_order` is S5 once payouts are on, taking `FOR SHARE` on the restriction row (23) after 18 and 22 | consistent with `decide_outflow` taking 22 before that share lock |

**Three open points this reveals, none resolved by assumption:**

1. **A contradicting later answer.** `record_event` can move a recorded transaction to `review` and overwrite its amount without any ledger posting. P12's inflow usage keeps the first figure; no correction call exists. **To P9:** is one needed, or is `review` resolved only by platform staff, with P12's nightly recheck blind to it (P12 reads no `payments` table)?
2. **The inflow window's date.** `record_event` still posts with the server's `current_date` (F-8 is ruled but not in this migration), and `kyc.record_inflow` has **no instant argument**, so P12 can only use `util.wat_date()` at the call: a deposit paid before WAT midnight and confirmed after counts in the next day. Adding `p_occurred_at timestamptz` would change a signature fixed under CF-15 (register §10.2), so **it is proposed here to P9 and the reviewer, not made**.
3. **Net or gross for inflow limits.** P12 proposes the **net credited** (what the business received); a gross reading would flag earlier. For the reviewer, and the owner if it changes what a level means.

## 19. The event registry (revision 3, decision D-03; canonical form from register §8.1)

P12 owns the registry, the outbox, the relay and delivery, and the template engine. The **producing domain owns what an event means** and the contract's changes. P10 owns billing meaning and production; P15 the runtime; P14 validates the producer-consumer contract. P12 does not invent billing language.

**One convention project-wide (register §8.1): `<domain>.<subject>.<event>.vN`**, lower case, dot separated, the version in the name. A payload change that is not backward compatible is a new `v`; consumers ignore unknown fields and may reject an unknown version. **Revision 3 had adopted P10's two-part form; that was wrong and is reverted here:** P12's own names below use the canonical form, and P10's names are *not* renamed by P12 (§19.4).

**Every event carries these fields** (register §8.1). Two are easy to confuse and are separate:

- **Event id**: identifies one *instance*. It is the outbox row's UUIDv7, assigned by P12 when the event is persisted. A producer never supplies it.
- **Deduplication key**: identifies the *logical effect* that must not happen twice. It is built by the producer from business facts, is **stable across retries and re-deliveries**, and a new delivery attempt never creates a new one (§21).

The fields: canonical name; producer; consumer; subject; trigger (the exact domain condition); schema version; event id; deduplication key; delivery policy and retry behaviour; retention; owner of contract changes. In the tables, *event id* is the same for every row (a P12-assigned UUIDv7) and is not repeated.

### 19.1 P12-produced events (P12 owns meaning, payload and templates)

Retention: the outbox row lives 30 days after its terminal state, the dedupe key `dedupe_ttl` (default 400 days, §21), in-app rows 90 days after read (180 unread), delivery rows 30 days (D11). Contract owner for every row: **P12**. Delivery policy is channels, `duplicate_policy` (`retry` | `hold`, §19.3), `max_age`, priority; retry follows §4.1 (30 s, 2 min, 10 min, 1 h, 6 h, then `dead`).

| Canonical name | Producer | Consumers | Subject | Trigger | v | Deduplication key | Delivery policy |
|---|---|---|---|---|---|---|---|
| `support.ticket.opened.v1` | support | P12 dispatcher; platform staff (in-app) | ticket | a ticket is created | 1 | ticket id | in-app; `retry`; informational |
| `support.message.added.v1` | support | requester (in-app, email); assignee | message | a message is added to a ticket | 1 | message id | in-app + email; `retry`; transactional; 7 days |
| `support.ticket.status_changed.v1` | support | requester (in-app) | ticket | a legal status transition commits | 1 | ticket id + transition sequence | in-app; `retry`; informational |
| `kyc.request.submitted.v1` | kyc | reviewers (in-app) | request | a request moves to `submitted` | 1 | request id + submission number | in-app; `retry` |
| `kyc.request.decided.v1` | kyc | the business owner (in-app, email) | request | approve, reject or ask for information commits | 1 | request id + decision sequence | in-app + email; `retry`; transactional |
| `kyc.limit.exceeded.v1` | kyc | owner (in-app); reviewers (in-app, email) | business | `record_inflow` sets `over_limit` | 1 | event ref passed by P9 | in-app + email to staff; `retry`; transactional |
| `document.upload.rejected.v1` | documents | uploader (in-app) | document | validation rejects the object | 1 | document id | in-app; `retry` |
| `announcement.published.v1` | support | each targeted business owner (in-app) | announcement | the publish time is reached | 1 | announcement id + business id | in-app; `retry`; informational |
| `ops.audit_purge.due.v1` | scheduler | super admin (in-app, email) | month | first working day of a month | 1 | `YYYY-MM` | in-app + email; `retry`; transactional |
| `ops.audit_purge.copy_awaited.v1` / `ops.audit_purge.copy_waiting_7d.v1` | scheduler | super admin | purge request | the purge's own state shows a copy awaited / 7 days waiting | 1 | request id + day | as above |
| `ops.delivery.dead.v1` | relay | operators (in-app) | delivery | a delivery or event reaches `dead` | 1 | delivery id | in-app; `retry` |

### 19.2 Events owned by other domains (P12 delivers; the owner defines)

| Domain | State | What is known |
|---|---|---|
| Billing (P10) | **registry supplied**: `docs/architecture/BILLING_EVENT_REGISTRY.md`, P10's registry, read at `048936d`; the eight rows are in §19.3, **meaning stays P10's** |
| Loans and investments (P11) | **P11's plan exists and states no events** (`P11_IMPLEMENTATION_PLAN.md` §25.1); P11 is **off the producer list** | an event, if wanted, is a reviewed P11 change with its footprint (P11's request R4); none is designed |
| Identity emails (verification, reset, setup, invitations, app invitations) | stay on `Mailer.dispatch` (R1, Q-R1) | they join the registry only if the reviewer rules R1 option (b) |
| Payments (P9) | none requested | if P9 wants a deposit or payout notice it supplies the event |

Adding a row to this registry is a **reviewed change** touching `jobs.event_types` and `notifications/rules.ts`, with the guard tests of §9 applying to it.


### 19.3 Billing events (owned by P10; copied from P10's registry at `048936d`)

**Source:** `docs/architecture/BILLING_EVENT_REGISTRY.md` on `origin/feat/p10-billing-paystack` at `048936d`. **The producer's names stand** (decision of 29 November 2026): P10 owns the meaning and the name of each billing event, and the names, dedupe keys, payload fields, delivery notes and maximum ages below are P10's **verbatim**. P10's rename map from its first draft is `billing.suspended` to `billing.subscription.suspended` and `billing.restored` to `billing.subscription.restored`; the other six moved to the three-part form. **P12's earlier proposal of `billing.business.suspended.v1` and `billing.business.restored.v1` is withdrawn.** All fields of register §8.1 are P10's in its registry; the event id is P12's (assigned when the outbox row is written, never supplied by P10); retention is P12's schedule (§19.1) with P10's one requirement that dedupe state outlive any retry or restore redelivery (§21). Contract owner for every row: **P10**.

`duplicate_policy`: `retry` = an unknown outcome may be retried and a restore may release the delivery; `hold` = never auto-retried after an unknown outcome and never auto-released after a restore gap, a person decides (§21). The **in-app** notification is a database row with no unknown outcome and is always created; `hold` therefore governs only the **email**. Recipients (P10's answer): the business notices go to the **owner and to staff holding `merchant.subscription.read`**; `billing.invoice.held.v1` goes to **platform staff holding `platform.billing.read`**. Both permissions are defined by P10's plan, not by `main`.

| Canonical name | Trigger (P10) | Subject | Dedupe key (P10) | Payload v1 (P10, snake_case) | Delivery policy (P10) |
|---|---|---|---|---|---|
| `billing.charge.upcoming.v1` | `next_billing_on` is exactly 7 days after today (WAT), billing is on and the business is not exempt or deactivated | business | `merchant_id` + `billing_on` | `merchant_id`, `billing_on`, `price_band`, `agents_estimate`, `price_minor` or `awaiting_price` | retry; dropped after `billing_on`; superseded by `billing.invoice.issued` for the same `billing_on` |
| `billing.invoice.issued.v1` | a `periods` row with outcome `invoiced` is written | invoice | `merchant_id` + `billing_on` | `merchant_id`, `billing_on`, `price_list_version`, `price_band`, `agents_counted`, `price_minor` | retry; max age 7 days; superseded by `invoice.paid`, `invoice.waived` or `invoice.held` |
| `billing.invoice.paid.v1` | the charge commits and the invoice becomes `paid` | invoice | `merchant_id` + `billing_on` + `charge_seq` | as `invoice.issued` plus `paid_on` | hold (a money receipt); max age 7 days |
| `billing.subscription.suspended.v1` | a billing restriction is raised (state `current` to `suspended`) | business | `merchant_id` + `suspension_seq` | `merchant_id`, `suspension_seq`, `total_owed_minor`, `months_owed` | in-app always, email; hold; priority; max age 3 days; **a suspended business still receives it** |
| `billing.subscription.restored.v1` | the billing restriction is lifted (`suspended` to `current`) | business | `merchant_id` + `suspension_seq` | `merchant_id`, `suspension_seq` | hold; max age 3 days; **never delivered after a later `suspended`** |
| `billing.invoice.held.v1` | an invoice becomes held (faults or reversed) | invoice | `merchant_id` + `billing_on` + `charge_seq` + `reason_code` | `merchant_id`, `billing_on`, `reason_code` | platform staff in-app only; retry; never to the business |
| `billing.charge.reversed.v1` | the Super Admin's reversal commits | invoice | `merchant_id` + `billing_on` + `charge_seq` | `merchant_id`, `billing_on`, `amount_minor` | hold; max age 7 days |
| `billing.invoice.waived.v1` | an exemption waives an invoice | invoice | `merchant_id` + `billing_on` | `merchant_id`, `billing_on` | hold; max age 7 days |

**Content requirements (P10 §3, kept):** the exact amount in naira and the billing date; a suspension notice states total owed and months owed, says nothing is owed beyond what is shown, points to the Subscription page and carries no wallet account number or balance; a held month is never described as the business's fault; a restore notice confirms access and nothing else; a reversal notice names the invoice and says it is owed again; no wallet balance, no other business's name, no figure not on an invoice. P10's owner reviews every template before it ships.

**Ordering (P10's answer to Q8):** `charge.upcoming` < `invoice.issued` < `invoice.paid` / `invoice.waived` / `invoice.held`; a `charge.reversed` supersedes the `invoice.paid` of the **same `charge_seq`**; a later charge has a higher `charge_seq`; suspension events order by `suspension_seq`. P12 applies this **from the event rows alone**, because the relay reads no tenant table. P12 therefore adds a producer-supplied, non-hashed **`subject_ref`** and integer **`sequence`** to `jobs.enqueue_event`, held in the clear on the outbox row (P10's `subject_ref` and its `sequence`, §19.6), so supersession needs no payload parsing.

**P12 mechanics these rows rely on (stated so P10 can check them):** written by P10's function in the same transaction through `jobs.enqueue_event` (P12 publishes it; P10's functions are granted EXECUTE by the role matrix, D-07); the dedupe key is P10's and is stored durably (§21); unknown payload keys are rejected by the allow-list, so P10's payload fields enter the catalog with it; a rolled-back or retried charge emits nothing a second time (P10's rule, proved by P10's tests and by RC-2 and RC-4); these events are never an audit record and are purged on P12's schedule; until P12's interface exists no billing notification is sent.

### 19.4 Questions to P10 (P12 edits none of P10's rows)

**Answered by P10's registry at `048936d`** (its §4, replacing P12's nine earlier questions): the convention is the project's and P10's names are now three-part (Q1); an invoice is never re-issued, and the ambiguous field is renamed `price_list_version` (Q2); `suspension_seq` makes each suspension distinct and stable across retries (Q3); payload keys are snake_case (Q4); recipients are the owner and staff with `merchant.subscription.read`, and platform staff with `platform.billing.read` for held invoices (Q5); P13 reads state, not events (Q6); outbox events are never an audit record (Q7); the order among one invoice's events (Q8); total and months owed are on the invoice pages (Q9). The tenth question (retention, trigger, contract owner) is answered by the field set in P10's table.

**Differences found in the other seven rows, and one gap, as questions (not edited):**

| # | Observation | Question to P10 |
|---|---|---|
| P10-N1 | `charge_seq` is part of the dedupe key of `invoice.paid`, `invoice.held` and `charge.reversed`, but is **not in their payloads**. P10's own ordering rule (a reversal supersedes the paid event of the *same* `charge_seq`) needs it | add `charge_seq` to the payloads of those three (P12 will also hold it in the clear as the `sequence` of §19.3). Without it P12 cannot apply the supersession from event rows |
| P10-N2 | `billing.charge.upcoming.v1` has `price_minor` **or** `awaiting_price`. A typed, allow-listed payload needs a definite shape | which: `price_minor` absent and `awaiting_price: true`, or `awaiting_price` always present as a boolean? The template differs |
| P10-N3 | `invoice.held` has `reason_code` in its dedupe key, so a change of reason for the same `charge_seq` is a new event, and a **reversal** produces both `charge.reversed` (owner) and `invoice.held` (staff) | confirm both are intended from one step, and give the list of `reason_code` values so P12's allow-list can enumerate them |
| P10-N4 | `invoice.issued` is "superseded by `paid`, `waived` or `held`", and `charge.upcoming` only "by `invoice.issued`". `upcoming` could also be superseded by `paid` or `waived` if those arrive first | confirm `upcoming` is superseded by any later event of the same `billing_on`, or only by `issued` (P12 follows the narrower reading unless told) |
| P10-N5 | `merchant.subscription.read` and `platform.billing.read` are in P10's plan and **not in `main`'s permission catalog** (`031e4db`) | confirm P10 adds them through P5's catalog before any P12 recipient rule depends on them |
| P10-N6 | `billing.subscription.suspended.v1` has "priority" without a level | state the priority class (P12 proposes `security`, which sends it ahead of informational mail) |

**Recorded by P12 as its own correction, not a question:** a recipient rule such as "staff holding `merchant.subscription.read`" needs memberships and permissions at dispatch time, and the relay reads no tenant table (§4.1). Resolution is therefore by one narrow function, `notifications.resolve_recipients(event_id)`, `SECURITY DEFINER`, which takes the business from the event row, returns only identity ids and the addresses to mail for the named permission, and is listed among the platform runtime's functions in §20. A test proves it returns nothing for another business and nothing beyond ids and addresses.

### 19.5 Registry contract tests (register §8.1)

One suite, run in CI against the real database and the stand-in provider, that every producer's events must pass. Each case asserts **both the delivery state and the deduplication state**, not only that a call returned.

| # | Case | Asserted delivery state | Asserted deduplication state |
|---|---|---|---|
| RC-1 | A valid event | one outbox event `pending`, then `dispatched`; deliveries per rule created once; recipients correct | one dedupe row (type, key hash, event id) |
| RC-2 | An unknown event name | enqueue raises; **no** event, no delivery; the caller's transaction fails visibly | no dedupe row written |
| RC-3 | A duplicate **event id** (a replay of a persisted row, or a forced insert) | refused by the primary key; the original is unchanged | unchanged |
| RC-4 | A duplicate **deduplication key**, same type | enqueue returns the first event's id; **no second event or delivery** | exactly one row |
| RC-5 | The same key under a different event name | two independent events (the key is scoped by type) | two rows, one per type |
| RC-6 | An unsupported schema version (`v9` not in the catalog), and a removed version | enqueue raises; nothing persisted | none |
| RC-7 | A missing required field, an extra field outside the allow-list, a wrong type | enqueue raises; nothing persisted | none |
| RC-8 | **Out-of-order delivery**: a later-state event of one subject persisted before an earlier one is dispatched (billing: `paid` before `issued`) | the earlier notice is dropped `superseded` where §19.3 says so; otherwise both are delivered in either order without error | both keys recorded |
| RC-9 | **Relay restart after persistence**: kill the relay after the event commits and before dispatch; and after dispatch and before the send | on restart the event is dispatched once and the delivery sent once; no loss | still one key; one delivery row (unique `(event, rule, recipient)`) |
| RC-10 | **Timeout after the consumer already processed it**: the stand-in provider accepts the message and the response is lost | the delivery is `unknown`, not `failed`; a `retry` template is retried once with the delivery id as idempotency key and the stand-in reports one accepted message; a `hold` template stays `unknown` for a person | unchanged; no new key |
| RC-11 | **Restored outbox holding already-delivered rows**: restore to before a send, with the relay held and the epoch bumped | no automatic send while held; after reconciliation from the sent-key log the delivery is `sent` (`restored_reconciled`) and the provider receives **no** second message; a `hold` template with no record stays held | the dedupe keys written after the restore point are re-created from the log |
| RC-12 | A producer retry **after the event row is purged** but inside `dedupe_ttl` | nothing created | the key row still present |

Each producer's own suite (P10, P11, P7) must show that a **retried business step** produces the same deduplication key (RC-4's precondition) and that a **rolled-back step** produces no event (RC-2's converse). P14 validates the producer-consumer contract across lanes.

### 19.6 The shared envelope table (register §10.3, CF-16; confirmed against P10's §5)

**One table.** P10's registry now carries the envelope table proposed for CF-16 (`BILLING_EVENT_REGISTRY.md` §5, `655b168`; last change to that file `8acdb88`). **P12 adopts it as the single shared table, unchanged**: P12's `jobs.event_types` catalog migration encodes P10's envelope, payload field names, types, nullability, required against optional, enumerations (`price_band`: `1-3`, `4-6`, `7-10`, `11-20`, `21+`; `reason_code` for `invoice.held`: `faults`, `reversed`, `integrity`; for `invoice.waived`: optional, `exempt`), and kobo range (1 to 9007199254740991) **verbatim**, and any difference between the catalog and P10's table is a defect found by a test that reads both. P12's earlier proposed types are withdrawn. This section records only what P12 confirms, corrects or adds. The names of the producing functions are P10's (§5 of its registry): `billing.warn_upcoming`, `billing.run_business`, `billing.settle_merchant`, `billing.record_fault`, `billing.reverse_charge`, `billing.set_exemption`.

**Confirmed from P10's table:** the envelope fields `event_name`, `schema_version` (accepted: `1` only), `subject_ref` (`invoice:<merchant_id>:<billing_on>` or `merchant:<merchant_id>`), `sequence` (integer ≥ 0, ordered within one `subject_ref`, no clock), `dedupe_key` (prefixed by the event name, stable across retries), `occurred_on` (date, WAT, from `util.wat_date()`), `payload`; unknown fields in the envelope or payload **rejected at enqueue**, ignored by consumers; the event id assigned by the outbox, never supplied.

**P12's use of `sequence` (replaces the earlier wording; see §6.5):** P12 requires a **dense per-subject sequence** (`last + 1`, first event 1, allocated by the producer under its subject-row lock) and decides supersession from the **catalog** (`jobs.event_types.superseded_by`) with the rule "a pending delivery is dropped as `superseded` when an event of a listed name with a higher sequence exists for the same `subject_ref`". **P10's rank-encoded `sequence` (`(charge_seq - 1) * 100 + rank`, and `2n-1` and `2n` for suspension) is not accepted**: it has gaps by design, which a verified sequence cannot allow, and it regresses on a reversal (`charge.reversed` is rank 40 and the `invoice.held` it causes is rank 30 for the same `charge_seq`). P10's supersession lists are kept and move into the catalog. P12 stores `subject_ref` and `sequence` in the clear on the outbox row (§19.3).

**Corrections and additions by P12:**

1. **The enqueue signature changes** to carry P10's envelope: the eight arguments of §6.5, with `p_event_name` written **without** the `.vN` suffix and `p_schema_version` separate (a version is never encoded twice, X-01), and `p_sequence` a dense per-subject integer starting at 1 (P12's own events use the same rule).
2. **`merchant_id` appears twice** (argument and payload); the function rejects a mismatch.
3. **P10's answers close P12's questions** P10-N1 (`charge_seq` is now in the paid, held and reversed payloads), N2 (`price_minor` null exactly when `awaiting_price`), N3 (the `reason_code` list). P10-N4 (supersession of `upcoming`) is answered by the rank rule above. P10-N5 (permissions in `main`'s catalog) and P10-N6 (priority class) stay open.
4. **A risk P12 records for P10 (new, P10-N7).** A rejected enqueue fails the producer's transaction (P10's §5: "nothing is half emitted"). That is the reviewer's rule and P12 keeps it, but it means **a catalog that lags a producer's enumerations fails a charge in production**, for example a new price band added in P10's price list. Mitigation proposed: an enumeration changes in the **same reviewed migration** as the catalog row, and P10 supplies a test that reads its price-band and reason-code enumerations and compares them with the catalog.
4a. **Two more questions to P10 (P10-N8, P10-N9).** P10-N8: the envelope writes `event_name` as `billing.invoice.paid.v1` beside `schema_version = 1`, which encodes the version twice; the name argument is to be `billing.invoice.paid`. P10-N9: P10's rank-encoded sequence is not accepted (gaps by design, and a regress on reversal then held); P10 is asked to allocate a dense per-subject sequence under its own subject-row lock (the business, invoice or period row it already locks) and to state that for each of its six functions.
5. **Per-producer restriction is a static check, not a database privilege.** The functions that call `jobs.enqueue_event` are all migrator-owned definer functions, so the database sees the same caller for each; PostgreSQL gives the callee no identity of the calling function. The earlier claim that "each P10 function can enqueue only its own eight types" was **a statement P12 cannot enforce at run time and is withdrawn**. The control is a static check in the guard suite that reads each producer function's definition (`pg_get_functiondef`, as the lock analysis does) and fails the build if it calls `jobs.enqueue_event` with an event name other than its own row in P10's producer table (§19.6 above) or in the P12 catalog.

### 19.7 P11 and P12 (answered in §20.3 and §20.5)

P11's plan (`d9ad774`) states **no events**, names the maturity entry points, and asked P12 for requests R1 to R6; the answers and the allow-list rows are in §20.3 and §20.5. **`loans.verify_balances` is scheduler-called** through `jobs.run_scheduled_task`, **mutating** (it writes P11's `loans.balance_checks` and `loans.balance_findings`) and **S7**; the operator reads counts, codes and an opaque reference and cannot run the check, and the detail is a platform-staff sensitive read (§20.5). **Names confirmed exactly as P11 `d9ad774` states them:** `investments.list_due_maturities(p_limit integer DEFAULT 100)`, `investments.mature_investment(p_investment_id uuid)` and `loans.verify_balances()`. P11 `3993566` states the return: `loans.verify_balances() RETURNS TABLE(check_id uuid, invariant text, differences integer)`, one row per invariant, counts only, which settles what P12 had assumed.

## 20. Runtime identity and the inputs P12 gives the role matrix (revision 3, decisions D-02, D-07)

**Principle approved by the reviewer:** one reviewed worker image, separately configured runtime instances with separate identities and credentials. P15's split into a **payments runtime** (Paystack key) and a **platform runtime** (mail and storage credentials) is accepted as a principle; the role names, including `alphakolect_jobs`, are **not** approved until P15's role and runtime matrix exists. **This plan names no worker role and grants nothing to `alphakolect_worker`.** Every grant below is written against a placeholder, *platform runtime role*, and becomes real only after the matrix.

**P12's inputs to the matrix** (for P15 to merge into its document; P12 owns the grants for outbox and relay, D-07): **(Superseded in detail by §20.2: the passes below reach the `kyc`, `documents`, `support` and `notifications` functions only through `jobs.*` entry points; no runtime role is granted any of them.)**

| P12 pass | Functions it calls (all new, all SECURITY DEFINER, none reads a tenant table directly) | Credentials it needs | Runtime |
|---|---|---|---|
| Relay: claim and dispatch events | `jobs.claim_events`, `jobs.record_event_dispatched` | none beyond the database | platform |
| Recipient resolution for a dispatched event | `notifications.resolve_recipients(event_id)`: takes the business from the event row; returns identity ids and mailing addresses for the permission the rule names, nothing else | none beyond the database | platform |
| Delivery: send email and record the result | `jobs.claim_deliveries`, `jobs.record_delivery_result` | mail provider key | platform |
| Documents: validate, copy, erase, expire | `documents.claim_validation`, `record_validation`, `claim_erasure`, `record_erased`, `expire_uploads` | storage key (separate from the API's) | platform |
| Scheduler and retention purges | `jobs.claim_schedule`, `record_schedule_run`, the purge functions of §4.7 | none | platform |
| Purge-reminder logic | one narrow read of P5's purge request and handover state, then enqueue | none | platform |
| Nightly KYC recheck | `kyc.recheck_usage` | none | platform |
| Limit calls from payments | `kyc.decide_outflow`, `settle_outflow`, `record_inflow` (§18) | none | **no runtime role has EXECUTE** (CF-15, §20.1): only P9's migrator-owned definer functions call them |

**What P12 asks the matrix to forbid:** the platform runtime holds no `payments` function and no ledger or tenant-table privilege; the payments runtime holds no mail or storage credential and no `jobs`, `notifications` or `documents` function; the API role holds none of the worker functions; the worker image never receives the API's database credentials, and the API refuses worker credentials in production (P9 ruling 4).

**Negative tests P12 supplies (D-07, "reject excess, not only confirm sufficiency"):** for each role in the matrix, a test that every P12 function **outside** its row is denied and every table privilege is absent; a test that the platform runtime cannot call the three `kyc` limit functions and the payments runtime cannot call the relay; a catalogue test that no function of §20's table is granted to `PUBLIC`. These run in CI once the roles exist and are listed in AC14.

**The purge reminder.** P12 owns the reminder **logic and policy** (when it is due, the two alerts, their wording and the registry rows of §19); P15 owns only the transport that executes delivery (D-10). The purge itself stays an operator command (§4.7).

**Until the matrix exists:** P12's migrations create the functions and **grant them to no runtime role**; tests call them through the migrator or a test-only role created by the test harness, never through `alphakolect_worker`. The first grant is a small reviewed commit after the matrix is approved.

### 20.1 The three limit functions, exactly (CF-02, register §8.2)

For P15's matrix. Schema, names and parameter types are proposed by P12 and fixed once P9 agrees the hook (§18); return shapes are in §18.1. **All three: `SECURITY DEFINER`, owned by the migrator, fixed `search_path`, `REVOKE ALL … FROM PUBLIC`, language plpgsql.**

| Function (schema-qualified, with parameter types) | Intended caller | Business purpose | Required privilege | Sensitive data | Modifies state | Why P9's operation needs it | How the privilege is tested |
|---|---|---|---|---|---|---|---|
| `kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text)` | P9's order creation, inside its own transaction | decide whether an outflow is within the business's tier limits and reserve the amount in one atomic step | `EXECUTE` on this function only; no table privilege | the business's tier, limits and use (business-confidential financial data; **no personal data**) | **yes**: writes a reservation and the usage row | the limits policy must be evaluated by the backend payment operation before an order exists (D-04); the check and reservation cannot be separated from order creation | positive: the caller role executes it; negative: no other runtime role, `PUBLIC`, the API role (unless the matrix names it) or the readonly role can |
| `kyc.settle_outflow(p_order_ref text, p_outcome text)` | P9's order-completion path | turn a reservation into use (succeeded) or release it (failed or cancelled); idempotent on `p_order_ref` | `EXECUTE` on this function only | order reference, amount (no personal data) | **yes**: updates the reservation and usage | only P9 knows an order's fate (§18.3); an unsettled reservation would hold headroom for ever | as above |
| `kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text)` | P9's credit-confirmation path | record a confirmed deposit against the business's inflow limits and flag it past a limit; **never refuses**; idempotent on `p_event_ref` | `EXECUTE` on this function only | amount, balance after (business financial data; no personal data) | **yes**: writes usage; may set `over_limit`; enqueues `kyc.limit.exceeded.v1` | the credit is P9's (D-04, §8.4 of the register); only P9 sees the confirmed event and the balance it defines | as above |

**Decided (register §10.2, CF-15): the privileges follow the real call chain.** The payments runtime calls **P9's** definer functions; those functions call `kyc.decide_outflow`, `kyc.settle_outflow` and `kyc.record_inflow`. **The payments runtime gets NO direct `EXECUTE` on any `kyc` function.** The earlier open question is closed in that direction, and P12's earlier phrases "the payments runtime needs EXECUTE" and "granted to the payments runtime's role" are withdrawn throughout this plan.

**Stated, exactly (CF-15):**

| | |
|---|---|
| `kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text)` | `SECURITY DEFINER`, owned by the migrator, `PUBLIC` revoked, fixed `search_path` |
| `kyc.settle_outflow(p_order_ref text, p_outcome text)` | the same |
| `kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text)` | the same |
| Who may execute them | **the owner path only**: the migrator-owned definer functions of P9 that call them. No runtime role (payments, platform, API, read-only, operator) holds `EXECUTE`, directly or by inheritance. A caller that is not P9's definer function is refused by the privilege, not by a check in the body |
| Why this is least privilege | a flaw in the API or in a runtime could otherwise decide a limit, release a reservation or flag a business; the runtime reaches the policy only through P9's operation, which has already authorised the payment |

**Tests P12 provides** (CI, once the roles exist; each a pass-and-fail pair, none weakened):

1. *Positive:* the P9 operation that calls each function (a test order through P9's `create_order` with the limit double replaced by the real functions on a head where P9 has wired its hook; until then P12's own definer test harness function standing in for P9's) succeeds and leaves the expected reservation, use and flag.
2. *Negative, per role:* the payments runtime role, the platform runtime role, `alphakolect_app`, `alphakolect_readonly`, a fresh role and `PUBLIC` each get `permission denied` calling each of the three, directly and through `SET ROLE`.
3. *Catalogue:* `has_function_privilege` is false for every role other than the owner for each of the three; their `proacl` holds no `PUBLIC` entry; `prosecdef` is true; `proowner` is the migrator; the `search_path` is fixed.
4. *Effective grants equal the documented ones:* a test lists every role's executable `kyc.*` and `jobs.*` functions and compares the set to P15's matrix once it names them; it fails on any extra.

**Request to P15, via the parent:** `P15_ROLE_RUNTIME_MATRIX.md` (head `67f2e96`) still lists the three as granted to `alphakolect_worker` (rows K1 to K3, §4A.3) and in the `alphakolect_app` row. Those rows are to be **removed**, and the matrix is to state the signatures and security context above and list **P12's `jobs.*` functions** (§20, the table of passes and `notifications.resolve_recipients`), which it records as not yet given. P12 considers §20 and this section that supply.

The read `kyc.policy_status(p_merchant_id uuid)` (§18.1) is not one of the three. It is executable by `alphakolect_app`, which answers business and platform reads, and by no worker role.

### 20.2 Every `jobs.*` function, and the other P12 functions the matrix must list (register §11, priority 2)

**J-03 and J-05 completion locks (later delivery slice).** Each function first locks relay state `FOR SHARE` (26:S) through commit and requires a running relay. J-03 then locks the event (27) before writing deliveries (28). J-05 locks the delivery (28). Under the target lock, verify the supplied ID and token against the active claim, require its stored epoch to equal the current relay epoch and check expiry against wall time after any wait. Reject stale claims without mutation. If a hold wins first, completion must fail. If completion wins first, the hold waits for commit or rollback. Test both orders with separate sessions. Keep provider calls outside transactions and reconcile late results separately without reviving stale claims. Batch 1 grants remain unchanged.

For P15's matrix rows. All are `SECURITY DEFINER`, owned by the migrator, fixed `search_path`, `PUBLIC` revoked. Parameter lists are P12's proposal and are fixed in the first migration commit that creates each function; names and schemas are final here. "Platform runtime" is the role `alphakolect_platform` and "core jobs" is `alphakolect_core_jobs` (names decided, register §19). "Operator" is the role or procedure P15 defines for restore and recovery. **No P12 function is granted to `alphakolect_worker` in its payments role** (the payments runtime holds no P12 function at all, §20.1). Lock categories are §5.1's; a claim (`SKIP LOCKED`, one row) takes none inside a business transaction. **Revised for X-06: functions marked internal have no runtime grant; the platform runtime reaches them only through the `jobs.*` entry points listed after the first table.**

**`jobs` schema**

| Function | Caller | Grant | Lock category | State change | Purpose |
|---|---|---|---|---|---|
| `jobs.enqueue_event(…)` (§6.5) | producers' definer functions only | none (owner path) | 27, last | yes | write an outbox event, its dedupe key and its sequence |
| `jobs.claim_events(p_limit integer, p_lease_seconds integer)` | Batch 1 owner harness; later platform runtime | none in Batch 1 | 26:S, then 27 `SKIP LOCKED` | lease token, expiry, epoch and attempt count | bounded claim, with state and epoch captured atomically (§12.1.2) |
| `jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_deliveries jsonb)` | `alphakolect_platform` | `alphakolect_platform` | 26:S then 27 then 28 | yes | create the deliveries and mark the event dispatched, atomically |
| `jobs.claim_deliveries(p_limit integer, p_lease_seconds integer)` | `alphakolect_platform` | `alphakolect_platform` | 26:S then 28 (`SKIP LOCKED`) | yes (lease) | claim a due delivery |
| `jobs.record_delivery_result(p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_provider_message_id text, p_error_code text)` | `alphakolect_platform` | `alphakolect_platform` | 26:S then 28 | yes | record accepted, rejected, unknown or dead; codes only |
| `jobs.claim_schedule(p_lease_seconds integer)` | `alphakolect_core_jobs` | `alphakolect_core_jobs` | 26 (`SKIP LOCKED`) | yes (lease) | claim a due scheduled task |
| `jobs.record_schedule_run(p_task text, p_lease_token uuid, p_result text)` | `alphakolect_core_jobs` | `alphakolect_core_jobs` | 26 | yes | record the run and set `next_run_at` |
| `jobs.purge_terminal(p_batch integer)` | Batch 1 owner harness; later scheduler subject to activation review | none | 26:S then 27 | deletes bounded terminal outbox rows only | preserves pending, claimed, held and recovery work (§12.1.2) |
| `jobs.purge_dedupe_keys(p_batch integer)` | Batch 1 owner harness; later scheduler subject to activation review | none | 26:S then 27 | deletes bounded eligible expired keys | requires the outbox row to be absent (§12.1.2) |
| `jobs.relay_state()` | `alphakolect_platform`; the operator role (`alphakolect_operator`, proposed name) | both | 26 (`FOR SHARE`) | no | read hold and epoch |
| `jobs.relay_hold(p_reason text)` · `jobs.relay_release(p_epoch bigint)` | **operator only** | operator | 26 | yes | hold the relay after a restore and release it |
| `jobs.reconcile_after_restore(p_restored_to timestamptz, p_sent_keys jsonb)` | **operator only** | operator | 26, 27, 28 | yes | re-create dedupe keys and mark deliveries sent from the sent-key log (§21) |
| `jobs.relay_health()` | API role (platform staff route, `assert_authority`) | API role | none | no | counts for the operations page |
| `jobs.requeue_delivery(p_delivery_id uuid)` | API role (platform staff route, `platform.notifications.operate`) | API role | 28 | yes | re-queue a dead delivery; audited |

**The platform runtime reaches P12 only through `jobs.*` entry points (X-06).** No runtime role receives `EXECUTE` on any function in `kyc`, `documents`, `support` or `notifications`, nor on `jobs.enqueue_event`. Everything else the worker does for P12 runs **inside** a narrow, definer-owned entry point in the `jobs` schema, which calls the internal function from a **fixed allow-list written in the function body** (a static `CASE`, no dynamic SQL, no caller-supplied function name). The internal functions are owned by the migrator and executable by no role; the entry point is the one thing a runtime role may call. For each entry point: owner (the migrator, `SECURITY DEFINER`, fixed `search_path`, `PUBLIC` revoked), caller, grant, and what it calls:

| Entry point (`jobs`) | Caller | Grant | Calls inside (internal, no runtime grant) |
|---|---|---|---|
| `jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL) RETURNS TABLE (outcome text, subject_id uuid, processed integer)` | **`alphakolect_core_jobs`**, after `jobs.claim_schedule` returned the task and token; **`alphakolect_platform` never runs it** | **`alphakolect_core_jobs`** | **exactly the eleven tasks of §20.5**, one `CASE` arm and one `jobs.task_catalog` row each: `jobs.purge_terminal`, `jobs.purge_dedupe_keys`, `documents.expire_uploads`, `kyc.recheck_usage`, `kyc.release_stale_reviews` (both arms call the one KYC entry point `kyc.run_scheduled`, §20.2a), `support.close_resolved`, `support.fan_out_announcement`, `jobs.purge_reminder_state`, `investments.list_due_maturities`, `investments.mature_investment`, `loans.verify_balances`. An unknown or disabled `p_task`, or a token that is not the claimed lease, raises |
| `jobs.claim_document_work(p_kind text, p_lease_seconds integer)` and `jobs.record_document_work(p_kind text, p_document_id uuid, p_lease_token uuid, p_result jsonb)` | `alphakolect_platform` (it holds the storage credential and does the byte work) | `alphakolect_platform` | `documents.claim_validation`, `record_validation`, `claim_erasure`, `record_erased` by `p_kind` (`validate` or `erase`) |
| `jobs.resolve_recipients(p_event_id uuid, p_lease_token uuid)` | `alphakolect_platform`, during dispatch | `alphakolect_platform` | `notifications.resolve_recipients`: identity ids and addresses for the permission a rule names, for the event's own business, nothing else |
| `jobs.claim_events`, `jobs.record_event_dispatched`, `jobs.claim_deliveries`, `jobs.record_delivery_result`, `jobs.relay_state` | `alphakolect_platform` | `alphakolect_platform` | their own `jobs` and `notifications` rows only |
| `jobs.claim_schedule`, `jobs.record_schedule_run` | `alphakolect_core_jobs` | `alphakolect_core_jobs` | their own `jobs.schedules` rows only |
| `jobs.relay_hold`, `jobs.relay_release`, `jobs.reconcile_after_restore` | **operator only** | operator | the relay-state and dedupe rows |
| `jobs.relay_health`, `jobs.requeue_delivery` | API role (platform-staff routes, `assert_authority`) | API role | their own rows |

Consequences, for the matrix (revised for the three runtimes, §20.6): the **platform** runtime's executable P12 set is **exactly** `jobs.claim_events`, `record_event_dispatched`, `claim_deliveries`, `record_delivery_result`, `claim_document_work`, `record_document_work`, `resolve_recipients`, `relay_state`; the **core-jobs** runtime's is exactly `jobs.claim_schedule`, `record_schedule_run`, `run_scheduled_task`; the payments runtime's is empty; the API role's is the families of §20.7 plus `jobs.relay_health` and `jobs.requeue_delivery`. **Tests:** each role may call exactly its row and is denied every internal function (`kyc.recheck_usage`, `kyc.release_stale_reviews`, `documents.claim_validation`, `support.close_resolved` and the rest) directly and through `SET ROLE`; `run_scheduled_task` refuses an unlisted task name, a missing lease and a wrong token; a catalogue test shows no internal function has any `proacl` entry beyond the owner; a static check shows `run_scheduled_task` contains no dynamic SQL.

**API-role functions** (called by the API for signed-in users, each re-validating the session and calling `assert_authority`; exact names and signatures are fixed in each migration commit and listed in the matrix then): the notification reads and mark-read (`notifications.*`), the document upload request, completion and access issue (`documents.*`), the KYC request and review transitions and tier edits (`kyc.*`, apart from the three limit functions of §20.1, which no runtime role calls), the support tickets and messages and announcements (`support.*`), `kyc.policy_status`, `jobs.relay_health` and `jobs.requeue_delivery`. **None of these is granted to a worker role.**

**Read-only role:** no `jobs.*`, `notifications.*`, `documents.*`, `kyc.*` or `support.*` function and no table in those schemas. **Migrator:** owns them. **P9's definer functions** hold the right to call the three limit functions by being owned by the migrator, not by a grant.

**Tests** (extending §20): for each role in the matrix, every function in these tables outside its row is denied and the listed ones succeed; the effective executable set of each role equals this table once P15's matrix names the roles; no function here is executable by `PUBLIC`.

### 20.2a The one KYC scheduler entry point (register §14; row for P15's matrix)

| | |
|---|---|
| **Name and signature** | `kyc.run_scheduled(p_task text, p_batch integer) RETURNS TABLE (task text, outcome text, processed integer)` |
| **Owner, security** | owned by the migrator; `SECURITY DEFINER`; fixed `search_path`; `PUBLIC` revoked |
| **The single caller** | **`jobs.run_scheduled_task`** (itself a migrator-owned definer function), and nothing else |
| **Grant path** | **none to any role.** The caller is migrator-owned, so the owner's implicit privilege is the only one; `proacl` holds the owner entry and nothing else. **No runtime role (platform, payments, API, read-only, operator) holds `EXECUTE` on `kyc.run_scheduled` or on any other `kyc` function that is not one of the API's own session functions (§20.2).** P12 asks P15's matrix for exactly this row: owner path only |
| **Allowed `p_task` values** | exactly `recheck_usage` and `release_stale_reviews`, selected by a static `CASE` in the body (no dynamic SQL, no caller-supplied function name); any other value raises |
| **Internal functions it calls** | `kyc.recheck_usage(p_batch integer)` and `kyc.release_stale_reviews(p_batch integer)`, both owned by the migrator and executable by no role |
| **What it returns (only what scheduling needs)** | the task name, a coded outcome (`ok`, `mismatch_found`, `error`) and a **count** of rows processed. **No merchant id, amount, request id or name.** A mismatch is reported to people through the P12 event `ops.kyc_usage.mismatch_found.v1` (§19.1), enqueued inside, not through this return value |
| **Data read** | `kyc.usage`, `kyc.reservations`, `kyc.requests` (aggregates and ids, inside the function) |
| **State changed** | `release_stale_reviews`: returns an idle review to the queue; `recheck_usage`: none (alerts only) |
| **Lock categories** | 22, then 27 on a mismatch (§5.1) |
| **Tests** | the platform runtime, payments runtime, API role, read-only role, operator, a fresh role and `PUBLIC` each get `permission denied` calling `kyc.run_scheduled`, `kyc.recheck_usage` and `kyc.release_stale_reviews` directly and through `SET ROLE`; `jobs.run_scheduled_task('kyc.run_scheduled'…)` succeeds for a claimed lease and raises for no lease or a wrong token; an unlisted `p_task` raises; the return carries no identifiers (a column-set test); a catalogue test (`proacl` owner only, `prosecdef`, owner, `search_path`); a planted usage mismatch returns `mismatch_found` and enqueues one event, once |

### 20.3 Orchestration of P11's and P6's scheduled work (X-07; P11's plan `20fdc0d` §25.1)

**Orchestration is P12's; the financial logic is not.** P12's scheduler decides *when to call*; **P11 decides what is due, calculates it and posts it.** P12 reads and writes no P11 table. P11 reaches nothing of P12's.

**The actual P11 entry points, now in the scheduler's allow-list** (names, signatures and security are P11's, copied from its §25.1; owner the migrator, `SECURITY DEFINER`, `PUBLIC` revoked, **no runtime role has `EXECUTE`**; P12's definer entry point calls them on the owner path):

| P11 function | Signature (P11's) | What the scheduler does with it |
|---|---|---|
| `investments.list_due_maturities` | `(p_limit integer DEFAULT 100) RETURNS TABLE(investment_id uuid)`; read-only, no lock held; names no merchant, customer or amount | `jobs.run_scheduled_task('investments.list_due_maturities', lease, p_batch)` returns up to `p_batch` ids (capped at 500, default P11's 100), oldest first |
| `investments.mature_investment` | `(p_investment_id uuid) RETURNS TABLE(outcome text, entry_id uuid)`; matures **one** investment in its own transaction; `outcome` is `ok`, `already_matured`, `not_due`, `not_found` or **`deferred_restricted`** | `jobs.run_scheduled_task('investments.mature_investment', lease, 1, p_subject_id := <id>)`, **one call per id, each its own transaction** |

**The shape this forces on `jobs.run_scheduled_task`** (this supersedes its earlier signature in §20.2): `jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL) RETURNS TABLE (outcome text, subject_id uuid, processed integer)`. A list task returns one row per id; a per-subject task takes `p_subject_id` and returns its coded outcome; a batch task returns a count. It must **never loop `mature_investment` inside one call**: P11's footprint ends at category 15 and a batch in one transaction would hold the first investment's row (21) while taking the next one's projections (14), which breaks the ascending order. The worker therefore issues the list call, then one separate call per id.

**Retry, doubled run and lease** (P12's side; P11's own idempotency is the real protection):

- **The scheduler row** `investments.maturity` is claimed with `jobs.claim_schedule` (a lease of 15 minutes); only the holder of the token may call `run_scheduled_task` for it. A call with an effect starts only if it can end before the lease (a 30-second timeout per call, P9-R3), and at most 100 investments are matured per lease.
- **Cadence:** the first run after WAT midnight (the date from `util.wat_date()`), then hourly until a run lists nothing, so an interrupted day completes the same day. P11 asks "at least once per WAT day; more often is harmless".
- **Outcomes:** `ok` and `already_matured` are success; `not_due` is success (it will be listed again when due); **`deferred_restricted` is a successful deferral** (P11's fifth outcome, register §17.2: the business is restricted, the investment stays `active` and is listed again by the next run after the lift; it is counted, not retried in a loop and never a finding); `not_found` is a **finding** (a coded log line and a count in the run record), never a retry loop; a timeout or error leaves the investment `active` for the next run (P11: the transaction rolled back).
- **Late run** (the scheduler was down for days): the list returns everything overdue and each posts its stored amount once.
- **Doubled run** (a lease that expired mid-run, two workers, a retry after a timeout): the second call finds `status <> 'active'`, returns `already_matured` and writes nothing; a concurrent call on the same row skips or waits and then no-ops. P12 adds no deduplication of its own here and **does not rely on the lease for correctness**, only for avoiding wasted calls.
- **The run record** (which run, when, counts of each outcome, never ids) is P12's, written in its own transaction **after** P11's returns, through `jobs.record_schedule_run`.

**P11's requests R1 to R6, answered:** **R1 accepted** (list, then one `mature_investment` per id, each its own transaction, at least once per WAT day). **R2 accepted** (P12 owns retry, backoff and the run record; `already_matured` and `not_due` are success; `not_found` is a finding). **R3 accepted** (P12 reaches P11 only through these two functions; no runtime grant on any P11 table or function). **R4 not accepted now and not asked of P11**: no due or overdue reminder is designed; if wanted, P11 designs a read entry point and an event as a reviewed change (candidate `loans.list_overdue_for_notice`, ids only) and P12 then adds a scheduler row and a registry row. **R5 accepted** (P11 stays off the producer list). **R6 done** (§4.2 and §19.2 corrected).

**Maturity is S8 (register §16.2).** It moves money for a business's customers, so it is a business-effect scheduled job, **deferred while the business is restricted**; P11's transaction takes `FOR SHARE` on the restriction row (category 23) **after its category-21 locks and before any enqueue**, and P11 states that footprint (21, then 23) with P10's table listing it. P12's scheduler adds no restriction check of its own: the function does, and a deferred investment is listed again by the next run. The allow-list row (§20.5) records the class.

**Which runtime triggers it** is P15's decision (§20.4 item 3): the entry point is runtime-agnostic, and a runtime that holds only `EXECUTE` on `jobs.run_scheduled_task` can start a ledger-posting definer chain, which is a privilege decision, not an accident.

**Verification (register §19.3):** one representation, in §20.5: the task `loans.verify_balances`, scheduled once per WAT day, disabled until the dependencies named in its row are approved. `ledger.verify_projections` is not a task.

**P11 must name, for the matrix and the allow-list:** nothing further for maturity (names, signatures, security, caller, grant path, footprint and tests are in its §26.2, the table P11 handed to P15 and P12; **P12 confirms the two scheduler-path rows and confirms `mature_now` is the API role's, which the scheduler never calls**); for any reminder, the event, its envelope, its dedupe key, its sequence rule and the read entry point.

### 20.4 What P15 must decide about the platform runtime identity (register §14, priority 7)

**Decided (register §19):** the role names are `alphakolect_worker` (payments: the Paystack API key only), `alphakolect_platform` (database, mail, storage) and `alphakolect_core_jobs` (database only); the API stays `alphakolect_app`; `alphakolect_operator` and `alphakolect_monitor` are proposed names until confirmed. **The platform runtime never runs `jobs.run_scheduled_task`.** P12 grants nothing until P15's matrix is approved, and the grants are then written against these names. The list below is what P15 still decides, with P12's recommendation:

| # | Decision for P15 | P12's recommendation |
|---|---|---|
| 1 | ~~The role's name~~ **Decided:** `alphakolect_platform` (relay, mail, storage) and `alphakolect_core_jobs` (scheduler). Still P15's: whether documents are later split from the relay onto their own identity | one platform role until document features are on; split then if the matrix would otherwise give the mail runtime the storage key |
| 2 | **Credentials per runtime:** the mail provider key, the storage key (and whether the same runtime holds both), the SMTP stand-in outside production, the logging sink for the sent-key line | the mail key only on the relay and delivery runtime; the storage key only on the documents runtime; never the API's keys |
| 3 | **Decided in the register (§17.2):** `jobs.run_scheduled_task` and every task that can post money or purge data run in the **core-jobs runtime** (database only); the relay and mail runtime cannot start a financial scheduled task (§20.6). P15 confirms in its matrix (J5 to J7) | adopted |
| 4 | **The exact grant list**, from §20.2: `jobs.claim_events`, `record_event_dispatched`, `claim_deliveries`, `record_delivery_result`, `claim_schedule`, `record_schedule_run`, `run_scheduled_task`, `claim_document_work`, `record_document_work`, `resolve_recipients`, `relay_state`; nothing in `payments`, `ledger`, `kyc`, `support`, `documents`, `notifications`, `identity`, `tenancy` directly | adopt exactly that list, and the negative tests of §20 and §20.2 |
| 5 | **The operator role** for `jobs.relay_hold`, `relay_release` and `reconcile_after_restore`, distinct from the migrator, and the **monitor** counts-only function (`jobs.relay_health`) with its narrow role | the register's decision (§14.3): a narrow operator role; the migrator for migrations only |
| 6 | **Provisioning and rotation** of the role and each credential in every environment; the startup identity check that makes the runtime refuse to start if its database role holds excess privilege | a per-role check that rejects excess, not only confirms sufficiency (P-22, register D-07) |
| 7 | **Egress:** the relay to the email provider only; the documents runtime to the object store only | allow-listed destinations |
| 8 | **Replicas and release order:** P12's passes are safe with several replicas (leases, unique keys); zero replicas stops delivery, validation, expiry and the scheduler | alert on the lag counts P12 emits; no stop-then-start constraint from P12 |
| 9 | **Restore and replay (D-10):** the procedure that holds the relay (`jobs.relay_hold`), restores, supplies the sent-key list from **logs and the provider's log held outside the database**, runs `reconcile_after_restore`, and releases; the **retention of the sent-key log lines** must be at least the longest restore window | P15 writes it; P14 validates it with a restore test |
| 10 | **The webhook secret** for the email provider's delivery events: held by the API runtime, not the worker | API runtime only |
| 11 | **Pooler:** none in the first release (register §14.3); P12's claim functions use `SKIP LOCKED` and session-level behaviour that a statement pooler would break | assert no pooler in the deployment check |

### 20.5 The scheduler's allow-list table (register §16.2 rulings 1, 2, 4, 5)

**`jobs.run_scheduled_task` runs only tasks that are rows of an allow-list table, `jobs.task_catalog`, which changes only by reviewed migration.** The table is data the dispatcher reads; the call itself is still a static `CASE` in the function body (no dynamic SQL, no caller-supplied function name), and **a test fails if the `CASE` arms and the table rows differ in either direction** (a task with no row is refused; a row with no arm is refused and flagged). P15's validator checks the table. The caller supplies only `p_task`, the lease token, a batch size and, for a per-subject task, one subject id: it can never supply a predicate, a row list or a function name.

**Columns:** `task` (primary key), `internal_function` (schema-qualified, informational), `kind` (`read`, `state_change`, `destructive`), `destructive` (boolean), `max_per_run` (the bound; the dispatcher uses `least(p_batch, max_per_run)`), `gate` (what must hold for a destructive or money-moving run), `restriction_class` (the suspension category, §22.1), `owner`, `enabled`. **Every destructive row** must state its bound, the selection predicate **inside the internal function**, that its deletions are **counted** in the run record (`jobs.record_schedule_run`), and its gate; a destructive row with no bound, no gate or no count is refused by the migration's check constraint.

**Gates every destructive task shares:** (a) a bound per run and a count recorded; (b) the rows to act on are chosen by the function from state and age (never by the caller); (c) it runs only while `jobs.relay_state` is `running` where it touches outbox or dedupe rows (a restore in progress, §21, blocks it); (d) it holds the claimed schedule lease; (e) a run that reaches its bound reports `bound_reached` and is rerun by the schedule, never by raising the bound; (f) `enabled` changes only by migration.

| Task | Internal function | Kind | Bound per run | What gates it | Restriction class | Enabled |
|---|---|---|---|---|---|---|
| `jobs.purge_terminal` | `jobs.purge_terminal(p_batch)` | **destructive** | 5,000 rows per table | only rows in a **terminal** state older than D11 (outbox and deliveries 30 days, poison rows 90, in-app 90 after read or 180 unread); never a pending, claimed or held row; relay `running`; counted | none (system data) | yes |
| `jobs.purge_dedupe_keys` | `jobs.purge_dedupe_keys(p_batch)` | **destructive** | 5,000 rows | only keys older than their `dedupe_ttl` (default 400 days); never within it; relay `running` (a restore in progress, §21, blocks it); counted | none | yes |
| `documents.expire_uploads` | `documents.expire_uploads(p_batch)` | **destructive** (marks rows `expiring`; the platform runtime then deletes the quarantine object, §20.6 item 2) | 500 rows | only `pending_upload` or `uploaded` rows older than 1 hour; never `available`; the row becomes `expired` **only after the object deletion is confirmed** by the platform runtime (§4.4); counted | none | yes, once documents exist |
| `kyc.recheck_usage` | `kyc.recheck_usage(p_batch)`, through `kyc.run_scheduled` | read | one business per call; 500 businesses per run | none needed (alerts only) | none | `false` until KYC exists |
| `kyc.release_stale_reviews` | `kyc.release_stale_reviews(p_batch)`, through `kyc.run_scheduled` | state change | 500 reviews | only reviews idle over 24 h; returns them to the queue; never decides one | none | `false` until KYC exists |
| `support.close_resolved` | `support.close_resolved(p_batch)` | state change | 1,000 tickets | only tickets `resolved` for 14 WAT days (`util.wat_date`); never reopens | none | yes, once support exists |
| `support.fan_out_announcement` | `support.fan_out_announcement(p_announcement_id, p_batch)` | state change (enqueues events) | 500 businesses per call | the announcement is published and unexpired; one event per business (a duplicate key makes a rerun a no-op) | none | yes, once announcements exist |
| `jobs.purge_reminder_state` | `jobs.purge_reminder_state()` | read | one row set | reads P5's purge request and handover rows; edits nothing; **the audit purge itself is not a task** | none | yes |
| `investments.list_due_maturities` | `investments.list_due_maturities(p_limit integer DEFAULT 100)` (P11) | read | `p_limit` capped at 500 | read-only; returns ids only | S8 | when P15's matrix lists it |
| `investments.mature_investment` | `investments.mature_investment(p_investment_id uuid)` (P11) | **state change, money-moving** | one id per call, at most 100 per lease | **the id must be one that `list_due_maturities` returned under this same lease** (recorded in `jobs.schedule_run_subjects`, so a compromised runtime cannot mature an arbitrary investment); P11's function itself matures only an `active` investment already due, once; the schedule lease is held | **S8: deferred while the business is restricted**; the transaction takes `FOR SHARE` on the restriction row (category 23) **after P11's category-21 locks and before any enqueue** (P11 states the footprint, P10's table lists it) | when P15's matrix lists it and P10's restriction table is published |
| `loans.verify_balances` | `loans.verify_balances() RETURNS TABLE(check_id uuid, invariant text, differences integer)` (P11 `3993566`): one row per invariant L-1 to L-6, counts only | **state change (mutating)**: P11 writes its own `loans.balance_checks` and `loans.balance_findings` | one call per run, at most one check per WAT day (a missed run is picked up late) | the schedule lease is held; P11's function holds no projection lock and enqueues nothing; **P12's run record holds counts per invariant only** (never an id, a name or an amount; `check_id` is not shown to anyone through P12); a non-zero total raises `ops.verification.mismatch_found.v1` in P12's own later transaction. **Finding detail stays in P11's protected functions** (below) | S7: continue while restricted (P11's classification, P10's table) | `false` until **all** of: (a) the reviewer approves P11's function and its operator and platform-staff reads (§29.1, §29.9); (b) P15's matrix lists the definer-only scheduler path for `alphakolect_core_jobs` and is approved; (c) P10's restriction table carries the S7 classification; (d) P11's migration is merged on the integration base; (e) the owner approves the `platform.loans.audit` permission wording (needed for the detail read, not for the check itself: the check may be enabled without it, the detail read may not) |

**Not in the table, by design:** the audit purge (an operator command bound to the operator's machine, §4.7); the relay's claims and records (they are `jobs` entry points, not scheduled tasks); any task the runtime could name freely.

**One representation (register §19.3).** The eleven rows above are the **only** list: the `CASE` arms in `jobs.run_scheduled_task`, the rows of `jobs.task_catalog` and the dispatcher cell of §20.2 name exactly these eleven, and a test fails if any of the three differs from the others in either direction. **`ledger.verify_projections` is not a task**: it has no row and no arm; it is added by a reviewed migration only if P6 offers a counts-only definer entry and the register rules on it. **Finding detail is P11's:** `loans.read_balance_checks` and `loans.read_balance_findings` (operator: counts, invariant codes and an opaque `finding_ref` only) and `loans.read_balance_finding_detail` (platform staff, the proposed permission `platform.loans.audit`, whose wording the owner approves, audited as a sensitive read). P12 calls none of them and stores none of their content.

**Rulings answered here.** (1) **Both** P11 functions are named: `investments.list_due_maturities` and `investments.mature_investment` appear as separate rows above and in §20.3. (2) `loans.verify_balances` is scheduler-called through `jobs.run_scheduled_task` (P12 orchestrates, P11 owns the logic); **P11's plan at `99f42a4` still says "operator-only, not a P12 task" in several places, and P11 is correcting it**: until that lands this row stays disabled and §19.7 and §20.3 follow the parent's ruling. (3) **Requeue has one path:** `jobs.requeue_delivery(p_delivery_id uuid)`, an API-role platform-staff function behind `platform.notifications.operate`, audited (§6.1); **P12 defines no operator requeue function**, so P15 removes `requeue` from the operator's list. The operator's P12 functions are exactly `jobs.relay_hold`, `jobs.relay_release` and `jobs.reconcile_after_restore`. (5) Maturity is **S8**, defer while restricted, with the share lock on the restriction row as stated; P12's scheduler does not add the check, P11's function does, and a restricted business's maturity simply returns the outcome P11 defines and is listed again by the next run.

**Tests (CI):** every `CASE` arm has a row and every row an arm; a task with no row is refused; each destructive row has a bound, a gate and a count (the check constraint rejects one without); `least(p_batch, max_per_run)` is applied (a request for more is cut); a purge stops at its bound and reports `bound_reached`; a purge touching outbox or dedupe rows refuses while the relay is held; a purge deletes **only** terminal or expired rows (a live-row-untouched test with planted pending, claimed and held rows); `mature_investment` with an id not in the lease's listed set is refused; the runtime cannot change the table (no privilege) and no function can name a task absent from it.

### 20.6 Three runtimes (register §17.2; supersedes the single "platform runtime" in §20 to §20.4 where they differ)

**Decision adopted and the names decided (register §17.2 and §19):** **three runtimes**, one reviewed worker image configured three ways, each with its own database role and credentials: **payments = `alphakolect_worker`**, **platform = `alphakolect_platform`**, **core jobs = `alphakolect_core_jobs`**; the API stays `alphakolect_app`; `alphakolect_operator` and `alphakolect_monitor` are proposed names until confirmed. The platform runtime never runs `jobs.run_scheduled_task`. **P12 grants nothing until P15's matrix is approved**; the grants in the tables below are written against these names.

| Runtime | Credentials | P12's entry points it may execute (and nothing else of P12's) |
|---|---|---|
| **Payments** (`alphakolect_worker`) | database (its role); the Paystack key; no mail, no storage | **none** (P12 gives it no function; it reaches the limit functions only through P9's definer functions, §20.1) |
| **Platform** (`alphakolect_platform`: relay, mail, storage) | database (its role); the mail credential; the storage credential for document byte work | `jobs.claim_events`, `jobs.record_event_dispatched`, `jobs.claim_deliveries`, `jobs.record_delivery_result`, `jobs.resolve_recipients`, `jobs.relay_state`, `jobs.claim_document_work`, `jobs.record_document_work` |
| **Core jobs** (`alphakolect_core_jobs`; database only: billing, investment maturity, loan verification, retention purges, KYC scheduling) | **database only**: no Paystack key, no mail, no storage, no API secret | `jobs.claim_schedule`, `jobs.record_schedule_run`, **`jobs.run_scheduled_task`**; and P10's billing entry points as P10 and P15 state them |

**What follows, and what changes in P12's earlier tables:**

1. **`jobs.run_scheduled_task`, `jobs.claim_schedule` and `jobs.record_schedule_run` move to the core-jobs runtime** (P15's J5 to J7). **Every task that can post money or purge data runs there:** `investments.mature_investment`, `loans.verify_balances`, `jobs.purge_terminal`, `jobs.purge_dedupe_keys`, `kyc.run_scheduled`, `support.close_resolved`, `support.fan_out_announcement`, `jobs.purge_reminder_state`, and `documents.expire_uploads` (the database part only; see 2). **The relay and mail runtime cannot start any scheduled task**, financial or destructive: it holds no `EXECUTE` on `jobs.run_scheduled_task`, and the core-jobs runtime holds no mail or storage credential.
2. **Document object deletion stays on the platform runtime** because it needs the storage key. `documents.expire_uploads` therefore **only marks rows `expiring` in the database** (core jobs, bounded and counted as §20.5 states); the platform runtime then deletes the quarantine object through `jobs.claim_document_work('erase')` and records the result through `jobs.record_document_work`, and the row becomes `expired` **only after the object deletion is confirmed** (§4.4). Neither runtime alone can delete a row's object and mark it gone.
3. **The two runtimes never need each other's credentials.** The relay never starts a posting; the scheduler never sends mail. A mismatch raised by a core-jobs task (`ops.verification.mismatch_found.v1`, `ops.kyc_usage.mismatch_found.v1`, the purge reminder) is **enqueued into the outbox by the task's own function** and delivered by the platform runtime like any event: the core-jobs runtime sends nothing.
4. **Configuration.** The worker image started as core jobs has **no `MAIL_*` or `STORAGE_*` variables** and refuses to start if either is present; started as platform it has no `PAYSTACK_*` variable and refuses if one is present (§6.4's refuse-to-boot rule, per runtime). The operator's functions (`relay_hold`, `relay_release`, `reconcile_after_restore`) stay with the operator role, not a runtime.
5. **Tests (CI, once the roles exist):** each runtime's role may call exactly its row and is denied every other P12 function directly and through `SET ROLE`; the platform role cannot call `jobs.run_scheduled_task`, `jobs.claim_schedule` or `jobs.record_schedule_run`; the core-jobs role cannot call any relay, delivery or document function; the payments role holds none; the startup check of item 4 refuses a wrong environment for each runtime.

### 20.7 API-role function names for P15's matrix (row 2, "MISSING")

P15's matrix lists the API role's P12 functions as missing. These are P12's **proposed names**; parameter lists are fixed in each migration commit. All are `SECURITY DEFINER`, migrator-owned, `PUBLIC` revoked, take the session, re-validate it and call `assert_authority`; granted to `alphakolect_app` only; none to any worker runtime.

| Family | Functions (schema-qualified) |
|---|---|
| Notifications | `notifications.list_notifications`, `notifications.unread_count`, `notifications.mark_read`, `notifications.mark_all_read`; the email delivery webhook's `notifications.record_provider_event` (called after the API verified the signature) |
| Documents | `documents.request_upload`, `documents.complete_upload`, `documents.issue_access`, `documents.get_document` |
| KYC, business | `kyc.policy_status`, `kyc.create_request`, `kyc.update_request`, `kyc.submit_request`, `kyc.withdraw_request` |
| KYC, platform | `kyc.list_requests`, `kyc.claim_request`, `kyc.approve_request`, `kyc.reject_request`, `kyc.request_information`, `kyc.list_tiers`, `kyc.set_tier`, `kyc.clear_flag` |
| Support, business | `support.open_ticket`, `support.add_message`, `support.list_tickets`, `support.get_ticket` |
| Support, platform | `support.list_staff_tickets`, `support.assign_ticket`, `support.set_status`, `support.add_internal_note`, `support.publish_announcement`, `support.update_announcement`, `support.list_announcements`, `support.set_faq`, `support.list_faqs` |
| Operations | `jobs.relay_health` (a counts-only function; **P12 proposes it also as the monitor role's function**, P15's row 12), `jobs.requeue_delivery` |

**Current contract, not the older one.** P15's matrix reads P12 at `06840f2` and P10's registry at `3cc3f91` for `jobs.enqueue_event` (its §4C). The current contract is §6.5 of this plan (strict duplicate policy, a trusted subject row, the dense sequence, and the name without the version), at this plan's head. P15's row 3 still says the scheduler allow-list is a static `CASE`: it is now the reviewed-migration table `jobs.task_catalog` with a CASE-versus-rows test, destructive bounds, gates and a recorded count (§20.5).

### 20.8 The function manifest

`docs/architecture/P12_FUNCTION_MANIFEST.md` is P12's **single list of every database function it defines** (73): exact proposed signature and return, owner, security context, caller, role and grant path, data read, state changed, lock categories and tests, with each role's executable set computed from the rows. **Where a parameter list or return shape elsewhere in this plan differs, the manifest governs**; behaviour stays here. It answers P15's matrix rows that read MISSING for P12 (the API role's functions, the identity arguments, the monitor function), and it replaces the older P12 rows P15 read at `06840f2` and `77f91f1`. P15's row 14 still cites a disabled `ledger.verify_projections` row in P12's catalog: that row no longer exists (§20.5).

## 21. Durable deduplication, and a restore that must not replay sent mail (revision 3, decision D-10)

**Position.** The outbox is **safe at-least-once with durable deduplication**. It never promises exactly-once. P12 owns durable event and delivery deduplication and states where it happens and how long its state lives. P15 owns the restore and replay procedure and never replays pending rows blindly. P14 validates duplicate delivery after a restore.

### 21.1 Where deduplication happens, and how long it lives

| Layer | Where | Key | Lives for |
|---|---|---|---|
| Event | `jobs.enqueue_event` uses the tenant/platform namespace and durable key contract in §12.1.2 | the producer’s business-fact key (§17 C1, §19) | Terminal outbox rows are eligible after 30 days. The independent dedupe record keeps the original event ID and canonical equality evidence through its policy TTL. |
| Delivery | unique `(event_id, rule_id, recipient)` in `notifications.deliveries` | event, rule, recipient | the delivery row's life (30 days after terminal) |
| Provider | the **delivery id** sent as the provider's idempotency key where the provider offers one (A1), and as a tag, with a hash of the dedupe key | delivery id | the provider's own window (unknown until chosen; the plan assumes no more than a day) |
| Relay claim | lease and the unique delivery key | row | the lease |

A producer's retry after the event row is purged but inside `dedupe_ttl` finds the dedupe key and **creates nothing**; it is told the event was already seen. After `dedupe_ttl` an identical key is a new fact by definition.

### 21.2 What a restore does to this

A restore to time T returns the database to a state in which mail sent after T looks unsent: the events and deliveries are `pending` again, and the dedupe keys written after T are gone, so upstream retries would enqueue them anew. **Three controls, none of which relies on the restored state being right:**

1. **J02-E1 · Restore and lease fencing (§12.1.2).** P15 isolates old workers before restore. Keep the relay held and establish a fresh epoch greater than every previously issued epoch using evidence outside the restored snapshot. If freshness cannot be established, remain held. Preserve `created_epoch` and invalidate every prior lease. Step 3 must classify restored work before authorized release at the reconciled epoch. Only cleared pending work may be reclaimed under a fresh token while running. Sent or quarantined work stays excluded even after release.
2. **An outside record of what was sent.** For every provider send the worker emits one structured log line with the delivery id, the template id and a **hash of the dedupe key and of the recipient** (no address, no body), and tags the provider message the same way. Logs and the provider's send log are **outside the database** and survive a restore.
3. **Reconciliation before release.** P12 provides `jobs.reconcile_after_restore(restored_to T, sent_keys)`: given the keys sent after T (from the log lines or the provider's log), it inserts the missing dedupe keys, marks the matching deliveries `sent` with `restored_reconciled`, and for deliveries it cannot match applies each template's policy: `retry` templates are released (a duplicate reset link is harmless), `hold` templates (anything stating money) stay held for a person, and any delivery past its `max_age` is dropped as expired. Only then does P15's procedure set `running`.

If neither the logs nor the provider can say what was sent after T (a gap), the procedure releases only `retry` templates that are inside `max_age` and holds the rest. P15 writes the procedure; P12 supplies the hold, the epoch, the function, the log line and the policy per template; **P14 validates** it with a restore test that sends mail, restores to before it, and asserts no second send of a `hold` template and no second send of any template whose key was reconciled.

### 21.3 Tests P12 provides (all in CI, synthetic)

**J02-E1 acceptance.** Restore 500 epoch-4 events into held epoch 5. Assert zero claims while held. Reconcile 20 as sent, quarantine 10 unresolved and clear 470 due unsent events. After release, concurrent bounded claims must cover exactly those 470 distinct IDs once before expiry. Verify unchanged creation epochs, epoch-5 leases and rejection of old tokens even before their original expiry. Simulate recovery decisions in the owner harness and repeat with external evidence during delivery acceptance.

**J02-E1 rehearsal · passed locally against the scenario at `53e25b6a`.** In a network-isolated PostgreSQL 16.15 container, the owner fixture dumped 500 epoch-4 rows with unexpired leases and restored them into a second database. It used a file outside the database to advance the held relay to epoch 5. The held claim returned zero. The fixture marked 20 rows sent and quarantined 10 before release.

Six overlapping transactions using `FOR NO KEY UPDATE SKIP LOCKED` claimed 100, 100, 100, 100, 70 and 0 rows. All 470 eligible IDs received distinct fresh epoch-5 tokens. All 500 creation epochs remained 4. An immediate repeat claimed zero. Old tokens completed zero rows both before and after reclaim despite unexpired leases. One valid completion succeeded once and its duplicate failed.

The final run exited successfully after shell line-ending fixes. This synthetic harness did not exercise installed J-02 functions, independent epoch storage or external delivery records. Repeat against the approved schema and reconcile external sent keys before delivery acceptance. Independent review and P-25 remain open.

Replay of the same key within and beyond the event row's retention; purge then retry inside `dedupe_ttl` creates nothing; delivery uniqueness under double dispatch; a simulated restore (truncate rows newer than T, bump the epoch) with the relay refusing to claim while held; reconciliation from a supplied list of sent keys; the `retry` and `hold` policies after a gap; a log-capture test that the sent-key line carries hashes and ids only.

### 21.4 Limits stated

Exact-once delivery to a person is not achievable without the provider's help. The worst case after a restore with an unreadable provider log is one duplicate of a `retry` template, never a duplicate or a late `hold` template. `dedupe_ttl` is a cost and a risk trade-off the reviewer may change.


## 22. Suspension classification and the pin policy (revision 3, decisions D-05 and §5 of the register)

### 22.1 Suspension (D-05, O-1; reworded for CF-18)

**Where the state lives (register §8.3, for the reviewer's confirmation).** There is **one authoritative business restriction state**, in the tenancy domain that owns the merchant's status (P4, `tenancy.set_merchant_status`), evaluated through the authorization path P5 owns (`tenancy.assert_authority`) and enforced by every domain through that path. A restriction is a record, not one Boolean. P10 originates *billing* restrictions and, under the project lead's assignment, builds the record and the `assert_authority` change as reviewed forward migrations (register §9.4, CF-19). **P12 does not own suspension, keeps no copy and caches none:** nothing in `jobs`, `notifications`, `documents`, `kyc` or `support` stores a restricted flag. An operation with no classification is **refused** (fail closed); queued operations are re-checked when they run; in-flight transactions complete.

**What is in force for a billing-restricted business, and what is not.** Only two things are in force today: **the owner's Q13 scope** (a billing-suspended business sees the Subscription page, its invoices and its wallet details, and nothing else) **and S11a** (the suspension and restore notices). **S11b is not in force until the owner answers** (register §9.3, §10.5): support, announcements, invoice documents and identity review. The earlier sentence that a restricted business "may still read history, contact support, receive system notices and finish an identity review" is **withdrawn**: it described what the operation-category table might allow, not what the owner has approved. Nothing P12 builds assumes S11b.

**P12's part.** P12 adds no `x-while-suspended` marking now and treats an unmarked operation as unclassified, not permitted. P10 publishes the operation-category table; P12 classifies its operations in one small commit **after it is approved**. Until then, and **until the owner answers S11b**, the safe reading for a billing-restricted business is:

| P12 operation | In force today (Q13 + S11a) | Not in force until S11b is answered |
|---|---|---|
| Receiving the suspension and restore notices (in-app row and email, §19.3) | **yes**: S11a. Whether reading the notification list is how a restricted business sees the notice is a question to P10 (the notice is also on the Subscription page) | the rest of the notification list |
| Support: open, reply, read | no | **S11b** |
| Documents: upload, signed read (including invoice documents) | no | **S11b** (invoice documents) |
| KYC: read tier, submit a request | no | S11b (identity review) |
| Announcements and FAQs, read | no | **S11b** |
| Delivery of the suspension notice by the relay | a **job**, not a user operation: it must run for a restricted business; the relay reads no tenant state, and the re-check at run time is of the recipient's category through P5's path, not a P12 copy | |
| Limit calls (§18) | not a business operation; they follow the payment operation's classification | |
| Platform-staff operations | not subject to a business's restriction; the table confirms | |

The owner decides S11b; **nothing is inferred** (standing rule). P10 prepares that owner form with the narrow option, the suspension notice only, as the default until it is answered.

### 22.2 Pins (register §5, CF-13, X-20 and the pin register), by path and last-change commit

**Historical snapshot.** See [§12.1.1](#1211-batch-1-review-baseline-and-dependency-evidence) for the current Batch 1 comparison base, dependency pins and lock-order evidence.

**The register is `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`** (P9 `598c93b`; last change `274db8959f9d820aaf04b6ea4861220ed2d7d614`, generated by the parent from `git log -1 --format=%H -- <path>` on each branch). This plan cites it and records here only what P12 relies on, **re-read from `git log` at the heads below**, not copied. Heads read on 4 December 2026: P9 `598c93b`, P10 `a750de6`, P11 `21034bd`, P15 `2375fe1`. Only the parts named in each row were read. **P12's own tree is `main` at `031e4db` plus this lane's documents**; each row says whether the path is **present or absent in this branch**. Nothing is rebased and no branch structure changes. P12 re-pins to these heads on the parent's instruction of 4 December; **whether the reviewer has seen them is not known to this lane.**

| Path (head read) | Full last-change hash | In this branch | Relied on | Class |
|---|---|---|---|---|
| `apps/api/src/worker.ts`, `apps/api/src/platform/email.ts`, `packages/db/test/support/lock-analysis.ts`, `packages/db/sql/bootstrap/roles.sql`, `apps/api/src/modules/audit/purge-host.ts` (`main` `031e4db`) | `d7a37afe9f566dad4cfa47bc319dc43650a3fcff`; `225132e3a7b37098b36228513ba0ae5754ce0e8d`; `426fc437e9257c3b1ed528c06aab9e498016e5e9` (both test and roles files); `29352608a55bea3362e4b9fe32b53b42afa8aab7` | **present** | the worker entry point, the email port, the lock guard and roles, the purge's host binding | implementation-required (the first two, the guard) / planning-only (purge) |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` (P9 `598c93b`) | `5eabaa46bd1247e12aeeacdcef1b51d8d790ccc9` | **absent** | D-01 to D-11, §10 to §15 (§15: option B, the S5 share lock in category 23, the validator, no pooler) | planning-only |
| `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` (P9 `598c93b`) | `274db8959f9d820aaf04b6ea4861220ed2d7d614` |
| `docs/architecture/CROSS_PHASE_INTEGRATION_PLAN.md` (P9 `598c93b`) | `e4d89678d1380162dcd75538e5f05a313c172c8c` | **absent** | the waves; the outbox as a wave-1 foundation (§12.1) | planning-only | **absent** | the register itself | planning-only |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` (P9 `598c93b`) | `becd9c44de762e4e1ecca7c3d342611ff2f8ff98` | **absent** | the hook (`planned`), typed refusals, tests P9 owns | planning-only until `available` |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` (P9 `598c93b`) | `a06e5f633bb36ed54fbf411dcd80262cd8cb1b83` | **absent** | the cross-phase ownership contract | planning-only |
| `packages/db/prisma/migrations/20261130000100_payments_gross_and_fee/migration.sql` and `packages/db/test/support/lock-plan.ts` (P9 `598c93b`) | `3c34f501147cdb2505a4b75cf56962f3774989e3` | **absent** | Option B's functions and footprints (§18.9) | planning-only; implementation-required for the limit hook |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` (P10 `a750de6`) | `8b4efb107d869d0dca8ddac36439e64346ad333a` | **absent** | `util.wat_date` and `util.wat_midnight` (§23.12, step 0a); the restriction record; the footprint `14, 18, 19, 23, 27` | planning-only; the WAT functions implementation-required |
| `docs/architecture/BILLING_EVENT_REGISTRY.md` (P10 `a750de6`) | `2aa2e7b1e4fde55dd2d02e2bda74098bb30b8c3f` | **absent** | the eight events and the envelope (§19.3, §19.6) | planning-only |
| `docs/architecture/SUSPENSION_SEMANTICS.md` (P10 `a750de6`) | `a750de6d22bb839c5cf6ff5e6b9cee8f98082dda` | **absent** | S11a and S11b (§22.1) | planning-only |
| `docs/architecture/P10_RESTRICTION_COMPATIBILITY.md` (P10 `a750de6`) | `697096fcd90e78b7791be45a241f61bb6f262c72` | **absent** | the restriction signature and outcome `restricted` (read in outline only) | planning-only |
| `docs/architecture/P10_P9_CONTRACT_REQUESTS.md` (P10 `3cc3f91`) | `96ff04cdf2127bf59a8097b8a7e21bd432cd1b1d` | **absent** | P10's requests of P9 | planning-only |
| `docs/architecture/P11_IMPLEMENTATION_PLAN.md` (P11 `21034bd`) | `21034bd438e13f9ee94a622f552c201b8ae7dcac` | **absent** | §25.1, §26.2, §28.1 and §29 (verify_balances return and the finding reads): `investments.list_due_maturities`, `investments.mature_investment` (scheduler path, definer-only), `investments.mature_now` (API role, not ours), `loans.verify_balances` (scheduler-called, mutating, S7; §28.1); requests R1 to R6; lock categories 20 and 21 | planning-only; implementation-required for the scheduler row |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` (P15 `2375fe1`) | `2375fe199ebefe9c6d434a1b5aec6d60e88cfe97` | **absent** | the runtime identities; the rows P12 gives in §20.1 to §20.4 | planning-only; implementation-required for any grant |
| `docs/architecture/P15_IMPLEMENTATION_PLAN.md` (P15 `2375fe1`) | `563c87978959b37f799c31f26caa2a9ffbc28306` | **absent** | the runtime and deployment assumptions of §16.4 | planning-only |
| P13 and P14 documents | not re-read for this revision; the register lists P13 `4c7dcede588ef31fd1161454a614e23d211d3456` and P14 `9800fb5e4bc42a1fd2d472da39e627105ade0c10` as heads | **absent** | consumers of P12's contracts; producer-consumer validation | planning-only |
| Paystack's written answer on identity | not received | | gates identity collection (§1.1) | gate |

**Discrepancies P12 found in revision 3h** (recorded as found then; the register and the documents have moved since): (1) the pin register's row for `CROSS_PHASE_DECISIONS.md` gives `34328b65ea195818f5df540b3598d2a0fff55f44`, but `git log -1 -- <path>` at P9 `c0cd988` gives `c0cd988…`: the register was generated before §14 was added and its decisions row is stale; (2) the register's P12 row names this lane's earlier head `06840f2`; this plan's current head is stated in the report; (3) `BILLING_EVENT_REGISTRY.md` moved from `8acdb88` to `2aa2e7b` since P12 last read it: the change (read in full) only adds a note that the name argument is the name without the version, and **leaves P10's rank-encoded `sequence` in place** (P10-N9 stays open, §19.6); (4) `P9_CROSS_PHASE_CONTRACT.md` moved from `13f551a` to `a06e5f6` and was **not re-read** in full. **A pin is invalid** if its path changes at a later head in a way that touches what is relied on; P12 is told through the parent.

### 22.3 Revision 3 log

| What changed | Decision |
|---|---|
| P12 no longer edits `create_order` or the credit path; policy contract and contract double (§18); step 12 removed; G8, AC11, Q-R3, §11.2, §16 revised | D-04 |
| Relay grants name no role and are made only after the matrix (§20; §4.1, §5, §16 text revised) | D-02, D-07 |
| Event registry and naming convention, billing rows left to P10 (§19) | D-03 |
| Durable deduplication, its lifetime, and restore without replay (§21); purge-reminder logic owned by P12, transport by P15 (§20) | D-10 |
| Operations listed for suspension classification, none marked (§22.1) | D-05 |
| Pins stated; none moved (§22.2) | register §5 |
| Billing events copied from P10's draft registry with a proposed delivery policy; nine questions to P10 (§19.3, §19.4); P12's own event names changed to P10's two-part form | D-03 |
