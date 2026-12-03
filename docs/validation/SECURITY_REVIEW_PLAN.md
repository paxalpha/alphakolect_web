# Security review plan

**Status:** draft for the independent reviewer. **Pins:** the SHAs in this file's header are historical; the governing pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`. The pooler item (P-24) is replaced by the no-pooler decision and `P24_CLOSURE_PLAN.md`; the worker-role item by `P22_CLOSURE_PLAN.md`. **Pins:** `main` `031e4db`; P9 Paystack revision `feat/p9-paystack` `7a80448`.
**What this is:** how the system's security is reviewed in P14, what can start now, and what has to exist before the review can
finish. **What this is not:** a finding list. No finding is claimed here; the items below are things to look at, with the
evidence that already exists. Nothing is run against production, with a live key, or against any system the project does not own.

## 1. Principles

1. **Independent.** The reviewer of security findings is not the lane that built the control. P14 reads and reports; the owning
   lane fixes; P14 re-tests. P14 writes no code until the plan is approved (lane rule), and afterwards writes only
   validation tests and documents, never product code.
2. **Controls are shown by breaking them.** The project's own standard (P3 to P5) is that a guard is proven by sabotaging it
   and watching a test fail. The review adopts that: for each control it names the test that fails when the control is removed,
   or records that none exists.
3. **Implementation evidence is not production security.** A control proven in CI is IMPL. TLS, secrets handling in the real
   environment, backups, the worker's separate credentials, the provider's live approval and custody are PROD and belong to P15
   and the owner (plan §1). The review's final report says which is which.
4. **Test mode only.** Provider calls in the review use the fake provider or the provider's test mode, on a named run; never a
   live key.

## 2. Scope and baseline

| Area | Source of the expected controls | Notes |
|---|---|---|
| Authentication and sessions | restructuring map §7.2 P3 (12 criteria); ADR-14 | argon2id, hashed tokens, refresh rotation with reuse detection, TOTP for platform, per-audience transport |
| Tenancy and database isolation | map §7.2 P4 (12 criteria); ADR-15 | RLS on `app.merchant_id`, composite FKs, `TenantContext`, one owner per business |
| Authorization and audit | map §7.2 P5 (11 criteria); ADR-16; `docs/security/P5_THREAT_MODEL.md` | permission catalogue, write-time re-checks, closed audit catalogue, retention purge |
| Ledger | P6 plan; ADR-5 | balanced entries, immutability even for the owner, projections |
| Customers and savings | P7, P8 plans | assignment rule, one-credit semantics, idempotency, concurrency |
| Payments | P9 plan (on `main`: TransactPay; PR #13: Paystack) | provider port, signed notifications, worker role separation, reconciler |
| Platform and supply chain | `.github/workflows/ci.yml`; `.gitleaksignore` | pinned, checksum-verified tools; the secret scan; dependency age |
| Configuration and secrets | TARGET_ARCHITECTURE §22 | boot refuses without required secrets; test key outside production, live key only in it (P9-19) |
| Legacy risks the new system must not inherit | parity inventory §3 | X1 to X18 |

The baseline for "what good looks like" is the project's own exit criteria and ADRs, **plus** the audit findings S1 to S9 and B1
to B7 the architecture maps to controls (TARGET_ARCHITECTURE §27). **Assumption, for the reviewer to confirm (decision D-6):**
use the OWASP Application Security Verification Standard, level 2, as the checklist's skeleton, so that nothing is missed
because it was not in a project document. The plan does not claim ASVS compliance; it uses the headings to look for omissions.

## 3. What can start now (against `main` at `031e4db`)

Each item is a read-and-report task with a named existing control; "show" means find the test that fails when the control is
removed, or record that there is none.

| # | Question | Existing control and evidence to read | What the review produces |
|---|---|---|---|
| S-1 | Can one business reach another's data by any path (HTTP, SQL function, list, filter, id guess, error text)? | `isolation-matrix.test.ts` (registry-driven); `tenant-scope-guard.test.ts`; `row-level-security.test.ts`; `tenant-schema-guard.test.ts` | A list of every SQL function and endpoint that reads a tenant table, checked against the matrix; any not covered |
| S-2 | Is every endpoint's authorization declared, and does the database agree with the API? | `authorization-declarations.test.ts`; `authorization-matrix.test.ts`; `authorization-policy.test.ts`; SQL authority guard | Endpoints added after P5 (ledger, customers, savings, payments) checked against the declaration rule |
| S-3 | Session handling: fixation, replay, refresh reuse, logout, deactivation, cookie flags, CSRF | `sessions-api.test.ts`, `access-tokens.test.ts`, `auth-infrastructure.test.ts`, `mfa-api.test.ts`, `authenticate.test.ts` | Confirm each P3 criterion against its test; list untested edge cases (e.g. clock skew, concurrent refresh) |
| S-4 | Secrets in responses, logs, audit rows, errors | `no-secrets-sweep.test.ts` (runs every journey); `logger.test.ts` | Confirm the sweep covers the P6 to P9 journeys, or list those it does not |
| S-5 | Money integrity under attack: forged and replayed provider events, double credit, race on withdrawal, an actor re-using an idempotency key with another request | `payments.test.ts` (forged, replayed), `savings-races.test.ts`, `payments-races.test.ts`, `ledger-races.test.ts`, idempotency tests in `savings.test.ts` | The adversary list (§5) turned into cases, each mapped to a test or a gap |
| S-6 | Ledger immutability and privilege separation (app, worker, migrator, readonly roles) | `ledger-invariants.test.ts`, `privileges.test.ts`, `function-grants.test.ts`, `privileged-functions.test.ts`; `worker-role.sql` | Grants reviewed against the role model; the `readonly` role reads across tenants by design (P1 judgement call): confirm it cannot be reached by the API |
| S-7 | Webhook door: signature on the exact bytes, size limits, source addresses, a notification is only a lead | `payments.test.ts` provider events; on PR #13 the Paystack door and its proxy test | Re-do on the Paystack branch's pinned head; today's `main` is TransactPay |
| S-8 | Rate limits and enumeration: identical answers for known/unknown accounts, limits per IP and identifier | `rate-limit-and-bootstrap.test.ts`, `rate-limit-window.test.ts`, `accounts-api.test.ts` | Timing differences recorded in P3 as accepted (milliseconds against ~100 ms of argon2): re-assess |
| S-9 | Supply chain and CI | `ci.yml` pins gitleaks and oasdiff with checksums; Prisma pinned; dependency list | A dependency inventory with age and known advisories at a stated date (requires network; read-only) |
| S-10 | Audit trail integrity: who-did-what for every money and permission change (rule 11.4) | `audit/coverage.test.ts`, `audit/guards.test.ts`, `event-catalog.test.ts` | Confirm every money-changing operation in the spec is in the catalogue |
| S-11 | Legacy defects not inherited | parity inventory §3, X14 (no platform-wide balance shown to a business) and X15 (no default staff password) | Read the code paths; if "absence" cannot be shown by reading, ask the owning lane for a test (problem P-19) |
| S-12 | The mobile-facing bearer flows (agent, customer) | `agent-auth-api.test.ts`, customer audience tests | Token storage and lifetime assumptions for a client the repository does not contain (P-12) |

## 4. Mapping the original audit findings to verification

| Finding | Control (TARGET_ARCHITECTURE §27) | Verified by (to be confirmed in the review) |
|---|---|---|
| S1 secrets in the repository | secret store, startup validation, gitleaks, rotation | CI secret scan on every PR (read, green on `d51574f`); the repository-history purge and rotations are **PROD/owner** tracks (map §6, SEC-A) |
| S2, S3 password and OTP flaws | hashed single-use tokens; no OTP in responses; MFA for platform | S-3, S-4 |
| S4 unverified webhook | store, verify with the provider, process idempotently, reconcile | S-5, S-7 |
| S5 client-minted money | no client-writable balances | parity X4: absence by spec; a negative test is requested if none exists |
| S6 tenant, IDOR, RBAC | `TenantContext`, scoped repositories, RLS, matrices | S-1, S-2 |
| S7 public uploads | private storage, signed URLs, limits | **not built (P12)** |
| S8, S9 JWT, CORS, headers | audience-bound sessions, httpOnly cookies, CSRF, strict CORS, helmet | S-3; response headers and CORS read in the HTTP tests (`http.test.ts`) |
| B1 to B7 money bugs | ledger, atomic commands, idempotency, reversals, projections | S-5, S-6 and the parity defects X2 to X6 |
| Deploy and credential sprawl | dedicated infrastructure, named keys, no root | **P15**; PROD |

## 5. Adversary cases to write down (not yet tests)

The review's output for money and access is a list of attacker goals, each with the control that stops it and its test. The
first list, to be extended by the reviewer:

1. A business reads or changes another business's customer, collection, remittance, ledger entry, wallet or audit record.
2. An agent records for a customer who is not theirs, approves a remittance, or reads an account.
3. A staff member exceeds the permissions granted, or keeps them after the grant is revoked (revoke-vs-write race).
4. A customer reads another customer's savings, or acts after anonymisation.
5. A forged, replayed, reordered, or truncated provider notification credits a wallet; a genuine one credited twice.
6. Two concurrent withdrawals, remittances, cancellations or fee postings produce a negative balance or a double fee.
7. An idempotency key is reused with a different request, or after a different actor's.
8. A platform staff member without the grant reads a business's records; a reserved power is used without super-admin.
9. A platform session without a valid TOTP; a refresh token replayed; a session of one audience on another's route.
10. A reversal that does not net to zero; a deletion of a money row by any role, including the table owner.
11. An unverified signup obtains a wallet or an active business (rule 2.2, 2.3).
12. An attacker causes the audit write to fail so that a security change commits without its record (P5 says it cannot).
13. A secret or personal detail appears in a response, a log line, an audit row or an error.
14. A worker credential used by the API, or the reverse (P9-R1).

## 6. What cannot finish until later phases

| Item | Needs | Why |
|---|---|---|
| Review of billing, suspension, and the charge between wallets | P10 | Money moves without a customer's action; the highest-value logic after the ledger |
| Review of loans and investments | P11 | New money flows; repayment from the Live wallet |
| Review of uploads, notifications outbox, KYC, support | P12 | File handling (S7), email content (template injection, link construction), identity documents |
| Review of the web application: XSS, CSRF through the UI, `middleware.ts` guards, session storage in the browser | P13 | The legacy system kept 13 values in `localStorage`; the new one must not |
| Review of the production environment: TLS, proxy rules, headers, secrets, backups and restore, monitoring, worker credential separation, the five P5 obligations passed to P15 | P15 | These are PROD properties |
| Provider live approval, custody, and condition 3 (Paystack's identity requirements) | Paystack, a lawyer, the owner | Not a code matter; the review records them as open, never as passed |
| External penetration test | P15 environment, owner's budget | **Recommendation (decision D-6):** commission one against the staging environment before any real money. An internal review cannot replace an outside attacker's view. P14 does not do this itself |

## 7. Carried obligations to check at final acceptance

From P5 (passed to P15, `RESTRUCTURING_MAP.md` §7.2): backups keep deleted activity entries no longer than 35 days; alerts on
`audit_write_failure` and on sign-in failures caused by audit unavailability; error tracking sends no IP address or user agent;
the reverse proxy records no client IP or user agent and logs the server's request id; a standby database with at most 5
minutes of activity lost and one hour to recover; the monthly purge scheduled. From P5's accepted residual risks: the
migrator role is trusted; the operator's attestations are not machine-verifiable; bulk reading of the activity record is
recorded, not rate-limited. From P9 §16.4: conditions 3, 8, 9, 10, 11, 12, 13. Each becomes a row in the final report, status
**open** until a PROD record exists.

## 8. Output

1. **A findings register** (`docs/validation/security/FINDINGS.md`, created with the first finding): ID, severity
   (critical, high, medium, low, informational; defined by exploitability and the money or data reachable), affected control, the
   evidence read, whether it is IMPL or PROD, the owning lane, and the status (open, fixed with commit, accepted with the
   owner's or lead's name).
2. **A re-test record** for each fix: the commit and the CI run on that exact head.
3. **The final security report**, written only when P10 to P13 and P15 exist, with open PROD items listed as open.
4. **No claim of "secure".** The report says what was reviewed, how, at what commit, what was found, and what was not reviewed.

## 9. Open decisions for this plan

D-6 (checklist standard and external penetration test) is in plan §8. Whether security tests live in `apps/api/test/validation/`
or beside the code they test (D-2) decides who maintains them after P14.
