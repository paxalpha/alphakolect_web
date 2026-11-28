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

## 1. What changed, and where this plan departs from the recovery review

**The change.** The owner decided (Paystack form, Q5, 19 November 2026) **[O]** that a subscription payment is a book entry between two wallets, with no provider call. Paystack has one pooled balance and no transfer between accounts (P9 plan §16.2) **[V]**. So the charge is no longer something that can be in flight at a provider. It is two ledger postings in one database transaction, committed together or not at all. Everything rev 8 built to survive a provider's doubt (orders, claims, `unknown`, "not found is final", a reversal window, a status table, a reservation, order findings, six changes to P9) has no subject left.

**The recovery review is right about the direction.** Its outline (one transaction, two ledgers, idempotent by period, the sufficiency check inside the locks, no worker claim) is adopted. Reading it against the code, these points need correcting or adding. Each is a finding of this revision, with the evidence.

| # | The review says, or leaves out | Finding | Resolved in |
|---|---|---|---|
| C1 | §4.4: the locks are "taken in the order the lock guard pins ... the posting core already refuses to wait (L6)" | **[V]** L6 is true only of the `_locked` posting functions, after a caller has taken the projections itself. `ledger.post_entry` takes one ledger's projections in one sorted call (`20261027000300_savings_review`, lines 193 to 218), and `ledger.lock_projections` filters by account id alone, not by ledger (`20261023000200_ledger_posting`, line 131). Two calls to `post_entry`, one per ledger, would take the business's accounts, then the platform's, in two acquisitions: a deadlock with any path that holds the platform account first. The charge must take **all four accounts in one sorted call** and post through `ledger.post_template_locked` twice | §6.2, §7 |
| C2 | §4.3: sufficiency "under the locks the posting takes" | **[V]** Both charts mark 1100 `non_negative` (`20261023000100_ledger_core`, lines 65 and 88), and `post_entry_locked` refuses `insufficient_balance` on the held projection. So no charge can overdraw, whatever billing does. What the ledger does not know is the owner's rule **[O]** (Q5, Q6) that a business pays **everything owed or nothing**. Billing checks that aggregate under the same lock, and the ledger's own refusal is the backstop. The rev 8 reservation (P10-17) is void: it existed because an order stays unfinished at a provider | §6.4 |
| C3 | §2.1 and §4.6: the charge changes nothing at Paystack | **[V]** True, but the reconciler can only agree if both wallets count. For a pooled provider it compares Paystack's one balance with the sum of the 1100 balances **of the active wallets in `payments.live_wallets`** (`apps/api/src/modules/payments/worker-tasks.ts`, lines 310 to 318; `payments.reconcile_wallets`, `20261028000200_payments_functions`, lines 492 to 505). A charge that debits a business and credits a platform ledger whose wallet row is not active changes that sum, and the reconciler records a difference for the amount. So **both wallets must be active** before a charge is posted | §6.1, §9 |
| C4 | §4.5: "no worker claim for a charge" | Agreed, but the review names no trigger for the **restore** after a deposit (BR-10.5, "automatically and immediately"). Without a claim, something must call the charge. Three triggers are defined: the run, a short sweep, and the business's own "pay now", which now posts inside the request | §6.5, §8 |
| C5 | §3: the table of what is kept and redone | It omits what else disappears: `waiver_pending`, the runtime half of the release guard (`BILLING_CHARGES`, the four capabilities, `billing.guard_history`), the reason `charges_held`, and **all six changes rev 8 made to P9** (`create_order`'s reservation, the `cancelled` and `reversed` states, the not-found resolution, order findings, the reconciler's in-flight rule). Net effect: **P10 changes no P9 object at all**. Appendix A is the complete disposition of rev 8's 34 decisions | App. A, §15 |
| C6 | Not raised | **[V]** Wallet creation is off by default (P9-23) and Paystack's answer on identity is awaited (P9 §16.4 item 3, §16.14). A business may therefore have no Live wallet, and BR-10.4 would suspend it for not loading a wallet that does not exist, with no way out. This is a product gap, and an owner decision (H1) | §10, §18 |
| C7 | §5 #1: carry the owner's answers over, ask again where "failed" meant a provider doubt | Agreed, with a sharper reading. G2 **[O]** put a month "on hold" when a charge failed for a reason that is not the business's (the provider down, a setup fault). Now the only such reason is a fault in our own posting, which is deterministic. The retry schedule of rev 8 (1 hour, 6 hours, 24 hours, held after four) was the plan's own recommendation (P10-21), **not an owner answer**, so it can be simplified without asking. G2's principle (a fault never suspends) is kept and confirmed once (H2) | §6.6 |
| C8 | Not raised | **[V]** P9's functions post with `current_date` and do not pin the session `TimeZone` (`payments_functions`, lines 325, 471, 668), where the retention functions pin UTC (`retention_core`, line 38). A posting near midnight Lagos time can land on a different calendar day than the business sees. P10 posts with the explicit WAT date (ADR-11). A note for the P9 lane, not a P10 change | §6.3, §15.3 |
| C9 | §5 #4: P10 builds the payout fee and stamp-duty posting | **[V]** P9 plan P9-34 says "P10 books the fee and any tax as separate ledger entries until Paystack confirms", but P9-14, as built, credits a deposit net of the fee. The two disagree. Neither touches a subscription (no provider fee on a book entry). It matters only for the payout posting (§11), which is design-only here, because payouts are off. Flagged to the P9 lane | §11, §15.3 |
| C10 | §5 #3: a deposit reversed after a charge | Agreed that a person decides. The review leaves open how a person undoes a charge. Rev 8's whole reversal watch (P10-27) is replaced by one Super Admin function that reverses both postings with a reason (BR-11.1: a mistake is a visible reversing entry) | §11 |
| C11 | §1 and §3: the plan "mentions TransactPay 56 times" | **[V]** 59 (`grep -o TransactPay`). Immaterial, recorded because the redo is sized by it | App. A |

**What does not change.** The business rules, the owner's answers, prices, the trial, agent counting, billing dates and the run's decision moment, the suspension gate in the API and the database, the exemptions and the switch. Those are carried below with their reasons in brief.
