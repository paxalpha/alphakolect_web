# Cross-phase review: current lane heads, third update (30 November 2026)

**What this is.** A third small update; it answers the reviewer's way-forward (`CROSS_PHASE_DECISIONS.md` section 12) and **supersedes the head lists of updates 1 and 2**. `CROSS_PHASE_REVIEW_PACKAGE.md` stays at `7511faa`.

## Current lane heads (read from GitHub, 30 November 2026)

| PR | Lane | Current head | CI on that exact head |
|---|---|---|---|
| #13 | P9 | `9284bc63a5bd0a16f32e056bf8f908177e675eea` (this update and section 13 of the decisions register are later commits on the same branch) | 3 of 3 green |
| #14 | P10 | `3cc3f91f1cc4658b6c978f3338f4906bf86ae669` | 3 of 3 green |
| #15 | P11 | `20fdc0d87152875c3663c3e13158693c76da2262` | 3 of 3 green |
| #16 | P12 | `06840f2081152a331dbe3c93bd367c642c042f46` | 3 of 3 green |
| #17 | P13 | `4c7dcede588ef31fd1161454a614e23d211d3456` | 3 of 3 green |
| #18 | P14 | `9800fb5e4bc42a1fd2d472da39e627105ade0c10` | 3 of 3 green |
| #19 | P15 | `c742b7d6c6c8af708fb938a8b81c446fe035f9ba` | 3 of 3 green |

All seven are draft; the lanes report first-attempt runs and no re-runs; every change is documents only, so CI says nothing about any design.

## New finding for the reviewer's decision (register section 13)

**A code defect in the accepted P9 adapter.** `paystack-provider.ts` line 291 reads a missing or null `fees` as zero, so a deposit whose provider answer lacks the fee would be credited at the gross amount. Found by the P9 lane while writing the O5 tests. No money effect today (wallets and payouts off, no live deposit). **The correction is proposed and NOT made**: a missing fee on a successful transaction is an invalid answer, nothing is credited, the transaction goes to review, with a test. The reviewer is asked whether to authorize that one code correction.

## Parent's cross-check on the branches

The eight-argument `jobs.enqueue_event` signature appears in P10, P12 and P15; P12 and P15 state the strict duplicate policy (a repeated key with a different payload raises and rolls back). **Not read in full by the parent:** P10's restriction signature statement, the settled-share design in P9, P11's section 25, P14's closure plans, P15's completed matrix rows; please check against these exact heads.

## Open

Owner decisions: Q4, S11, cash repayment while suspended, wallet-flow confirmation. Paystack's written reply. P-25, P-22, P-24. The late-reversal policy. **Nothing here implies** implementation approval, a merge, D2a, D2b or D2c authorization, real-money readiness or production release.
