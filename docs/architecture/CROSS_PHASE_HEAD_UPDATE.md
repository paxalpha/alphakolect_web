# Cross-phase review: current lane heads (update of 29 November 2026)

**What this is.** A separate, small update to `CROSS_PHASE_REVIEW_PACKAGE.md`, which stays unchanged at `7511faa` so the original review record is preserved. The seven heads below **supersede the package's head list**; read the package's baseline heads historically. Decisions taken after the reviewer's verdict are in `CROSS_PHASE_DECISIONS.md` section 10.

## Current lane heads (read from GitHub, 29 November 2026)

| PR | Lane | Current head |
|---|---|---|
| #13 | P9 | `1277975` (this update is a later commit on the same branch) |
| #14 | P10 | `655b168` |
| #15 | P11 | `8c204b9` |
| #16 | P12 | `7c5c4f4` |
| #17 | P13 | `397b3cb` (unchanged) |
| #18 | P14 | `c92e976` |
| #19 | P15 | `db92819` |

All seven showed green CI on these exact heads, and none was re-run (the lanes were told not to re-run merely to obtain green). Every change is documents only, so CI says nothing about any design. Please verify the CI records yourself.

## Spot-checked by the parent (on the branches)

- P12's lock categories are renumbered (22, then 24 to 28), so the clash with P10's category 23 is gone; P11 states it produces no outbox events.
- P15's matrix removes the direct payments-runtime grants on the three `kyc.*` functions; they are migrator-owned, definer, callable only through P9's functions, with exact signatures.
- P9 and P10 state the same three alternatives for a deposit reversed after a subscription charge, with "never draw on unsettled money" as the interim **planning** default (not a decision).

## Not read by the parent: please check against these exact heads

P10's event envelope; P10's WAT function grants; P12's reworded suspension summary; P11's repayment split. This update is a head list, **not** a claim that the corrections passed independent review.

## Owner decisions still open (nobody infers them)

P11 Q4, the loan-charge treatment. P10 S11, the access of a billing-suspended business.

**Nothing here implies** implementation approval, a merge, D2a, D2b or D2c authorization, real-money readiness or production release. Please record remaining findings against the exact revision concerned.
