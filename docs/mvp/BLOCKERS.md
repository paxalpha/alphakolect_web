# Pilot blockers register

**For the project lead and the independent reviewer (bulk review).** Found by the parent session by reading `main` and the sprint branch on 5 December; each is a thing that would stop a real business using the product on 11 December. Nothing here is fixed until its row says so with a head and a green run.

| ID | Blocker | Evidence | Owner lane and branch | State |
|---|---|---|---|---|
| B1 | **The API cannot start in production mode** without TransactPay keys: `NODE_ENV=production` requires `PAYMENT_PROVIDER=transactpay` | `apps/api/src/platform/config.ts` on `main` | P9, `feat/mvp-payments-off` | assigned |
| B2 | **No business or staff member can be onboarded through the web**: the API's emails link to `/verify-email`, `/reset-password`, `/set-password`, `/accept-invitation`, and there is no sign-up or forgot-password page | `apps/api/src/modules/identity/emails.ts`; the web app's routes | P13, `feat/mvp-sprint` | assigned |
| B3 | **Agents cannot record a collection**: it exists only as a script | `apps/web/demo/record-collection.mjs` | P13 | assigned |
| B4 | **A business cannot set itself up**: packages, branches and invitations exist only in the seed script | `apps/web/demo/seed.mjs` | P13 | assigned |
| B5 | **Email must really be delivered**: production requires an SMTP account and sender; verification and invitations depend on it | `config.ts` | **project lead / owner** (credentials are entered by them); P15 documents | open |
| B6 | **No way to run it on a server**: no deployment files; session cookies need HTTPS; the API listens on every interface; the web's caller-address handling assumes no proxy | repository; `docs/mvp/RUNBOOK_WEB.md` | P15 (`feat/mvp-operations`), P13 (web), P9 (API host setting) | assigned |
| B7 | **MFI users have no second factor** on `main`; the backend for it is not yet passing | PR #23, head `667e962` red | P12, `feat/mvp-merchant-mfa` | in progress |
| B8 | An old intermittent test failure (P-25) turns unrelated runs red | PR #22 run 47417774581 | P14, `fix/p25-lock-analysis` | assigned |

## Only the owner or project lead can clear these

| Item | Needed |
|---|---|
| Server facts (never credentials): operating system, what already runs on it (**is the old app live there?**), free ports, a domain or sub-domain and who controls its DNS | before any deployment is designed in detail |
| An SMTP account for sending email, entered on the server by the owner | B5 |
| Written approval of the personal data recorded, who sees it, how long; the legal position | pilot gate G5 |
| Disk encryption, named accounts, off-server backup location | gates G1, G2 |
| An independent reviewer booked for the bulk review before real records | gate G8 |
| Authorization for any deployment to the server, as a separate act | none has been given |

## Order and rule

**Merge order proposed for the review (nothing merged):** P-25 fix; payments-off and API host; merchant second factor; then the web app rebased on them; then operations and deployment.
**Rule:** a row closes only with a head commit, a green run on that head, and the reviewer's verdict. Until the reviewer's verdict and the pilot gates, everything uses synthetic data.

## The project lead's answers about the server (5 December)

| Question | Answer |
|---|---|
| Pilot on the server? | **Prepare the server now, decide later.** No deployment is authorized |
| What runs there today? | **The old AlphaKolect application, live.** It must not be disturbed: separate directory, users, ports, database and proxy site |
| Domain | The project lead controls DNS; a new sub-domain for the pilot |
| Email | A sending account exists; the lead or owner enters its settings on the server. No credential goes into the repository or a chat |

**A security item this raises.** The old application is live, and TransactPay's live keys were seen outside their safe place on 19 November (`P9_TRANSACTPAY_CLOSURE_CHECKLIST.md` on the payments branch). Revoking them is still not recorded as done. It should be done before anything new is placed on that server, with care that the old application may stop taking payments when they are revoked: the owner decides the timing.
