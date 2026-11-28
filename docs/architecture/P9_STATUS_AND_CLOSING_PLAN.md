# P9 status and closing plan (recovery record)

**Prepared:** 28 November 2026, by the P9 lane session, for the independent reviewer's verdict. **Nature:** a recovery of the real state of P9 from the repository,
the pull request and GitHub's own check results. It builds nothing, switches nothing on, creates no wallet, opens no tunnel, makes no deposit or payout, and
touches no production. It authorizes nothing: D2a, D2b and D2c each still need their own authorization from the reviewer.

Every statement is tagged: **[V]** verified by me in this session (a command or a file I read, named), **[U]** user-reported or reviewer-reported and not seen by
me, **[A]** an assumption, **[R]** a recommendation.

## 1. Phase, branch, pull request, head

| | |
|---|---|
| Phase | P9, payments. Plan revision 8 (`P9_IMPLEMENTATION_PLAN.md`, §16: the provider is Paystack, TransactPay removed) |
| Branch / PR | `feat/p9-paystack` / PR #13, **draft**, base `main`, mergeable, no comments or reviews on the PR itself **[V]** (`gh pr view 13`) |
| Base | `main` at `031e4db138c6955d16a17b27998c5dc54a26eb10` **[V]** |
| Head when this record began | `7a80448022bd88d4c34d99645b4066f0b18aaf9d`, 110 commits over `main`, 68 files changed **[V]** |
| The earlier P9 | PR #11, branch `feat/p9-payments`, merged 11 November 2026 for TransactPay and still open as a phase **[U]** (plan header); the remote branch still exists **[V]** |

## 2. CI on the exact head

| Check | Result on `7a80448` | Evidence |
|---|---|---|
| Format, lint, typecheck, test, build | **pass**, 5m24s | `gh pr checks 13`; run 46092610365, `headSha` read back as `7a80448022bd88d4c34d99645b4066f0b18aaf9d` **[V]** |
| API contract (breaking-change check) | **pass** | the same run **[V]** |
| Secret scan (gitleaks) | **pass** | the same run **[V]** |
| Paystack sandbox (`paystack-sandbox.yml`) | **not run on this head**; on demand only | by design (`P9_SANDBOX_IN_CI.md`) **[V]** |

CI is green on every one of the last six heads listed by `gh run list`. I did not open the job log, so the test counts recorded in the plan (§16.9, §16.10: contracts 105,
db 910, API 2126 then 2133 passed, concurrency 38) are **not re-verified at this head**: CI says pass, not how many. This record adds only documentation, so a CI run on its own
head is the next witness (§9).

## 3. Existing state (what the repository holds)

- **Code, test mode [V]:** the provider port with a Paystack adapter and the FakeProvider; the signed webhook (`POST /v1/webhooks/paystack`, a failed signature is a 401 and not stored);
  the worker (own role `alphakolect_worker`, leases, provider-scoped claims, migration `20261119000100`); live-wallet provisioning behind a switch that is off; payment orders behind a
  switch that is off; the money-received receipts; the reconciler; the webhook-only door (`webhook-proxy.ts`, port 4001, Paystack's three addresses); the role check
  (`worker-role.sql`). TransactPay is gone from code.
- **Switches [V, by the documentation and the tests, not by any running system]:** `PAYSTACK_WALLET_CREATION` and `PAYSTACK_PAYOUTS` default off; payouts `on` is refused in production; a live key outside production
  is refused.
- **Evidence in the repository [V]:** `evidence/p9-paystack-sandbox-2026-11-24/` (44 of 44 against Paystack's test mode on the second run; no deposit, no webhook);
  `evidence/p9-d1-local-integration-2026-11-26/` (local database, API on loopback, worker alive, switches off, no tunnel, no deposit); `evidence/p9-local-preflight-2026-11-25/`.
  The reviewer accepted D1 **[U]** (plan §16.13).
- **Documents [V]:** the plan, the local readiness report (not yet accepted), the money-flow matrix, the DVA research, the payout dependency record, the sandbox-in-CI note; in
  `docs/business/`: the owner's forms, the custody request (not sent), the TransactPay closure checklist (nothing done), the Paystack clarification request as sent.
- **No `docs/architecture/lanes/` folder exists [V].** The shared notes folder for this group held no sibling notes when I looked **[V]**.
- **The Paystack email.** The repository records it as sent on 28 November 2026 to Paystack's support address, with eight questions, and the reply awaited
  (`P9_PAYSTACK_REQUIREMENTS_SENT.md`) **[V that the record says so; U that it was sent]**: the sent copy is in a mailbox I did not read.

## 4. Completed work (against the plan's workstreams, §16.12)

| | State |
|---|---|
| A sandbox evidence published | Done **[V]** |
| B wallet email domain rule (P9-26) | Done, green in CI **[V]** |
| C local readiness report | Written; **acceptance is the reviewer's, still open** |
| D1 local integration | Done and accepted **[U]** |
| E Paystack's written requirements | Sent 28 November **[U]**; reply awaited |
| F worker role: bootstrap strips memberships, check exists | Tooling done and tested; running it in each real environment is not done |
| G TransactPay closure | Checklist only; nothing done (the owner's and the operator's) |
| H Custody confirmation | Request written, not sent |
| I Payouts and P10 | Dependency recorded; payouts off |
| J Full re-review and the lead's closure | Pending |

## 5. Remaining work, with acceptance criteria

Each item says what must be true to count it done, and who must say so. **None of it is done by this record.**

| # | Work | Acceptance criteria | Owner of the decision |
|---|---|---|---|
| R1 | **Reviewer's full §16.8 review of PR #13** and a decision on the readiness report | A written verdict on the exact head, naming the head; findings, if any, answered in the plan and green in CI | Reviewer |
| R2 | **Settlement-aware reconciliation (P9-35), not built** | See 6 | Reviewer for the design; engineering builds after authorization |
| R3 | **D2a, the door** | The reviewer's written authorization naming what §16.13 requires; wallet creation and payouts read `off` from the `.env` by name before and after; the tunnel on port 4001, never 4000; the door's own startup line recorded (source list ON, three addresses, no WARNING); a signed test event reaches the API through the real tunnel, an unsigned one and a wrong route do not; the tunnel, door, worker and API stopped, the test webhook URL removed, no credential in the evidence. **It also settles what a real tunnel sends** (the readiness report 6a: not shown by any test) | Reviewer |
| R4 | **Condition 3: Paystack's written answer** (classification, business-customer identity, naming, notification, fee and VAT, settlement and custody, inbound approval, account limit) | The reply in writing on the eight questions, filed with the email; for items 1 and 2, an approved path for a business customer; a privacy form for the owner **if** a phone or BVN is required. No identity form is designed before that (P9-30) | Paystack, then owner |
| R5 | **D2b, one wallet** | Condition 3 resolved first; a separate reviewer authorization naming the database, the synthetic business, the time `PAYSTACK_WALLET_CREATION` stays on; one account made and named; the customer found again; a second creation made no second account (condition 5, its own explicit step); switch `off`; one account only | Reviewer |
| R6 | **D2c, one deposit** | D2a and D2b done and cleaned up; a separate authorization naming the sum in kobo and the expected entry; the signed webhook stored, confirmed by the worker, **one** ledger credit net of the fee; the books against Paystack's one balance with the settlement delay noted; stop if the credit is not exactly one or a difference cannot be explained. Closes conditions 1, 4 (with R2), 5, 6 | Reviewer |
| R7 | **Evidence and review of D2**, then the lead records "P9 closed for test mode" | The evidence committed without credentials; green CI on the final head; the reviewer's acceptance; the lead's record; **every row of `P9_HOSTILE_VALIDATION.md` is evidenced by a passing CI test on a named head, or open with a named owner phase** | Reviewer, lead |
| R8 | **Live-money gates, separate and not part of the test-mode closure** | Condition 8 (P10 posts fee and stamp duty), 9 (bootstrap and check run in each real environment), 10 (P15 runtime separation), 11 (custody in writing from Paystack **and** a lawyer; the account approved for live use), 12 (TransactPay's accounts closed and exposed keys revoked everywhere), 13 (late reversal treatment, P10) | Owner, P10, P15, reviewer |

## 6. The settlement-aware reconciler (P9-35): what it is and what done means

**The gap [V in code, A on Paystack's behaviour].** `worker-tasks.ts` (reconciliation, about line 302) reads the provider's balance with `getBalance()` and, because Paystack has
one balance per integration (`perAccountBalance` false), compares it to the **sum of every wallet's 1100**. A deposit is credited in the books when the worker confirms it; Paystack's *available*
balance may move only at settlement (T+1 per the DVA research). The first deposit would then record a finding, and every one after it until settled. The plan says so (P9-35,
condition 4) but condition 4 in §16.4 still reads as a question about timing, not as a missing build. Nothing in the code distinguishes "received, not yet settled" from "difference".
**[A]** that Paystack's balance does lag: unproven until D2c (condition 4) and until Paystack answers item 6.

**What I recommend building [R]**, after the reviewer authorizes it, in CI only, forward migration only:

1. Record, per provider transaction, the states P9-35 names: received, ledger credited, settlement pending, settled, paid out. A transaction is `settlement_pending` from credit until Paystack's
   settlement information (or the documented T+1 rule, if Paystack gives no per-transaction field) says otherwise. Which source is used is a **design question for the reviewer**, and the sandbox cannot answer it.
2. The reconciler compares `provider available balance + amount of transactions settlement-pending ± fees` with the books, and records two different things: a **difference** (a finding) and a
   **pending amount** (shown, not a finding). A transaction pending longer than a stated bound raises its own finding.
3. Any payout or business withdrawal checks the **available** amount, never the ledger credit alone (P9-35). Payouts are off, so this is a gate on P10, recorded in the payout dependency record.
4. Tests, each in CI: a deposit credited and not yet settled is pending and no finding; after settlement, equal; a real shortfall beside a pending deposit is still a finding; a pending older than the bound is a
   finding; a fee is handled once; the reconciler still changes nothing automatically (Q5); lock-order, function-grants and writer guards stay green; new functions are granted to `alphakolect_worker` only.
5. Acceptance: the reviewer accepts the design before code, the tests are green on the final head, and condition 4 is rewritten with the evidence from D2c.

## 7. Dependencies and pinned upstream commits

| Dependency | Pinned at | Note |
|---|---|---|
| `main` | `031e4db` (base of PR #13) **[V]** | If `main` moves, PR #13's contract check compares against the new base |
| Sandbox evidence code | `9f8de5f` (plan, evidence README) **[U]** | I did not re-check that nothing outside `docs/` differs since |
| D1 evidence code | `3f7606c`, CI run 45950096166 **[U]**; Linux process tests green on `ca8ae07` | From the evidence report |
| P10 (billing) | `feat/p10-billing` (PR #12) and `feat/p10-billing-paystack` (PR #14), both draft **[V]**; the latter's head read as `ee42e1d` (a recovery review, "revision 9") | Plan §16.6: P10 must be written for Paystack (a book entry between wallets, fee and stamp duty posted, late reversal). P9's payouts stay off until P10 posts the three amounts. I have not read P10's plan |
| P15 | `feat/p15-infrastructure`, PR #19 draft **[V]** | Worker separation (condition 10), the allowlist, retention of events. Not read |
| P11 to P14 | PRs #15 to #18, draft **[V]** | No P9 interface change proposed by this record |

## 8. Blockers

1. **Paystack's written reply** (condition 3): blocks D2b, any identity design and any wallet. Not in my hands.
2. **Authorizations**: each of D2a, D2b and D2c; none exists today.
3. **The owner's own actions:** send the custody letters; revoke TransactPay's keys and close its accounts; give Paystack's test secret to the repository if the cloud sandbox is to run again; register the test webhook URL
   at D2a. Nobody does these for the owner.
4. **Custody** in writing from Paystack and a lawyer (condition 11): blocks any live money, not test mode.

## 9. Contradictions, gaps and stale statements I found

I did not change anything but the first three below, which are plain bookkeeping with one correct answer; the rest are for the reviewer to rule on.

| # | Finding | Action |
|---|---|---|
| 1 | The plan's status line still says "revision 8 (2026-11-19)" and does not mention §16.12 to §16.14 (25 to 28 November) | Corrected in the same pull request |
| 2 | The revision log has no row for the work of 25 to 28 November | A row is added (rev 8, with dates) |
| 3 | The plan's header table names branch `feat/p9-payments` "from the P8 tip", which is the earlier P9 | Corrected to say what is true of this branch |
| 4 | §16.12 workstream E cites `P9_PAYSTACK_REQUIREMENTS_REQUEST.md`, the draft that was **never sent** and is superseded; the email that was sent is `P9_PAYSTACK_REQUIREMENTS_SENT.md` | Corrected |
| 5 | §16.4 condition 4 still treats the settlement timing as a question, while P9-35 says a settlement-aware reconciler is needed and not built | Not edited: the wording is the reviewer's; see 6 |
| 6 | The test counts in §16.9 (2126) and §16.10 (2133) differ and no figure is recorded for the current head | Not re-verified; CI pass is the only claim I make |
| 7 | The readiness report is still "for the reviewer's acceptance; not accepted", yet D1, which rests on it, was accepted (§16.13) | For the reviewer to rule on |
| 8 | The readiness report 6a says no test shows what a real tunnel sends in the source header; the door's source list is a design until D2a | Stated; D2a settles it |
| 9 | Condition 2 is "provisionally complete"; the sandbox evidence has no deposit, webhook or ledger path, so conditions 1, 4 and 7 are unproven | Stated |
| 10 | The TransactPay live keys were printed into a working session on 19 November and sit in a local file; no revocation is recorded | An owner action (G); I did not look at the file |
| 11 | The old branch `feat/p9-payments` and PR #12's `feat/p10-billing` both still exist beside their Paystack successors | Housekeeping for the lead; not touched |

## 10. Risks and cross-phase impact

- **Reconciliation will report false differences at the first real deposit** unless R2 is built (P9-35). Cross-phase: P10's payouts and any withdrawal must read the available amount.
- **The business-name-as-customer choice is unproven for a live account** (P9-30); a validating category overwrites the name with the BVN's. If Paystack requires an individual's BVN, the data model, consent and privacy
  policy change, and that reaches P12 (KYC, platform services) and the frontend (P13).
- **One Paystack balance, per-business shares only in software** (P9-38, custody). If Paystack or the lawyer refuses that model, the wallet design changes and P10 and P11 (loans) change with it.
- **The default limit of 1,000 dedicated accounts** (P9-37) caps one-per-business scale until Paystack raises it.
- **Webhook exposure** is the only inbound surface of a D2a test; the door and signature are the controls and the door's header reading is unproven until D2a.
- **Worker credentials** are a system-wide trust boundary (condition 10); P15's separation is not built.
- **Time:** a test-mode closure can be reached without Paystack's reply only as far as D2a. D2b and D2c wait for it.

## 11. Decisions needed

1. **Reviewer:** the verdict on PR #13 at its final head, and on the readiness report.
2. **Reviewer:** which source tells the reconciler a transaction has settled (R2 item 1), and whether to authorize building it before D2c (so D2c can exercise it) or after.
3. **Reviewer, then owner:** whether to authorize D2a now. It needs nothing from Paystack's reply and creates no wallet.
4. **Owner:** the sender of the custody letters and the TransactPay closure; the wallet email domain (P9-26 leaves it to the project lead).
5. **Lead:** housekeeping of superseded branches, and recording closure.

## 12. Recommended next action

**[R]** Ask the reviewer for a verdict on PR #13 at the head that carries this record, and with it a decision on R2's design (which settlement source), because the reconciler is the one
engineering gap that every later step, D2c included, depends on and that waits on no outside party. D2a can follow on its own authorization. Nothing else should move until Paystack replies.
