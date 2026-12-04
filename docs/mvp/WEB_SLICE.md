# The web slice of the sprint: decisions, limits, evidence

Companion to `MVP_SPRINT.md`. Security rules: those of the P13 plan (`docs/architecture/P13_IMPLEMENTATION_PLAN.md` on `feat/p13-frontend`). All data is synthetic.

## 1. What `apps/web` does about security

| Rule | How |
|---|---|
| The server decides | Every screen asks the API; the page holds no authority. Behind sign-in, `GET /v1/merchant/membership` says who this is and for which business |
| Cookies and CSRF only | The session is the API's HttpOnly cookies. Changes carry `X-CSRF-Token`. No `Authorization` header, nothing in browser storage (lint rules, with tests that they fire) |
| One origin | Next forwards `/v1/*` to the API; the browser never calls another origin |
| Generated client | `@alphakolect/contracts/client`; `src/api/operations.ts` lists every operation used; a test fails on an unlisted call, an operation missing from the contract, or a path of another audience, a webhook, the platform or a wallet |
| Session renewal | One renewal at a time, also across tabs (the refresh token rotates). Only reads, sign-out and changes with an idempotency key are repeated |
| Headers | Nonce content security policy, no framing, no referrer, no caching of pages |
| The caller's address | `apps/web/server` tells the API the address of the browser's connection, replacing whatever the browser claims (`RUNBOOK_WEB.md`) |
| No money logic | The API's kobo strings are shown, and typed amounts read, by cutting and joining text (`src/money.ts`); no arithmetic, and a lint rule against turning text into numbers. The cash of a hand-in is typed by the person; the server compares it |

## 2. The agent step (record a collection): a scripted call, not a screen

**Read from the contract on `main`:** the only operation that records a collection is `POST /v1/agent/collections`, for the agent audience with a bearer token. Staff have no operation to record one: the merchant side can list and cancel collections and create the remittance.

**Decision: the demonstration records collections with a script on the pilot machine, outside the web app** (`apps/web/demo`). Reasons:

1. A screen would put a bearer access token, and its refresh token or a repeated password entry, into a web page. The web audiences are cookie-only by design; a script holds the token in one short process and signs out.
2. The web bundle can keep its rule that it never calls an agent operation, which a test enforces.
3. The owner answered that agents record on their phones and the website only approves.

**What this means for a pilot with real records (a limitation, not solved here):** this repository has no agent app. Until one exists, or `main` gains a staff operation to record a collection, or the lead approves an agent web screen, pilot staff cannot enter a collection through any screen. A script run by a developer is a demonstration tool, not a way for staff to work.

## 3. Differences from the P13 plan in this sprint

| Plan | Sprint | Why |
|---|---|---|
| Server-side coarse guard and refresh handler | The guard is in the browser; the server renders no data | The refresh cookie is not sent to pages; the API authorizes every call either way |
| Tailwind and the legacy look (owner: keep today's look) | A small plain stylesheet | One week. The owner has not been shown anything; this is not the accepted look |
| Chromium, Firefox, WebKit over HTTPS | Chromium on `http://localhost` | One machine without certificates. Use Chrome or Edge for the pilot |
| Component library, accessibility checks | Plain elements with labels and roles; no automated accessibility check yet | One week |
| Sign-up, email confirmation, password and invitation pages | Not built | Outside the sprint's screens. Accounts are prepared by script until they exist; the links in emails do not open a page yet |

## 4. Found about the one-machine set-up (for pilot gate G3)

The API listens on every network interface (`apps/api/src/server.ts` gives no host), and has no setting for it. The web app is started on `127.0.0.1` only. Before real records, the machine's firewall must block port 4000, or the API needs a host setting (a change to `apps/api`, not made here).

## 5. Evidence

Each push's head and CI runs are on draft PR #22. Tests: `apps/web/test` (the `ci.yml` job) and `apps/web/e2e` (the "Web end to end" workflow: built web and API, fresh PostgreSQL 16, local mail catcher, Chromium).
