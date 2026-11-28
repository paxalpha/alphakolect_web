# P12 implementation plan — platform services

**Status: revision 1 (2026-11-28), a draft for the independent reviewer. No code exists and none starts until the reviewer rules and the project lead authorises implementation. Not approved for production or for any identity collection.**

| | |
|---|---|
| Lane | `docs/architecture/lanes/P12_LANE.md` (orientation only; this plan is the authority for P12) |
| Branch / PR | `feat/p12-platform-services`, draft PR #16, base `main` |
| Base | `main` at `031e4db` (merge of PR #11, P9 on TransactPay, head `10d7243`) |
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
7. ★ **The scheduler for the audit purge** (map §7.2 item 6: "P12, 2026-10-18": `audit:purge` runs monthly on the first working day once a job runner exists, and alerts when a requested copy is awaited or has waited 7 days for the owner's receipt) (§4.7).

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
| G8 | Three lanes edit `payments.create_order`: P9 on Paystack (PR #13), P10 (the subscription reservation, plan P10-14), and P12 (the limit check). | A shared-interface review before any lane integrates (§11.2). |
| G9 | `identity` emails carry raw single-use tokens; an outbox row holding one in clear text would put a credential at rest in a table that is retained and readable by a worker role. | §4.1 R1: encrypt or defer; the identity emails move last. |
