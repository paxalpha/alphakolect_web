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
