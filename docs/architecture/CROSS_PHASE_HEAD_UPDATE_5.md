# Cross-phase review: current lane heads, fifth update (30 November 2026)

**What this is.** The package for the reviewer's **fifth consolidated review**, answering the fourth verdict (`CROSS_PHASE_DECISIONS.md` sections 17 and 18). It supersedes the head lists of updates 1 to 4; `CROSS_PHASE_REVIEW_PACKAGE.md` stays at `7511faa`. Pins: `CROSS_PHASE_PIN_REGISTER.md` (regenerated; provenance is not compatibility approval). The order of work: `CROSS_PHASE_INTEGRATION_PLAN.md`.

## Current lane heads (read from GitHub, 30 November 2026)

| PR | Lane | Reviewed head | CI on that exact head |
|---|---|---|---|
| #13 | P9 | `f6542026ba79b305a1cfca2d0e56aa1bf5fbfcc3` (this update, the register and the pin register are later commits on the same branch) | 3 of 3 green |
| #14 | P10 | `2ec391edd46569f026f7acaf7e51146ad80d2093` | 3 of 3 green |
| #15 | P11 | `3993566852ccf3c4c653a7c7dba5aa3d2fb9282f` | 3 of 3 green |
| #16 | P12 | `77f91f15b96f97fde6e3a52e49c9d497a2f781f8` | 3 of 3 green |
| #17 | P13 | `df8a3fa32a4d8773ca0cedd156aa123ba15704a3` | 3 of 3 green |
| #18 | P14 | `ab9f86acc3b0cf9f6b65c123e22d41edbca07ae8` | 3 of 3 green |
| #19 | P15 | `fefae1800af8500624baa7a77e9d782cced8e544` | 3 of 3 green |

All draft; every change is documents only (CI shows only that the build was not broken). The lanes report first-attempt runs and no re-runs.

## What the lanes did with the fourth verdict (their reports; the parent read the summaries, not every line)

- **P9:** the fee constraint `amount_minor = gross - fee` is dropped (validity checks only; five meanings defined; fee bearer as a later versioned-policy reference); the reporting-lag item is a non-spendable candidate residual; F-8 (paid time, fallback recorded); three runtimes; the exact settled-share signature; new findings **F-9** (an unusable provider time silently becomes "now") and **F-10** (no operation classified yet).
- **P10:** `settle_merchant` is an intentional S7 exception (takes `FOR NO KEY UPDATE` on the restriction row only when it raises or lifts a restriction); P9's exact signature everywhere; all **eleven** money-moving functions P14 found are classified and one billing function table is published (section 23.20); K7 to K9 added to the P4 and P5 approval table; three runtimes.
- **P11:** `deferred_restricted` outcome; `loans.verify_balances` scheduler-called, S7, mutating; the operator read returns counts and codes only (revision 15).
- **P12:** task catalog updated; three runtimes; core-jobs scheduling.
- **P14:** P-25 corrected to three occurrences; stale owner-form findings corrected; **P-30**: eleven money-moving functions, a catalogue-driven check specified; integration-order tests IO-1 to IO-10.
- **P15:** operator has its own credential and no migrator URL; J5 to J7 on core jobs; 17 explicit rows (present, proposed or MISSING); manifest and validator are specifications only; **PR-14** raised and ruled (counts and codes).

## Still open (nothing inferred)

**Owner:** P11 cash repayment while suspended (the answer selects no option); P10 S11; P9 wallet-flow confirmation; P13 question 6. **Project lead:** the platform and core-jobs role names and the three-runtime split; the fee-fix **code** authorization. **Decisions:** late-reversal policy, the settlement source, zero-fee acceptance, fee incidence (awaiting Paystack). **Evidence:** P-22, P-24, P-25 (three failures across two PRs, cause unconfirmed). **External:** Paystack's written reply. **Reviewer:** the K1 to K9 approvals; P6's confirmation of accounts 2100 and 4300 and the loan-charge template.

## Not read by the parent

The test bodies (none exists for the new controls); P15's rows against each lane's functions; P10's section 23.20 tables against the code; P12's catalog rows. Please read them against these exact heads.

**Nothing here implies** implementation approval, a migration, a merge, D2a, D2b or D2c authorization, real-money readiness or production release.
