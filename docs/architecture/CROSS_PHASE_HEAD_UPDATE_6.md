# Cross-phase review: CI evidence on P9 and the F-11 comparison (4 December 2026)

Successor to update 5. It reports results read from the CI logs, not only check colours. Nothing here is an approval.

## Heads and checks

| PR | Head | Checks | What the main run merged |
|---|---|---|---|
| #13 P9 (Option B) | `ff472ea` | 3 of 3 green, run 47021788741, all steps of the main job succeeded | into `main` `031e4db` |
| #14 P10 | `a750de6` | 3 of 3 green, run 47024126680 | **merge `cdbee09` of `a750de6` into `ff472ea`**: it ran **with** Option B, not on `7a80448` (API suite: 66 files passed) |
| #19 P15 | `2375fe1` | 3 of 3 green (lane report: run 47027011092) | its base is the P9 branch |
| #20 F-11 proposal | `8bcff7c` | 3 of 3 green, run 47023568020 | merge into `ff472ea` |
| #21 F-11 test only | `87a1836` | 3 of 3 green, run 47023668986 | merge into `ff472ea` |

A branch's own tree and its **CI merge** are different things: P10's branch still descends from `7a80448` and does not contain Option B; the pull-request run tests the merge with the current base.

## F-11: the reproducing test does NOT reproduce the race

The new test `F-11: writes its last two lines in order even while the thread pool is busy` **ran and passed on both**: on #20 (with the logger change, 1615 ms) and on **#21 (without it, 1639 ms)**. The only code difference between the two is `apps/api/src/worker.ts`. So the test does not separate fixed from unfixed code, **#20's pass is not evidence for the change**, and the parent's expectation that #21 would fail was wrong. F-11's mechanism (the lane's local reproduction, 3 of 3) has **not** been shown in CI. P-34 stays open, cause unconfirmed. **Recommendation: do not approve PR #20 on this evidence.**

## Still open

Independent review of Option B; a test that really reproduces F-11, or a stated reason why that is impractical; P-25 and P-34; the P15 matrix and validator; the `payments.refuse_event` lock footprint to be confirmed by its owner; P10's integration with Option B in its own base before implementation; the owner forms; Paystack's reply. No merge, deployment, shared-database migration, provider operation or production authorization follows.
