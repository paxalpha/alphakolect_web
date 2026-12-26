# P14 validation plan (draft for the independent reviewer)

**Phase:** P14, system validation. **Branch / PR:** `feat/p14-validation`, pull request #18 (draft, base `main`).
**Base:** `main` at `031e4db138c6955d16a17b27998c5dc54a26eb10`. **Status of this document:** a plan. No code, no test and no
production action exists or is authorized. It goes to the independent reviewer first.

**Current P14 status (16 December 2026).** Documentation and evidence reconciliation is underway. The [P-25 record](PROBLEMS_LOG.md#p-25-observation-reconciliation-through-16-december-2026) has reached 53/50 qualifying attempts without a recurrence. Independent closure review and [combined catalogue verification](P25_LOCK_CATALOGUE_EVIDENCE.md) remain outstanding. WP-5 and WP-6 require independent review of the plan and evidence, disposition of findings, and explicit project-lead authorization.

**Also in this folder:** `PHASE_EVIDENCE_MAP.md` (evidence needed from P5 to P15, dependency kinds, integration strategy); `HOSTILE_VALIDATION_STRATEGY.md` and `CROSS_PHASE_PAIR_REGISTER.md` (consolidated hostile validation by boundary pair, H-01 to H-39, classification; WP-9); `FINANCIAL_INVARIANT_CHECK.md` (the eight-point end-to-end check and the journey map); `INTEGRATION_ORDER_VALIDATION.md` (a clean install applies callees before callers: IO-1 to IO-10); `S5_CLASSIFICATION_VERIFICATION.md` (P10's restriction classes read against the code); `EXECUTABLE_TESTS.md` and `X_ACTION_TESTS.md` (test specifications: manifest, no-pooler, P-25, the S5 race, gross-fee-net, reporting-lag, settled-share, outbox, F-1, F-2); `P25_CLOSURE_PLAN.md`, `P22_CLOSURE_PLAN.md`, `P24_CLOSURE_PLAN.md` (closure requirements and evidence status); `BUSINESS_RULE_WALLET_WORDING.md` (owner confirmation pending); `LEGACY_ROUTE_APPENDIX.md`; `DEPENDENCY_PINS_BY_PATH.md` (what P14 relies on; the pins are in the parent's register); `evidence/p25-lock-analysis/` (the original failing logs).

**Companion documents in this folder** (each is a separate commit; the order below is the reading order):

| Document | What it is |
|---|---|
| `PROBLEMS_LOG.md` | Contradictions, gaps and stale assumptions found while recovering, each with its source |
| `LEGACY_PARITY_INVENTORY.md` | Every legacy behaviour, with its disposition in the new system |
| `BR_TRACEABILITY_MATRIX.md` | The matrix's design, and its first pass over every rule in `BUSINESS_RULES.md` |
| `SECURITY_REVIEW_PLAN.md` | What the security review covers, and what has to exist before it can finish |
| `INTEGRATION_TEST_PLAN.md` | The end-to-end journeys, and what each needs |
| `UAT_PLAN.md` | The owner's acceptance, scripted from the rules |

## 1. How to read the evidence in this phase

P14's exit criterion (restructuring map §7.2) is a **BR traceability report where every BR-x.y is covered, and the owner signs
UAT**. A report can honestly say two different things, and this phase keeps them apart everywhere:

| Class | Meaning | Who can establish it | Words the report may use |
|---|---|---|---|
| **IMPL** (implementation evidence) | The code does what the rule says, shown by a test that ran in GitHub Actions on an exact commit, against a database, a fake or a test-mode provider | CI on the pull request | "covered by", "proven in CI on `<sha>`" |
| **SANDBOX** | The same, against a provider's test mode, by a recorded run | A named run with its evidence folder | "observed in test mode on `<date>`" |
| **UAT** | The owner (or a delegate the owner names) carried out the script and signed | The owner | "accepted by the owner on `<date>`" |
| **PROD** | A property of the real environment: custody, live keys, backups, restore, monitoring, DNS, the provider's live approval | The operator, the provider, a lawyer, the owner | "ready for production" is allowed **only** here |

Rules for this document and the reports it leads to:

1. **A passing test is IMPL. It is never PROD.** The words "production ready", "validated" and "live" are reserved for rows
   whose evidence is PROD. A phase can be technically complete while its release is blocked (lane rule 6); the matrix records
   which.
2. **A claim carries its commit.** Every IMPL cell names the test file and the commit whose CI run was read; "green" without a
   run and a SHA is not accepted. CI is read, not assumed (lane rule 3).
3. **A rule with no test is a GAP, written as one.** It is not omitted and not softened. The matrix has no blank cells.
4. **A test that names a rule in a comment is not evidence by itself.** The first pass (matrix §3) separates a test that asserts
   the rule from a header comment that mentions it; the reviewer should expect to see both.
5. **Parity is intended behaviour, not bug compatibility.** The legacy system had confirmed defects (inventory §D, §G). The
   parity inventory's job is to show that each *intended* behaviour is kept or consciously changed, and that each *defect* is
   proven not reproduced.
6. **Unknowns stay unknown.** Where the documents disagree or are silent, the cell says so and names who decides.

## 2. What was recovered (verified facts, with where each was read)

All of this was read from the repository at the pins in §6, on 28 November 2026. "Verified" means read in a file or a CI log
in this session; nothing here was run locally.

| # | Fact | Source |
|---|---|---|
| F1 | PR #18 is open, a draft, base `main` `031e4db`. Its head at the brief was `d51574f`; CI on that head: all three jobs **success** ("Format, lint, typecheck, test, build"; "API contract (breaking-change check)"; "Secret scan (gitleaks)"), run `46095681421`. | `gh pr view 18`, `gh run list` |
| F2 | CI on the head before it, `c0114a4`, **failed** only in the secret scan (two `generic-api-key` findings in `apps/api/test/config.test.ts`, the Paystack webhook-secret fixtures); the other two jobs passed. `d51574f` adds the two reviewed fingerprints. The scan reads every branch's history, so any lane that fetches the P9 Paystack branch inherits these findings. | run `46095127741` log |
| F3 | `main` already contains P0 to P9 as first built (P9 with the **TransactPay** adapter, merged 11 November as PR #11) and P6, P7, P8. The Paystack change (P9 revision 8) is **not** on `main`: it is PR #13 on `feat/p9-paystack`. | `git merge-base --is-ancestor`, P9 plan §16.1 |
| F4 | The committed OpenAPI spec on `main` has **109 operations** (health 1, auth 24, platform 17, merchant 58, agent 5, customer 3, webhooks 1). | `packages/contracts/openapi/v1.json` |
| F5 | The legacy `server.js` registers **190** routes (47 under `/superadmin`, 19 `/accounting`, 9 each `/collections`, `/merchant` and `/wallet`, and so on). The current-system inventory says "≈35" for `/superadmin`; the count is 47 (problem P-07). | `legacy/current-system/backend/server.js` |
| F6 | `BUSINESS_RULES.md` has 12 numbered sections with 46 numbered rules (counting 10.6a and 10.6b separately), a permissions table in section 3, and T1 to T3; the owner signed it on 26 September 2026 "subject to the stated adjustments and clarifications". | the file |
| F7 | Tests that **name** a rule (`BR-x.y`) in their title or header: 19 in `packages/db/test` and 11 in `apps/api/test`, covering 2.2, 2.3, 4.1 to 4.3, 5.1, 5.2, 5.3, 5.5, 5.6, 6.1, 6.2, 7.1 to 7.4, 9.1, 10.6b, 11.1, 11.3 (rule 11.4 is named only in `apps/api/src/modules/audit/audit-log.ts`, not in a test; matrix §3 says which of these assert the rule). Tests that cover rules **without naming them** exist (the tenant isolation matrix, the authorization matrix, the audit coverage test, the retention tests). | `grep` over both test trees |
| F8 | Nothing on `main` implements rules 10.1 to 10.6a (billing), 2.5 (trial), 8.x (loans), 7.2's loan destination, or the Live-wallet collection and repayment flows (5.4, 8.2). | `grep`; restructuring map §7.2 (P10, P11, P8b) |
| F9 | The lane branches P10 to P15 hold **documents only** at the pins in §6 (P10: recovery review on the Paystack line; P11, P12, P13, P15: the four lane files and a gitleaks fingerprint commit). No feature P14 would validate exists yet beyond `main`. | `git log origin/main..origin/feat/p1x` |
| F10 | The owner's sign-off on the rules is conditional: "take note of all approved (please confirm) messages". Rules marked "(please confirm)" at 5.5, 5.6, 7.4, 10.6, 11.3 carry inline approvals. | `BUSINESS_RULES.md` end, rules 5.5 to 11.3 |
| F11 | The full suite on the PR head `d51574f` (CI run `46095681421`, read from its log): contracts **105** tests passed (8 files); db **909** (47 files); api **2100** passed and **4 skipped** (62 files); the concurrency suite **38** (5 files). The "Format, lint, typecheck, test, build" job ran from 01:57:43 to 02:02:45 UTC (about 5 minutes). CI on `main` at `031e4db` is also green (run `42924417161`, 10 November). | `gh run view 46095681421 --log`; `gh run list --branch main` |
| F12 | The 4 skipped api tests are, by search, the on-demand provider sandbox suite (`describe.runIf(sandbox)` in `payments/transactpay-provider.test.ts`) and one platform-conditional test (`it.runIf` in `audit/purge-host.test.ts`). I did not read the log to see which four were skipped (assumption A-3). | `grep` for `runIf` |

**Not verified by this session (stated so the reviewer does not assume it):** the content of the P5 evidence pack beyond its
headings; that the `main` test suites pass today (CI on `main` was not read, only on the PR head, whose tree equals `main`
plus the lane's documents); the legacy system's behaviour (it was read, not run); the contents of the 109 operations' tests
beyond the file and test names read for the matrix.

## 3. What the Paystack change affects in validation

P9's revision 8 (PR #13, `feat/p9-paystack` at `7a80448`) replaces the provider. It is **not on `main`**, so validation has two
states to hold at once: `main` (TransactPay adapter, merged 11 November) and PR #13. Effects, from P9 plan §16.2 to §16.14:

| Area | Effect on validation | Treatment |
|---|---|---|
| Rule text | Rules 2.4, 4.1, 5.4, 8.2, 10.3 and T1 to T3 name TransactPay or a wallet-to-wallet transfer. Paystack has **no** transfer between accounts; wallet-to-wallet moves are book entries | Matrix flag REWORDING; owner form Q3 (problem P-01) |
| Wallet creation | Switched **off** by default (P9-23) until Paystack states what a dedicated account's customer must give (condition 3, P9-30). Rule 4.2 cannot be shown | Row 4.2 EXTERNAL; J-01 and S-02 run with the fake provider; the Paystack variant waits for D2b |
| Webhook | Route and checks change (`/v1/webhooks/paystack`, a signature over the exact bytes, then confirmation) | Security S-7 and journey J-08 are re-run on the pinned PR #13 head; any citation of `transactpay-provider.test.ts` is replaced |
| Money received | The books are credited the amount **less the fee** Paystack names (P9-14) | J-08's expected ledger entry is the net amount; matrix row T2 cites the net behaviour |
| Balance and reconciliation | One balance per integration; the reconciler compares the available balance with the books, which credit at confirmation. With settlement delay every deposit looks like a difference until it settles (P9-35). **A settlement-aware reconciliation is not built** | Recorded as a PROD-gate item the validation cannot clear; the reconciler's drift test is IMPL only |
| Payouts | Off, refused in production (P9-22); the first payout belongs to P10 | No payout journey until P10 |
| Evidence | A sandbox suite exists and ran twice (24, 25 November: 44 of 44 on the second), D1 was accepted, **D2a to D2c are not authorized** and no real deposit has been observed | P14 consumes this evidence as **SANDBOX** only and never re-runs or authorizes D2; the integration plan treats a real deposit as unobserved |
| Contract | The TransactPay webhook route and adapter are removed; PR #13 adds a migration (`20261119000100`) and changes the worker's claims | After PR #13 merges, the committed spec and the breaking-change check are re-read; whether the removed route passes that check is P9's to show, and P14 does not assume it |

**Pin rule (instruction from the parent session):** every assumption about P9 names an exact upstream SHA. For P14 that is
`feat/p9-paystack` `7a80448022bd88d4c34d99645b4066f0b18aaf9d`. Anything cited from the Paystack work is re-read when that branch
moves; the matrix cites the commit beside every provider-specific row.

## 4. Existing state, in one view (what the first pass found)

| Deliverable | State at the first pass |
|---|---|
| Legacy parity inventory | 190 routes, one row each: **KEPT 35, CHANGED 48, DROPPED 36, DEFERRED 71, UNPLACED 0**. 18 legacy defects listed (X1 to X18): **11** shown gone by an existing test (found by title), **3** partly, **2** unverified (X14, X15), **2** deferred to P10 |
| Traceability matrix | 50 rows: **18 COVERED** (5 read to body depth), 8 PARTIAL, 1 GAP, 12 NOT BUILT, 4 EXTERNAL, 6 PROCESS, 1 pointer. All 11 billing and loan rules are unbuilt |
| Security review | 12 review items startable against `main`; 14 adversary cases written; final acceptance waits for P10 to P13 and P15 |
| Integration | 16 journeys; J-01 to J-10 can run on `main` with the fake provider; J-11 to J-16 wait |
| UAT | 17 scripts designed; S-01 to S-11 and S-17 can be dry-run now; nothing can be signed until features and a staging environment exist |
| Problems found | 33 numbered problems (P-01 to P-33) and two financial defects (F-1 critical, F-2 high) recorded in `PROBLEMS_LOG.md`; **three blockers kept at its top: P-25 (open until root cause, fix and regression evidence), P-22, P-24**, each with a closure plan and no closure evidence |
| Owner questions | All eleven on `P14_OWNER_UAT.md` are decided (`DECISIONS_TAKEN.md`): nine under the standing rule, two by the lead. **None was answered by the owner**; Q5 is a planning assumption. Other lanes' forms are listed in matrix §6 |


## 5. Work packages and acceptance criteria

"Read-only" packages produce documents and need no code. WP-5 and WP-6 write test code and tooling and **do not start before
the reviewer approves this plan and the project lead authorizes implementation**.

| WP | What | Needs | Acceptance criteria |
|---|---|---|---|
| **WP-1** Legacy parity, complete | Add to the route appendix the matrix row or journey that proves each KEPT and CHANGED route; settle the UNPLACED rows; prove each defect X1 to X18 gone or record the gap; fill DEFERRED rows as phases merge | Read-only; decisions D-3 to D-5 | (a) all 190 routes have a disposition and, for KEPT/CHANGED, a named proof; (b) no UNPLACED row remains; (c) every DEFERRED row names the phase and is re-opened at that phase's merge; (d) X14 and X15 are either shown by reading code or requested as tests from the owning lane; (e) the appendix is regenerated by the recorded rules, not hand-edited |
| **WP-2** Traceability, second pass and the report | Read every COVERED row's test body and upgrade or downgrade it; complete the amendment register from all owner forms (P5, P6, P7, P8, P9); keep the matrix's checks (§2.4 of the matrix) as proposals to the lanes | Read-only | (a) every one of the 50 rows has a status and evidence, none blank; (b) every COVERED row has depth B and the commit whose CI run was read; (c) every GAP names who adds the test; (d) the amendment register covers every owner form; (e) the report separates IMPL, SANDBOX, UAT and PROD counts |
| **WP-3** Baseline | Read CI on `main` and on each lane's head; record test counts per package; resolve P-18 (the double-credit test); identify the four skipped tests | Read-only (reading logs) | (a) a table of commit, run, result and counts for `main` and every lane head with code; (b) every skipped test named and explained; (c) P-18 either mapped to existing tests with the reviewer's acceptance or requested as one named test |
| **WP-4** Security review (S-1 to S-12) | Run the review items against `main` and, for S-7, against the pinned Paystack head | Read-only; findings go to the owning lane | (a) each item has an outcome (confirmed, finding, or cannot be shown); (b) a findings register with severity, evidence, owner and status; (c) no finding is closed without a CI run on its fix's exact head |
| **WP-5** Integration journeys J-01 to J-10 and the invariant check | Write the journeys and the post-journey check in `apps/api/test/journeys/` | Plan approved and authorized; decision D-2 | (a) each journey passes in CI on the exact head, read from the log; (b) each names the matrix rows it proves and the matrix names it; (c) ten consecutive green runs on the final head (D-7); (d) each journey ends with the invariant check; (e) a deliberately broken control makes the relevant journey fail (mutation check, as the project's standard) |
| **WP-6** UAT scripts and dry run | Write S-01 to S-11 and S-17 in the owner's words; dry-run them through the API in CI; fix the sign-off form | Plan approved; owner form answered (Q4, Q6) | (a) each script's every step maps to an operation that exists; (b) each runs green in CI; (c) the owner has read the first script and said it is clear; (d) the sign-off form carries the "not a go-live" statement |
| **WP-7** Re-verification at each merge | When P9 (Paystack), P10, P11, P12, P13 or P15 merges: re-pin, re-read CI, re-run the matrix check, update the parity DEFERRED rows, re-open the affected security items and journeys | Each upstream merge | (a) after each merge a dated entry in a validation log with the new pin; (b) no row cites a file that no longer exists; (c) newly built rules move from NOT BUILT to a real status |
| **WP-8** Final validation report | The matrix, the parity inventory, the findings register, the integration and UAT results, and the release gates, in one report | P10 to P13 and P15 merged; UAT signed | The exit criterion of the map (every BR-x.y covered, owner signed UAT) is met **and** the report states that production release is blocked until each open release gate has a record from its owner |
| **WP-9** Hostile validation | The consolidated strategy in `HOSTILE_VALIDATION_STRATEGY.md`: complete the 12-field form for H-11 to H-24, adversarially review every phase plan P5 to P15, then write the combined hostile tests | Design: read-only. Tests: plan approved and authorized; WP-3, WP-5 harness | (a) each phase has a hostile section P14 has read; (b) every High or Critical scenario has a CI test on a named SHA; (c) every failure is a finding, none weakened or skipped; (d) residual risk per scenario; closure gates G-1 to G-8 met |

| **WP-10** Closure evidence for P-25, P-22, P-24 | Execute the closure plans after approval: the diagnostics, the reproduction, the manifest validator, the deployment check, with the sabotage runs | Plan approved and authorized; the manifest (P15) | Each closure plan's evidence list met, **and recorded as evidence with run ids**; until then each is OPEN and no document says otherwise |

**Order.** WP-3, WP-1, WP-2 and WP-4 are read-only and can start the moment the plan is approved. WP-6's drafting can start
beside them; its dry run and WP-5 need code authorization. WP-7 runs from the first upstream merge to the end. WP-8 is last.

## 6. Dependencies and pinned commits

> **The governing pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`** (generated by the parent). The SHAs in this section were
> read at earlier dates and are **historical**; they are kept for the ancestry facts and the reasoning. P14's own statement of what
> it relies on is `DEPENDENCY_PINS_BY_PATH.md`.

Pins are the commits this plan was written against (28 November 2026). A pin is not an approval of that commit. "State read"
says what the lane holds as read; nothing from a branch other than `main` is counted as built.

| What | Ref | Exact SHA (as in `CROSS_PHASE_REVIEW_PACKAGE.md` §1, read at `cc71cea`) | Base | State read |
|---|---|---|---|---|
| Base, and the tree P14 validates | `origin/main` | `031e4db138c6955d16a17b27998c5dc54a26eb10` | n/a | P0 to P9 (TransactPay) merged, with P6 to P8; CI green, run `42924417161` |
| P9 payments (Paystack revision) | `origin/feat/p9-paystack`, PR #13 | `ae3e7cf35b4219171385ef76cc0070478e022119` (the branch has since moved to `cc71cea9932b82b5cdb9204a4c68dc59db8fca93`, a later commit of documents) | `main` | The reviewed head. Replaces my earlier pins `7a80448` and `3965061`, which are ancestors. D1 accepted, D2 not authorized |
| P10 billing | `origin/feat/p10-billing-paystack`, PR #14 | `3cec97d1eeb227aad7d3b8ff3ad28ae662326a3e` | `feat/p9-paystack` | Documents plus the P9 content as of `7a80448` (see the ancestry fact) |
| P11 loans and investments | `origin/feat/p11-loans-investments`, PR #15 | `89b29b8aeb387ba95ed4ca393975ecf1cd51905f` | `main` | Documents only |
| P12 platform services | `origin/feat/p12-platform-services`, PR #16 | `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392` | `main` | Documents only; CI green only after a re-run (P-25) |
| P13 frontend | `origin/feat/p13-frontend`, PR #17 | `397b3cb8be1fc43ee5afd5ffde54becdf84bd3a9` | `main` | Documents only |
| P14 validation (this lane) | `origin/feat/p14-validation`, PR #18 | the head named in each report; `8ce7f8beb8365dec5500d030f5333b97a68545a3` at the package | `main` | CI green on each head reported |
| P15 infrastructure | `origin/feat/p15-infrastructure`, PR #19 | `67f2e96e601c396701d8806c2ad61e5354ba1e5a` | `feat/p9-paystack` | Documents plus the P9 content as of `7a80448` |
| The earlier P10 plan | `origin/feat/p10-billing`, PR #12 | not pinned | n/a | Superseded by PR #14 |

**Refreshed 30 November 2026 by path and last-change commit: see `DEPENDENCY_PINS.md`, which supersedes the head column of this table** (P9 `9e44a16`, P10 `655b168`, P11 `8c204b9`, P12 `7c5c4f4`, P13 `397b3cb`, P15 `db92819`).

**Ancestry fact (CF-13), verified by me:** P10 (`3cec97d`) and P15 (`67f2e96`) both descend from P9 `7a80448`, **not** from
`ae3e7cf`. Merge-base with `ae3e7cf` is `7a80448` for each; each is **49 commits behind** `ae3e7cf` (P10 109 commits ahead of it,
P15 41 ahead). The 49 commits change six files, **all under `docs/`**. So the current P9 contracts and documents are **not in P10's
or P15's trees**; they rely on them by reference, and a pin to `ae3e7cf` in those lanes records a version relied on, not code
present. Nothing is rebased by P14 and no branch changes.

**Class of each dependency:** every row above is **planning-only today** for P14 (P14 branches from `main` and holds none of these
trees). A row becomes **implementation-required** where P14 needs to run that lane's code, which needs it merged or checked out at
its pinned SHA in a CI run (`PHASE_EVIDENCE_MAP.md` §2, §3).

**What P14 depends on, and for what:**

| Needs | From | For |
|---|---|---|
| Billing, suspension, trial, activity roll-up | P10 | Rules 1.3, 2.5, 10.1 to 10.6a; journey J-12; UAT S-12 to S-14 |
| Loans and investments; the loan destination of a withdrawal | P11 | Rules 8.x, 7.2, 9.1; J-13; S-15 |
| Notifications, documents, KYC, support | P12 | Rule 9.1; security finding S7; J-14; S-16 |
| Screens and guards | P13 | Rule 10.4's redirect; J-15; the UI half of parity; the web part of the security review |
| Staging environment, backups, monitoring, worker separation | P15 | UAT environment; the production half of the security review; J-16 |
| The provider's identity requirements; custody; live approval | Paystack, a lawyer, the owner | Rules 4.1 and 4.2; the release gates |
| The owner's answers | The owner | UAT (Q4, Q6), scope (Q9, Q10), amendments (Q8) |

P14 has **no dependency on any lane for the read-only work** (WP-1 to WP-4); it depends on them only to finish.

## 7. What stays gated, and why

| Gated item | Gate | Why it cannot be done earlier |
|---|---|---|
| Full integration across billing, loans, services, screens | P10 to P13 merged | The journeys would test features that do not exist |
| UAT sign-off | Complete features, a staging environment, the owner's answers | An owner cannot accept what cannot be shown (UAT plan §2) |
| Final security acceptance | P10 to P13 and P15 | The riskiest money logic (billing, repayments) and the production environment are not built |
| Any run against a real provider account, any real deposit, wallet creation switched on | The reviewer's and the owner's separate authorizations (P9 D2) | P14 never authorizes these |
| "Production ready" as a statement | Records from Paystack (identity and live approval), a lawyer (custody), P15 (backups, restore, monitoring), the owner (privacy, the old provider's closure) | Not a property any test can supply (plan §1) |
| Performance testing | **No longer gated on figures**: proceeds against the planning assumption (decision Q5) | Results are redone when the user gives real figures; production capacity still needs P15's environment |

**Technically complete, release blocked.** When P14's engineering is complete (WP-1 to WP-7 done on the merged lanes), the
report says so *and* lists the open release gates beside it. P14 closing never implies release.

## 8. Decisions

Two kinds, as the standing rules require: those the project lead takes (each with the recommended option, **taken here and
recorded**, to be overruled in review if the reviewer disagrees), and those that are the owner's (asked on
`docs/business/P14_OWNER_UAT.md`; nothing inferred).

| # | Decision | Recommended and taken | Why | Alternative |
|---|---|---|---|---|
| D-1 | What "every BR-x.y covered" means for rules no software can test (1.1, 1.2, 1.4, 12.1 to 12.3) and for unbuilt ones | Three coverage kinds (SW, PROC, EXT); a rule is covered when it has its kind's evidence; the report counts each separately and never says "every rule is tested" | The map's literal wording cannot be met (P-04) | Keep the literal wording and fail the exit |
| D-2 | Where journey and invariant tests live | `apps/api/test/journeys/`, run by the existing `pnpm test`; no new package | The map's three-package rule; no workflow change | A separate CI job (needs a `ci.yml` change) |
| D-3 | The UNPLACED groups: legacy "charges" (7 routes); fiscal periods and transaction mappings (4) | **All DROPPED.** Charges by the owner's answer (P13 form Q1); fiscal periods (decision Q10) and the mapping listing by the standing rule | Never used; each can be added later without breaking the contract | Assign them to P12 or P6 |
| D-4 | Collections `bulk`, `by status`, `overdue` | **All DROPPED**: the owner chose that the website only approves (P13 form Q2), so web bulk recording is not wanted; status and overdue are additive reads | Additive reads do not break the contract | Build them in P8 |
| D-5 | The journal "post" step | Confirm DROPPED: an entry is balanced and posted at creation | No business rule needs a draft state | Reintroduce drafts |
| D-6 | Security checklist and an outside penetration test | OWASP ASVS level 2 as the skeleton for omissions; recommend an outside test before real money (owner form Q11 asks) | An independent view; the cost is the owner's | Internal review only |
| D-7 | Stability standard for the journey suite | Ten consecutive green CI runs on the final head | P3 used twenty for the whole suite (a larger surface) | Twenty |
| D-8 | P9 pin policy | Validate `main` now; track `feat/p9-paystack` `7a80448` for deltas; re-verify when it merges | Paystack is not merged | Wait for the merge |
| D-9 | Write the owner's later answers back into `BUSINESS_RULES.md` | Recommend yes, as a dated amendments section (owner form Q8) | One document should be the specification (P-20) | Keep the register in the matrix only |

## 9. Risks

| # | Risk | Likelihood and effect | Mitigation |
|---|---|---|---|
| R-1 | A passing validation is read as "ready for production" | High if unchecked; serious | Evidence classes; the sign-off wording; release gates beside every report |
| R-2 | The first-pass matrix is title-deep; a COVERED row may not assert its rule | Medium; the exit would be overstated | WP-2 reads each body; only depth-B rows are cited as proven |
| R-3 | Lanes merge and move files, names and contracts under the matrix | High (seven lanes) | Pins; WP-7 at each merge; citations by file, title and commit |
| R-4 | Untestable rules make the literal exit unreachable | Certain unless D-1 | D-1 |
| R-5 | No agent or customer client exists, so those journeys are tested through the contract only | Medium; the real interface is unvalidated | Owner Q6; run again on a device before signing those parts |
| R-6 | The provider's behaviour is documented, not observed: no real deposit has been seen (P9 §16.4) | High for the first real deposit | SANDBOX evidence is recorded as such; the D2 gates stay with P9 and the reviewer |
| R-7 | The cross-lane secret-scan coupling turns this lane red for another's fixture | Seen once (`c0114a4`) | Recorded (P-14); a fingerprint is added only after the reviewer reads the line |
| R-8 | Test environment memory and clock issues (P3's incidents) | Low now, rises with journeys | Adopted lessons (integration plan §2, item 6) |
| R-10 | The lock-order guard is non-deterministic (P-25: three occurrences on two PRs, cause unconfirmed) and so is not evidence for any lock claim | High until closed | P-25 stays open; closure needs a demonstrated root cause, a fix and regression evidence; a later passing run closes nothing |
| R-9 | Undefined "activity" (10.6a) and the loan rules (7.2) leave rows unprovable | Certain until P10 and P11 | Rows stay NOT BUILT; the definition is P10's decision |

## 10. Assumptions (not verified; each can be wrong)

| # | Assumption | If wrong |
|---|---|---|
| A-1 | The 109 operations in the committed spec on `main` are the whole API; no route exists outside the registry (route parity enforces it) | The parity count would be low |
| A-2 | The legacy `server.js` routes are the whole legacy surface (no mounted router adds more); 197 `app.get/post/put/patch/delete/use` lines exist, of which 190 are routes, and the other 7 were not individually inspected | The 190 would be low |
| A-3 | The four skipped API tests are the on-demand sandbox and one platform-conditional test | Another test is silently skipped |
| A-4 | A title that matches a rule asserts it | Some COVERED rows may be PARTIAL (R-2) |
| A-5 | The owner's later answers in `docs/business/` are final and not superseded | The amendment register would carry a stale entry |
| A-6 | PR #13 will merge in a form close to `7a80448` | The provider-specific rows are redone |
| A-7 | The legacy behaviour was read from code and documents, never run; its runtime behaviour was not observed | A parity row may rest on a document's description |
| A-8 | ASVS level 2 is an acceptable skeleton (D-6) | The reviewer names another |

## 11. What the reviewer is asked

1. **Is the evidence discipline right?** (§1: IMPL, SANDBOX, UAT, PROD; "validated" never means "production ready".)
2. **Is the first pass honest?** Please test the matrix: pick rows, open the cited tests, and tell me where a title does not
   assert its rule. Rows marked depth B were read to the body; the others are titles.
3. **Are the dispositions in the parity inventory and appendix right**, especially the DROPPED rows (the "confirm" notes mark
   my reading) and the routes dropped by decision (`DECISIONS_TAKEN.md`)?
4. **Rule on D-1 to D-9** (§8), and on the problems in `PROBLEMS_LOG.md` that need a ruling (P-04, P-05, P-11, P-17, P-18, P-20).
5. **Authorize, or not, the read-only packages (WP-1 to WP-4)** and, separately, the code-bearing packages (WP-5, WP-6).

**Next action.** Stop here for the independent review. No code has been written and no test has been run locally. CI on the
lane is read at the head recorded in the report.
