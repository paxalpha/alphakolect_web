# P14: decisions taken under the standing rule

**The rule (user, 7 December 2026, relayed by the lead):** for any decision, choose the recommended option and record it with its
reason in the pull request; draft no questionnaires; escalate only when there is no recommendation, when the answer is a fact only
the user has, or when it needs a named person's sign-off.

**What this file is.** The record for the eleven questions that were on `docs/business/P14_OWNER_UAT.md`. **A decision here was
taken under the rule; it is not an answer given by the owner**, and no document may call it confirmed by the owner. Any of them
can be overturned by the user, the lead or the reviewer. The plan's own decisions D-1 to D-9 (`P14_VALIDATION_PLAN.md` §8) were
already taken the same way and are not repeated.

| # | Question | Taken | Reason | Needs a person later? |
|---|---|---|---|---|
| Q1 | The old system's data | All of it is test data; none is carried over | The signed rules 1.1 and 1.2 say so; the target architecture plans no data migration | No |
| Q2 | The one business in the old system with activity | Test data; not re-created | Rule 1.1; its records include a ₦2,500 over-credit that a migration would carry in | No |
| Q3 | Movement between wallets | A move between wallets is an entry in the books, with no provider call | The provider documents no transfer between accounts; the three-operation model is the reviewer's. **`BUSINESS_RULES.md` is not edited by this** | The rule wording change, if made, is a reviewed amendment |
| Q4 | Who tests and who signs UAT | The owner tests and signs | The acceptance is the owner's; a delegate would sign for behaviour they cannot accept | **Yes: the signature itself** |
| Q6 | Agent and customer mobile apps | Test with a scripted client now; run again on a real phone when an app exists | No app is in the repository; the contract can be exercised now | No |
| Q8 | The rules and the owner's later answers | The rules plus the later answers are the specification; the amendments are to be written into the rules as a dated section | One document should be the specification (problem P-20); the register of amendments is in the matrix §5 | No. The writing itself is not done here |
| Q9 | A separate "charges" feature | Not built | Already answered by the owner on the P13 form Q1 ("Leave it out: package fees cover it"), 30 November 2026 | No |
| Q10 | Closing an accounting period | Not built now | Never used (no rows in the old data); it can be added later without breaking the contract | No |
| Q11 | An outside security test before real money | Plan for one before real money and obtain quotes | An internal review cannot give an outside attacker's view | **Yes: spending the money** |
| Q5 | Expected volumes | **A PLANNING ASSUMPTION, not a fact.** Pilot: 1 to 3 businesses, 1,000 customers, 20 agents, 2,000 collections a day. Performance target, ten times the pilot: 30 businesses, 10,000 customers, 200 agents, 20,000 collections a day, with peaks in the 2-hour end-of-day remittance window. **To be replaced by the user's real figures when they are known** | **Decided by the lead** under the standing rule (8 December 2026): there are no real figures yet, and performance testing needs a stated target to proceed | The real figures are the user's |
| Q7 | Notices of change, and where promises are written | Material changes are told to each business owner **by email and an in-app notice at least 30 days ahead** (security fixes may apply at once, with notice after). Promises to businesses are written in **one versioned document**, `docs/business/SERVICE_TERMS_AND_CHANGES.md`, each change dated | **Decided by the lead** under the standing rule (8 December 2026) | No. The in-app notice needs P12 |

## Not taken: for the lead

| # | Question | Why it is not decided here |
|---|---|---|
| Q5 | Expected volumes: businesses, customers and agents per business, collections per day | A fact only the user has. Performance testing stays unscheduled until it is known (plan §7); no numbers are invented |
| Q7 | How businesses are told of changes, and where promises to them are written (rules 12.2 and 12.3) | There is no recommended option: these are the owner's own practices. Rows 12.2 and 12.3 stay PROCESS with no evidence |
