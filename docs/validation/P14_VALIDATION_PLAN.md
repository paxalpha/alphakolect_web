# P14 validation plan (draft for the independent reviewer)

**Phase:** P14, system validation. **Branch / PR:** `feat/p14-validation`, pull request #18 (draft, base `main`).
**Base:** `main` at `031e4db138c6955d16a17b27998c5dc54a26eb10`. **Status of this document:** a plan. No code, no test and no
production action exists or is authorized. It goes to the independent reviewer first.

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
| Legacy parity inventory | 190 routes, one row each: **KEPT 35, CHANGED 48, DROPPED 22, DEFERRED 71, UNPLACED 14**. 18 legacy defects listed (X1 to X18): **11** shown gone by an existing test (found by title), **3** partly, **2** unverified (X14, X15), **2** deferred to P10 |
| Traceability matrix | 50 rows: **18 COVERED** (5 read to body depth), 8 PARTIAL, 1 GAP, 12 NOT BUILT, 4 EXTERNAL, 6 PROCESS, 1 pointer. All 11 billing and loan rules are unbuilt |
| Security review | 12 review items startable against `main`; 14 adversary cases written; final acceptance waits for P10 to P13 and P15 |
| Integration | 16 journeys; J-01 to J-10 can run on `main` with the fake provider; J-11 to J-16 wait |
| UAT | 17 scripts designed; S-01 to S-11 and S-17 can be dry-run now; nothing can be signed until features and a staging environment exist |
| Problems found | 20 recorded (`PROBLEMS_LOG.md`): 6 contradictions between documents, 4 stale assumptions, 7 gaps, 3 risks |
| Owner questions | 11 on `docs/business/P14_OWNER_UAT.md`, each with a suggestion; none answered |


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

**Order.** WP-3, WP-1, WP-2 and WP-4 are read-only and can start the moment the plan is approved. WP-6's drafting can start
beside them; its dry run and WP-5 need code authorization. WP-7 runs from the first upstream merge to the end. WP-8 is last.
