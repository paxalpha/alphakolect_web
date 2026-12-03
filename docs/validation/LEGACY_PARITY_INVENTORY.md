# Legacy parity inventory

**Purpose.** For every behaviour of the legacy system, say what became of it in the new one, so that at the end of P14 nothing
was lost by accident. **Status:** first draft, for the independent reviewer. **Pins:** legacy tree
`legacy/current-system/` as on `main` `031e4db`; new system as on `main` `031e4db` (109 operations); lane work on other
branches is named where it matters and is **not** counted as built.

## 1. Method

**The legacy catalogue is the route registrations in `legacy/current-system/backend/server.js`, not swagger** (swagger documents
22 paths; problem P-06). The list was produced by reading the registrations (`app.get|post|put|patch|delete('…')`); it totals
**190**, and the groups below add up to 190. Anyone can reproduce the count:

```
grep -E "^\s*app\.(get|post|put|patch|delete)\(['\"]" legacy/current-system/backend/server.js | wc -l
```

Beyond routes, "behaviour" also means what the legacy system did on a timer, as a side effect, or in the browser. §4 lists
those (billing timer, the signup side effect that provisions a virtual account, client-side permission filtering, and so on).

**Parity is intended behaviour, not bug compatibility.** The inventory's finding list (current-system inventory §D, §G) shows
the legacy system over-crediting wallets, deleting money records, trusting client tenant ids and more. §3 lists each defect
and the test class that must show the new system does **not** reproduce it.

### Dispositions

| Code | Meaning | Validation it needs |
|---|---|---|
| **KEPT** | Same intent, rebuilt in the new architecture | A test of the same user-visible effect (matrix row or journey) |
| **CHANGED** | Intent kept; behaviour changed by a signed rule, an ADR or a security decision | The test of the **new** behaviour, plus the reason recorded here |
| **DROPPED** | Not carried over, with a reason | The reason is accepted by the reviewer; where "absent" is a safety property (e.g. no delete), a test proves absence |
| **DEFERRED** | Belongs to a phase not yet built | Row stays open; becomes KEPT/CHANGED/DROPPED when its phase merges |
| **UNPLACED** | No phase's row in the restructuring map covers it | A decision (plan §8) |

### State at the pin

| Code | Meaning |
|---|---|
| **B** | Built on `main` at `031e4db` (an operation exists in the committed spec) |
| **L** | Written only in a lane's documents or branch, not on `main` |
| **N** | Not built anywhere |

State describes existence, not correctness. Correctness is the matrix's and the integration plan's job.

## 2. The 190 legacy routes, by group

| Legacy group (routes) | What it did | New home | Disposition | State | Notes: what changes, and what must be shown |
|---|---|---|---|---|---|
| `/merchant/*` auth (7: signup, login, forgot-password, resend-otp, verify-otp, change-password, profile) | Merchant sign-up with an emailed OTP (returned in the response), login, password reset | identity (P3): `/auth/signup`, `/auth/email/verify`, `/auth/email/resend`, `/auth/login`, `/auth/password/{forgot,reset,change}`, `/merchant/profile` | CHANGED | B | OTP becomes a hashed single-use token; no token or OTP in any response (P3 criterion 3); email must be verified before any wallet (BR-2.2, 2.3); `change-password` now authenticated |
| `/merchant/subscription`, `/merchant/reactivate` (2) | Show and pay the subscription | billing (P10) | DEFERRED | N | Rules 10.x; see the matrix |
| `/collaborator/*` (6: signup, login, forgot, resend-otp, verify-otp, change-password) | The staff ("collaborator") portal | tenancy staff memberships (P4): sign-in through `/auth/login` + membership selection; staff join by **invitation** | CHANGED (signup DROPPED) | B | Legacy signup had no page and wrote a tenantless table; staff now exist only by owner invitation (`/merchant/invitations`, `/auth/invitations/accept`) |
| `/api/auth/login` (1) | Agent login | `/auth/agent/login`, `/auth/agent/login/select`, `/auth/agent/refresh` | CHANGED | B | Deactivated agent cannot sign in (BR-10.6b); tokens in bodies for the mobile client, no cookie |
| `/webhooks/transactpay` (1) | Unauthenticated inbound deposit notice | `/v1/webhooks/transactpay` on `main`; `/v1/webhooks/paystack` in PR #13 | CHANGED | B (TransactPay) / L (Paystack) | Verified, a lead only, confirmed with the provider before anything is credited; replay and forgery cannot credit (P9 exit). **Re-pin when PR #13 merges** (P-08) |
| `/superadmin` login, forgot, reset (3) | Super admin sign-in and reset | `/auth/login` (platform audience) + TOTP (`/auth/mfa/*`), `/auth/password/*` | CHANGED | B | MFA mandatory for platform (P3 criterion 7); the legacy "forgot password goes to the merchant flow" defect is gone |
| `/superadmin` stats and lists (5: superStats, merchantStats, allActivities, allMerchants, allTransactions) | Platform dashboard figures and lists | `/platform/merchants`, `/platform/audit-events`; dashboard figures not present | KEPT (lists) / DEFERRED (figures) | B / N | `allTransactions` read an always-empty table in legacy; the new equivalent reads payments and the ledger (P9 platform reads exist: `/platform/payments/*`) |
| `/superadmin` plans (4: create, list, update, delete) | Edit price tiers | billing (P10): editable versioned tiers (BR-10.2) | DEFERRED | N | Legacy ignored edited plans in billing (inventory §1.13): the new system must bill from the current tiers |
| `/superadmin` roles and admin staff (8) | Platform roles and staff; permissions never enforced; staff could not log in | platform staff (P5): `/platform/staff`, `…/permissions`, deactivate, reactivate | CHANGED | B | Grants are per person and **enforced** (P5 criterion 6); legacy `AdminRole` enforced nothing |
| `/superadmin` logs (2) | Admin audit trail | `/platform/audit-events` | KEPT | B | Closed event catalogue; reads audited |
| `/superadmin` tickets, announcements, FAQs (10) | Support content | support (P12) | DEFERRED | N | Legacy tables all empty in the snapshot |
| `/superadmin/merchants/*` (7: update, status, reset-password, delete, transactions, subscriptions, logs) | Platform management of a business | `/platform/merchants/{id}/deactivate|reactivate|transfer-ownership`, `/platform/merchants`, `/platform/merchants/{id}/members` | CHANGED | B (partly) | **Reset-password DROPPED** (reset-link flow only); **delete DROPPED** (deactivate; money records never deleted, BR-11.1); per-merchant transactions and subscriptions DEFERRED (P9 reads partly; P10) |
| `/superadmin/wallet-tiers` (5) and `/superadmin/verifications` (3); `/wallet-tiers` (1) | Wallet tiers, KYC verification | kyc (P12) | DEFERRED | N | Rule 9.1 |
| `/agents` (5: create, update, list, get, status) | Agents managed by the business | tenancy: agents are memberships (`/merchant/members`, invitations, assignment, deactivate/reactivate) | CHANGED | B | `GET /agents/:id` returned the password hash, had no tenant check: must be shown fixed by the isolation matrix |
| `/branches` (5) | Branches; delete always failed | `/merchant/branches` (list, create, get, patch incl. archive) | CHANGED | B | Names unique **per business** (legacy: across all); delete DROPPED, archive instead |
| `/customers` (4) | Customers | customers (P7): `/merchant/customers*`, `/agent/customers` | CHANGED | B | Agent assignment recorded (D1); anonymisation (BR-11.3); no client-supplied tenant or agent id |
| `/roles` (4), `/staff` (4) | Business roles and staff; permissions UI-only; default password `Staff123!` | `/merchant/roles`, `…/permissions`, `/merchant/members`, `/merchant/invitations` | CHANGED | B | Permissions enforced in the database and API (P5); no default passwords |
| `/charges` (7: create, list, update, delete, assign, history, assignment status) | "Charges" assigned to customers; overlapped package fees | none: package fees (BR-6) cover it | **DROPPED (owner decision)** | - | P13 form Q1, answered 30 November 2026 ("Leave it out: package fees cover it"); legacy data: 4 charges, 0 assignments. Was UNPLACED (P-11) |
| `/collections` (9: create, bulk, list, get, update, collect, delete, by status, overdue) | Record a contribution | `/agent/collections`, `/merchant/collections`, `…/cancellation` | CHANGED | B (create, list, cancel) / **N (bulk)** | **Update and delete DROPPED** (a mistake is cancelled with a visible reversal, BR-11.1); `bulk`, `by status`, `overdue` have no equivalent: the reviewer decides whether any is carried (D-4) |
| `/remittances` (6: create, list, get, update, approve, delete) | Cash handover and approval | `/merchant/remittances` (list, create/approve) | CHANGED | B | **Delete DROPPED** (legacy hard-deleted approved remittances: a ₦1,500 orphan credit); approval is the only moment cash counts (BR-5.6) |
| `/packages` (6) | Collection / loan / investment packages | `/merchant/packages` (list, create, patch/archive) | CHANGED | B (collection packages) / N (loan, investment) | Exactly one fee rule (BR-6.1); delete DROPPED (archive) |
| `/wallet*` (9: balance, transactions ×4, stats, transfer, upgrade, upgrade-status) | Merchant wallet, manual transactions, transfers, tier upgrade | `/merchant/wallet`, `/merchant/wallet/receipts`, `…/classification` | CHANGED | B (read, receipts) / N (transfer, upgrade) | **Client-created "Completed" transactions DROPPED** (a defect); balances come from the books; platform-wide provider balance no longer shown to a business |
| `/customer-wallets` (6) | Direct CRUD of customer balances | `/merchant/customers/{id}/savings`, `…/savings/movements`, `/customer/savings` | CHANGED | B | **Direct balance writes DROPPED**: balances are projections of ledger lines (BR-11.1) |
| `/accounting/accounts` (5) | Chart of accounts incl. direct balance edit | `/merchant/ledger/accounts` (list, create, patch, statement) | CHANGED | B | **Balance edit and delete DROPPED**; accounts are renamed or archived (BR-9.1) |
| `/accounting/journal-entries` (6: create, list, get, post, reverse, delete) | Manual journals | `/merchant/ledger/entries` (create, get), `…/reversal` | CHANGED | B | **Delete DROPPED**; listing is by account statement; "post" is implicit in a balanced create (confirm: D-5) |
| `/accounting/ledger` (1), `/accounting/reports/*` (3) | Ledger view; trial balance, balance sheet, income statement | `…/accounts/{id}/statement`, `/merchant/reports/{trial-balance,balance-sheet,profit-and-loss}` | KEPT | B | Reports must equal Σ lines (P6 property tests) |
| `/accounting/fiscal-periods` (3), `/accounting/transaction-mappings` (1) | Period close (0 rows in production); posting-rule listing | **none** (`fiscal_periods` appears in TARGET_ARCHITECTURE §ledger; no endpoint or phase row) | UNPLACED | N | Problem P-17 |
| `/dashboard/*` (4: stats, transaction-stats, agent-customer-stats, agent-summary) | Dashboard figures | frontend aggregates (P13), no endpoint yet | DEFERRED | N | The map says dashboard stats come "from API aggregates" |
| `/loans` (6), `/loan-applications` (5), `/repayments` (6) | Loans | loans (P11) | DEFERRED | N | Rules 8.x, 7.2 loan destination; legacy tables empty, `LoanApplication` model broken |
| `/investments` (4), `/investment-applications` (6), `/investment-transactions` (5) | Investments | investments (P11) | DEFERRED | N | Rule 9.1; legacy tables empty |
| `/admin/billing/run`, `/admin/billing/preview/:merchantId` (2) | Manual billing trigger; **unreachable** (registered after the 404 handler) | billing (P10) | DEFERRED | N | Never worked, so there is no behaviour to preserve |
| `/health` (1), `/` (1), `/api-docs/swagger.json` (1) | Liveness, root, swagger document | `/v1/health`; the committed OpenAPI spec | KEPT | B | Spec drift and breaking changes are already CI gates |

**Totals by disposition, route by route** (from `LEGACY_ROUTE_APPENDIX.md`, which applies this table's rules to each of the
190 registrations): **KEPT 35, CHANGED 48, DROPPED 29, DEFERRED 71, UNPLACED 7** (total 190). The 7 UNPLACED are the fiscal-period and transaction-mapping routes (4: owner form Q10 unanswered) and three collection routes with no equivalent (bulk, by status, overdue). **The 7 legacy `/charges` routes moved from UNPLACED to DROPPED on 30 November 2026** because the owner answered the P13 form's Q1 "Leave it out: package fees cover it" (I choose this). A DEFERRED route is not a gap in
P14's own work: it waits for the phase that builds it, and P14 must re-open it then.

## 3. Legacy defects the new system must be shown **not** to reproduce

Source: current-system inventory §D (financial flows F1 to F16) and §G (risks G1 to G10), and the P5 audit report. "Existing
evidence" is a test **found by reading its title**, not one run for this table; "none found" means a search of the two test
trees for the behaviour found nothing, which the reviewer should challenge.

| # | Legacy defect | Test class that shows it is gone | Existing evidence on `main` (file, title) | State |
|---|---|---|---|---|
| X1 | Virtual accounts created at signup, before email verification; 197 for unverified signups (G2) | Negative: no wallet before verification | `packages/db/test/payments.test.ts`: "BR-2.3: a business gets a wallet only once its email is confirmed, and only one" | covered |
| X2 | A first saving credited to a customer wallet; a credit left behind when a remittance was deleted (G3, G6) | Property: a customer's savings = Σ approved non-fee lines; no delete path | `savings.test.ts` "on a flexible package the whole first contribution of a cycle is the fee"; `ledger.test.ts` "reversal (TA-4, BR-11.1)"; `ledger-invariants.test.ts` "immutability applies even to the table owner" | covered (no test replays the legacy sequence: see X5) |
| X3 | Customer withdrawal debited the merchant ledger and left the customer's balance (G4) | Behavioural: balance falls at once, never below zero | `savings.test.ts` "cash from savings: the balance down at once, never above it (BR-7.3, 7.4)"; `savings-races.test.ts` "two withdrawals of the whole balance at once" | covered |
| X4 | Direct wallet writes: client-created "Completed" transactions, settable balances, `PUT /accounting/accounts` setting `balance` (F5, F7, F16) | Absence: no endpoint writes a balance; projections equal their lines | `savings.test.ts` "every projection equals its lines"; contract has no balance-writing operation (spec) | partly: the **absence** is by spec, no test names it |
| X5 | Double credit: credited at collection and again at approval (G5) | Behavioural: one collection credits once, whatever the path | `savings.test.ts` "refuses a cash total that differs, another agent's collections, and a collection already approved"; "a retried recording records once". The map's P8 exit asks for a test of "no double credit"; **none is titled so** | partly (problem P-18) |
| X6 | Financial rows hard-deleted without reversal (G6) | Privilege: the app role cannot UPDATE or DELETE ledger rows | `ledger-invariants.test.ts` "immutability applies even to the table owner"; P1 privilege tests (`privileges.test.ts`) | covered |
| X7 | Schema untrustworthy: models differ from tables, dual columns, a table with no migration (G7) | Drift test: migrations apply from zero and match the schema | `migrations.test.ts`; `identity-schema.test.ts`; `tenant-schema-guard.test.ts` | covered (reading titles only) |
| X8 | UI calls to endpoints that do not exist or always fail (G8) | Contract: every route has a contract and the reverse; every response conforms | `route-parity.test.ts`; `contract-conformance.test.ts`; `client-roundtrip.test.ts` | covered for the API; the UI half waits for P13 |
| X9 | Unauthenticated deposit webhook; no replay protection (F8) | Negative: forged and replayed events credit nothing | `payments.test.ts` "provider events (TA-8; the forged and the replayed)"; `worker.test.ts` | covered on `main` (TransactPay); re-check on Paystack (PR #13) |
| X10 | Tenant id taken from the request body or the token with no check (inventory §9) | Matrix: every tenant endpoint × a foreign tenant ⇒ 404; contract guard: no `merchantId` in any request | `isolation-matrix.test.ts`; `tenant-scope-guard.test.ts` | covered |
| X11 | Permissions enforced only in the browser; agents reach every route (§1.15) | Matrix: every endpoint × every kind of actor | `authorization-matrix.test.ts`, `authorization-declarations.test.ts`, `authorization-policy.test.ts` | covered |
| X12 | OTP returned in the response and stored in plaintext; secrets in logs (§1.16) | Sweep: no secret in any response, log line or audit row | `no-secrets-sweep.test.ts`; `passwords-and-tokens.test.ts` | covered |
| X13 | JWT with a fallback secret; tokens accepted in query or body (§1.15) | Negative: tokens only in the permitted place | `access-tokens.test.ts`; `sessions-api.test.ts`; `auth-infrastructure.test.ts` | covered (reading titles only) |
| X14 | The provider's platform-wide balance shown to every business (§1.9) | Negative: a business reads only its own wallet | **none found by title** | unverified (problem P-19) |
| X15 | Default staff password `Staff123!`; super-admin credential in a script (§1.3, SEC-7) | Absence: no default or shared password path exists | by construction (staff join only by invitation and set their own password); **no test of absence found** | unverified |
| X16 | Billing reads a balance nothing credits, so every business would be suspended (G1) | Behavioural: billing from the Live wallet, global pause (BR-1.3), suspension per audience | **billing is not built** | DEFERRED (P10) |
| X17 | Hard-coded plan tiers; edited plans ignored (§1.13) | Behavioural: billing uses the current versioned tiers | not built | DEFERRED (P10) |
| X18 | Non-atomic multi-write operations with swallowed errors (§1.7, `postJournalForTransaction`) | Failure injection: a failure at any step leaves nothing half-written | P5's "failure injection" for audit; P8 "R2 the posting core never waits"; `savings-races.test.ts`; **no general atomicity test across modules** | partly |

## 4. Legacy behaviour that is not a route

| # | Behaviour | Where it lived | Disposition | State |
|---|---|---|---|---|
| N1 | Billing timer (`setTimeout/setInterval`), first run due 2026-10-22 | `server.js` | CHANGED: a job with a global pause flag (BR-1.3) | P10, N |
| N2 | Virtual account provisioned as a side effect of `GET /wallet/balance` and at signup | wallet and auth controllers | CHANGED: a worker job after verification (BR-2.3) | B |
| N3 | Journals posted as a side effect of remittance approval, loans, repayments, investments, KYC, wallet, webhook, errors swallowed | `postJournalForTransaction` | CHANGED: one atomic posting per business event | B (savings, payments) / N (loans, investments, KYC) |
| N4 | Sidebar and screen filtering from `localStorage` permissions | frontend | CHANGED: server-provided permissions; guards in `middleware.ts` | P13, N |
| N5 | Suspension redirect to the subscription page; customers view-only | frontend + `checkActiveSubscription` | CHANGED (BR-10.4) | P10 + P13, N |
| N6 | File uploads (multer, public `/uploads`) | server | CHANGED: private storage, signed URLs | P12, N |
| N7 | Two email transports and OTP templates | auth and collaborator controllers | CHANGED: an `EmailSender` port (P3); outbox in P12 | B (port) / N (outbox) |
| N8 | Activity records (57 rows) and `admin_logs` | controllers | CHANGED: the audit module and its two-year retention (BR-11.2 note) | B |
| N9 | Seed scripts for plans, tiers, admin staff, super admin | `backend/seed-*.js`, `create-super-admin.js` | CHANGED: `admin:bootstrap` CLI (P3); tiers and plans seeded in P10 / P12 | B (admin) / N |

## 5. Data parity

The rules say **nothing in the legacy system is live and nothing needs to be carried over unless the owner asks** (BR-1.1,
1.2; TARGET_ARCHITECTURE §25: no data migration). So data parity is not a migration test. It is three statements the owner
confirms (owner form questions Q1 and Q2): that the legacy data is test data to be discarded; that the one operating
business in the snapshot (merchant 4: 25 collections, 25 remittances, ₦30,000, of which ₦2,500 was over-credited) is not to be
re-created; and that no legacy file upload (16 ID and loan files in git, SEC-10) is to be kept.

## 6. What this document still needs

1. **The route-level appendix** (`LEGACY_ROUTE_APPENDIX.md`, written) maps every route to a disposition and the nearest new
   operation. It still needs a column naming the matrix row or journey that proves each KEPT or CHANGED route; that column is
   filled as the matrix and the integration plan settle (WP-1).
2. **A re-check when PR #13 (Paystack) and each lane merge**, since a DEFERRED row becomes KEPT, CHANGED or DROPPED only then.
3. **The reviewer's ruling** on the UNPLACED groups (charges; fiscal periods and transaction mappings) and on the three
   collection routes with no equivalent (bulk, by status, overdue): plan §8, D-3 and D-4.
