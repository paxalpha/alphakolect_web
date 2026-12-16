# P14 problems log

Problems noticed while recovering, recorded without waiting to be told. Each has a source (so the reviewer can check it), its
effect on validation, and what this plan does about it. **Status** is `open` unless a later commit closes it. Kinds: C
contradiction between documents; G gap; S stale assumption; R risk. New problems are appended; none is deleted (a closed one
keeps its row and says how it closed).

## Open blockers, kept visible (P-22, P-24, P-25, P-34; updated 9 December 2026, after the merges)

Four problems are kept at the top of this log (**P-22 and P-34 closed on 9 December**; the merges are recorded on [PR #22](https://github.com/paxalpha/alphakolect_web/pull/22#issuecomment-7538317721)); the review register on PR #22 names them R1-9, R1-8, R1-11 and R1-10. None is closed by a re-run, a weaker test or a
note. Round 3 verdicts below are the final reviewer's (the user confirmed this to the lead, who told P14), as recorded on [PR #22](https://github.com/paxalpha/alphakolect_web/pull/22#issuecomment-7532345484). "Owner" is the phase that must act; P14 fixes none of them.

| ID | What | Owner | Closing evidence | State now |
|---|---|---|---|---|
| **P-25** (R1-11) | The lock analysis read a null function definition: four occurrences on three PRs | P14 | Three steps, in order: **(1)** the reviewer's acceptance of PR #24; **(2)** clean runs after its merge, counted by the rule in this log (at least 50); **(3)** the check of the lock-order guard, so it can be relied on as evidence again | **Open.** The fix is in PR #24 (it was a draft until merged), brought up to date with `main` (`e399983`) on 9 December: head `826d6cf`, green on CI `48227427628`, Web end to end `48227427798` and Operations `48227427654` (earlier head `a1a0864`, run `47698538402`; evidence in `evidence/p25-fix/RESULTS.md`). The lead approved the approach with conditions; no independent reviewer's acceptance is recorded; PR #24 is **merged** (9 December, `bc6d2f9`; push runs CI `48229931138`, Web end to end `48229931128`, Operations `48229931134`, all passed). **The clean-run count is 7 of 50**, in the section "P-25: the clean-run count". Still open: the count, the check of the lock-order guard, and the independent reviewer's acceptance |
| **P-34** (R1-10) | The worker's last log lines could be written out of order (`worker-process.test.ts`) | **P9** | **Fix accepted by the final reviewer (round 3, 8 December), with the trade-off below. Closes on merge into `main`** (#13) | **CLOSED, 9 December.** Merged by #13 into `main` (`0c956f6`), worker and API (the API fix is `4018508`). `main` at `e399983` writes synchronously in `worker.ts` and `server.ts` and its CI passed (run `48213407904`). Before the merge: the API test failed first (run `48155038356`) and passed with the fix (run `48157051190`); the worker tests passed in six runs read on PR #13. A branch without these commits can still show the old race |
| **P-22** (R1-9) | The worker-role check did not reject excess function grants | P14 for the worker-role check; P15, P9 and each domain phase for the rest | **Fix accepted by the final reviewer (round 3, 8 December). Closes on merge into `main`** (#28 into #13, then #13) | **CLOSED, 9 December.** Merged by #28 into #13 (`99830db`), then #13 into `main` (`0c956f6`). `main` at `e399983` carries the allowlist check and its CI passed (run `48213407904`). Before the merge: red first, run `48148874773` on `a16c62c`; green, run `48158799074` on `d3a617d`. **Not covered by this closure:** every other role, the manifest and the run in each environment (`P22_CLOSURE_PLAN.md`) |
| **P-24** (R1-8) | Tenant isolation is proven on a direct connection only; the deployment must be shown to be direct and to use the right role | **P15** | A check that refuses pooler URLs green on PR #26, stated in the runbook (R1-8); then the deployment check of `P24_CLOSURE_PLAN.md` and P15's record from the real environment | **Pooler and database-port check accepted by the final reviewer (round 3, R2-1) and merged** (#26 into `main`, `6501d4d`). **Open:** the record from the real environment; nothing is deployed. Decision: no pooler in the first release |

**P-34, trade-off accepted with the fix.** The worker and the API now write their log synchronously, so a blocked stdout can stall the API. The reviewer accepts this for a low-volume pilot on a single machine. The acceptance covers that setting only. P15 puts it in the operator runbook.

**P-22, maintenance duty.** A migration that gives the worker a new function must add its signature to the allowlist in `packages/db/sql/checks/worker-role.sql` in the same change, and one that removes or re-signs a function must update the list too. Otherwise the check refuses the role and `worker-role.test.ts` fails.

**R2-4, closed 9 December.** The temporary CI helper `ci-open-branches.sh` is removed (#30, `e399983`). On that commit CI (run `48213407904`), Web end to end (`48213407938`) and Operations (`48213407872`) passed on the first attempt.

## P-34: kept beside P-25 (intermittent test failure, root cause UNCONFIRMED)

**CLOSED 9 December 2026** (see the open blockers above). The record below is kept as written.

| Field | Value |
|---|---|
| ID and status | **P-34. INTERMITTENT TEST FAILURE, ROOT CAUSE UNCONFIRMED.** **Three occurrences of the existing test** (see "update 2" below; the fields in this table describe the first). Reported by the parent; I read the failed log and the test |
| Run | PR #14 (`feat/p10-billing-paystack`), run `47019141939`, **attempt 1**, head `938b8c5fceb83391d71724174255f8628c8ab729`, started 2026-12-03 02:22:15 UTC. **Not re-run** |
| Test | `apps/api/test/payments/worker-process.test.ts`, "the worker process (Linux) > runs successive passes, says so, and ends cleanly on SIGTERM with its connections closed", line 118; introduced in `f545b3f` (27 November, P9) |
| Failure | `AssertionError: expected 6 to be less than 5`: in the captured log lines, "Worker stopped: its database connections are closed" appears at position 5, **before** "Worker stopping" at position 6, where the test requires the reverse. The earlier assertions in the test had passed, including exit code 0 and stopping within 10 seconds |
| Totals in that run | API tests: **1 failed, 2167 passed, 3 skipped** of 2171 (1 file of 66 failed); `packages/db` 914 of 914 and `packages/contracts` 105 of 105 passed |
| Change under test | Documents only. `git diff 7a80448 938b8c5 -- apps packages` is empty, and so is the same diff for the earlier head `2ec391e`, whose run `46502363755` **passed**. The two heads differ in two documents. A pass on the same code on another head **closes nothing** |
| Excerpt | `docs/validation/evidence/p34-worker-process/occurrence-1.txt` |
| Cause | **Not established, and none is attributed here.** I did not reproduce it, and I did not determine whether the order differs in what the process wrote or in how the test captured it |
| Owner | **P9** (owner of the test and the worker process) |
| What it blocks | Citing this test as evidence that the worker shuts down in the stated order (relevant to H-04, H-30 and P9's local-integration claim that SIGTERM ends it cleanly) until explained or the owner accepts the risk in writing |
| Rules while open | Not re-run to obtain green; the test is **not** weakened, skipped or re-ordered to pass; closure needs a demonstrated cause, a fix and regression evidence |
| Next steps for the owner, in order | (1) keep the failing log; (2) have the failure print every captured line with its time and stream; (3) reproduce deterministically; (4) classify the cause from that evidence; (5) fix it, add the regression test, and count failures over a stated number of runs before and after |

### P-34 update 1 (4 December 2026): the FIRST version of the reproducing test did not reproduce the race (**SUPERSEDED by update 2**: P9 has redesigned that test; the result below stands only for the first version)

Source: `docs/architecture/CROSS_PHASE_HEAD_UPDATE_6.md` on `origin/feat/p9-paystack` (read at `598c93b`); I read both runs' logs.

| PR | Head | Logger change? | Run | The test "F-11: writes its last two lines in order even while the thread pool is busy" |
|---|---|---|---|---|
| #20 (proposal) | `8bcff7ca5d14c41497cfd2722f506fa421c8685e` | **with** it | `47023568020`, attempt 1, all jobs green | **passed** (1615 ms) |
| #21 (test only) | `87a183696649068fbdc264d7890a3caefa4192ca` | **without** it | `47023668986`, attempt 1, all jobs green | **passed** (1639 ms) |

`git diff` between the two heads names one file, `apps/api/src/worker.ts`. **A test that passes with and without the change does not separate fixed from unfixed code: it does not reproduce the race, and the pass on #20 is not evidence for the change.** The mechanism named F-11 has not been shown in CI (the head update reports a local reproduction by the lane, which I have not seen). **P-34 stays open, cause UNCONFIRMED.** Closure still needs a demonstrated cause, a test that fails without the fix and passes with it, and the fix; or a stated reason, accepted by the owner, why such a test is impractical.

### P-34 update 2 (4 December 2026): three occurrences of the existing test, and the redesigned F-11 test

Reported by the parent; **I read the three logs below myself.** Excerpts are in `docs/validation/evidence/p34-worker-process/`.

**The existing test** ("runs successive passes, says so, and ends cleanly on SIGTERM with its connections closed"), same assertion each time,
`expected 6 to be less than 5` ("Worker stopped…" captured before "Worker stopping"):

| # | PR | Head | Run (attempt 1, not re-run) | Line | API tests in that run |
|---|---|---|---|---|---|
| 1 | #14 (P10) | `938b8c5` | `47019141939` | 118 | 1 failed, 2167 passed, 3 skipped |
| 2 | #21 (P9 test only, **without** the logger change) | `e90a72cf2203bdbe70519923308d55130f5eae79` | `47224462197` | 125 | **2 failed** (this and the F-11 test), 2207 passed, 3 skipped |
| 3 | #13 (P9), **no logger change** | `7e10da9e9273bc820e9915fba42478c22ce915de` | `47224772069` | 118 | 1 failed, 2207 passed, 3 skipped |

`git diff ff472ea 7e10da9 -- apps packages` is **empty**: occurrence 3 is on the same code as run `47021788741` on `ff472ea`, which passed. A pass on
the same code closes nothing.

**The redesigned F-11 test** ("writes its last two lines in order even while the thread pool is busy"):

| PR | Head | Logger change | Run | F-11 test | Existing SIGTERM test | Job |
|---|---|---|---|---|---|---|
| #21 | `e90a72c` | **without** | `47224462197` | **FAILED**, `expected 4 to be less than 3` (line 150) | failed | failed |
| #20 | `c6f560f41a7a4e76c222abf95dc849de1f773d50` | **with** | `47224497337` | **passed** (6559 ms) | passed (2650 ms) | succeeded: API 2209 passed, 3 skipped; database 938; concurrency 38 |

`git diff e90a72c c6f560f` names one file, `apps/api/src/worker.ts`.

**What this does and does not show.**
- It is the **first time a CI test of this separates the two trees**: it failed without the change and passed with it. **One run of each is
  preliminary.** It does not give a failure rate for either tree, and a single pass is exactly what the unchanged code also produces most of the time.
- It does **not** by itself establish the cause of the existing test's three failures, which is **still UNCONFIRMED**; I attribute none. The new test
  shows a way to provoke the ordering; whether the three observed failures happened that way is not shown.
- **Count, with its limit:** 3 failures of the existing test among **at most 90** CI runs on P9-based branches (P9, P10, P15 and the proposals) since
  27 November; that includes 16 cancelled runs and runs that failed before reaching the test, so it is **not** a rate. Of the 9 failed runs among them,
  these three mention the test; older logs may have expired.
- **What closure still needs:** the F-11 test **repeated** a stated number of times on both trees (failing without, passing with, counts and run ids),
  the owner's account of why the existing test's failure is the same mechanism, the fix reviewed and authorized, and the regression test kept. A later
  passing run closes nothing. **P-34 stays OPEN.** PR #20 is a proposal, not authorized.

## A. Contradictions between documents

| ID | Kind | Problem | Source | Effect on P14 | Treatment | Status |
|---|---|---|---|---|---|---|
| P-01 | C | The signed rules name **TransactPay** (4.1 "each Live wallet is a TransactPay bank virtual account"; 2.4; T1 to T3), and say money moves **between** Live wallets (5.4, 8.2, 10.3). The provider is now **Paystack**, which documents **no transfer between accounts**; inside AlphaKolect a wallet-to-wallet move is a book entry (P9 plan §16.2, §16.6). | `BUSINESS_RULES.md` 4.1, 5.4, 8.2, 10.3, T1; P9 plan §16.2 (on `feat/p9-paystack`) | A test of "money moves from the customer's wallet to the business's" can pass as a book entry while the rule's text, read literally, describes a provider transfer. | The matrix marks these rows `REWORDING NEEDED` and tests the **observable** effect (balances, entries, narrative). The owner is asked to confirm the reading (`docs/business/P14_OWNER_UAT.md`, question Q3). | open |
| P-02 | C | Rule 4.2 "**every customer gets a Live wallet**" and 4.4 "customer wallets hold no money", against the P9 position that customer Live wallets are **feature-gated** by OPEN-12 (custody) and, with Paystack, by what Paystack requires of a dedicated account's customer (P9-23, P9-30, P9-31). | `BUSINESS_RULES.md` 4.2, 4.4; TARGET_ARCHITECTURE G3 (OPEN-12); P9 plan §16.5, §16.14 | Rule 4.2 cannot be demonstrated, even in test mode, until Paystack answers and OPEN-12 is settled. | Row 4.2 is `EXTERNAL`, not `GAP`; it cannot reach IMPL or UAT by this phase's work alone. | open |
| P-03 | C | Rule 10.6's text says an agent "**deactivated** for 15 days or more" counts as inactive; the clarification beneath it (26 September) says 10.6a is about **no activity for 15 days** (not the switch) and 10.6b is the login ban on deactivation. "Activity" itself is "still to define". | `BUSINESS_RULES.md` 10.6, 10.6a, 10.6b | Two readings of one rule; the matrix would otherwise test the wrong one. | The matrix tests **10.6a and 10.6b as the clarification states them**, and keeps 10.6 as a pointer. The definition of "activity" is P10's decision (proposed: a login or a recorded collection); P14 re-tests whatever P10 decides. | open |
| P-04 | C | The restructuring map's P14 exit says "**every BR-x.y covered**". Several rules cannot be covered by software: 1.1, 1.2, 1.4, 12.1 to 12.3 are statements about the owner's situation and promises; 11.2 is a retention promise with a stated exception. | `RESTRUCTURING_MAP.md` §7.2 P14 row; `BUSINESS_RULES.md` 1.x, 12.x | Read literally, the exit can never be met. | Proposed: three coverage kinds (software test / process or document evidence / external fact), each rule assigned one. A decision for the project lead (plan §8, D-1). | open |
| P-05 | C | The map's P8 exit lists tests for BR-7.1 to 7.4, and its P8 row says withdrawals go "cash / to loan". No "to loan repayment" destination exists in the savings module on `main`; rule 7.2's second half and rule 8.3 depend on loans (P11). | `RESTRUCTURING_MAP.md` §7.2 P8 row; `apps/api/src/modules/savings/` (no loan reference) | 7.2 is only half implemented; marking it covered by the P8 tests would overstate. | Row 7.2 is `PARTIAL`: cash covered, loan destination `NOT BUILT (P11)`. | open |

## B. Stale assumptions

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-06 | S | The map names `backend/swagger.js` + controller JSDoc as "the endpoint catalogue for parity checking". It documents **22** paths; the server registers **190** routes. | map §2.5; `@swagger` count 22 in `legacy/current-system/backend`; `server.js` | A parity check against swagger would miss most of the legacy surface. | The parity inventory is built from `server.js`'s route registrations, not swagger. | open (treated) |
| P-07 | S | The current-system inventory counts "≈35" `/superadmin` routes; `server.js` registers 47 (including 3 unauthenticated login and reset routes). | inventory §1.1; `server.js` | Parity totals differ by about a dozen; routes may be missed. | Counts in the parity inventory are from `server.js` and reproducible by the command recorded there. | open (treated) |
| P-08 | S | Test and doc names will move when P9's Paystack revision merges (`transactpay-provider.test.ts` goes; a Paystack adapter test and sandbox suite arrive; migration `20261119000100` and the webhook route `/v1/webhooks/paystack` replace `/v1/webhooks/transactpay`). | P9 plan §16.3, §16.7 | A matrix pinned to `main`'s file names will cite files that no longer exist after the merge. | Every IMPL cell cites file **and** test title **and** commit; the first pass is pinned to `031e4db` and is re-verified when P9 merges (plan §6). | open |
| P-09 | S | The map's P4 notes say "CI has not run on this branch" and give local evidence only; later closure addenda say CI passed "as reported by the owner". The evidence for early phases is partly the owner's report, not a CI run read in this session. | map §7.2 P1 to P5 notes | P14 cannot call P1 to P4 evidence "proven in CI" from the map alone. | The re-run on a fixed commit (integration plan §2) is itself the evidence; the map's claims are leads, not evidence. | open |

## C. Gaps

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-10 | G | No test names rules 2.1, 2.5, 3.1, 4.4, 4.5, 5.4, 7.2 (loan), 8.1 to 8.3, 9.1 (all but accounts), 10.1 to 10.6a, 11.2, 11.4. Some are covered without naming them (3.1 by the isolation matrix; 11.4 by the audit coverage test; 2.1 by the signup tests); the rest are genuine gaps or not built. | matrix §3 | The reviewer cannot find these by searching for the rule number. | The matrix records each with its evidence or its gap; a convention for tagging new tests with their rule is proposed (matrix §2). | open |
| P-11 | G | Rule 9.1 lists **investments, charges and fees, wallet tiers and KYC, support tickets, FAQs, announcements, accounting** as all in scope. On `main` only accounting (the ledger) exists; investments are P11, KYC/support/announcements are P12, and "charges" is placed in no phase's row. | `BUSINESS_RULES.md` 9.1; map §7.2 | "Charges and fees" may have no owner phase. | Recorded as a question for the project lead (plan §8, D-3): which phase owns the legacy `/charges` family (7 routes, 4 rows in production data)? | open | **Resolved 30 November 2026 for charges**: the owner chose to leave the legacy charges feature out (P13 form Q1); the fiscal-period part stays open (owner form Q10). **Closed 7 December 2026**: the fiscal-period part was settled by decision Q10.
| P-12 | G | The legacy inventory records that the agents' mobile app is "gone" and agent use is **UNKNOWN**; the map assumes mobile apps are external consumers of the API (OPEN-16). UAT for the agent and customer rules therefore has **no client to drive** unless the owner or a mobile developer supplies one. | inventory §1.4; map "Standing assumption" | Agent and customer UAT can be done only through the API, or a client outside this repository. | The UAT plan scripts those journeys against the contract with a thin scripted client; the owner is asked who tests with a real device (Q6). | open |
| P-13 | G | No document records a **load or capacity** expectation (customers, collections per day, businesses). Integration and security testing cannot set meaningful limits without it. | searched `docs/` | Performance tests would use invented numbers. | Performance tests proceed against the stated planning volumes (integration plan §5a) and are redone when real figures exist. | treated: a planning assumption by the lead (decision Q5), open until real figures |

## D. Risks recorded now

| ID | Kind | Risk | Source | Treatment |
|---|---|---|---|---|
| P-14 | R | The secret scan reads **every branch's history**. A fixture string accepted as a reviewed false positive on one lane breaks every other lane's scan until its fingerprint is copied; this lane already needed it (`c0114a4` red, `d51574f` green). A real secret on any branch would turn every lane red. | CI run `46095127741`; `.gitleaksignore` | Not P14's to change, but recorded; P14 never adds a fingerprint without the reviewer reading the line. |
| P-15 | R | Seven lanes run in parallel and several change shared contracts, the schema or the ledger. A matrix first pass pinned to `main` can be wrong the day a lane merges. | lane files | Pins (plan §6); a re-verification step at each merge (plan §5, WP-7). |
| P-16 | R | "Validated" can be misread as "production ready". The restructuring map's P14 row says "UAT" and "security review" without saying production. | map §7.2 | The evidence classes (plan §1) and the release-blocked rows in every document. |

## E. Added while building the parity inventory

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-17 | G | Fiscal periods (3 legacy routes, 0 rows) and the accounting transaction-mapping listing (1 route) appear in TARGET_ARCHITECTURE's ledger module but have no endpoint on `main` and no phase row. | parity inventory §2; TARGET_ARCHITECTURE module table | Parity cannot reach DROPPED or KEPT without a decision. | Question for the project lead (plan §8, D-3). | closed: both dropped (decisions Q10, D-3; `DECISIONS_TAKEN.md`) |
| P-18 | G | The map's P8 exit requires a test that "no double credit is possible". No test is titled so; related tests exist (a retried recording records once; a collection already approved is refused; a late approval joins its cycle without a second fee). | map §7.2 P8 row; `savings.test.ts` | The exit may be met in substance but is not demonstrable by title; the matrix cannot cite one test. | WP-3 adds the reviewer's choice of: accept the related tests with an explicit mapping, or request one named test from the P8 owner. Not written by P14 (no code). | open |
| P-19 | G | No test was found that a business cannot see the provider's platform-wide balance (legacy §1.9) or that no default staff password exists. | parity inventory §3 X14, X15 | Two legacy defects with no demonstrated absence. | Listed as security-review items (security plan §3, S-11), to be confirmed by reading code and, if needed, requested as tests from the owning lane. | open |

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-20 | C | `BUSINESS_RULES.md` is called "the specification", but later owner decisions amend it and only one amendment (the 11.2 note) was written back. Rule 6.1 says "the whole first contribution of every 31-day cycle" is the fee; the owner's P8 answer Q4 makes it **one day's amount on a fixed package**, and the code follows the answer. Checked against the text alone, correct code looks wrong. | `BUSINESS_RULES.md` 6.1; `P8_OWNER_SAVINGS.md` Q4 (25 Oct 2026); `savings.test.ts` | Every rule may have an unrecorded amendment; the matrix could flag a correct behaviour or miss a drift. | The matrix carries an amendment register (matrix §5, first pass: eight entries); WP-2 completes it from every owner form. A recommendation to the lead: write the amendments back into the rules, or add a dated amendments section, so the specification is one document. | open |

## F. Added after the cross-phase decisions (D-01 to D-11)

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-21 | G | No shared arithmetic or rounding helper: rounding exists once in SQL (savings fee, integer division), the TypeScript `Money` type is used only by the payments integration, and P10 and P11 will each need rounding. | `CROSS_PHASE_PAIR_REGISTER.md` §6 | Divergent rounding between phases is likely. | Owner to be confirmed under D-09 (recommended: P6); finding routed to it | open |
| P-22 | G | `worker-role.sql` checks only the worker role, and not function `EXECUTE` grants or other roles; D-07 requires rejecting excess privilege per role. | `feat/p9-paystack` `3965061`, file header | Over-grant to a runtime role could pass the check. | Design of the three-way deployed-identity check (register §7); gated on the role matrix P15 writes | closed 9 December for the worker role (see the open blockers above); other roles are still unchecked |
| P-23 | S | P14's plan pins P9 at `7a80448` and P10 at `ee42e1d`; the cross-phase register says P9's head is now `3965061` and P10's `a87efbf`. | decisions §5 | Plan §6 pins are stale. | Re-pin only to heads the reviewer has seen; the register file records both | open |
| P-24 | G | No test runs the tenant-isolation suites through a connection pooler or against the role used in a deployed environment. | register H-33 | The CI proof of tenant isolation may not hold in the runtime. | Pooler-mode CI job and deployed-identity check proposed | open |

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-25 | G (finding) | **INTERMITTENT TEST FAILURE, ROOT CAUSE UNCONFIRMED, RECURRING (3 occurrences on 2 PRs, severity raised)**: a null function definition in the lock analysis, seen three times in CI. Full record in the section below. | PR #16 run `46228214842`, attempt 1, head `f2f28b5` | A guard that protects the lock-order scenarios (H-06, H-30) failed without a code change | Routed to the lock-analysis owner; not re-run to green, not weakened | open |

## P-25 record: intermittent test failure, root cause unconfirmed

Recorded as the reviewer asked (decisions register §8.6, CF-03, read at `ec9c131`). Everything below is from the failed run's log,
the code at `main` `031e4db`, and git history; **I did not reproduce the failure.**

| Field | Value |
|---|---|
| Status | **INTERMITTENT TEST FAILURE, ROOT CAUSE UNCONFIRMED. RECURRING: three occurrences on two PRs (below). Severity raised from "one-off" to "recurring"** |
| Affected PR | #16 (`feat/p12-platform-services`), a documents-only change |
| Failed run | `46228214842`, **attempt 1**, head `f2f28b5e6f4d77ed7439321554d9e4db6981477d`; job "Format, lint, typecheck, test, build" |
| Successful retry | **Attempt 2**, same run id `46228214842`, same head `f2f28b5e6f4d77ed7439321554d9e4db6981477d`, conclusion success (job `141239264731`, all three jobs green) |
| Failing test file | `apps/api/test/locks/transaction-classes.test.ts` (reported as "Failed Suites 1": its `beforeAll`, at line 79, failed, so all 15 of its tests were skipped; the run counted 2085 passed, 19 skipped, 1 file failed of 62) |
| Location | `packages/db/test/support/lock-analysis.ts:452:26`, `const startTag = f.def.indexOf('$function$')` |
| Type | A null function definition: `f.def` was `null` |
| Stack (from the log, abridged) | `TypeError: Cannot read properties of null (reading 'indexOf')` at `parse` (`lock-analysis.ts:452:26`), called from `analyse` (`lock-analysis.ts:661:17`), from `rulesFor` (`transaction-classes.test.ts:41:20`), from the `beforeAll` at `transaction-classes.test.ts:79:11` |
| How `def` is produced | `FUNCTION_QUERY` (`lock-analysis.ts:157` to `168`) selects `pg_get_functiondef(p.oid) AS def` for every function in six schemas (`identity`, `tenancy`, `audit`, `util`, `ledger`, `customers`), over the **owner connection to the shared test database** (`inject('ownerDatabaseUrl')`). `parse` does not check for null |
| Suspected cause | **Shared test database interference** (another test dropping or replacing one of those functions between the catalog scan and the call): **UNCONFIRMED.** The suspicion rests on PostgreSQL's behaviour that `pg_get_functiondef` looks the function up by OID when it is called, so an OID found by the scan can be gone by then. That is general knowledge, not shown for this run |
| Other candidate causes (all open) | Test-order dependence; a cleanup racing the analysis; a setup or migration race (the database being prepared while the file starts); stale or cached metadata; a fixture assuming a function exists |
| Evidence against over-attributing | The API tests run with up to 4 workers (`apps/api/vitest.config.ts: maxWorkers: 4`) while the database tests set `fileParallelism: false`; whether API test files share the **same** database concurrently with this file was not established from the log. Nothing here shows which test, if any, touched a function |
| Owner | **The owner of the lock analysis**, named from the history of `packages/db/test/support/lock-analysis.ts`: created as the lock-order guard in `73d3e89` (2026-10-13, "P5.5 step 1"), extended through P5 (`708730e`, `88eff08`, `1b5a5ba`, `3cd0362`, `c30cbff`, `d740d77`), P6 (`f2f2557`, `68303d9`), P7 (`aae441f`), P8 (`de7d2a0`, `8d272f0`) and P9 (`2f20812`, last change `426fc43`, 2026-10-31). Every commit carries the same git identity (Olamide Fadahunsi), which all lanes share, so **the history identifies the phases that changed it (P5.5 origin; P9 most recent), not a single person**. The assignment is therefore: the P5 lock-order guard's owner, with P9 as the last editor; the parent and the lead confirm the named person |
| Investigation, in order | (1) Does the function exist before the test starts? Log the list of functions (schema, name, OID) and the count with a null definition at the start of `beforeAll`. (2) Does any test drop, replace or recreate a function in those six schemas (search the test tree for `DROP FUNCTION`, `CREATE OR REPLACE FUNCTION`, migrations applied inside tests)? (3) Do tests share the database concurrently (which database URL each file injects; global setup)? (4) Does it fail alone or only in the full suite (run the file alone, many times, in CI)? (5) Does serial execution change the result? Each step in CI, results recorded with run ids |
| Rules while open | The test is **not** weakened, skipped, or re-run to green; **parallelism is not switched off** before the mechanism is known; a `def` null-guard that swallows the null is **not** an acceptable fix on its own, because it would hide a real catalog change. P14 does not call the suite reliable until the cause is understood or the owner accepts the risk in writing |
| P14's hostile-validation consequence | The lock-order guard backs scenarios H-06 and H-30. Until this is closed those scenarios cite it only as "single run passed", never as stable evidence |

### P-25 occurrence 2

| Field | Value |
|---|---|
| Run | `46232889157` on PR #16, **attempt 1**, head `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392`, created 2026-11-29 06:18:32 UTC; job "Format, lint, typecheck, test, build" ran 06:18:34 to 06:22:47 and failed |
| Re-run | Attempt 2 was started by the parent at 06:24:05 UTC. When I read it, it had not finished (job `141253718271`, no conclusion), so **no result of the re-run is claimed**. The re-run is recorded, not a fix |
| Failure | Identical to occurrence 1: `apps/api/test/locks/transaction-classes.test.ts`, `TypeError: Cannot read properties of null (reading 'indexOf')` at `packages/db/test/support/lock-analysis.ts:452:26` |
| Log excerpt (from the failed attempt) | `FAIL test/locks/transaction-classes.test.ts` / `TypeError: Cannot read properties of null (reading 'indexOf')` / `❯ parse ../../packages/db/test/support/lock-analysis.ts:452:26` / `452| const startTag = f.def.indexOf('$function$');` / `❯ analyse ../../packages/db/test/support/lock-analysis.ts:661:17` / `❯ rulesFor test/locks/transaction-classes.test.ts:41:20` / `❯ test/locks/transaction-classes.test.ts:79:11`. The same call chain, line for line, as occurrence 1 |
| Change under test | A documents-only head (PR #16's four files, below) |

### P-25: the concentration on PR #16 (**SUPERSEDED: see "Correction after occurrence 3" below; kept as written for the record**)

Both occurrences are **attempt 1 on PR #16** (`feat/p12-platform-services`): `f2f28b5` (run `46228214842`, 05:13:43 to 05:17:03 UTC) and `1c1d6df` (run `46232889157`). What I checked:

| Question | Finding |
|---|---|
| Is the code different on #16? | **No.** PR #16 changes four files against `main`: `.gitleaksignore`, `docs/architecture/P12_IMPLEMENTATION_PLAN.md`, `docs/architecture/lanes/P12_LANE.md`, `docs/business/P12_OWNER_PLATFORM_SERVICES.md`. No file under `apps` or `packages`. PR #17 (P13) is of the same shape (four files, docs). So the code under test is `main`'s tree in every one of these lanes |
| Does the failure appear elsewhere? | **Not in what I could read.** Among the last 200 workflow runs, only three had a second attempt: both of #16's, and one on `feat/p5-authorization-audit` (run `39912951275`) whose attempt 1 **succeeded**. I also searched the failed logs of the 11 failed runs in the last 100 (gitleaks and older failures) for `lock-analysis.ts`: none mention it. **Limits:** `gh run list` shows only the latest attempt's result, so a failure followed by a green re-run is invisible except through the attempt count I used; older logs may have expired, so a zero count is not proof |
| Runner | Each failed job ran on a GitHub-hosted `ubuntu-latest` runner; the API reports runner ids `1000000237` (first) and `1000000309` (second) with no machine name. Nothing shows that the two share a host |
| Timing | Both failures were in the `apps/api` test step, about 1.5 minutes after the job began (occurrence 1: db tests started 05:14:37, api tests 05:15:09). Time of day differs (05:1x and 06:2x UTC). No pattern is claimable from two points |
| Overlap on the same database | **Not between runs.** CI gives each job its own PostgreSQL 16 service container (`ci.yml`: "the container exists for one job"), so another workflow run cannot touch it. Overlap, if any, is **inside one job**: `pnpm test` runs the `packages/db` and `apps/api` test commands in the same step, and the API tests use up to 4 workers. The harness says it makes "a throwaway, fully migrated database per test run", so the two packages may use different databases; **whether anything alters a function in the database the lock analysis reads is not established** |
| What this changes | The earlier suspicion ("shared test database interference") stays **unconfirmed**, and is narrower: it can only be interference between test files inside one job. Candidates remain open: test order, cleanup racing the analysis, a setup or migration race, stale metadata, a fixture assuming a function exists, and one more raised by the concentration: **something specific to the timing or load of that lane's runs** (for instance a run starting while the job's database is still being prepared) |
| Why #16 and not the others? | **Unknown.** Eleven runs on #16 against 26 on the P9 Paystack branch, 9 on P10-Paystack and so on is not enough to call two failures a pattern; the concentration is recorded and not explained |

**Additional investigation steps for the owner (added to the five above, still in order):**

6. Add, in a diagnostic-only change that does not alter the test's assertions, a log of the function names and OIDs whose `def` is null at the moment of failure, and the time, so the next occurrence names the function.
7. Read the Postgres server log of a failing job (retain it as an artifact on failure) for `DROP FUNCTION`, `CREATE OR REPLACE` or migration activity in the window.
8. Count how often it fails across many repeated runs of the unchanged `main` tree (a manual dispatch loop), so the base rate is known: two failures in how many runs?

**Severity (P14's):** raised to **recurring**. A guard that has now failed three times (on two PRs) without a code change cannot be called stable; scenarios H-06 and H-30 and any use of the lock-order guard as evidence stay "single run passed" until closed. The owner is asked to treat it as a defect of the test harness, not of the product, until a cause is shown.

**P-25, reviewer's ruling (29 November 2026, decisions §10):** both failures are retained; successful re-runs are separate evidence, not a fix; P-25 stays **recurring and unexplained**; **no re-run is made merely to obtain green**; and **the lock-order guard (the lock analysis) is not reliable evidence until P-25 is understood or its owner accepts the risk in writing.** P14 therefore cites the guard in no row of the hostile register as proof (H-34, H-06, H-30 are class 3 or lower for that reason). The parent made one re-run of run `46232889157` before the ruling; it is recorded, not counted as resolution.

**P-23 update:** the stale pins are replaced by the reviewed heads in plan §6 (commit "dependency table refreshed"). The P10 and P15 ancestry fact is recorded there (CF-13).

**P-21 update (30 November 2026):** inventory re-read on P9 `9e44a16`. Owners of the money *types* exist (P2 wire format, P0 in-process type); no phase owns arithmetic and rounding, so D-09's fallback gives **P6** (to confirm). Duplicates: a second amount parser in `paystack-provider.ts` (`kobo()`, 1 to 18 digits, against the contract's 19), a `Number()` payout guard, TypeScript balance arithmetic in `ledger/service.ts`, and rounding only in SQL. Detail: register §11.

## G. Financial defects named by the reviewer's third verdict (decisions §14.1, §14.2)

| ID | Kind | Problem | Severity and reasoning | Owner | What it blocks | Status |
|---|---|---|---|---|---|---|
| **F-1** | Defect (critical) | **The missing-fee defect.** A verified deposit whose `fees` is absent or null is read as a zero fee: the adapter does `data.fees === null \|\| undefined ? 0n : kobo(...)` (`paystack-provider.ts:291` at P9 `c0cd988`), omits `feeMinor` when the fee is zero (`:305`), and the worker credits `amount - (feeMinor ?? 0n)` (`worker-tasks.ts:183`). The ambiguity is in the credit path as well as the parser. The test at `paystack-provider.test.ts:223` ("no fee is no fee") asserts that `fees: null` and `fees: 0` give the same result: **it encodes the defect** | **Critical** (the reviewer's ruling): money is credited from an assumption, the opposite of "nothing is credited from an assumption"; a real fee unstated by the provider would credit gross and leave the books above the provider's balance; likelihood is high wherever the provider omits the field | P9 | Deposits, wallets and payouts stay off; the earlier P9 adapter acceptance is conditional on the correction; the code is not authorized until the reviewer and the lead authorize it | Open: plan only |
| **F-2** | Defect (high) | **The books store only the net amount.** `payments.provider_transactions` has one amount column (`amount_minor`, the net credited) and **no gross and no fee column** (verified: no `gross_minor` or `fee_minor` in the payments migrations at `c0cd988`); the worker passes only the net to `payments.record_event`. The owner-facing model shows gross, fee, net, who bears it and the settlement state, and a provider settlement report lists gross and fees | **High** (my rating, with the reasoning): no statement or report match can be produced from a net-only row, so reconciliation cannot show *why* a difference exists, and the fee cannot be audited later; not Critical because no money is credited wrongly by it alone (F-1 is the wrongly-credited path) | P9 (a forward migration needs the reviewer's authorization as any migration) | The settlement and reconciliation work (X-08, X-09); the owner-facing funding statement | Open: options A (narrow fix only) and B (narrow fix plus a migration adding `gross_minor` and `fee_minor`, with `amount_minor = gross_minor - fee_minor`; recommended) await the reviewer |

**Tests for F-1 and F-2 and the cross-phase O4 and O5:** `X_ACTION_TESTS.md` §4 and §5.

## H. Found while checking the owner forms (30 November 2026)

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-26 | C | **Resolved decision; stale documentation.** The owner answered the P11 Q4 clarification on 30 November 2026 ("I go with your suggestions"): the loan charge is taken from the customer's **Collection wallet** when the loan is handed over. P11's plan §14.3 records it resolved on 2026-11-30. The source form's header still says "**Status: NOT ANSWERED**" at P11 `d9ad774`: that line is documentation, **not the owner's words, and the owner's answer is untouched**. My earlier wording described this as unresolved; that was wrong | `P11_OWNER_Q4_CLARIFICATION.md` and `P11_IMPLEMENTATION_PLAN.md` §14.3 at P11 `d9ad774` | None on the decision; the loan charge stays gated on P6's confirmation of accounts 2100, 4300 and the `charge.loan_application` template | P11 to correct the header; P14 treats the answer as given | decision resolved; header fix open (P11) |
| P-27 | C | **Open.** The P11 cash-repayment-while-suspended form has no option marked recommended, its answer reads "I go with what you recommend best", and its header says NOT ANSWERED with the stricter rule applying. Still the same at P11 `d9ad774` (answered 30 November 2026). **An answer that picks no option cannot be applied** | `P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md` at P11 `d9ad774`; P10 `SUSPENSION_SEMANTICS.md` (refused by default; S6 only if the owner allows it) | The refusal stands; a customer who paid cash stays shown as owing | Unresolved: the owner is asked again, naming an option, by the form's owner (P11) | **open** |
| P-28 | S | **Corrected and closed.** I wrote that the P12 and P13 forms were blank. At the current heads **both are answered**: the P12 form (`18e2268`) carries "I go with your suggestions" on every question, answered 30 November 2026; the P13 form (`df8a3fa`) carries "I choose this" on Q1 to Q5, answered 30 November 2026. **P13's Q6 ("Anything else you want on the first screens?") is still open.** My earlier note was based on older heads (`06840f2`, `a2df99c`) | the two forms | None now: rows and scripts that depend on them are no longer blocked on the form | Matrix §6 and UAT §2a updated | closed (Q6 of P13 open) |
| P-29 | C | **Reconciled.** `P14_OWNER_UAT.md` Q9 (separate "charges") asked what the P13 form's Q1 asks. The owner **answered the P13 question: "Leave it out: package fees cover it"** (30 November 2026, `df8a3fa`). So the 7 legacy `/charges` routes are DROPPED by owner decision; Q9 now carries a note and is not to be answered again | both forms | Parity: UNPLACED 14 to 7, DROPPED 22 to 29 | Done in the parity inventory and appendix | closed |

### P-25 occurrence 3

| Field | Value |
|---|---|
| Run | `46333979776` on **PR #15** (`feat/p11-loans-investments`, P11), **attempt 1**, head `5cbf27c6029b3ef852008882a51141b7c6f1b4a0`, started 2026-11-30 01:17:20 UTC; the job failed about four minutes in |
| Re-run | **None.** P11 made no re-run (reported by the parent). Its next commit `d9ad77492889307d79da02838ce9615b5e2542f7` has a green run of its own. **That later green run is a different run on a different head; it closes nothing** |
| Failure | Identical: `apps/api/test/locks/transaction-classes.test.ts`, `TypeError: Cannot read properties of null (reading 'indexOf')` at `packages/db/test/support/lock-analysis.ts:452:26`, via `analyse` (line 661) and `rulesFor` (line 41) in the file's `beforeAll` |
| Excerpt | Kept in full, under `docs/validation/evidence/p25-lock-analysis/occurrence-3.txt` (the failure block, ANSI codes removed) |
| Change under test | A documents-only head (the P11 lane holds documents; reported docs-only) |

### P-25: correction after occurrence 3

**The earlier observation that the failures concentrate on PR #16 is withdrawn.** There are now **three occurrences on two PRs** (#16 twice, #15
once), all on documents-only heads. What I can count, from `gh run list` on 30 November 2026:

| Count | Value |
|---|---|
| Workflow runs listed in the repository (all history) | 153, from 2026-09-26 to 2026-11-30 01:24 UTC |
| CI runs since 2026-10-13 (the lock-order guard was introduced on 13 October, `73d3e89`) | 143 |
| CI runs since 2026-11-28 (the documents-only lane branches) | **110**: P9 28, P11 18, P12 16, P10 15, P14 14, P15 10, P13 9 |
| Known occurrences | **3** (all since 2026-11-28): P12 two, P11 one |
| Runs with a second attempt | 3 since 13 October; two of them are the P12 occurrences (the third is a 23 October run on the P5 branch whose attempt 1 passed) |
| Other failed runs searched for the same error (the five CI failures since 28 November, and the eleven older ones I searched earlier) | none mention `lock-analysis.ts:452`, **except occurrence 3**; older logs may have expired, so zero is not proof |

**The rate I can honestly give: 3 known occurrences in 110 CI runs since 28 November, about 2.7 percent, and 3 in 143 since 13 October (2.1
percent).** Both are **rough lower-bound estimates**, because: (a) the denominator counts workflow runs, **not** runs that reached the API tests
(a run can fail earlier, and each run's single job is counted once); (b) an occurrence followed by a re-run is visible only through the attempt
count and only in the logs of attempt 1, so I may have **missed** a failure whose log is gone or whose run was re-run more than once; (c) the three
occurrences cluster in the last two days, which may mean a recent change raised the rate (more parallel runs on shared runners, or a heavier
test set) and not a uniform base rate. **The rate is not a probability of failure per run and must not be quoted as one.**

**By lane (runs since 28 November, with the occurrences):** P12 2 of 16; P11 1 of 18; P13 0 of 9; P14 0 of 14; P9 0 of 28; P10 0 of 15; P15 0 of 10.
The branches cut from `main` (P11, P12, P13, P14) have 3 of 57 runs; the branches built on the P9 Paystack code (P9, P10, P15) have 0 of 53.
**This is an observation, not a cause**: the chance of all three falling in the first group if failures were spread evenly over the 110 runs is
about 0.14 (57·56·55 over 110·109·108), so these counts **do not distinguish a real difference from chance**. They suggest only that the
test trees differ between the two groups and that the comparison is worth repeating when more runs exist.

**What did not change:** the cause stays **UNCONFIRMED**. The lead from `P25_CLOSURE_PLAN.md` §1 (API tests create and drop `audit.*` functions in the
shared database the analysis reads) is still only a lead. P-25 is **OPEN** and no passing run, including P11's `d9ad774` and the successful
re-runs of #16, closes it. The lock-order guard remains **not reliable evidence**. The reproduction step (`EXECUTABLE_TESTS.md` LA-2) remains the
way to settle the mechanism.

## I. Found while applying the fourth verdict (30 November 2026)

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-30 | G | **The list of existing S5 operations does not exist.** The integration plan says "P10's classification table lists every existing S5 operation, and P14 verifies the list against the code". P10's revision 9 says "P10's own S5 operations: none" and `SUSPENSION_SEMANTICS.md` gives categories with examples (payouts, transfers, wallet-funded payments, disbursements), not functions. Reading the code on `main`, **eleven** definer functions post to the ledger or create a payment order (`savings.move_savings`, `approve_remittance`, `record_collection`, `cancel_collection`; `ledger.post_manual_entry`, `reverse_entry`; `payments.create_order`, `record_order`, `record_event`, `classify_receipt`, `resolve_unmatched`); at least `move_savings` is customer money moved by the business, in a **closed phase (P8)**, and nothing in any plan gives it the restriction lock | `EXECUTABLE_TESTS.md` §8.6; P10 `P10_IMPLEMENTATION_PLAN_REV9.md` §23.16, §23.17 | A suspended business could still move customer money through functions P10 does not list | P10 to produce the classification of the eleven (and any other the catalogue test finds); P8's functions need a forward migration to take the lock; the catalogue-driven test SC-1 to SC-6 is the guard | **open** (P10, P8, P4, P5) |
| P-31 | S | The reviewer's fourth verdict makes the gross-fee-net **equality constraint conditional** on Paystack's confirmation of who bears the fee. My earlier tests GF-1, GF-2 and T-F2a assumed the constraint | decisions §17.1 | The tests would have frozen a constraint the provider has not confirmed | Amended in place; FI-U1 to FI-U6 added; the constraint is a later migration | corrected |

## J. P10's re-derived S5 table read against the code (3 December 2026)

| ID | Kind | Problem | Source | Effect | Treatment | Status |
|---|---|---|---|---|---|---|
| P-30 (update) | G | P10 re-derived all eleven classifications (§23.21 at P10 `1946109`). P14 read each against the code on `main`: the set of eleven matches, the footprints match `lock-plan.ts`, nine rows' evidence is confirmed, row 6 is wrong (P-32) and row 7 has two open points (P-33) | `S5_CLASSIFICATION_VERIFICATION.md` | S5 is rows 3 to 7; K9 is deferred | The code-derived test (SC-1, SC-2, SC-7 to SC-11) must cover this list and **does not exist** | **open** |
| P-32 | C | P10 §23.21 row 6 says `ledger.reverse_entry` "reverses any entry, wallet movements included". The function returns `not_reversible` unless the entry type is `manual` | P10 §23.21; `20261023000300_ledger_commands_and_reads` | The stated reason for the S5 class is false; the class may still hold because a manual entry can touch 1100 | P10 to correct the evidence sentence | open (P10) |
| P-33 | C | Row 7, `payments.create_order`: (a) P10 says a restricted business is "refused", but the function has no session, permission or restriction check and no login role may execute it, so no mechanism for that refusal exists yet; (b) P10 places `23:S` **before** the `+18` insert, while decisions §15.2 puts the share lock **after** the domain locks, payments 18 included | P10 §23.20 to §23.21; `20261028000200_payments_functions`; decisions §15.2 | The lock order for the payout path is stated two ways | P10 to state the order and the admission point; P4 and P5 and the reviewer confirm; K9 deferred | open (P10) |

## K. Re-verification and counts (4 December 2026)

**P-30 (update):** P10's table re-read at P10 `a750de6` against the code on `main` and on P9 `ff472ea` (`S5_CLASSIFICATION_VERIFICATION.md` §5). Nine rows agree; **P-32 and P-33 are unchanged in P10's text**. **P-30 stays OPEN**: documents and reading do not close it; the catalogue-driven test does not exist.

**P-25 (count):** **no new occurrence found.** I searched the failed logs of the CI runs that failed or were re-run since 30 November 01:30 UTC (`47022893643`, `47020929131`, `47020839987`, `47020065532`, `47019929781`, `47019141939`) for `lock-analysis.ts`: none mention it. **The count stays at 3.** (CI runs since 28 November are now 154; the three occurrences are unchanged, and a logged failure that has expired or a run I did not list would be missed.) P-25 stays open.


### P-25 occurrence 4 and the fix attempt (5 December 2026)

**Occurrence 4:** PR #22 (`feat/mvp-sprint`), run `47417774581`, attempt 1, head `61a2e8ca67011a0f156b49c7fe35ea3fa38dd389`: the same `TypeError` at `lock-analysis.ts:452` (`occurrence-4.txt`). **The count is now 4 occurrences on three PRs** (#16 twice, #15, #22). I did not re-count the runs.

**The fix attempt** is draft PR #24 (`fix/p25-lock-analysis`, from `main`), at the parent's order: diagnostics naming the function; a deterministic reproduction; classification from evidence; the fix at the cause; a regression test that fails before and passes after. The runs and what each shows are in `docs/validation/evidence/p25-fix/RESULTS.md`. In short: a function dropped between the catalogue's listing and the definition lookup is listed without a definition (reproduced without timing); a read that overlaps a drop failed in 226 of 400 reads on a warm connection and 188 of 400 on a new one, so my cold-connection hypothesis is **rejected**; the analysis now reads a database of its own; the regression test failed before (runs `47493864957`, `47697956485`) and passed after (run `47698538402`, all jobs green).

**Status: the cause is classified (fixture: other test files change the shared database the analysis read) from the mechanism, the experiment and the schedule overlap; no failing run has named the function, and no clean period has been measured. P-25 stays OPEN** until the independent reviewer reads PR #24 and a counted clean period follows its merge. A passing run closes nothing.

### P-25: lead review of PR #24, the catalogue readers, and how the clean runs will be counted (7 December 2026)

**Review.** The lead (the parent session) read the diff at `a1a0864` and **approved the approach with two conditions** (a comment on PR #24). This is the lead's review; **a verdict of the independent reviewer is not recorded here**.

**Condition: other readers of the shared run database's catalogue.** Two others, both reading stored columns only (so no definition can turn null), and nothing other files do changes what they match: `tenancy/tenant-scope-guard.test.ts` (names of tables with row security; no API test does table DDL) and `audit/guards.test.ts` `sqlSites` (`pg_proc.prosrc` of functions inserting into the activity record; no function another file makes does). `packages/db` has its own database and runs its files one at a time. Stated on PR #24. No code changed. **Limit:** nothing enforces this for tests written later.

**Condition: closure on evidence. How the count is made** (fixed now, before any result):

| Item | Rule |
|---|---|
| Starts | When PR #24 is merged into `main`. **Merged on 9 December 2026 as `bc6d2f9`** (it was not merged when this rule was written) |
| A qualifying run | A completed "Format, lint, typecheck, test, build" job that **reached the API tests**, on a tree that **contains the fix**. Count every attempt once. Cancelled jobs, and jobs that failed before the tests, are excluded |
| Which branches have the fix | Pull requests based on `main` (their CI tests the merge with `main`) and `main` itself, from the merge on; a branch based elsewhere (for example on `feat/p9-paystack`) only once its tree contains the fix. A run without the fix counts neither way |
| A failure | Any job failing at `lock-analysis` (the old `TypeError`, or the new "no definition for … listed function(s)"). Added here at once with its run, head and excerpt; the count restarts, and the named function tests the classification |
| Compared with | The earlier rate: **3 failures in about 50 runs** (the lead's figure). My own count of the same period was 3 in 57 runs of the branches cut from `main`; a fourth occurrence followed on PR #22 |
| Enough | **At least 50 qualifying runs with no failure.** If the rate were unchanged at 6 in 100, 50 clean runs in a row would happen about 1 time in 22; 75 clean runs about 1 time in 100. Fewer than 50 is reported as a count, not as closure |
| Record | The date, the number of qualifying runs, the branches they came from, and the failures, in this log; P-25 is then put to the independent reviewer |

### P-25: the clean-run count (started 9 December 2026)

**Start.** PR #24 was merged into `main` on 9 December 2026 at 04:37 UTC as `bc6d2f96b94083497c33be42c5c5f44946b6b829`. The push runs on that exact commit all passed on the first attempt: CI `48229931138`, Web end to end `48229931128` and Operations `48229931134`. I read the CI run's log: `transaction-classes.test.ts` 16 of 16, `lock-analysis-concurrent-ddl.test.ts` 2 of 2, API 2244 passed and 3 skipped.

**Threshold.** It is the one written above, not a new one: **at least 50 qualifying runs with no failure**. Fewer than 50 is reported as a count, not as closure. P-25 is then put to the independent reviewer, who closes it.

**What is counted and how it is recorded.**

- Every qualifying run (definition in the table above) is listed below with its commit, date and result. A run is not left off because it passed or because it failed.
- A failure at `lock-analysis` is never ignored. It is added at once with its run, head and excerpt, and it is investigated: the function it names tests the classification of the cause.
- **What a failure does to the count.** The rule of 7 December says the count restarts. This section leaves that rule as it was. The list keeps every earlier run and every failure either way, so nothing is lost by a restart. The lead's message of 9 December says failures are "never reset or ignored"; if that means the count must not restart, the lead and the project lead have to change the rule, and P14 has not.
- Closure is not decided here: it needs the count above, the check of the lock-order guard, and the independent reviewer.

**Count on 12 December 2026: 7 of 50 qualifying clean attempts.** No P-25 recurrence was found in those attempts. P-25 remains open.

This snapshot covers every `CI` workflow run created from the PR #24 merge at 04:37:54 UTC on 9 December through run `49010307889`. Nine attempts were listed, all first attempts. A separate check of workflow runs from the isolation fix commit through the merge found no earlier run updated after the window opened. Checkout logs confirmed that each qualifying tree was `bc6d2f9` or merged with it. Each counted job reached the API tests and passed all 16 transaction-class tests, all 41 database lock-order guard tests and both concurrent-DDL regression tests.

| # | Created (UTC) | CI run | Head | Tested tree | Source | WAT entries |
|---|---|---|---|---|---|---|
| 1 | 2026-12-09 04:37 | [`48229931138`](https://github.com/paxalpha/alphakolect_web/actions/runs/48229931138/job/148050911667) | `bc6d2f9` | `bc6d2f9` | `main` push | Absent |
| 2 | 2026-12-09 04:48 | [`48231238795`](https://github.com/paxalpha/alphakolect_web/actions/runs/48231238795/job/148055311147) | `08f6351` | `bea95c7` | PR #18 · P14 | Absent |
| 3 | 2026-12-12 17:49 | [`49006153090`](https://github.com/paxalpha/alphakolect_web/actions/runs/49006153090/job/150734114468) | `39ad689` | `fc13c7f` | PR #32 · pilot | Absent |
| 4 | 2026-12-12 17:53 | [`49006525671`](https://github.com/paxalpha/alphakolect_web/actions/runs/49006525671/job/150735313834) | `41ba527` | `e9469dd` | PR #31 · P10 | Present |
| 5 | 2026-12-12 18:15 | [`49008812845`](https://github.com/paxalpha/alphakolect_web/actions/runs/49008812845/job/150742708289) | `65a86ed` | `315dbf1` | PR #31 · P10 | Present |
| 6 | 2026-12-12 18:16 | [`49008856444`](https://github.com/paxalpha/alphakolect_web/actions/runs/49008856444/job/150742944680) | `975d083` | `0b30806` | PR #32 · pilot | Absent |
| 7 | 2026-12-12 18:30 | [`49010307889`](https://github.com/paxalpha/alphakolect_web/actions/runs/49010307889/job/150747598986) | `ec84691` | `c8f8d0a` | PR #18 · P14 | Absent |

Attempt 7 checked out c8f8d0a1c1f7879a51b6e47b4c815152ef15358d from head ec84691a91b5fc46710b9cb8f67a0a396efc21da on baseline bc6d2f96b94083497c33be42c5c5f44946b6b829. All 16 API transaction-class tests passed. This was the first attempt on that workflow run, with the original lock catalogue.

**Excluded attempts**

| CI run | Head | Reason |
|---|---|---|
| [`49006152703`](https://github.com/paxalpha/alphakolect_web/actions/runs/49006152703/job/150734113043) | `52ca4a8` · PR #31 | Database tests failed on missing WAT classifications and a retention assertion that assumed row order. The job stopped before the API tests. |
| [`49008721594`](https://github.com/paxalpha/alphakolect_web/actions/runs/49008721594/job/150742432084) | `7991264` · PR #32 | Cancelled during the test step. |

**WAT catalogue ruling.** Keep `bc6d2f9` as the observation baseline and retain all seven qualifying attempts. The published rule is tied to the presence of the isolation fix in the tested tree. It allows qualifying PR runs, counts each attempt once, and specifies a restart for a P-25 recurrence. There is no exact-catalogue requirement. Five qualifying attempts used the original catalogue and two used the WAT-expanded catalogue. The first qualifying WAT head was `41ba527`, tested as `e9469dd` on the baseline. The later assessment-only head was a distinct CI attempt.

The [PR #31 lock inventory](https://github.com/paxalpha/alphakolect_web/blob/65a86ed19ff323e9d6a86eb1d84ad64e3b5c26ce/packages/db/test/support/lock-plan.ts) correctly lists `util.wat_date` and `util.wat_midnight` as readers. Both use built-in time-zone expressions with no application table access or application locks. The migration adds them to the loaded catalogue while the guard still reads from the isolated database introduced by PR #24. The two qualifying WAT jobs each passed all 16 calendar tests and the lock checks above. Future entries should continue to record the tested tree and whether the WAT entries are present. If PR #31 is approved and integrated, record and verify the actual integration tree. The observation threshold and independent closure review still apply.

### P-25 observation update through PR #36 (14 December 2026, WAT)

**Registered count: 15 of 50 qualifying attempts without a P-25 recurrence. P-25 remains open.** This snapshot extends the previous seven through CI run `49180757932`. It covers every CI attempt created after `49010307889` through that run. All attempts in this interval were first attempts. Eight qualify, including one failed CI job that reached the API tests and recorded a different failure. Six are excluded below.

| # | Created (UTC) | CI run | PR head | Tested merge commit | Source | Lock catalogue | API transaction classes and CI outcome |
|---|---|---|---|---|---|---|---|
| 8 | 2026-12-12 18:40 | [`49011350917`](https://github.com/paxalpha/alphakolect_web/actions/runs/49011350917/job/150751170894) | `fc6e16318febe8384e7db610760c6ed6cf4936f1` | `3462b7effe046a72b5e7c0d320334b3540304dbb` | #18 · P14 | Original | 16/16 · CI passed |
| 9 | 2026-12-12 19:05 | [`49013916237`](https://github.com/paxalpha/alphakolect_web/actions/runs/49013916237/job/150759538074) | `e63ed47478dc8427036ebfd08b8458322d39a408` | `ae8ec0d05154b4806989d9930b8a86b1b0d9bc0f` | #33 · ledger reads | Original | 16/16 · CI passed |
| 10 | 2026-12-13 22:31 | [`49172888451`](https://github.com/paxalpha/alphakolect_web/actions/runs/49172888451/job/151267569277) | `33c03d5cadf9976c79c852d0cd6004f2754d7d21` | `2f2f57f2b7c92e46f3d6c036c39da8a80a58ae29` | #34 · ledger writes | Original | 16/16 · CI passed |
| 11 | 2026-12-13 22:47 | [`49174675173`](https://github.com/paxalpha/alphakolect_web/actions/runs/49174675173/job/151273316165) | `776c507d17ea2c1564fb06e1c91455e955d1a02f` | `8cc969985472ebb5a9f406f1ba6fdf0177b585a1` | #34 · ledger permissions | Original | 16/16 · CI passed |
| 12 | 2026-12-13 23:03 | [`49176274978`](https://github.com/paxalpha/alphakolect_web/actions/runs/49176274978/job/151278420417) | `ba38cdf0fc2f3f544bf120df45917c9be70bee03` | `e373436ee7faed50ada780c12afde23b14a91b51` | #35 · branch management | Original | 16/16 · CI passed |
| 13 | 2026-12-13 23:25 | [`49178629069`](https://github.com/paxalpha/alphakolect_web/actions/runs/49178629069/job/151286025516) | `b44890daa5ee6aa46bf3015af232f5842ee13da1` | `dc9c1adb34f8cf1afdd37d87c201937737e22cf5` | #36 · settlement reconciliation | Paystack | 15/16 · CI failed (see below) |
| 14 | 2026-12-13 23:31 | [`49179283263`](https://github.com/paxalpha/alphakolect_web/actions/runs/49179283263/job/151288046924) | `2ec340c04f4af173c9a24aab50e220c43681ec43` | `74de0d6772f8ff312571b4489cb65e8bef83bb87` | #36 · settlement reconciliation | Paystack | 16/16 · CI passed |
| 15 | 2026-12-13 23:46 | [`49180757932`](https://github.com/paxalpha/alphakolect_web/actions/runs/49180757932/job/151292775068) | `1669bf4aeb44c7dbf85d4fecb4fa0ca45ae292c3` | `60d95dbde474040ae4d084de604e38732f724a9d` | #36 · balance-delay coverage | Paystack | 16/16 · CI passed |

**Catalogue and baseline.** `Original` is the Git blob `41304c583003262e9eadf41e62bb7fda1dc64ac2` for `packages/db/test/support/lock-plan.ts`. `Paystack` is blob `688e7fc0e011836f0faa96c92bb16188f5b8506e`. It adds the worker's `payments.paystack_open_settlements` reader and `payments.record_paystack_settlement` writer in category 18. The Paystack runs contain no WAT entries. The isolation fix is present in each tested tree, including both PR #34 candidates through their stacked base `e63ed47478dc8427036ebfd08b8458322d39a408`. The change of catalogue alone does not restart the count.

**Attempt 13.** The API transaction-class test classified the source and then failed at line 136 because a repository transaction called two planned writes, `payments.record_paystack_settlement` and `payments.record_finding`, and matched no class. The database lock-order suite passed 41/41 and the concurrent-DDL regression suite passed 2/2. This was a deterministic source classification failure after catalogue loading. There was no missing-definition error or old TypeError. The attempt qualifies under the existing rule and is recorded with its failed CI outcome. Commit `2ec340c` separated the writes. Attempt 14 passed all 16 transaction-class tests, all 41 database lock-order tests and both concurrent-DDL regression tests. Its merge candidate `74de0d6772f8ff312571b4489cb65e8bef83bb87` has Git tree `dc8aeab4310651dad5a5af5793ac696437d68eea` and base `bc6d2f96b94083497c33be42c5c5f44946b6b829`.

**Attempt 15.** The revised PR #36 merge candidate `60d95dbde474040ae4d084de604e38732f724a9d` has Git tree `9b523702469d15587fbf3678cacb62b5ef2c9257` and base `bc6d2f96b94083497c33be42c5c5f44946b6b829`. It uses the same Paystack lock-catalogue blob as attempts 13 and 14. The API transaction-class suite passed 16/16, the database lock-order suite 41/41 and the concurrent-DDL regression suite 2/2. The Paystack flow suite passed 13/13, including the successful-batch/balance-delay test.

**Additional exclusions**

| CI run | PR head | Reason |
|---|---|---|
| [`49013032147`](https://github.com/paxalpha/alphakolect_web/actions/runs/49013032147/job/150756608044) | `4ffce84` · #33 | Job cancelled |
| [`49013607536`](https://github.com/paxalpha/alphakolect_web/actions/runs/49013607536/job/150758529104) | `2bf9562` · #33 | Job cancelled |
| [`49172766511`](https://github.com/paxalpha/alphakolect_web/actions/runs/49172766511/job/151267203641) | `88427c0` · #34 | Web typecheck failed before API tests |
| [`49178007714`](https://github.com/paxalpha/alphakolect_web/actions/runs/49178007714/job/151283941123) | `dd2e4b7` · #36 | API typecheck failed before API tests |
| [`49178237536`](https://github.com/paxalpha/alphakolect_web/actions/runs/49178237536/job/151284664348) | `55105d1` · #36 | Database merchant-scope lock inventory assertions failed before API tests |
| [`49178457778`](https://github.com/paxalpha/alphakolect_web/actions/runs/49178457778/job/151285371617) | `ea0be41` · #36 | Job cancelled |

### P-25 observation update for PR #15 (16 December 2026, WAT)

**Registered count: 16 of 50 qualifying attempts without a P-25 recurrence. P-25 remains open.** This update reconciles PR #15 at `beac873`. The reconciliation below covers the rest of the CI window.

| # | Created (UTC) | CI run | PR head | Tested merge commit | Source | Lock catalogue | API transaction classes and CI outcome |
|---|---|---|---|---|---|---|---|
| 16 | 2026-12-16 02:24 | [`49701299358`](https://github.com/paxalpha/alphakolect_web/actions/runs/49701299358/job/153099042836) | `beac8739a938c3af87ecee4d50194dcbdc13a79b` | `d6f3d0145ebde973b71d42d717ea066187779092` | #15 · P11 plan reconciliation | Original | 16/16 · CI passed |

The first attempt checked out merge tree `ae794bdab920ea231363d7ac3d330aa031452da3` with base `bc6d2f96b94083497c33be42c5c5f44946b6b829`. The tree includes the isolation fix and uses the baseline lock-catalogue blob `41304c583003262e9eadf41e62bb7fda1dc64ac2`, with neither WAT nor the later Paystack settlement entries. The lock-order suite passed 41/41 and the concurrent-DDL regression suite passed 2/2. The completed job reached the API transaction-class suite, so this run counts once under the existing rule.

### P-25 observation reconciliation through 16 December 2026

**Registered count: 53 qualifying attempts against the 50-attempt threshold, with no P-25 recurrence. P-25 remains open pending independent review.**

The count is **53/50 qualifying attempts**. A completed format, lint, typecheck, test and build job qualifies when it reaches the API transaction tests on a tree containing the isolation fix. An unrelated failure after reaching those tests can qualify, as attempt 13 did. Cancelled jobs and stops before the API tests are excluded. A lock-analysis recurrence restarts the count under the existing rule.

PR #24 merged at `bc6d2f96b94083497c33be42c5c5f44946b6b829`. The lead's [discussion comment](https://github.com/paxalpha/alphakolect_web/pull/24#issuecomment-7540494099) records the independent verdict approving fix head `826d6cff593775c4ff095b42921fa28e1f6399a0` with no blocking findings. The inspected GitHub review-submission records contained no formal review. Closure still requires independent review of this package and [verification of the combined catalogue](P25_LOCK_CATALOGUE_EVIDENCE.md).

The audit covers all 64 CI runs created after the previous complete snapshot (run 49180757932, 13 December 23:46:30 UTC) through 16 December 02:40:59 UTC. All were first attempts. The last run in that window, on PR #18, completed at 02:41:33 UTC and is included. The check for reruns of older CI found none in this interval. Of the 64 attempts, 38 qualify, 18 were cancelled and eight stopped before the API transaction-class tests. The 38 include the previously registered PR #15 attempt 16, which stays in its original row. The 37 additions below are ordered by creation time.

**Test and catalogue evidence.** Each qualifying job passed the API transaction-class suite (16/16), DB lock-order guard (41/41) and concurrent-DDL regression (2/2). The checkout log and commit ancestry confirm the isolation fix from PR #24 in every tested tree, including stacked bases. All these trees use the post-fix lock-analysis blob `f7b916f2f2e289cb97b22eece0cedcccb602de69`. The Original lock catalogue is `41304c583003262e9eadf41e62bb7fda1dc64ac2`. The single Platform grants catalogue is `f8f23bd2a35e04a02a00060f1c7655e629fb4da1` from PR #51. It adds the grant editor, audited catalogue read and editable-permissions reader to the lock inventory. Neither catalogue contains the WAT helpers or the later Paystack settlement entries. The existing qualification rule still applies across catalogue revisions. The observation threshold is met. Closure remains with the independent reviewer.

| # | Created (UTC) | CI run | PR | PR head | Tested merge commit | Git tree | Merge base parent | Catalogue |
|---|---|---|---|---|---|---|---|---|
| 17 | 2026-12-13 23:53:53 | [`49181495445`](https://github.com/paxalpha/alphakolect_web/actions/runs/49181495445/job/151295212476) | #18 | `079766aa084ab541326e2a7aef4da736268b3492` | `abae15ddc7bea1a352878a8b695d29fbf0d41e56` | `ef153ffbc2c42bc6d9dbd1505391054711b5ba69` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 18 | 2026-12-14 00:17:09 | [`49183979245`](https://github.com/paxalpha/alphakolect_web/actions/runs/49183979245/job/151303304086) | #37 | `0ee568e8d97a836c2c0c6d1dc49d316f806ebe33` | `7f1ecc3a3b7e252453d8864382d3414bc98f61ac` | `994c088050c96205821d9d0971408a5ee86a4e19` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 19 | 2026-12-14 00:35:38 | [`49186030390`](https://github.com/paxalpha/alphakolect_web/actions/runs/49186030390/job/151309779060) | #38 | `ca5844b85ddfd91e9d4785e4201d50cc870c5fa8` | `a0ea22fa09c45df87de50a14c29175ff0dca510b` | `8a00df2f9fe4580eb7f5c56522369d958c8009b3` | `0ee568e8d97a836c2c0c6d1dc49d316f806ebe33` | Original |
| 20 | 2026-12-14 00:51:21 | [`49187763215`](https://github.com/paxalpha/alphakolect_web/actions/runs/49187763215/job/151315416984) | #39 | `895f45848de21ba5957992603258804765ea922a` | `82c65f890fe7aa904ed96abdb7a09615b92253a7` | `b99171e96466567599e6b7faf5f0d471e45074dd` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 21 | 2026-12-14 01:15:23 | [`49190474222`](https://github.com/paxalpha/alphakolect_web/actions/runs/49190474222/job/151324161200) | #40 | `16750d0800166b4c51ff3f0060a5a09bf28c634b` | `8eb2bc3af72d70be9744fc7f482c2385bb568332` | `0f4e0759113270751d782880d58eb1fef33fcfe9` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 22 | 2026-12-14 01:31:46 | [`49192299179`](https://github.com/paxalpha/alphakolect_web/actions/runs/49192299179/job/151330196744) | #41 | `62b77af48e89dbdd9cc51e8fd59f8e8cb21f1bbd` | `88fc4eddf290c8275c7d17c382421a3beff3074c` | `4b845f74535e187676cd6facfdffb690d9f05624` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 23 | 2026-12-14 02:54:41 | [`49201626552`](https://github.com/paxalpha/alphakolect_web/actions/runs/49201626552/job/151360413047) | #17 | `6f5f9d3effbd9d48b976ed82427169506f93dc80` | `7c2daca4b6ea5d8befdb8939070abc2256bd5c95` | `11ebc0d14826ddc928243f64e55ee49ec34ca3db` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 24 | 2026-12-14 03:35:07 | [`49206333517`](https://github.com/paxalpha/alphakolect_web/actions/runs/49206333517/job/151375581598) | #37 | `b9b72899a4b14d26e1c8ba3395e03cc7ebaf8481` | `02e50f2c7b499ac92950626f2ae63f65184c57da` | `369397981c7ef448257088bc32170f65f63bddf1` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 25 | 2026-12-14 03:47:32 | [`49207760755`](https://github.com/paxalpha/alphakolect_web/actions/runs/49207760755/job/151380043789) | #38 | `51c199496d72e58d2ec0141632de94649b37fa68` | `cbdd656bddae84b4b05a7e3f646d27d5bd7f4dbd` | `599601226cfe9ad97fca1fef4a2052271425ccfe` | `b9b72899a4b14d26e1c8ba3395e03cc7ebaf8481` | Original |
| 26 | 2026-12-14 05:51:26 | [`49222557921`](https://github.com/paxalpha/alphakolect_web/actions/runs/49222557921/job/151427430335) | #39 | `764047a8d756565a68f211d5ed3c83cd00b0cea5` | `e04208197cde926d3ce87f6826c475809fd5b525` | `5f30d255888e09afdac4da827cab0820ea8b4b42` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 27 | 2026-12-15 12:42:17 | [`49542504550`](https://github.com/paxalpha/alphakolect_web/actions/runs/49542504550/job/152535299109) | #40 | `ee9a1fafd976c483d4565864e57a37b63ccc7253` | `48b085ce21abecdc2c30c85af9d655fd8fb30776` | `9b8b1f43a533faef1cee76714badaf0c14066f57` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 28 | 2026-12-15 12:53:40 | [`49544583163`](https://github.com/paxalpha/alphakolect_web/actions/runs/49544583163/job/152542360483) | #41 | `d262bc6582003329652ad4dc2c102dbf22ffd509` | `6ef14e1cc322c186402f5200ed7e128036def3b5` | `a47beba505ea928804aa8d97116892ea6f7da070` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 29 | 2026-12-15 13:11:42 | [`49547974915`](https://github.com/paxalpha/alphakolect_web/actions/runs/49547974915/job/152554228678) | #42 | `151512f418824e932fd0e904a3602957ed0c44b0` | `bd0b83932cacd4726a21e96bb181817b6eb33b6a` | `f9606253ac9f87f6f1e563f07ee4d7fc631cf25b` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 30 | 2026-12-15 13:20:49 | [`49549716840`](https://github.com/paxalpha/alphakolect_web/actions/runs/49549716840/job/152560352215) | #17 | `ce29d8349a72f8e898c0a0b2007537b0505b7131` | `5a59b1d55f0b4cc418cd2d73bf95c2ae612478f7` | `33419201a3d99cb6283cdacc658ae090ccc3e6eb` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 31 | 2026-12-15 13:31:20 | [`49551741756`](https://github.com/paxalpha/alphakolect_web/actions/runs/49551741756/job/152567743832) | #43 | `5b4726280bba08be233d0752b85757e7b51873dd` | `c881b1cef0a5caa18ed256210ae37bd3c9213fa2` | `ae03bcc788f312c1d706675e5fea13a7e12c9195` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 32 | 2026-12-15 13:54:05 | [`49556193283`](https://github.com/paxalpha/alphakolect_web/actions/runs/49556193283/job/152583421704) | #44 | `f5977bf4a55ef1340ac05943ed183fc0fdbc08be` | `9e7eb1acac4c98d1416be79f3d09d9f5454189f0` | `dbefc1cfe944404cb58148e001515af5ea687ed5` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 33 | 2026-12-15 14:04:25 | [`49558276893`](https://github.com/paxalpha/alphakolect_web/actions/runs/49558276893/job/152590666276) | #44 | `86a4d3140f0b704856556af3c0d98c2d5e6d6795` | `bec12a605b60d7b7bdebfc0aa5de45fb95f96f11` | `547c18eea5717aa6179b7846dd552f1f17c481d1` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 34 | 2026-12-15 14:05:12 | [`49558439266`](https://github.com/paxalpha/alphakolect_web/actions/runs/49558439266/job/152591227169) | #43 | `ee607eb96b5a98fb3dfa5660ce74bc558ee45530` | `3ee22c0f95a10af8202329402eff60ae78d19cea` | `4a59b0659a91fdd2a4abea16fde2e41a4ba21cd1` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 35 | 2026-12-15 14:10:53 | [`49559590326`](https://github.com/paxalpha/alphakolect_web/actions/runs/49559590326/job/152595332173) | #45 | `ade91b1b11b73104337b0a5f68c046fa9e2ad290` | `5bb94703f1ce00deebe02165b78da634f3dabb68` | `2ed93c13f7b46e6937077731fb279a981b558c50` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 36 | 2026-12-15 14:11:54 | [`49559798454`](https://github.com/paxalpha/alphakolect_web/actions/runs/49559798454/job/152596075842) | #43 | `3dfd142f5f8c29a781f6d035663dce532d254cad` | `f1dd70ac9bfdbb4a765f4a52fe1de78e6fe18fa3` | `4e7a18914ceda4371de7f0b1ce7a5f5acf66a488` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 37 | 2026-12-15 14:12:25 | [`49559905824`](https://github.com/paxalpha/alphakolect_web/actions/runs/49559905824/job/152596457871) | #17 | `0a9d686378e2f2cc0688d588619fd1094fc9a337` | `4fa91abb821b43f6de69154e69ed9f5242eba008` | `a3920d90a23f0fc8d5bfa6135d56499fcddd9bb8` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 38 | 2026-12-15 21:24:43 | [`49651068028`](https://github.com/paxalpha/alphakolect_web/actions/runs/49651068028/job/152923700244) | #46 | `c5f08731a90c0322a4830d7c7fa2e287bf5802a7` | `f0e79b4deed555d3defb1ac3b36ed25718b3994a` | `0e12ec50015f89d2de298e54dc5c6b68578f99cf` | `ade91b1b11b73104337b0a5f68c046fa9e2ad290` | Original |
| 39 | 2026-12-15 21:41:09 | [`49654318605`](https://github.com/paxalpha/alphakolect_web/actions/runs/49654318605/job/152935341787) | #47 | `8301a1a44ce7ebc0b8c5da30437f284f48711a1c` | `c5858f56c70e1c9d2f07d4f1086cae8e84dc743f` | `50b288259b3b8c129b9a7d0cd9a6385d1b872a1a` | `3dfd142f5f8c29a781f6d035663dce532d254cad` | Original |
| 40 | 2026-12-15 21:48:58 | [`49655848547`](https://github.com/paxalpha/alphakolect_web/actions/runs/49655848547/job/152940882675) | #43 | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | `480731f463e0de2640971c4cfcf891e36c87005c` | `50b288259b3b8c129b9a7d0cd9a6385d1b872a1a` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 41 | 2026-12-15 21:55:28 | [`49657115792`](https://github.com/paxalpha/alphakolect_web/actions/runs/49657115792/job/152945417766) | #17 | `559aaa8975edd349b258b2eb979a2abcbeada5dc` | `c05ebfc2386851dc10949c187c235eb90be8004e` | `326b748638f8fd151dea48193549328f5a67c387` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 42 | 2026-12-15 22:17:19 | [`49661371307`](https://github.com/paxalpha/alphakolect_web/actions/runs/49661371307/job/152960662672) | #48 | `806f7ef003bfc1e4cedf0c93d4d80e8398c78724` | `631ea8b8c4d150afb9832ec43b5d32ff3a9927f3` | `ebc8398b051a95a7187ae8beb3b53a25631cf862` | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | Original |
| 43 | 2026-12-15 22:44:01 | [`49666298120`](https://github.com/paxalpha/alphakolect_web/actions/runs/49666298120/job/152978356717) | #48 | `d73f68379018c36ed847126aafcbdc25f2a9536d` | `93fed6eae06a2a633f1760e49b2d279061324fe0` | `f575a936739c8fe2e856d004fc4d0ee87dcd88d2` | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | Original |
| 44 | 2026-12-15 22:51:39 | [`49667672155`](https://github.com/paxalpha/alphakolect_web/actions/runs/49667672155/job/152983016530) | #17 | `59f45da8ff874bfdaf1d845453f9a10114e8ea8e` | `516e4cd1d390a1721fa33846a1a5e6c0a14c3e17` | `2c7022c13c37880fe3edf9f1efd2c773b7a8cd6d` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 45 | 2026-12-15 23:10:16 | [`49670954621`](https://github.com/paxalpha/alphakolect_web/actions/runs/49670954621/job/152994791957) | #49 | `100f0eeb77a3f486dce2a477c1c97a11f3b1fc5c` | `6f95954f9422fbd7a7efdcfb3a0936d8300915b1` | `89ccf516809bcd301882a7d0019487938d7addbc` | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | Original |
| 46 | 2026-12-15 23:49:26 | [`49677503833`](https://github.com/paxalpha/alphakolect_web/actions/runs/49677503833/job/153017854282) | #49 | `fab186e80321c563deb199113f921077a13f4549` | `6daa28847968d2df8cf5198b431946ceff692f07` | `163d13e51c25a6ceebd786b6b01baab0c2576929` | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` | Original |
| 47 | 2026-12-15 23:52:26 | [`49677988585`](https://github.com/paxalpha/alphakolect_web/actions/runs/49677988585/job/153019389072) | #50 | `b752f3a14fc814283f91d58b0e1e7c260b33f8d7` | `f73aaeb492cef5c26ec22d1facb21c7a5343030e` | `dee61450b63a118b6ad78bcaabc9ec4b5aa82de6` | `fab186e80321c563deb199113f921077a13f4549` | Original |
| 48 | 2026-12-15 23:59:42 | [`49679115365`](https://github.com/paxalpha/alphakolect_web/actions/runs/49679115365/job/153023361828) | #17 | `22fb9847b17332550839d85019e5e975d3bad7d7` | `2d691c74c059c142c81441e54936f137dc31ea0a` | `23f741069f857404ebfb0788a2d3a5a927a4ef9a` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 49 | 2026-12-16 00:13:04 | [`49681269853`](https://github.com/paxalpha/alphakolect_web/actions/runs/49681269853/job/153030926983) | #17 | `db3dacc949f1381d2a52ba1520f4a19beb21a4c6` | `2580b71ad32f0356a63d36af1e30126c34740375` | `31dc31fb36aca9e02d7785001d9b3ad02900ae53` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 50 | 2026-12-16 01:58:08 | [`49697326820`](https://github.com/paxalpha/alphakolect_web/actions/runs/49697326820/job/153085763602) | #17 | `089944502227389e72d6898ffdca5ecb5c0f41a5` | `1c499bc737d825a46d1108460bc2f8c381493b02` | `61e9c4d0b5a78b495a3d19b1afa9bc94da850008` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 51 | 2026-12-16 02:01:28 | [`49697817706`](https://github.com/paxalpha/alphakolect_web/actions/runs/49697817706/job/153087510565) | #51 | `6fb7986e47a1cd9d3b892bd55f44045220359a3d` | `00fb4ecbb942cab6345d26b170c79f6480af8026` | `53b38dc694221aaa8e703e83c9f17563311d68f7` | `b752f3a14fc814283f91d58b0e1e7c260b33f8d7` | Platform grants |
| 52 | 2026-12-16 02:08:14 | [`49698817009`](https://github.com/paxalpha/alphakolect_web/actions/runs/49698817009/job/153090738952) | #17 | `bafc63ea2801f9f53a24876b715b8ff6be392898` | `6b8b7ce44c167942e3526246ebab8b47ca4a95e8` | `4be526432bf47918cfbe54efc41bd80dff34905f` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |
| 53 | 2026-12-16 02:35:03 | [`49702787361`](https://github.com/paxalpha/alphakolect_web/actions/runs/49702787361/job/153103962004) | #18 | `4942259a11cd7fd23fcea5a4cfd50e1518e75cc2` | `c0e6e5faf7b43b80343acf975a3ddf58efa7bf6c` | `a4ab578e4f8fe7ca55b932b4dbde43a83398e6ea` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` | Original |

**Excluded attempts**

| CI run | PR head | Reason |
|---|---|---|
| [`49182920366`](https://github.com/paxalpha/alphakolect_web/actions/runs/49182920366/job/151299828941) | `e2acb89` · #37 | Job cancelled. |
| [`49182973819`](https://github.com/paxalpha/alphakolect_web/actions/runs/49182973819/job/151300081511) | `b4bfe93` · #37 | Job cancelled. |
| [`49183043440`](https://github.com/paxalpha/alphakolect_web/actions/runs/49183043440/job/151300241025) | `c44a2bb` · #37 | Job cancelled. |
| [`49183659338`](https://github.com/paxalpha/alphakolect_web/actions/runs/49183659338/job/151302289392) | `7a84464` · #37 | Job cancelled. |
| [`49185702173`](https://github.com/paxalpha/alphakolect_web/actions/runs/49185702173/job/151308721999) | `5402454` · #38 | Web agent API operation checks failed before the API tests. |
| [`49190008793`](https://github.com/paxalpha/alphakolect_web/actions/runs/49190008793/job/151322669137) | `3d3cbde` · #40 | Web savings-package tests failed before the API tests. |
| [`49192170458`](https://github.com/paxalpha/alphakolect_web/actions/runs/49192170458/job/151329688799) | `ef55bf7` · #41 | Job cancelled. |
| [`49201458938`](https://github.com/paxalpha/alphakolect_web/actions/runs/49201458938/job/151359774289) | `577b274` · #17 | Job cancelled. |
| [`49205978070`](https://github.com/paxalpha/alphakolect_web/actions/runs/49205978070/job/151374324110) | `31b8b83` · #37 | Job cancelled. |
| [`49221933581`](https://github.com/paxalpha/alphakolect_web/actions/runs/49221933581/job/151425313362) | `2bcdd8b` · #39 | Job cancelled. |
| [`49222121782`](https://github.com/paxalpha/alphakolect_web/actions/runs/49222121782/job/151426049377) | `67d6f62` · #39 | Job cancelled. |
| [`49224427000`](https://github.com/paxalpha/alphakolect_web/actions/runs/49224427000/job/151433306876) | `e7630c6` · #40 | Web E2E TypeScript check failed on the type of approved IDs. |
| [`49541826019`](https://github.com/paxalpha/alphakolect_web/actions/runs/49541826019/job/152532759480) | `133c417` · #40 | Job cancelled. |
| [`49550396508`](https://github.com/paxalpha/alphakolect_web/actions/runs/49550396508/job/152562786350) | `5cc2eeb` · #43 | Web typecheck found a duplicate message key. |
| [`49550903925`](https://github.com/paxalpha/alphakolect_web/actions/runs/49550903925/job/152564608505) | `14fbbc1` · #43 | Job cancelled. |
| [`49555455392`](https://github.com/paxalpha/alphakolect_web/actions/runs/49555455392/job/152580679844) | `34ba581` · #44 | Job cancelled. |
| [`49660532472`](https://github.com/paxalpha/alphakolect_web/actions/runs/49660532472/job/152957592152) | `191fa53` · #48 | Job cancelled. |
| [`49665494411`](https://github.com/paxalpha/alphakolect_web/actions/runs/49665494411/job/152975323335) | `7bb2ae0` · #48 | Job cancelled. |
| [`49665703128`](https://github.com/paxalpha/alphakolect_web/actions/runs/49665703128/job/152976106448) | `234010a` · #48 | Job cancelled. |
| [`49670283253`](https://github.com/paxalpha/alphakolect_web/actions/runs/49670283253/job/152992251320) | `25b33b6` · #49 | Job cancelled. |
| [`49676836529`](https://github.com/paxalpha/alphakolect_web/actions/runs/49676836529/job/153015357470) | `4f0cb90` · #49 | Job cancelled. |
| [`49690176185`](https://github.com/paxalpha/alphakolect_web/actions/runs/49690176185/job/153061583033) | `ebe4f88` · #51 | Formatting check failed. |
| [`49690504626`](https://github.com/paxalpha/alphakolect_web/actions/runs/49690504626/job/153062706682) | `60e5b1c` · #51 | DB planned permission-writer inventory failed before the API tests. |
| [`49696501811`](https://github.com/paxalpha/alphakolect_web/actions/runs/49696501811/job/153082968230) | `1ae8ea0` · #51 | DB permission-description inventory failed before the API tests. |
| [`49696785683`](https://github.com/paxalpha/alphakolect_web/actions/runs/49696785683/job/153083922439) | `240f00d` · #51 | DB permission-description inventory failed before the API tests. |
| [`49697307986`](https://github.com/paxalpha/alphakolect_web/actions/runs/49697307986/job/153085702416) | `60257bf` · #51 | Job cancelled. |
