# Cross-phase review: current lane heads, second update (30 November 2026)

**What this is.** A second small update to `CROSS_PHASE_REVIEW_PACKAGE.md` (unchanged at `7511faa`) and a successor to `CROSS_PHASE_HEAD_UPDATE.md`. The heads below answer the reviewer's preliminary verdict of 30 November (`CROSS_PHASE_DECISIONS.md` section 11) and **supersede both earlier head lists**.

## Current lane heads (read from GitHub, 30 November 2026)

| PR | Lane | Current head | CI on that exact head |
|---|---|---|---|
| #13 | P9 | `540532b343d8c76f59776f62cc5295fffa9ace40` (this update is a later commit on the same branch) | 3 of 3 green |
| #14 | P10 | `4ba39e9909abe50f6f4472fc037f7b722b5d41bc` | 3 of 3 green |
| #15 | P11 | `4652c7450b5963a895d34a1bfb833ac0c5039659` | 3 of 3 green |
| #16 | P12 | `a16f9f21a7deae446cd1ad51291b43cdc3ce7670` | 3 of 3 green |
| #17 | P13 | `5ca61f69d7901b835ed27452f47959f4e06256b2` | 3 of 3 green |
| #18 | P14 | `0c438678a9ec18f6b8aa304bc38871fa105e4680` | 3 of 3 green |
| #19 | P15 | `82024afa83507a90f94cfd8c532cb8f268fbf334` | 3 of 3 green |

All seven are draft. The lanes report first-attempt runs and no re-runs. Every change is documents only, so CI says nothing about any design; please verify the CI records yourself.

## What the lanes report changed (their own reports, not yet read by the parent in full)

- **P9:** the three separate money operations (external customer funding; internal customer wallet to Ajo or merchant; internal business wallet to platform), with fee, net and settlement state for the external one; an owner confirmation form `docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` (unanswered); an unsent draft follow-up to Paystack `docs/business/P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md`; pins by path and last-change commit. **No provider-level transfer between dedicated accounts is claimed to exist or be free.**
- **P10:** the `jobs.enqueue_event` contract and a P4/P5 restriction-compatibility analysis (`P10_RESTRICTION_COMPATIBILITY...`), asking the reviewer to approve it.
- **P11:** the repayment split kept; owner form `docs/business/P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md` (unanswered; the strict refusal stands until answered); Q4 still blocked. P11 reports one slip in its first push of section 24 (`dfa9fce`) that its next commit corrects.
- **P12:** the `jobs.enqueue_event` contract and a table of every `jobs.*` function.
- **P13:** stale pins refreshed (revision 3).
- **P14:** P-25, P-22, P-24 kept visible; the old wallet-to-wallet wording listed for the owner; the money-primitive inventory result.
- **P15:** the stale WAT statements and the missing matrix rows addressed.

## Not read by the parent: please check against these exact heads

The `jobs.enqueue_event` contract as stated by P10 and by P12 (do they agree?); P15's corrected WAT rows and completed rows; P10's restriction-compatibility analysis; P11's section 24; P14's inventory; the three owner and Paystack documents.

## Open

Owner decisions: P11 Q4 (loan charge); P10 S11 (access of a billing-suspended business); P11 cash repayment while suspended; P9 wallet-flow confirmation. Paystack's written reply (custody, fees, identity, any transfer between accounts). P-25 root cause. The unsettled-deposit policy. **Nothing here implies** implementation approval, a merge, D2a, D2b or D2c authorization, real-money readiness or production release.
