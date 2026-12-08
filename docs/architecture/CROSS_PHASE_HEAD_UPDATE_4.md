# Cross-phase review: current lane heads, fourth update (30 November 2026)

**What this is.** The package for the reviewer's **fourth consolidated review**. It supersedes the head lists of updates 1 to 3; `CROSS_PHASE_REVIEW_PACKAGE.md` stays at `7511faa`. The decisions behind it are `CROSS_PHASE_DECISIONS.md` sections 11 to 16; the pins are `CROSS_PHASE_PIN_REGISTER.md` (generated from each lane's git history; provenance is not compatibility approval).

## Current lane heads (read from GitHub, 30 November 2026)

| PR | Lane | Reviewed head | CI on that exact head |
|---|---|---|---|
| #13 | P9 | `f0404fa819bd07d5a9105d1f68b0406ec991589d` (this update and the pin register are later commits on the same branch; their own CI is separate evidence) | 3 of 3 green |
| #14 | P10 | `87a2aafc9deb0c22c50f7ea79123f431b95a22e4` | 3 of 3 green |
| #15 | P11 | `d9ad77492889307d79da02838ce9615b5e2542f7` | 3 of 3 green on a fresh run; the previous commit `5cbf27c` failed (P-25, below) |
| #16 | P12 | `18e2268b5521ee2436e08f96d6a73b5de1b4e0b8` | 3 of 3 green |
| #17 | P13 | `df8a3fa32a4d8773ca0cedd156aa123ba15704a3` | 3 of 3 green |
| #18 | P14 | `a6e8cd0ef4875abbc22a4156b432bc71e3f47b0c` | 3 of 3 green |
| #19 | P15 | `663a387cbb1a4b983924cce5d60df2a7bfa8dc2b` | 3 of 3 green |

All seven are draft. Every change since the reviewer's first review is documents only, so CI shows only that the build was not broken.

## What is new for the reviewer to read

- **Fee defect and its correction plan (F-1, F-2, F-4 to F-8):** `docs/architecture/P9_FEE_CORRECTION_PLAN.md`. A missing fee is read as zero in the adapter and in the credit path; the books store only the net; a zero net raises uncaught; one open event finding system-wide; the fake provider has no fee; the deposit date is not the WAT date. **No code is changed.** Option B (narrow fix plus gross and fee columns, history left unknown) is recommended; the reviewer's authorization is requested for the code, as before.
- **P9 dependency contract:** the settled-share function chain (callable only from `billing.settle_merchant` after the wallet (18) then billing row (19) locks), the reporting-lag item T lifecycle, account 1100.
- **P10:** the restriction compatibility analysis, the S5 `FOR SHARE` on the restriction row (category 23), `awaiting_settlement`, the eight-argument `jobs.enqueue_event`.
- **P11:** maturity entry points, owner answers recorded, the scheduler hand-over.
- **P12:** outbox contract (strict duplicate policy), the scheduler allow-list table, the KYC entry point, owner answers recorded.
- **P13:** owner answers recorded (its question 6 remains open).
- **P14:** closure plans for P-22, P-24, P-25; business-rule wording flagged for the owner; the money-primitive inventory.
- **P15:** `P15_ROLE_RUNTIME_MATRIX.md`, `P15_PRIVILEGE_MANIFEST.md`, `P15_PRIVILEGE_VALIDATOR_SPEC.md` (specifications only), the no-pooler decision, the operator role, the platform-role decision list.

## Owner decisions (30 November 2026, Mayowa Edward Fadahunsi)

**Resolved:** P11 Q4 (the loan charge is taken from the customer's Collection wallet; the form's own suggestion, answered "I go with your suggestions"); the P12 form (all suggestions); the P13 form (suggested options; its question 6 still open). **Not resolved, nothing inferred:** P11 cash repayment while suspended (the answer selects no option, because the form marks none as recommended; the strict refusal stands); P10 S11 and P9 wallet-flow confirmation (blank).

## Open findings and rulings to confirm

P-25 (the lock-analysis test) has now failed **three** times across two PRs (#16 twice, #15 once), always on document-only changes, cause **unconfirmed**; no run was repeated merely to obtain green. Parent rulings awaiting confirmation: F-4 to F-8 dispositions; scheduler-called `loans.verify_balances`; one `requeue` path; maturity as S8 taking the restriction lock; a destructive-task allow-list; per-runtime `application_name`. Late-reversal policy, settlement source and zero-fee acceptance remain open decisions. Paystack's written reply is outstanding.

## Not read by the parent

The test bodies (none exists yet for the new controls), P15's per-function rows against each lane's own functions, P10's locking sections beyond the settled-share sentence, P12's allow-list rows. Please read them against these exact heads.

**Nothing here implies** implementation approval, a migration, a merge, D2a, D2b or D2c authorization, real-money readiness or production release.
