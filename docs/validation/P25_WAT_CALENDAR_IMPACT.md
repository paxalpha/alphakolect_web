# P-25 impact of the P10 WAT calendar

Assessment for P14 and the independent reviewer. P-25 remains open. The [P14 problems register](https://github.com/paxalpha/alphakolect_web/blob/08f63511c803ac3aa105a0881c179cde633b9ba3/docs/validation/PROBLEMS_LOG.md#p-25-lead-review-of-pr-24-the-catalogue-readers-and-how-the-clean-runs-will-be-counted-7-december-2026) is authoritative for qualification and closure. Its recorded count is 1 of 50 as of that revision.

| Review question | Assessment |
|---|---|
| Is qualification tied to the exact lock catalogue? | The published rule qualifies each completed CI attempt that reached the API tests on a tree containing the P-25 fix. It includes eligible PR merge trees and specifies a restart for a lock-analysis failure. It lists no requirement to pin an identical catalogue revision. |
| Do the WAT entries change P-25's failure mechanism? | The migration adds two functions to `util`, which both guards inspect. The [lock inventory](../../packages/db/test/support/lock-plan.ts) classifies both as `reader`. Their SQL uses inputs, time zone conversion and built-in expressions without reading or writing tables, acquiring application locks, or calling a writer. The delta leaves the loader and the API guard's isolated database setup intact. The original race involved concurrent test DDL in the shared database. |
| What happens to the count and baseline? | Under the written rule, retain earlier qualifying attempts and keep `bc6d2f9` (PR #24) as the baseline for the isolation fix. Tag attempts by tested merge tree and WAT catalogue presence so the old and expanded catalogues remain traceable. Use `41ba527` on `bc6d2f9` as the first verified WAT candidate, then record the actual integration commit and test its tree if approved. P14 should confirm this interpretation and reconcile the register before PR #31 is merged. If P14 requires a revision-specific observation period, start that series on the accepted integrated catalogue and retain the original evidence. |

## Evidence for P14 reconciliation

| Attempt on 12 December 2026 | Outcome under the published rule |
|---|---|
| [Pilot PR #32 at `39ad689`](https://github.com/paxalpha/alphakolect_web/actions/runs/49006153090/job/150734114468) | Candidate qualifying attempt on the original catalogue. The job reached API tests and passed all 16 transaction-class tests, including the private-catalogue regression. |
| [P10 PR #31 at `52ca4a8`](https://github.com/paxalpha/alphakolect_web/actions/runs/49006152703/job/150734113043) | Excluded by the API-test criterion. The job stopped in the database suite with missing WAT classifications and a retention assertion that depended on row order. |
| [P10 PR #31 at `41ba527`](https://github.com/paxalpha/alphakolect_web/actions/runs/49006525671/job/150735313834) | Candidate qualifying attempt on the expanded catalogue. The job passed all 41 database lock-order checks, 16 WAT tests, 2 concurrent-DDL checks and 16 API transaction-class tests. |

These are individual attempts submitted for reconciliation. P14 owns the cumulative count and the independent reviewer owns closure.
