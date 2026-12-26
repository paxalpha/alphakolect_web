# Integration test plan

**Status:** draft for the independent reviewer. **Pins:** `main` `031e4db`; baseline CI read on PR #18's head `d51574f`
(run `46095681421`). **No test is written by this plan.** It says what the integration suite proves, journey by journey, which
journeys can run now and which wait for a phase, and how the results become evidence. All execution is in GitHub Actions on
the pull request.

## 1. What exists, and what is missing

**Exists (read from the CI log, F11):** contracts 105 tests, database 909, API 2,100 (4 skipped), and a concurrency suite of 38.
They are strong at the level of **one module and one rule**: every guard is mutation-checked; there are registry-driven
matrices for tenant isolation (all tenant endpoints) and authorization (every permission endpoint × 13 kinds of actor); a leak
sweep runs the identity journeys; the payments worker is exercised as its own process under its own database role.

**Missing:** a test that follows **one business event across modules**, as a person would do it, and then asserts everything
that must be true afterwards. Today the savings tests post collections; the ledger tests post entries; the payments tests
process events; no test starts at "a stranger signs up" and ends at "the owner reads a balanced trial balance and the audit
record". Rules like 5.6 (cash counts on approval) and 11.4 (every change is recorded) are properties of the *whole* chain.
That is what this phase adds. It also adds the **post-journey invariant check** (§4), which any journey can call.

## 2. Principles

1. **Everything in GitHub Actions on the pull request.** A laptop runs only a small check while writing. A claim of "passes"
   is made only after reading the run for the exact head commit.
2. **Synthetic data only.** No legacy data, no real person, no real account. Fixtures are generated; names are marked.
3. **The fake provider by default; the provider's test mode on demand.** The journeys run with `FakeProvider`. Anything that
   needs the real provider runs only in the on-demand sandbox workflow, with a test key held in a repository secret, and its
   evidence is recorded as **SANDBOX**, never as IMPL (plan §1). No live key is ever present.
4. **Journeys assert effects, not implementation.** They call the HTTP API and read through the API and through read-only
   database queries for invariants. They do not call internal functions, so a refactor that preserves behaviour does not break
   them.
5. **Re-run from a clean baseline first.** Before adding anything, WP-2 reads CI on `main` and on each lane head to confirm the
   existing suites are green on the exact commit being validated (problem P-09: early phases' evidence is partly reported, not
   read).
6. **Flakiness is a defect, not noise.** P3's one-off failure was traced to clock skew in a test, memory exhaustion and a short
   timeout; the lessons are adopted: measure durations on the database clock, cap workers, give database-heavy tests a generous
   timeout, and make a failing run show the cause. The journey suite is repeated in CI before it is trusted (§7).

## 3. Journeys

"Rules" are the traceability matrix rows each journey exercises. "Can run" is about the code **on `main` at `031e4db`**.

| ID | Journey | Actors | Rules | Can run now | Waits for |
|---|---|---|---|---|---|
| J-01 | **A business is born.** A stranger signs up; an unverified business gets no wallet; verifying makes it active; the worker requests its wallet (fake provider); the owner signs in | stranger, owner, worker | 2.1, 2.2, 2.3, 4.3 | Yes | Paystack: wallet creation is off until condition 3 (P9-23): the Paystack version waits |
| J-02 | **The owner builds the team.** Branch, role with permissions, invitation of a staff member and an agent; both accept; membership selection when one identity has several businesses; the agent is deactivated and cannot sign in or refresh | owner, staff, agent | 3.0, 10.6b | Yes | none |
| J-03 | **A customer joins.** Created by staff and by an agent; assigned to an agent; enrolled on a package; a change of package mid-cycle waits for the next cycle; an app invitation; the customer signs in and sees only their own record | staff, agent, customer | 3.0, 5.1, 3.1 | Yes | none |
| J-04 | **The daily cash cycle.** The assigned agent records collections (including several days at once); nothing is in savings; the owner approves a remittance whose cash covers some; the rest stay recorded; first-contribution fee and percentage fee entries are posted with their narrative; the trial balance and the customer's statement agree | agent, owner | 5.2, 5.3, 5.5, 5.6, 6.1, 6.2, 11.4 | Yes | none |
| J-05 | **Money out.** Cash withdrawal; transfer to and from target savings; an over-balance withdrawal refused; two concurrent withdrawals of the whole balance, one paid | staff with permission | 7.1, 7.3, 7.4 | Yes | The loan destination (7.2) waits for P11 |
| J-06 | **A mistake.** A collection cancelled before approval with a reason; after approval the correction is a visible reversal; nothing is deleted; reports still balance | owner | 11.1 | Yes | none |
| J-07 | **Forget a customer.** Anonymisation removes the person's details; savings and entries remain, nameless; the activity record holds no personal detail | owner | 11.3, 11.4 | Yes | none |
| J-08 | **Money from outside.** A provider notification arrives; it is stored, verified, confirmed with the provider, credited once; a replay and a forgery credit nothing; an unmatched payment waits for classification; the reconciler reports a drift | worker, platform staff | 4.1, 4.3, T2 | Yes, with the fake provider, **except the fee behaviour**: the missing-fee defect F-1 means credit-correctness assertions wait for the correction (`X_ACTION_TESTS.md` §5) | The Paystack signature, fee and settlement behaviour: PR #13, then the sandbox run (SANDBOX, D2a to D2c, held) |
| J-09 | **Two businesses at once.** J-04 run in parallel by two businesses; nothing of one is visible to the other in any response, list, error or audit read; the platform sees both only by permission | two owners, platform staff | 3.1 | Yes | none |
| J-10 | **The platform's view.** Platform staff with and without a grant list businesses, members and audit events; reserved powers (deactivate a business, transfer ownership) need the super admin; MFA is required | super admin, platform staff | 3.0 | Yes | none |
| J-11 | **Live-wallet collection and repayment.** A customer pays a contribution from their Live wallet; the books move wallet to wallet and record in the Collection wallet | customer, owner | 5.4, 5.6, 8.2, 4.5 | No | P8b, custody (OPEN-12), Paystack's customer-identity answer |
| J-12 | **Billing and suspension.** The trial ends; a charge from the business's wallet to the Platform wallet; insufficient funds suspends, per audience; paying restores at once; the global pause stops billing | owner, staff, agent, customer, platform | 1.3, 2.5, 10.1 to 10.6a | No | P10 (and P13 for the redirect) |
| J-13 | **Loans.** Application, approval, disbursement, repayment from the wallet and from a withdrawal | customer, owner | 8.1 to 8.3, 7.2 | No | P11 |
| J-14 | **Documents, notifications, KYC, support.** Uploads (type and size limits, signed-URL expiry), email outbox, tier limits enforced in payments | all | 9.1 | No | P12 |
| J-15 | **The screens.** Browser tests: sign in per audience; collection to remittance to approval; withdrawal; suspension redirect | all | map §7.2 P13 | No | P13 (Playwright) |
| J-16 | **Cutover rehearsal.** Restore from backup into a clean environment; migrations on a populated database; rollback | operator | PROD | No | P15 |

## 4. The post-journey invariant check

**Superseded by `FINANCIAL_INVARIANT_CHECK.md`**, which defines the reusable end-to-end check as eight questions (FI-1 to FI-8: the state
changed exactly once; entries balance; the projection matches the ledger; the provider record agrees; the outbox record exists; a
duplicate does not duplicate; a rollback leaves nothing; an unauthorized tenant cannot do or see it) and maps every journey to
the checks it must call. The earlier six-point list is kept in git history; where it differs, the new file governs. Any journey that
moves or records money ends by calling the check; omitting it is a defect in the journey.

## 5. Other suites in this plan

| Suite | What | Now / waits |
|---|---|---|
| **Upgrade path** | Apply the migrations of `main` to a database populated by the previous release's fixtures and run J-04 on it; extends `mixed-version.test.ts` | Now (needs a recorded "previous release": the last merged commit) |
| **Failure injection** | Kill the worker mid-order; drop the database connection mid-approval; let an audit write fail: in each case nothing is half-written and nothing is lost or doubled | Partly exists (P5 failure injection, P8 R2, P9 R3); extend to whole journeys; the process-level cases need P15's environment |
| **Concurrency** | The existing concurrency suite (38 tests) plus journeys' own races (two approvals of one remittance; cancel racing approve; two invitations accepted at once) | Now |
| **Performance and soak** | Throughput and latency of the hot paths (record a collection, approve a remittance, statement read) at the planning volumes of §5a | **Unblocked against a planning assumption** (decision Q5); to be redone when real figures exist |
| **Contract** | The existing spec drift, breaking-change and round-trip checks; add a check that every journey step used a documented operation | Now |
| **Provider sandbox** | The on-demand provider suite; the D2 gates (P9 §16.13) are the reviewer's, not P14's | Held by P9; P14 only consumes the evidence |

## 5a. The performance profile (a planning assumption, not a fact)

From decision Q5 (the lead, 8 December 2026). **To be replaced by the user's real figures when they are known.**

| Load | Businesses | Customers | Agents | Collections a day |
|---|---|---|---|---|
| Pilot | 1 to 3 | 1,000 | 20 | 2,000 |
| **Target** (ten times the pilot) | 30 | 10,000 | 200 | 20,000 |

The decision places the peaks in the **2-hour end-of-day remittance window** and does not say what share of the day falls in it.
**P14's test-design choice, taken as the cautious one:** the whole day's target volume arrives in the window. Derived by
arithmetic, not given: about 2.8 collections a second on average over the window; 200 remittances of about 100 collections each if
every agent hands in once.

Two things to keep in view:

1. The pilot figures mean two collections per customer a day. A daily contribution is usually one, so this errs high.
2. **No pass or fail threshold is given.** Recommended and taken: the first run **measures** (throughput, latency at the 50th,
   95th and 99th percentiles, lock waits, errors), and thresholds are set from it by the lead before it is used as a gate. A run
   on a CI runner is implementation evidence about the software; **it is not capacity evidence for production**, which needs the
   deployed environment (P15).

## 6. Where the code would live (decision D-2)

The map's three-package rule forbids a new package for tests. **Recommendation:** `apps/api/test/journeys/`, importing the
existing `test/support` helpers, run by the existing `pnpm test` (and `test:concurrency` for races), with a `journeys` tag so a
failing journey is reported by name. The alternative, a separate workflow job, would need a change to `ci.yml`, which is shared
code and reviewed with the lane that owns CI. No file is created until the plan is approved.

## 7. Evidence and exit

| Criterion | How it is read |
|---|---|
| Journeys J-01 to J-10 pass in CI on the exact head | The run's log, read, with the commit SHA written beside the claim |
| The suite is stable | **Ten consecutive green runs** on the final head via a manual dispatch (P3 used twenty for the whole suite; ten journeys is a smaller surface; decision D-7) |
| Each journey names the matrix rows it proves, and the matrix cites the journey | A two-way check at report time |
| The invariant check ran at the end of every journey | A journey without it fails a lint-style test of the journey files |
| Failures are findings | Each failure becomes a row in the problems log or the findings register, with its owner |

**Exit for P14's integration work** is J-01 to J-10 stable, J-11 to J-16 recorded as **gated with the phase that unblocks
them** and re-opened as each merges. A passing integration suite on the fake provider is **IMPL**. It is not evidence that a
real deposit reaches a real wallet, that the provider behaves as documented, or that the environment is safe (plan §1).
