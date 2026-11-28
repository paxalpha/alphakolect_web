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
