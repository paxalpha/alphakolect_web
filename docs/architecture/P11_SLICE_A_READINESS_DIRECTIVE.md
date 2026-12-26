# P11 Slice A readiness directive

**Status:** Preparation only. The supplied independent review withholds implementation approval. The next deliverable for P11 is a reconciled revision of [draft #15](https://github.com/paxalpha/alphakolect_web/pull/15), followed by independent review and explicit lead authorization.

## Record the current decisions

Replace the stale unanswered notice in the P11 plan with a consolidated decision table. Cite the owner record and Q4 clarification, and link older rules to the sections that supersede them.

| Decision | Current disposition |
| --- | --- |
| Q1–Q3 | Owner decided. Record cash handover only while payouts are gated. Fixed flat interest at approval and proportional recognition on repayment, with final instalment rounding. Slice B. |
| Q4 | Owner clarified. Take the package charge from Collection savings at handover, and block handover if funds are insufficient. The ledger mapping still requires P6's six-question confirmation. Slice B. |
| Q5–Q6 | Owner decided. Product sets instalment frequency and count, with rounding in the final instalment. One running loan per customer. Slice A preserves agreed application terms. Approval and schedules belong to Slice B. |
| Q7–Q8 | Owner decided. Separate staff grants for application, approval or rejection, handover, and repayment. Agents cannot record loan repayments. Slice A uses only the read, product, application, and rejection authorities required by its operations. |
| Q9–Q10 | Owner decided. Early settlement retains full interest. Overpayment is refused. No late penalty. Defaulting and write-off are distinct, with write-off subject to P6 and the accountant's account and template approvals. Slice B. |
| Q11–Q13 | Owner decided. Fixed-duration investment from Collection savings, interest at maturity, no early withdrawal, and staff-mediated applications and funding. Slice C. |
| Q14 | Owner accepted staff grants and exclusion of agents. Reconcile the exact catalogue wording in §33 with the owner's sight required by E-3. |
| Billing suspension, P11 §32 | Delegated lead decision. Staff may record cash already received during billing suspension. Savings-funded repayment remains refused. Slice B and P10 classification. |
| Billing-suspension reversal, P11 §34 | Delegated lead decision. Newest eligible cash repayment entered under the same active billing suspension may be reversed with a reason. Ordinary reversals remain restricted. Slice B needs the approved P10 classification and restriction ID read. |

## Close the Slice A entry gates

| Gate | Evidence required before implementation |
| --- | --- |
| E-1 | Independent approval of the reconciled plan at its exact head. |
| E-2 | Explicit project-lead authorization of Slice A and its exclusions. |
| E-3 | Exact catalogue wording for Slice A grants, reconciled with the standing-rule decisions and shown to the owner under the current requirement. |
| E-4 | P10-approved suspension classification for every proposed read and mutation. Record the operation-to-class matrix and refusal tests. |
| E-5 | Run the repository lock-analysis guard against the refreshed branch tips, including the category 20 inventory. Record the head, checkout, catalogue, and results. P-25 is open at the authoritative [15/50 snapshot](https://github.com/paxalpha/alphakolect_web/blob/079766aa084ab541326e2a7aef4da736268b3492/docs/validation/PROBLEMS_LOG.md). Require P14 closure or explicit risk acceptance from its owner. |
| E-6 | Have the parent name an exact implementation base. The validation candidate is a comparison input until selected explicitly. Record its ancestry against #15 and the migration sequence before creating an implementation branch. |

### Observed references for reconciliation

| Input | Observed tip |
| --- | --- |
| `main` | `bc6d2f96b94083497c33be42c5c5f44946b6b829` |
| `integration/full-app-payments-disabled` | `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182` |
| P6 `feat/p6-ledger` | `c2df1ad2a71ca243fc9a01c09ead6c98fbca8803` |
| P9 `feat/p9-paystack` | `99830db4ef9b91274c1e60a5226a7ea70ab35d54` |
| P10 `feat/p10-billing` | `11ea6b44863d3761a614d46b445b760f3f45ecf0` |
| P10 `feat/p10-billing-paystack` | `93538aca7ef3c5420f7c49ba3be07cae895f4c47` |
| P10 WAT draft #31 | `65a86ed19ff323e9d6a86eb1d84ad64e3b5c26ce` |
| P11 draft #15 | `25fcd600597946cf6650931ae4c4e3d056d5a2ce` |
| P12 `feat/p12-platform-services` | `05935cffc9e92cdb4ad00fa607807f1552a8e2c2` |
| P15 `feat/p15-infrastructure` | `e16de7672e9ca29a5cd14b68d35ef4df9369b8cb` |

Re-read the dependency documents and the OpenAPI and permission inventories at the pinned heads. Record the actual migration sequence for the approved base and a fresh-install and upgrade rehearsal. The observed refs establish what to compare. Guard evidence and implementation-base selection remain outstanding.

## When the gates close

Start with loan products and applications. Add approved contracts, paginated reads, product create/edit/rename/archive, staff applications for existing customers, cancellation, rejection with reason, and immutable application terms. Enforce tenant-aware references, RLS, narrow database grants and locked transitions. Test wrong-audience and cross-tenant requests, invalid customer or product state, concurrent transitions, audit success and refusal, and absence of ledger writes. Use one draft with focused commits and record exact CI, Chromium and Operations evidence.

Keep approval creating a loan, interest, schedules, handover, charge posting, repayments, reversals, write-off, and all investment operations outside Slice A. Slice B requires P6 arithmetic and accounting, P10 WAT and restrictions, and the relevant owner/accountant confirmations. Slice C also needs P12 task dispatch and P15 worker/runtime approval. Frontend work follows approved implemented APIs. Keep payments disabled, drafts unmerged, and the validation branch and `main` at their existing heads.
