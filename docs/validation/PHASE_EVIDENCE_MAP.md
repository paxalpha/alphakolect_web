# Evidence needed from every phase, P5 to P15

**Pins:** every SHA below is historical (read on 28 November 2026); the governing pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`, and the integration order is `INTEGRATION_ORDER_VALIDATION.md`.

**Status:** draft for the independent reviewer and the parent's cross-phase architecture review. Added at the reviewer's request.
**Pins:** `main` `031e4db138c6955d16a17b27998c5dc54a26eb10`; lane heads as in plan §6. Evidence classes (IMPL, SANDBOX, UAT, PROD)
are those of plan §1: implementation evidence is kept apart from production readiness in every row below.

## 1. Two kinds of dependency

Pinning a SHA records which version P14 *relies on*. It does not put that code on this branch, which is cut from `main`.

| Kind | Meaning | What P14 may do with it |
|---|---|---|
| **Planning-only** | P14 needs the phase's *documents* (plan, exit criteria, owner decisions) to write its own plan | Read the pinned document. Nothing is executed. Satisfied today for every phase |
| **Implementation-required** | P14 can only produce evidence by running the phase's *code* or reading its CI result | Needs that code in the tree under test: on `main`, or checked out at the pinned SHA in a CI run. Until then the row stays NOT BUILT or open |

## 2. Per phase: what P14 needs, and of which kind

"On main" was verified by ancestry for P6 to P8 and by the committed spec for P5 and P9 (TransactPay). Every phase's exit criteria are
in `RESTRUCTURING_MAP.md` §7.2.

| Phase | In the tree P14 branches from? | Dependency kind | Parity evidence | Traceability evidence | Security evidence | Integration evidence |
|---|---|---|---|---|---|---|
| **P5** authorization and audit | Yes (on `main`; its PR was reported awaiting the owner's merge, but the endpoints are in the committed spec) | Implementation-required, **satisfied** | Platform staff, roles, audit-log legacy routes (appendix rows for `/superadmin` roles, staff, logs; `/roles`, `/staff`) | 3.0, 3.1, 11.2 (retention), 11.4 | Matrices, audit catalogue, retention purge, accepted residual risks (security plan §7) | J-02, J-10; invariant check item 4 |
| **P6** ledger | Yes, merged (`c2df1ad`) | Impl-required, satisfied | `/accounting/*` legacy routes (24 appendix rows) | 9.1 (accounting), 11.1, 4.4 | Immutability, role privileges, projections | The invariant check is built on P6's properties; every journey ends with it |
| **P7** customers | Yes, merged (`6bb97e0`) | Impl-required, satisfied | `/customers`, agent assignment | 3.0 (agents), 11.3, 5.1 (enrolment is P8) | Assignment rule, anonymisation, customer audience | J-03, J-07 |
| **P8** savings | Yes, merged (`0f7f15e`) | Impl-required, satisfied | `/collections`, `/remittances`, `/packages`, `/customer-wallets` routes | 5.1 to 5.3, 5.5, 5.6, 6.1, 6.2, 7.1, 7.3, 7.4 (7.2 half) | Races, idempotency, one-credit | J-04, J-05, J-06 |
| **P9** payments | Yes, with the **TransactPay** adapter (PR #11). The Paystack revision is **not** in the tree | **TransactPay rows: impl-required, satisfied. Paystack rows: impl-required, NOT satisfied** (needs `feat/p9-paystack` `7a80448022bd88d4c34d99645b4066f0b18aaf9d`, PR #13) | `/webhooks/transactpay`, `/wallet*` | 2.3, 4.1, 4.3, T2; 4.2, 2.4, T1, T3 EXTERNAL | Webhook door, worker role separation, forged and replayed events; **SANDBOX** evidence consumed from P9's folder, never produced by P14 | J-01, J-08 on the fake provider; the Paystack variant after PR #13 merges |
| **P10** billing | No: lane documents only (`feat/p10-billing-paystack` `ee42e1d7b7ac629bde6c13a0d86dae0339645a2b`) | **Planning-only now; impl-required** for every rule 10.x, 2.5, 1.3 and journey J-12 | `/merchant/subscription`, `/reactivate`, `/superadmin` plans, `/admin/billing` (8 appendix rows DEFERRED) | 1.3, 2.5, 10.1 to 10.6a (11 NOT BUILT rows with P11) | Charge between wallets, suspension per audience, payouts (off; P9-22), fee and VAT postings | J-12, S-12 to S-14. Needs the "activity" definition and a payout accounting treatment (P9 §16.4 condition 13) |
| **P11** loans, investments | No: lane documents only (`63a8b798496bf0f8544474c3984d551e8180e2bf`) | Planning-only now; impl-required for 8.x, 7.2, 9.1 | `/loans`, `/loan-applications`, `/repayments`, `/investment*` (32 rows DEFERRED) | 8.1 to 8.3, 7.2, 9.1 | Repayment from the wallet, repayment races | J-13, S-15 |
| **P12** notifications, documents, KYC, support | No: lane documents only (`f933cb8249f7bb4b8c7a711eab4c08bee66b9930`) | Planning-only now; impl-required for upload, outbox, tier limits | support, tiers, verifications, uploads | 9.1 | Upload limits and signed URLs (finding S7), email content, KYC data | J-14, S-16. Also the scheduled audit purge (P5 obligation 6) |
| **P13** frontend | No: lane documents only (`61cf7fd812c1ce79c4de4b3c88e143e50ddc19d2`) | Planning-only now; impl-required for UI parity, rule 10.4's redirect, Playwright flows | Screens and the 5 legacy broken UI calls (inventory §E) | 10.4 | XSS, CSRF through the UI, `middleware.ts`, no secrets in browser storage | J-15; S-scripts on real screens |
| **P14** | this lane | n/a | | | | |
| **P15** infrastructure | No: lane documents plus the Paystack revision (`3957d989919ba0dba7c95faf2d38d00f519f1b7c`) | Planning-only now; impl-required for staging, backups, restore, monitoring, worker separation | None (not a feature) | 12.1 (production half), 1.4 | TLS, proxy rules, secrets, the five P5 obligations, P9 conditions 9, 10, 12 | J-16; the UAT environment |

**Dependencies on the Paystack branch.** Several lanes (P10, P15) already contain PR #13's content. That makes `7a80448` an
upstream of at least three lanes, which is itself a cross-phase risk: if PR #13 changes, three lanes change (plan R-3).

## 3. Integration strategy (proposal; P14 changes no branch)

P14 stays cut from `main` and does not merge any lane into itself. Evidence for a lane that is not on `main` is gathered one of
three ways, in this order of preference:

1. **Wait for the merge, then validate on `main`.** Cleanest; used for P10 to P13 and P15. Until then their rows stay NOT BUILT
   or open (WP-7 re-verifies at each merge).
2. **Validate a lane in place, in its own PR's CI.** P14 *reads* that lane's CI result on its exact head and records the SHA. P14
   adds nothing to the lane's branch. This is available now for P9 (PR #13's own run).
3. **A throwaway validation run of P14's journeys against a lane's SHA** (a manual-dispatch workflow that checks out the lane's SHA
   beside P14's tests, in a scratch run, never merged). Needs a `ci.yml`-adjacent workflow, which is shared code and so needs the
   parent's and reviewer's approval. **Proposed only for P9 Paystack**, because no real merge date exists and J-08 and rule 2.3
   depend on it. **Recommendation:** adopt 1 and 2 now; decide on 3 after the plan is approved.

**For the parent's decision** (not mine): whether to create a merge-only `integration/validation` branch that carries merged
lanes in dependency order (P9 Paystack, then P10, P11 and P12, then P13, then P15) so P14's journeys can run on a union before
`main` has it. It would make cross-lane conflicts visible early, at the price of another branch to keep in step. I recommend it
only if the lanes are expected to stay unmerged for weeks.

## 4. Artefacts: owned, consumed, and avoided duplicates

| Artefact | Owner | P14's use |
|---|---|---|
| Parity inventory and route appendix; traceability matrix and amendment register; problems log; findings register; validation log; the final report | **P14 owns** | Created and maintained here |
| Journey tests (`apps/api/test/journeys/`), the post-journey invariant check, UAT scripts, the sign-off form and records | **P14 owns** (after approval) | New |
| Tenant isolation matrix, authorization matrix, leak sweep, audit coverage, route parity, spec drift | P4, P5, P3, P2 | **Consumed.** P14 adds journeys *after* them and never copies a matrix. Where a new endpoint is missing from a matrix the owning lane fixes it |
| Ledger property tests (balanced, projection = Σ lines, immutability) | P6 | **Consumed.** The invariant check *calls* the same SQL checks; it does not re-implement the rules, so the two cannot drift |
| Provider contract suite, fake provider, sandbox suite and its evidence | P9 | **Consumed.** P14 never runs, authorizes or re-runs D2 |
| Playwright flows for the web | P13 | **Consumed.** P14 only maps them to matrix rows; the map assigns them to P13's exit |
| Backup, restore and monitoring evidence | P15 | **Consumed** for the production half of the security report |
| Where overlap is accepted | | J-04 re-exercises P8's rules end to end and J-08 re-exercises P9's events end to end. This is deliberate duplication at a different level (a whole chain, with the invariant check after it), not of assertions, and the journeys cite the unit tests rather than restating them |

## 5. Worker and deployment assumptions

Stated so the parent can check them against P9, P12 and P15. **All are assumptions read from P9's plan, not verified in running
infrastructure.**

1. **The payments worker is a separate process** (`apps/api/src/worker.ts`) under its own database role (`alphakolect_worker`), with
   credentials the API cannot read and no role memberships (P9-27). Journeys that need it start it as a child process in CI, as
   `worker.test.ts` does today. Separation *at runtime* is P15's (P9 condition 10) and is PROD.
2. **CI provides PostgreSQL 16 as a service and nothing else.** No Paystack account, no live key, no network to a provider; the
   sandbox workflow is on demand and holds a test key only.
3. **No queue or scheduler exists yet.** The audit purge runs by hand until P12 supplies a job runner (P5 obligation 6); billing
   (P10) will need one. Journeys that depend on timed jobs (trial end, monthly charge, 15-day inactivity) must control the clock
   from the database, not wait.
4. **A single region and a single database for the staging environment** is assumed for UAT; the standby, 5-minute and 1-hour
   recovery targets are P15's and are never claimed by P14.
5. **Email is an in-memory or Mailpit sender** until P12's outbox; email-dependent journeys read the captured message.
6. **The proxy and TLS are not in the loop** in CI; any security result that depends on them (client IP handling, headers added by
   the proxy, Paystack's source addresses) is PROD and recorded open.
7. **Migrations are forward-only and run by the migrator role**; the upgrade-path suite assumes the previous merged commit as "the
   previous release".

## 6. What this changes elsewhere in the plan

Plan §6 gains a column in spirit: each dependency there is either planning-only (all of them, today) or implementation-required
(from the rows above). WP-7 is the mechanism that converts the second kind into evidence, one merge at a time.
