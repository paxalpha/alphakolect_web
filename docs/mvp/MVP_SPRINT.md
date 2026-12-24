# One-week MVP sprint (4 to 11 December 2026)

**Status: proposal. No code written. Delivery target and users await the project lead's confirmation.**
**Goal proposed:** by Friday 11 December, MFI staff and administrators can use one working journey on **synthetic data**, built on `main`. **Not included:** real money, Paystack deposits, wallets or payouts, a shared or live database migration, production deployment, identity collection. Paystack custody confirmation and legal confirmation are outstanding; a working screen does not remove those restrictions.

## 1. Baseline (read from `main` on 4 December 2026)

| Area | What exists | Evidence |
|---|---|---|
| Backend API | `apps/api` with **109 operations** (58 merchant, 21 public, 19 platform, 5 agent, 3 customer, 3 authenticated): sign-in, tenancy and roles, staff, branches, customers, savings packages and enrolment, agent collections, remittances, approvals, withdrawals, target savings, ledger, audit | `packages/contracts/openapi/v1.json` |
| Database | `packages/db`: migrations, row-level security, the ledger, tests in CI | repository |
| **Web application** | **None.** There is no `apps/web` | `apps/` holds only `api` |
| Legacy web app | `legacy/current-system`: a Next.js 15 app, 73 pages, written for the **old** API (for example `/wallet/...` and `/accounting/...` paths). It does not speak to this backend | repository |
| Hosting | No staging environment is defined; `infrastructure/` holds a local compose file | repository |

**Not verified today:** that the API starts on this machine with a fresh database (CI builds, tests and boot-checks it; the parent did not run it for this document).

**The consequence.** The backend for savings collection largely exists. **The missing product is the web interface.** The week is a frontend week plus integration, not a backend week.

## 2. The one journey

1. An administrator signs in and sees only their business.
2. Staff create a customer and enrol them in a savings package.
3. An agent records a collection for that customer.
4. Staff record the agent's cash hand-in (remittance); it is approved.
5. The customer's balance and transaction history show the result; a failure shows a clear message.

**Screens (the smallest set):** sign-in and business choice; customer list, create, detail; enrolment; collections list; remittance create and approve; customer savings and history. **One open technical point:** step 3 uses the agent audience, which the plans design for a mobile app with bearer tokens; for the demonstration it needs either a minimal agent screen in the web app (token kept in memory, synthetic data only) or a scripted agent call. This is checked on day 1.

**No dependency on P9 to P15.** This journey needs no Paystack, no worker and none of the open payment findings (including the logger race). It can be built on `main`.

## 3. Days

| Day | Date | Done when |
|---|---|---|
| 1 | Fri 4 Dec | API runs locally from a fresh database; synthetic seed script; `apps/web` skeleton builds in CI; sign-in works against the real API |
| 2 | Sat 5 Dec | customers: list, create, detail; roles and tenant separation checked |
| 3 | Sun 6 Dec | enrolment, collection, remittance and approval; balances agree with the ledger |
| 4 | Mon 7 Dec | history, error, empty and loading states; the whole journey clickable |
| 5 | Tue 8 Dec | end-to-end test of the journey in CI; permission and tenant tests; critical defects fixed |
| 6 | Wed 9 Dec | staging rehearsal (needs a host, section 4) |
| 7 | Thu to Fri 10 to 11 Dec | acceptance checklist, demonstration on synthetic data, known limitations and outstanding work |

**Acceptance:** each increment has a test run in GitHub Actions; no test or security check is weakened to meet the date; nothing is merged without review.

**Postponed (not abandoned):** loans and investments; payments, wallets and payouts; billing; notifications, documents, KYC, support; the permission validator and the runtime split; advanced reports; customer-facing screens.

**Plan lanes P9 to P15:** paused during the sprint unless a finding blocks the journey. Their pull requests stay open and draft.

## 4. Risks and decisions

| Risk | Effect | Handling |
|---|---|---|
| A new web app in seven days | scope pressure | the one journey only; no feature enters unless the journey needs it |
| Usage limits and network errors have stopped sessions several times | lost hours | small commits pushed as they are made |
| No staging host chosen; creating accounts and entering credentials is the owner's act | day 6 may be local only | decide the host by day 3, or demonstrate on one machine |
| Old plans require reviewer approval before the frontend's first slice | blocked day 1 | the project lead authorizes this sprint explicitly, and the reviewer is told |

**To confirm:** (1) release: staging or local MVP on synthetic data (recommended), a controlled pilot with real records, or production; (2) users on delivery day: MFI staff and administrators (recommended), or also customers; (3) authorization to start `apps/web` code now on its own branch and draft pull request; (4) whether a staging host exists or the demonstration runs on one machine.

## 5. The project lead's decisions (4 December 2026)

| Question | Decision |
|---|---|
| Release | **Controlled pilot**: real business records, money operations restricted |
| Users | MFI staff and administrators |
| Start the web app now | **Yes**, on `feat/mvp-sprint` (draft PR #22); plan lanes P9 to P15 paused for the week |
| Where it runs | **One machine** |
| Who must use a second factor in the pilot (8 December) | **The business owner, and staff holding a permission that forces it** (the list is in `MERCHANT_MFA.md` §2). Ordinary staff may add one and are not forced; agents are outside the business users' second factor. Reason: these are the accounts that change access, the books or approve money records, and this is what the tests cover |
| Which browser the pilot supports (8 December) | **Chromium: Chrome or Edge on the staff machines.** Reason: it is what the end-to-end tests run in. Firefox and WebKit are a later item |

**Testing rule (project lead, 4 December):** all testing runs in GitHub Actions on PR #22; no containers, database, test suites, builds, dev servers or browser runs on the lead's machine (editing, git and a quick format or type check of changed files only). This replaces "API runs locally" in section 3.

This section replaces the "proposed" status above for the sprint. It is the written authorization to implement the web app's slice on this branch; it authorizes no merge, deployment, shared or live database migration, provider operation or real money.

## 6. Pilot gates: what must be true before a real record is entered

A pilot with **real business records on one machine** carries duties that a synthetic demonstration does not. Development and every test use **synthetic data**. No real customer or staff record is entered until each line below is met and the project lead says so.

| # | Gate | Why |
|---|---|---|
| G1 | A backup of the database is taken on a schedule, kept off that machine, and **a restore has been rehearsed** | one disk holds everything |
| G2 | The machine's disk is encrypted, the screen locks, and only named people have an account on it | real personal data |
| G3 | The application is reachable only on that machine or a private network the lead approves; nothing is exposed to the internet | no reviewed production setup exists |
| G4 | Staff sign in with their own accounts; administrators use the second factor | accountability |
| G5 | The owner approves in writing what personal data is recorded, who sees it and how long it is kept; the legal position for holding it is confirmed | not given today |
| G6 | "Money operations restricted" is stated: the pilot **records** cash collected by staff; it moves no money, creates no wallet and calls no payment provider; the paper or existing record stays the master until the lead says otherwise | a recording error must not lose money |
| G7 | The journey's end-to-end, permission and tenant-isolation tests pass in CI on the exact commit that runs | evidence |
| G8 | A person independent of the author has reviewed the code that runs | no self-approval |
| G9 | A way to stop: how to take the application down, correct a wrong entry and export the records | recovery |

**A further gate before the ledger is any business's real books** (the pilot's paper record stays the master): period close is built, reviewed and accepted (`docs/architecture/PERIOD_CLOSE_CONTRACT.md`).

If a gate is not met by 11 December, the delivery is the same working application on **synthetic data**, and the pilot starts when the gate is met. Saying so is better than entering real records early.
