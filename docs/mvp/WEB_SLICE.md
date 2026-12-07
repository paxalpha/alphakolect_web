# The web slice of the sprint: decisions, limits, evidence

Companion to `MVP_SPRINT.md`. Security rules: those of the P13 plan (`docs/architecture/P13_IMPLEMENTATION_PLAN.md` on `feat/p13-frontend`). All data is synthetic.

## 1. What `apps/web` does about security

| Rule | How |
|---|---|
| The server decides | Every screen asks the API; the page holds no authority. Behind sign-in, `GET /v1/merchant/membership` says who this is and for which business |
| Cookies and CSRF only | A business user's session is the API's HttpOnly cookies. Changes carry `X-CSRF-Token`. No `Authorization` header outside the agent's page (section 2), nothing in browser storage (lint rules, with tests that they fire) |
| One origin | Next forwards `/v1/*` to the API; the browser never calls another origin |
| Generated client | `@alphakolect/contracts/client`; `src/api/operations.ts` lists every operation used; a test fails on an unlisted call, an operation missing from the contract, or a path of another audience, a webhook, the platform or a wallet. The agent's operations are listed apart and allowed only in `src/agent` |
| Session renewal | One renewal at a time, also across tabs (the refresh token rotates). Only reads, sign-out and changes with an idempotency key are repeated |
| Headers | Nonce content security policy, no framing, no referrer, no caching of pages |
| The caller's address | `apps/web/server` tells the API the address of the browser's connection, replacing whatever the browser claims. Behind a reverse proxy named in `WEB_TRUSTED_PROXIES` it takes the address that proxy reports, still not one the browser claims (`RUNBOOK_WEB.md`) |
| No money logic | The API's kobo strings are shown, and typed amounts read, by cutting and joining text (`src/money.ts`); no arithmetic, and a lint rule against turning text into numbers. The cash of a hand-in is typed by the person; the server compares it |

## 2. The agent step (record a collection): a small page of its own

**Read from the contract on `main`:** the only operation that records a collection is `POST /v1/agent/collections`, for the agent audience with a bearer token. Staff have no operation to record one.

**Decision (the project lead, 6 December 2026, replacing the sprint's first one of a script only): `/agent`, a page for agents to sign in, record a collection and see their own.** It is an exception to the rule that the web app uses cookies only, kept small:

| Limit | How |
|---|---|
| The access token is in the page's memory only | never browser storage, a cookie or an address; the refresh token is thrown away |
| A reload, a closed tab or the token running out signs out | the page says so; there is no silent renewal |
| The agent code is apart | only `src/agent` calls agent operations or sends `Authorization`; it never uses the cookie client, and nothing else imports it (`test/operations.test.ts`) |
| One entry, once | a confirmation step; one idempotency key per entry, kept when the outcome is unknown and the person tries again |

**What remains (not solved here):** a script running in the page could read the token while the agent is signed in (the nonce content security policy is the defence); no offline use; not an app. The owner earlier answered that agents record on their phones: this page works in a phone's browser but has not been tried on one.
## 3. Differences from the P13 plan in this sprint

| Plan | Sprint | Why |
|---|---|---|
| Server-side coarse guard and refresh handler | The guard is in the browser; the server renders no data | The refresh cookie is not sent to pages; the API authorizes every call either way |
| Tailwind and the legacy look (owner: keep today's look) | A small plain stylesheet | One week. The owner has not been shown anything; this is not the accepted look |
| Chromium, Firefox, WebKit over HTTPS | Chromium on `http://localhost` | One machine without certificates. Use Chrome or Edge for the pilot |
| Component library, accessibility checks | Plain elements with labels and roles; no automated accessibility check yet | One week |
| Merchant second factor | Forced set-up and the code at sign-in; no optional set-up from a full session | MERCHANT_MFA.md (PR #23, whose commits this branch carries until it merges) |

## 4. Found about the one-machine set-up (for pilot gate G3)

The API listens on every network interface (`apps/api/src/server.ts` gives no host), and has no setting for it. The web app is started on `127.0.0.1` only. Before real records, the machine's firewall must block port 4000, or the API needs a host setting (a change to `apps/api`, not made here).

## 5. Evidence

Each push's head and CI runs are on draft PR #22. Tests: `apps/web/test` (the `ci.yml` job) and `apps/web/e2e` (the "Web end to end" workflow: built web and API, fresh PostgreSQL 16, local mail catcher, Chromium).
