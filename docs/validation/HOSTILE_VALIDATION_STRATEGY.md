# Consolidated hostile-validation strategy

**Pins:** the SHAs below are historical; the governing pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`.

**Status:** draft for the independent reviewer and the parent's cross-phase architecture review. **Pins:** `main`
`031e4db138c6955d16a17b27998c5dc54a26eb10`; `feat/p9-paystack` `7a80448022bd88d4c34d99645b4066f0b18aaf9d`; other lanes as in plan §6.
**No test, tool or script is written or run by this document.** It defines what will be attacked, how, and what counts as proof.

## 1. Division of labour

- **Each phase P5 to P15 owns and tests its own controls**, and carries a hostile-validation section in its own plan (what an
  attacker does to *that* phase, and the test that stops them). P14 does not redo those suites.
- **P14 independently validates the combined system**: the risks that exist only where phases touch. A scenario belongs in this
  register only if it needs two or more phases to occur, or if one phase's control is *assumed* by another and nobody tests the
  assumption. Single-phase attacks are listed in §3 (inventory) and left to their owner, with P14 checking that the owner's
  section exists (closure gate G-1).
- P14's checks are **independent**: designed by someone other than the builder of the control, and a control the builder says
  is covered is re-attacked from the combined side.

## 2. Rules (non-negotiable)

1. **A failed hostile test is a finding.** It is recorded in the findings register with its SHA and owner. It is never weakened,
   skipped, retried until green, or deleted to make a run pass. A quarantine requires the lead's written decision naming the
   residual risk.
2. **Synthetic data and isolated environments only.** CI's ephemeral PostgreSQL and the fake provider; the provider's *test mode*
   only on the on-demand sandbox run. **Never:** production penetration testing, testing a third party, real money, a live
   credential, production fault injection, destructive tests on a real database, deployment, DNS.
3. **Major automated tests run in GitHub Actions on PR #18**, and a result is claimed only after reading the run for the exact
   head. Docker is for minor local checks while writing.
4. **Implementation evidence is not production readiness.** A hostile test passing in CI is IMPL. The production halves of the
   register (TLS, proxy, runtime separation, backup restore, monitoring, the provider's live behaviour) are PROD and stay open
   until a record from their owner exists (plan §1).
5. **No code before plan approval.** This document is a design; test code starts only when authorized (plan WP-9).

## 3. Dimensions and methods

| Dim | Dimension | Dim | Dimension |
|---|---|---|---|
| A | Input hostility | E | External integration hostility |
| B | Identity, authorization, tenant isolation | F | Worker and infrastructure hostility |
| C | Concurrency and idempotency | G | Privacy |
| D | Financial integrity | H | Abuse (volume, enumeration, cost) |

| Method | Use |
|---|---|
| Negative and boundary | Malformed, oversized, wrong-type, off-by-one (31-day cycle edges, kobo rounding, the 1,000-account cap) |
| Property-based | Invariants over random sequences: balanced entries, projection = Σ lines, no negative balance, one credit per provider reference |
| State-transition | Legal and illegal moves of orders, events, remittances, subscriptions, loans, invitations, sessions |
| Concurrency | Two connections racing on the same lock footprint; the lock-order guard; idempotency-key races |
| Isolated fault injection | Kill a process, drop a connection, fail an audit or email write, expire a lease, **in CI only** |
| Authorization and tenant | Registry-driven actor × endpoint × foreign-tenant matrices, extended to every new endpoint |
| Contract and integration | Spec conformance and cross-module journeys with the post-journey invariant check |
| Recovery and restart | Restart mid-job; restore a backup in a throwaway environment; replay |
| Dependency scanning | Lockfile advisories and age at a stated date; new packages from each lane |
| Independent adversarial design review | A reader attacks the *design* before code exists, per phase plan |

## 4. Attack-surface inventory, phase by phase

"Own" lists what the phase's hostile section must cover. "Combined" lists what P14 adds (see §6).

| Phase | Entry points / assets | Own hostile section must cover | Combined risks (register IDs) |
|---|---|---|---|
| **P5** authorization, audit | Permission catalogue, role and staff grants, platform staff, audit write and reads, retention purge | Privilege escalation, revoke-vs-write race, audit-write failure, report handover | H-09, H-10, H-13 |
| **P6** ledger | Accounts, entries, reversals, projections, reports | Unbalanced or mutated entries, projection drift, cross-tenant reads | H-12, H-21 |
| **P7** customers | Customer records, assignment, app link, anonymisation, customer audience | IDOR, assignment bypass, link abuse, partial anonymisation | H-10, H-17 |
| **P8** savings | Collections, remittances, withdrawals, fees, cycles | Double credit, race, idempotency reuse, cycle boundaries | H-06, H-11, H-20 |
| **P9** payments | Webhook door, worker, orders, wallets, reconciler, provider keys | Forged, replayed, reordered events; lease loss; role separation; unknown outcomes | H-01, H-04, H-07, H-08, H-14, H-24 |
| **P10** billing | Charge between wallets, trial, activity roll-up, suspension, payouts (off) | Double charge, wrong tier, wrongful suspension, clock abuse, payout fee and reversal | H-01, H-02, H-05, H-06, H-12, H-20, H-21 |
| **P11** loans, investments | Applications, disbursement, repayment, investment transactions | Over-disbursement, repayment double count, approval bypass | H-03, H-11 |
| **P12** notifications, documents, KYC, support | Email outbox, uploads, signed URLs, tiers, tickets, scheduled jobs | Template injection, upload abuse, link construction, queue flood | H-02, H-10, H-15, H-16 |
| **P13** frontend | Pages, `middleware.ts`, browser storage, generated client | XSS, CSRF through the UI, client-side-only checks, token storage | H-05, H-17 |
| **P14** | This lane's tests and tooling | Test harness safety: no live key, no non-synthetic data, no leakage in artifacts | H-19 |
| **P15** infrastructure | Proxy, TLS, secrets, worker runtime, backups, monitoring, DNS | Credential separation, proxy trust, restore, alert gaps | H-04, H-18, H-19, H-24 |

## 5. Trust boundaries across phases

| # | Boundary | Crossed by | What each side assumes of the other (the assumption P14 tests) |
|---|---|---|---|
| TB-1 | Internet to API | All requests | The proxy (P15) adds and strips the forwarded-address header the rate limits trust (P3 `trusted-proxy`) |
| TB-2 | Browser to API | P13 pages | The UI's redirect for suspension is a convenience; the API enforces (P10) |
| TB-3 | Mobile client to API | Agent and customer bearer flows | A client the repository does not contain stores tokens safely (P-12) |
| TB-4 | API to database | `alphakolect_app` | RLS and `app.merchant_id` are set only by `withTenant`; every new module (P10 to P12) uses it |
| TB-5 | API to worker | Database rows, not calls | Each acts only under its own role (P9-R1); a job added by P10 or P12 does not run as the API |
| TB-6 | Worker to provider | Port with unknown-outcome semantics | A timeout is not a failure; a provider answer is not trusted until confirmed (P9) |
| TB-7 | Provider to webhook door | Signed notification | A genuine notification is a lead, not a credit |
| TB-8 | Tenant to tenant | Every query | No request carries another tenant's id; platform reads are permission-gated |
| TB-9 | Tenant ledger to platform ledger | P10 charge | Two ledgers posted atomically; the platform ledger has its own isolation rule (map P1 judgement call) |
| TB-10 | Application to email and storage | P12 outbox, uploads | Content built from tenant text is untrusted; storage is private |
| TB-11 | CI to secrets | Sandbox workflow | A test key reaches only the on-demand run; never a pull request from a fork |
| TB-12 | Migrator to everything | Forward migrations from several lanes | Migrations from parallel lanes commute or are ordered |

## 6. Register of combined-system scenarios

**Index by boundary pair, scenarios H-25 to H-33, and the high-risk standard (trigger, path, invariant, evidence at exact SHA, fails-if-removed): see `CROSS_PHASE_PAIR_REGISTER.md`, which governs where the two differ.**

Fields as requested. **Evidence** names the existing single-phase control read at `031e4db` (file, title) and states that the
*combined* test does not exist yet; it will be tied to the SHA of the run that proves it. **Sev / Lik** is severity (money, data or
trust lost if it happens) and likelihood (how easily, given the controls today), each with its reasoning. All tests are in CI on
synthetic data.

### H-01 A provider payment changes state while a billing charge is in flight (D, E, C)
- **Asset:** a business's wallet balance; the Platform wallet. **Actor:** a business, or a provider quirk (no attacker needed).
- **Entry / preconditions:** the charge job (P10) checks sufficiency while a deposit is credited but not yet settled, reversed, or
  re-sent (P9 §16.14 P9-35: "payment received is not money available").
- **Scenario:** the charge succeeds on credited-but-unsettled funds, the deposit is then reversed or never settles; or a
  replayed event credits after the charge decided "insufficient" and suspended the business.
- **Expected control:** the sufficiency check and the debit happen under the wallet's lock in one posting (P10 recovery §4); a
  reversal is a visible entry; suspension restores automatically when funds exist (rule 10.5).
- **Failure behaviour:** a wrongful suspension or an uncovered charge is *visible and reversible*, never silent; the reconciler
  reports the difference.
- **Test strategy:** state-transition + concurrency: interleave deposit confirm, reversal and charge across two connections with the
  fake provider; property: wallet ≥ 0 or charge refused; suspension state equals the wallet state after settling.
- **Evidence:** P9 `payments-races.test.ts`, `ledger-races.test.ts` (single-phase); combined: none. **Owner:** P10, validated by P14.
- **Sev / Lik:** High (money and a business's access) / Medium (needs the settlement delay, which Paystack makes normal).

### H-02 Billing retries and the notification outbox produce duplicates (C, H)
- **Asset:** customer trust; the business's wallet. **Actor:** none (a retry), or an attacker triggering retries.
- **Entry / preconditions:** P10 job retried after a timeout; P12 outbox delivers "charged" or "suspended" messages.
- **Scenario:** the charge is idempotent per period but the message is not: two emails, or a "restored" email for a suspension that
  never lapsed; a retry after a lost acknowledgement double-charges if the key is per attempt.
- **Expected control:** the charge is keyed by (business, period); each message is keyed by the event that caused it; a message
  failing never fails the charge, and the charge failing sends nothing.
- **Failure behaviour:** at most one charge per period; a duplicate message is tolerated, a duplicate charge is not.
- **Test strategy:** fault injection (fail the send after commit; fail the charge after the send enqueue); concurrency (two job
  runners); property: count of ledger postings per (business, period) ≤ 1.
- **Evidence:** none combined (P12, P10 unbuilt). **Owner:** P10 + P12. **Sev / Lik:** High for a double charge, Low for a duplicate
  message / Medium (retries are routine).

### H-03 Loans stay correct while payouts remain unavailable (D, F)
- **Asset:** loan balance, customer money. **Actor:** a business, a customer.
- **Entry / preconditions:** payouts are **off** and refused in production (P9-22); loan disbursement "by cash or wallet transfer".
- **Scenario:** a loan is approved and the disbursement step needs a payout that cannot be sent; the state half-advances, or an
  approver marks it "disbursed" by hand while no money moved; a repayment arrives for a loan never disbursed.
- **Expected control:** a loan is "disbursed" only by a posting tied to an actual cash record or a confirmed provider order; an
  unsendable payout leaves the loan "approved, awaiting disbursement", visibly.
- **Failure behaviour:** no loan balance exists without its disbursement entry; repayment refused on a non-disbursed loan.
- **Test strategy:** state-transition matrix over loan states × payout availability; negative: repay before disburse.
- **Evidence:** none (P11 unbuilt). **Owner:** P11. **Sev / Lik:** High / Medium.

### H-04 The runtime contradicts the worker's job assumptions (F, C)
- **Asset:** payment orders and events; provider keys. **Actor:** an operator error, or an attacker who reaches one process.
- **Entry / preconditions:** P15 deploys the worker; P9 assumes one lease holder, its own role, no memberships, credentials the API
  cannot read, a database clock, graceful stop.
- **Scenario:** the API and worker share one environment file (the worker role's password is reachable from the API); two worker
  replicas start; a container restart mid-order; the platform's scheduler skews clocks; the worker role gains a membership after a
  re-bootstrap.
- **Expected control:** P9-R1 (role separation), P9-R3 (an answer from an expired lease changes nothing), P9-27 (bootstrap strips
  memberships; `worker-role.sql` checks), never-send-twice (TA-8).
- **Failure behaviour:** a stale or duplicate worker is refused by the database; an order in doubt stays "unknown" and is looked up.
- **Test strategy:** CI: two worker processes against one database; kill -9 between "send" and "record"; expire a lease under
  load; re-run the role check. **PROD (open):** the credentials truly reach only the worker's runtime, shown in P15's environment.
- **Evidence:** `payments/worker.test.ts`, `payments-races.test.ts`, `worker-role.test.ts` (as read in P9 §16); combined with P15's
  runtime: none. **Owner:** P9 + P15. **Sev / Lik:** Critical (duplicate payout) / Low in CI, Medium in production until shown.

### H-05 The suspension is enforced in the browser and nowhere else (B, H)
- **Asset:** access control for suspended businesses. **Actor:** a suspended business or agent calling the API directly.
- **Entry / preconditions:** P13 redirects to the Subscription page; P10 sets a status; an existing access token is live.
- **Scenario:** a suspended agent keeps recording collections; a suspended customer's app keeps withdrawing (rule 10.4 says
  view-only); a token issued before suspension continues.
- **Expected control:** the API checks status per request for each audience (agents blocked; customers view-only with "Please
  contact the company"; owner and staff allowed only the subscription endpoints).
- **Failure behaviour:** 403 with the documented code, audited; restored at once on payment.
- **Test strategy:** authorization matrix extended with a *suspended* axis for every endpoint; token issued before suspension.
- **Evidence:** the authorization matrix (13 actor kinds) has no suspension axis today. **Owner:** P10 (API), P13 (UI). **Sev / Lik:** High / High if untested.

### H-06 A collection is in flight when a business is suspended or restored (C, D)
- **Asset:** collection and remittance consistency. **Actor:** an agent, billing job.
- **Scenario:** the agent records, the job suspends, the owner approves a remittance during suspension; or restoration races an
  approval. Money recorded under a state the rules forbid.
- **Expected control:** one rule decides what a suspended business may do, applied under the same lock as the write.
- **Failure behaviour:** the write is refused or completes, never half.
- **Test strategy:** concurrency between suspend and record/approve; property: no approved remittance whose posting time falls in a
  suspension window unless the rule allows.
- **Evidence:** P8 lock-order guard (`lock-order-guard.test.ts`) covers P8 only. **Owner:** P10 + P8. **Sev / Lik:** Medium / Medium.

### H-07 Settlement delay hides a theft or drift (D, E)
- **Asset:** the pooled provider balance versus the books. **Actor:** an insider or a provider fault.
- **Scenario:** with T+1 settlement every deposit looks like a difference (P9-35); an operator learns to ignore the reconciler, and
  a real shortfall hides in the noise; or a withdrawal is paid on a credit not yet available.
- **Expected control:** a settlement-aware reconciliation (not yet built, P9 §16.14); five payment states kept apart; no payout on
  a ledger credit alone.
- **Failure behaviour:** unexplained difference above a bound raises a finding that the platform team must resolve.
- **Test strategy:** property-based: random deposits, settlements and reversals; the report's unexplained difference is zero
  exactly when books and settled balance agree.
- **Evidence:** `payments.test.ts` "the reconciler's findings (the exit's drift)" - not settlement-aware. **Owner:** P9/P10. **Sev / Lik:** High / High.

### H-08 The old provider's door and keys outlive the switch (E, F)
- **Asset:** provider accounts; webhook route. **Actor:** anyone with a leaked TransactPay key or a stale route.
- **Scenario:** `/v1/webhooks/transactpay` still answers on `main` or in a deployed image after Paystack; old keys remain in
  `apps/api/.env.prod` or CI secrets; an event for provider A is claimed by a worker for provider B.
- **Expected control:** route removed; keys revoked (P9 condition 12); claims scoped by provider (P9-16).
- **Failure behaviour:** unknown route → 404; foreign-provider rows never claimed.
- **Test strategy:** contract (spec has no transactpay route after the merge); two-provider claims test; a repository scan for key
  prefixes. **PROD (open):** revocation is an owner action.
- **Evidence:** P9 §16.4 condition 12 open. **Owner:** P9 + owner. **Sev / Lik:** High / Medium.

### H-09 A new endpoint escapes the matrices (B)
- **Asset:** tenant data. **Actor:** another tenant, or platform staff without the grant.
- **Scenario:** P10 to P12 add endpoints (billing, documents, tickets) whose resource ids the isolation matrix cannot resolve, or
  that declare themselves public/self; a platform read accumulates across tenants beyond its permission.
- **Expected control:** the matrices fail on an undeclared or unresolvable endpoint (P4, P5).
- **Failure behaviour:** the build fails; no endpoint ships undeclared.
- **Test strategy:** run both matrices on the union of lanes; independent review of every `public`/`self` class declaration.
- **Evidence:** `isolation-matrix.test.ts`, `authorization-declarations.test.ts` (single-phase). **Owner:** each lane; P14 audits declarations. **Sev / Lik:** High / Medium.

### H-10 Anonymisation does not reach what later phases store (G)
- **Asset:** a customer's personal data. **Actor:** a customer exercising rule 11.3; a regulator.
- **Scenario:** P7 removes the customer's details but P12's outbox rows, notification copies, uploaded KYC documents, support
  tickets, loan applications (P11) or audit rows still hold the name, phone or ID.
- **Expected control:** one anonymisation covers every store that holds personal data; the audit record never holds them (TA-14).
- **Failure behaviour:** anonymisation refused or completed, never partial; a store without an anonymiser blocks its feature's release.
- **Test strategy:** property: after anonymising a seeded customer, a search of every table and every stored file for the seeded
  markers finds none; run after each lane adds a store.
- **Evidence:** `customers.test.ts` (BR-11.3), TA-14; combined: none. **Owner:** P7 + each later phase. **Sev / Lik:** High (privacy/legal) / High (new stores will be missed).

### H-11 An idempotency key is reused across operations or actors (C, A)
- **Scenario:** one key sent to a collection, then a loan repayment or a charge; or by another actor/tenant; or after expiry.
- **Expected control:** a key is bound to (tenant, actor, operation, request digest); the same key with another request is refused (P8 does this).
- **Test strategy:** a cross-operation key-reuse matrix over every idempotent endpoint in the registry; fails on an endpoint
  that takes a key without a binding.
- **Evidence:** `savings.test.ts` "a retried request moves money once; the key with another request is refused" (P8 only). **Owner:** each lane; P14 owns the matrix. **Sev / Lik:** High / Medium. (Actor, entry, failure fields as H-01 pattern: tenant or agent; any idempotent POST; refusal with the documented code, nothing written.)

### H-12 Two ledgers, one posting (D, B)
- **Asset:** the Platform ledger and a business's ledger. **Actor:** a failure, not an attacker.
- **Scenario:** a charge debits a business's ledger and credits the platform's; one side commits, or the platform ledger is read by
  a tenant because its isolation rule differs (map P1: ledgers are merchant-only; platform ledger "comes with its own rule").
- **Expected control:** one transaction, both sides; RLS rule for the platform ledger proven; tenants cannot read it.
- **Failure behaviour:** both or neither.
- **Test strategy:** fault injection between the two inserts; tenant-isolation test on the platform ledger; sum of both ledgers' control accounts.
- **Evidence:** none (P10 unbuilt). **Owner:** P10 (+ P6). **Sev / Lik:** Critical / Low-Medium.

### H-13 An audit outage becomes a system outage, or a hole (F, B)
- **Scenario:** P5 stops security changes if the audit write fails; P10 jobs, P12 purge or provisioning hit it; sign-in fails with
  audit down (known, accepted, owner C1/C2). Or a new phase writes best-effort events for something that should be atomic.
- **Expected control:** the event catalogue classes (atomic, best-effort, sensitive-read); every new event classified.
- **Test strategy:** failure injection on audit writes during each journey; the coverage test extended to every lane's events.
- **Evidence:** `audit/coverage.test.ts`, `refusal-paths.test.ts`. **Owner:** P5, each lane. **Sev / Lik:** Medium-High / Medium.

### H-14 Signup flood drives provider, email and cost (H, E)
- **Scenario:** legacy G2 repeated: 160 signups a month, 142 virtual accounts. Now: verified-only wallets, but verification emails
  flood (P12), and the provider's account cap (default 1,000, P9-37) is reached by verified fakes.
- **Expected control:** per-IP/identifier limits, the CAPTCHA hook (D14), wallet only after verification, worker concurrency caps.
- **Test strategy:** abuse test in CI at the rate limiter's limits with the fake provider counting calls; assertion that the provider
  call count ≤ verified businesses. **Owner:** P3, P9, P12, P15 (WAF). **Sev / Lik:** Medium / High (it happened).

### H-15 Links and templates built from tenant text (A, E)
- **Scenario:** a business name or branch name with markup, newline or a URL ends up in an invitation or notification email; a link
  is built from the request's Host header; open redirect on accept/verify.
- **Expected control:** text escaped per channel; links built from configuration only.
- **Test strategy:** hostile-string corpus through every template; Host-header spoof test. **Evidence:** known limitation 5 (P4). **Owner:** P12. **Sev / Lik:** Medium / Medium.

### H-16 Uploads and documents (A, G, B)
- **Scenario:** a disguised executable, an oversized or compressed bomb, a path traversal name, a signed URL shared or never
  expiring, one tenant's KYC document read by another, a document outliving anonymisation.
- **Expected control:** type by content, size cap, random storage keys, short-lived signed URLs bound to tenant, private bucket.
- **Test strategy:** negative corpus; URL expiry boundary; cross-tenant fetch. **Evidence:** none (P12 unbuilt). **Owner:** P12. **Sev / Lik:** High / Medium.

### H-17 Bearer tokens and browser storage (B, G)
- **Scenario:** an agent's or customer's refresh token stolen from a device or stored by P13 in `localStorage` (the legacy kept 13
  keys); a token replay after rotation.
- **Expected control:** rotation with reuse detection (P3/P4); the web uses HttpOnly cookies and stores nothing sensitive.
- **Test strategy:** replay; static search of the web build for storage use; Playwright asserting storage contents after login.
- **Evidence:** `sessions-api.test.ts`, `agent-auth-api.test.ts`. **Owner:** P3/P4, P13. **Sev / Lik:** High / Medium.

### H-18 Migrations from parallel lanes (F)
- **Scenario:** two lanes add migrations touching one table, or the same timestamp; forward-only order differs between environments;
  PR #13's `20261119000100` meets P10's migrations; a lane's migration takes a long lock on a populated table (the P4.3 note).
- **Expected control:** apply-from-zero and upgrade-from-previous both pass on the union; `migrations.test.ts`, `mixed-version.test.ts`.
- **Test strategy:** in CI, apply the union of lane heads in the proposed merge order into a scratch database (integration strategy
  option 3); check lock footprints. **Owner:** P1 owns the mechanism; P14 the union test. **Sev / Lik:** High / Medium.

### H-19 Secrets and the test harness itself (F, E)
- **Scenario:** the sandbox workflow's test key exposed to a fork's pull request; a journey log or artifact captures a secret or
  personal data; P14's fixtures contain something real; the secret scan's shared fingerprints (P-14) mask a real finding.
- **Expected control:** on-demand workflow, secrets only for trusted refs; artifacts scanned; fingerprints read by the reviewer.
- **Test strategy:** CI checks that no workflow exposes a secret to `pull_request` from forks; the leak sweep over journey logs.
- **Owner:** P14, P15. **Sev / Lik:** High / Low.

### H-20 Time (A, D)
- **Scenario:** trial end, 15-day inactivity, the 31-day cycle and monthly billing at a day or timezone boundary (Lagos vs UTC),
  daylight changes, a clock moved in a test environment, DB clock vs app clock.
- **Expected control:** one authority for time (the database clock); business dates defined with a stated timezone.
- **Test strategy:** boundary tests at 23:59/00:00 in both zones, day 30/31/32; the clock-skew lesson of P3. **Owner:** P8, P10. **Sev / Lik:** Medium / High.

### H-21 A payout is reversed after it was reported successful (D, E)
- **Scenario:** P9 condition 13: an order is final once it succeeds, so a late reversal returns money to the provider balance the
  books do not show; P10 decides the treatment.
- **Expected control:** a reversal event creates a visible adjustment and a finding.
- **Test strategy:** state-transition with a late reversal event; reconciler difference equals the reversal. **Owner:** P10. **Sev / Lik:** High / Low.

### H-22 New audiences and enumeration (B, H)
- **Scenario:** customer login and invitation acceptance leak whether a phone or email exists, or accept unlimited guesses.
- **Expected control:** identical answers; per-IP and identifier limits (as for the other audiences).
- **Test strategy:** extend the P3 enumeration and rate tests to every audience. **Evidence:** `accounts-api.test.ts`, `rate-limit-*.test.ts`. **Owner:** P7, P3. **Sev / Lik:** Medium / Medium.

### H-23 Dependencies from several lanes (F)
- **Scenario:** a lane adds a package with an advisory, a postinstall script, or an unpinned version; lockfile conflicts resolved by
  taking the newer; tools downloaded without checksums.
- **Expected control:** exact pins, age rule, checksum-verified tools (as `ci.yml` does).
- **Test strategy:** dependency scan on the union lockfile at a stated date; diff of new packages per lane reviewed. **Owner:** each lane; P14 audits. **Sev / Lik:** Medium / Medium.

### H-24 Restore replays what already happened (F, D)
- **Scenario:** a database restored from backup (P15) re-presents provider events, orders in doubt, leases and queued emails that
  already took effect outside the database; the worker sends again.
- **Expected control:** provider references are unique; orders in doubt are looked up, never re-sent; a post-restore reconciliation
  runs before the worker starts.
- **Test strategy:** CI restore of a dump into a throwaway database, then run the worker against a fake provider that remembers
  what it was sent: no second payout, no second credit. **PROD (open):** a real restore rehearsal in P15's environment.
- **Evidence:** none. **Owner:** P15 + P9. **Sev / Lik:** Critical / Low.

(Entries H-11 to H-24 give the fields that differ; the unstated fields follow the same pattern: asset = the named store of money or
data, actor = the stated party, failure behaviour = refuse or complete whole, never half; evidence at a SHA is added when each test
runs. The reviewer may require the full 12-field form for any entry; I have not hidden any.)

## 7. Validation areas (what P14's combined tests assert)

| Area | Combined validation | Register |
|---|---|---|
| Shared services (audit, idempotency, outbox, clock, rate limits) | One behaviour per shared service across every lane; new lanes cannot opt out | H-02, H-11, H-13, H-20 |
| Database ownership and tenant isolation | Every table with a tenant column has RLS and a composite key; each lane's tables are owned by the migrator and reachable only through its functions; platform ledger and platform reads separated | H-09, H-12, H-18 |
| API authorization and contract | Matrices run on the union; a *suspended* axis; every `public`/`self` declaration reviewed; spec drift and breaking-change check on the union | H-05, H-09 |
| Financial lifecycle and ledger integrity | The invariant check after every journey; properties over random sequences across P8, P9, P10, P11; five payment states kept apart | H-01, H-03, H-07, H-21 |
| Worker and deployment security | Role separation, leases, restart and restore; PROD half recorded open | H-04, H-24 |
| Cross-phase failure testing | Each combination in the parent's examples: P10 vs P9 state change (H-01), P12 vs P10 retries (H-02), P11 vs unavailable payouts (H-03), P15 vs P9's job assumptions (H-04) | |

## 8. Evidence requirements and residual risk

1. Every register entry gets a **row in the findings register** when tested: the SHA of the code under test, the run id, the
   result, and the owner. A claim without both is not evidence.
2. **High and Critical scenarios** (H-01, H-03, H-04, H-05, H-07, H-10, H-12, H-24 and any added) need a written test before closure.
3. **Residual risk** is reported per scenario as: closed by IMPL evidence at SHA; open with the PROD gate named; or accepted by the
   lead with the reasoning and date. "Accepted" is never the default.
4. The report **separates** what CI proved from what only an environment, a provider, a lawyer or the owner can prove.

## 9. Closure gates for the hostile-validation work

| Gate | Condition |
|---|---|
| G-1 | Every phase P5 to P15 has a hostile-validation section in its plan; P14 has read each |
| G-2 | The scenarios are defined in the full 12-field form, reviewed independently, and extended for each lane as it merges |
| G-3 | A test exists, in CI, for every High or Critical scenario; each failure is a finding |
| G-4 | Evidence is tied to exact SHAs and CI runs read for those SHAs |
| G-5 | No unresolved Critical defect; a High is fixed or accepted by the lead in writing with its residual risk |
| G-6 | Residual risk documented per scenario (§8.3), with PROD items listed open |
| G-7 | Every cross-phase dependency is validated (implementation-required, on a SHA in the tree under test) or **gated** by name (planning-only, or its phase unmerged) |
| G-8 | No test was weakened, skipped or retried to green; any quarantine has the lead's written reasoning |

## 10. Plan consequence

A new work package, **WP-9 hostile validation**, is added: it depends on WP-3 (baseline) and WP-5's harness; the *design* work
(completing the 12-field form for H-11 to H-24, adversarial review of each lane's plan) is read-only and can start with WP-1 to
WP-4; the tests need code authorization.
