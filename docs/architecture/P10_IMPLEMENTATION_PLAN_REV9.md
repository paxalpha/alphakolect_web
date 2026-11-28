# P10 implementation plan, revision 9: billing on Paystack

**Status: revision 9 (28 November 2026), a draft for the independent reviewer's plan review. Nothing is built. No code is written until the reviewer approves this plan and the project lead authorizes the build.**

This document is complete on its own: it is the plan the reviewer reads. Revision 8 (`P10_IMPLEMENTATION_PLAN.md`, 1,283 lines, written around TransactPay) stays in the repository as history. Where this plan says a rev 8 section "stands", it means the rule is carried here in a summary and rev 8 holds the long reasoning and the race arguments behind it.

## 0. Baseline and how to read this plan

| | |
|---|---|
| Phase, branch, pull request | P10 (billing), branch `feat/p10-billing-paystack`, draft PR #14, base `feat/p9-paystack` |
| P10 head when this revision began | `ee42e1d7b7ac629bde6c13a0d86dae0339645a2b` (the recovery review, §1 to §6). CI on that head: the three checks (`Format, lint, typecheck, test, build`; `API contract (breaking-change check)`; `Secret scan (gitleaks)`) all SUCCESS, run 46094715045, read with `gh pr view 14` on 28 November 2026 |
| **P9 baseline, pinned** | **`7a80448022bd88d4c34d99645b4066f0b18aaf9d`** (`origin/feat/p9-paystack` on 28 November 2026; it is the merge base of this branch, so every line P10 builds on is that commit). If P9 moves, §15.3 says what to assess |
| Earlier plan | `docs/architecture/P10_IMPLEMENTATION_PLAN.md`, revision 8 (TransactPay), six reviews, history only |
| The review this plan answers | `docs/architecture/P10_RECOVERY_REVIEW.md`. §1 below challenges it |
| The owner's answers | `docs/business/P10_OWNER_BILLING.md` (Q1 to Q14), `…_FOLLOWUP.md` (F1 to F5), `…_CONFIRMATION.md` (C1, F6), `…_SECOND_FOLLOWUP.md` (G1, G2), `…_RULE_NOTES.md` (N1, N2), and the Paystack form of 19 November (`P9_OWNER_PAYSTACK.md`, Q5 and Q9). New questions this revision raises are in `docs/business/P10_OWNER_BILLING_PAYSTACK.md` (§18) |

**Tags.** Every statement that a reader might act on carries one of these where it matters:

- **[V]** verified: read in the repository at the pinned commits, or in CI, with the file named;
- **[O]** the owner's recorded answer;
- **[A]** an assumption, to be confirmed by the person named;
- **[R]** a recommendation, taken under the project lead's standing instruction to choose the recommended option (§17), except where an owner form is also needed.

**Standing limits, unchanged:** payouts off (P9-22), wallet creation off (P9-23), no tunnel, no deposit, nothing live, no real money. Billing stays paused (BR-1.3) until the owner switches it on, last (§9). All testing runs in GitHub Actions on PR #14; a laptop runs only small checks while writing.
