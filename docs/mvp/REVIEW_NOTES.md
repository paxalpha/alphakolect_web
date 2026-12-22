# Running notes for the independent reviewer (bulk review at the end of the sprint)

The author's own account. Nothing here is a sign-off. All data is synthetic; all tests run in GitHub Actions on PR #22.

## Increment 1: skeleton, sign-in, business choice (up to `a7344b8`)

- **Built:** `apps/web` (Next.js), generated API client, cookie and CSRF transport with single-flight renewal, security headers, sign-in, business choice, signed-in shell, lint rules, end-to-end workflow. Details: `WEB_SLICE.md`.
- **Tests:** `apps/web/test`, `apps/web/e2e/sign-in.spec.ts`.
- **CI:** `a7344b8` failed in both workflows (run 47401229767 typecheck, run 47401224759 build): one unknown option in `vitest.config.ts`. Fixed in `96b4cd8`.
- `96b4cd8`: "Web end to end" (run 47416772399) built and started both apps, then failed because no `e2e` script existed. Fixed in `7b373e9`.

## Increment 2: the review findings R-A to R-E

| Finding | Handling | Test |
|---|---|---|
| R-A second factor | **Not buildable on `main` for business users**: `MFA_DECISION.md`. At that point the form let nothing through on either status; **replaced by increment 4**, which sends each to its screen | `screens.test.tsx` |
| R-B failed sign-out | The page stays and says so; a 401 (no session left) goes to sign-in. A failed renewal is no longer reported as an ended session | `screens.test.tsx`, `session-fetch.test.ts` |
| R-C caller's address | **Confirmed by reading Next 16.5.0:** it keeps a browser's own `X-Forwarded-For`, and the API trusts the web server's address, so a browser could choose the address in limits and audit. `apps/web/server` replaces every forwarding header with the connection's address | `client-address.test.ts`, `e2e/client-address.spec.ts` |
| R-D secure cookies on one machine | `RUNBOOK_WEB.md`; CI sets `WEB_ORIGINS=http://localhost:3000` | the end-to-end journey runs on that origin |
| R-E internal detail | An error code without a sentence of its own shows a general one; the server's words are never shown | `screens.test.tsx` |

- **CI at `61a2e8c`:** run 47417774581: format, lint and typecheck passed; `apps/web` tests 7 files, 54 passed; `packages/db` 909 and `packages/contracts` 105 passed; **`apps/api` failed in one file** (below), so the build step did not run.

## Increment 3: the journey's screens, the demonstration scripts

| Built | Tests |
|---|---|
| Customers: list with search, create (branch, optional agent), detail | `journey-screens.test.tsx`, `e2e/journey.spec.ts` |
| Enrolment on a savings package; savings summary with cash awaiting approval shown apart; withdrawals and moves; the customer's collections | the same |
| Collections list by status; cancellation of a mistaken entry with a reason | `journey-screens.test.tsx` (cancellation), `e2e/journey.spec.ts` (list) |
| Cash hand-in: choose the agent and collections, type the cash, confirm, approve; past remittances | `journey-screens.test.tsx` (confirmation, one request, mismatch), `e2e/journey.spec.ts` |
| Money as text (`src/money.ts`) | `money.test.ts`, `lint-rules.test.ts` |
| `apps/web/demo`: synthetic business; the agent's scripted collection | run by `e2e/journey.spec.ts` |
| Another business sees nothing of a customer | `e2e/journey.spec.ts` |

- **CI:** `7b373e9`: **both workflows passed** (CI run 47424220561, Web end to end run 47424220432). `1c45808`: Web end to end passed (run 47425661145), including the client-address proof; in CI run 47425661267 format, lint and typecheck had passed when the next push replaced it. `dfffc7b`: Web end to end failed (run 47426075202): 4 passed, and the journey stopped in `demo/seed.mjs`, which waited for the wrong invitation email for a new agent. Fixed in `4bbe037`, where **Web end to end passed** (run 47426625393): the whole journey, the address proof and the sign-in tests. **CI run 47426625382 on that head passed in full**: `apps/web` 10 files, 108 tests; `apps/api` 62 files, 2100 passed, 4 skipped; `packages/db` 909; `packages/contracts` 105; concurrency tests, build and boot check.
- **Not built:** branches, packages, staff and agent set-up screens (the demonstration script does it); withdrawals and target savings (not in the journey); reassigning a customer's agent; editing a customer. Names of members are their email addresses, the first 100 only; staff without permission to see members see short ids. The hand-in screen offers the first 100 collections awaiting approval. A cancellation asks for a reason but no second confirmation.

## Increment 4: the second factor's screens

Built against the contract of `MERCHANT_MFA.md` §5 (PR #23). The forced paths need no contract change, so nothing of that branch is copied here; **it merges first**.

| Built | Tests |
|---|---|
| Code at sign-in, with a recovery code as the alternative (`/login/code`) | `second-factor.test.tsx`, `session-fetch.test.ts` |
| Forced set-up (`/login/enrol`): QR code drawn in the browser, key for typing, confirmation, the recovery codes once, leaving only after "I have saved these codes" | `second-factor.test.tsx` |
| Routing there from sign-in, from the business choice (`403 MFA_REQUIRED`, or the session's scope) and from any session that may only enrol | `screens.test.tsx`, `second-factor.test.tsx` |

- **New dependency:** `qrcode-generator` 2.0.4 (MIT, no dependencies of its own); the lockfile entry was written by hand and CI's frozen install checks it.
- **Not built:** optional set-up from a full session (needs the `password` body of the new contract).
- **Not proven against a real API:** `main` never asks a business user for a second factor, so no end-to-end test reaches these screens. **When PR #23 merges**, owners must have a factor: `e2e/sign-in.spec.ts`, `e2e/journey.spec.ts` and `apps/web/demo` must enrol the owner (a TOTP computed in the test) before they pass again.

## Increment 5: what must not happen, and the demonstration runbook

| Checked, on the built app and API (`e2e/refusals.spec.ts`) | What it asserts |
|---|---|
| Balances after approval | after a cancellation and a hand-in of two collections, savings, waiting cash, each fee and the remittance totals on screen equal the API's, with expected figures written into the test |
| Collection handed in twice | the same key, at once and again later, records one; the key with another amount is refused. The agent's side is the API: there is no agent screen |
| Approval twice | a double press sends one request; a second tab and two simultaneous requests approve once |
| Staff permissions | a role with only `merchant.customers.read`, then with `merchant.savings.read` added: what each screen offers, and `403` for changes sent past the screens |
| Another business | its owner, on every journey screen and with this business's ids in addresses, queries and bodies, reads and changes nothing |
| Ended session | an expired access token under an open confirmation saves nothing and repeats nothing; with every cookie gone, confirming and every journey address lead to sign-in |

- **Found by writing these:** a refused approval vanished from the screen when the reload left nothing waiting (the second-tab case). Fixed in `remittance.tsx`; unit test in `journey-screens.test.tsx`.
- **Not covered:** a branch-restricted staff member; the second-factor screens against a real API; browsers other than Chromium.
- **Runbook:** `DEMO_RUNBOOK.md`, one machine, synthetic data. Written from the CI workflow; **not rehearsed by hand**.
- **CI at `a31e145`:** **Web end to end passed** on its first run (run 47493665571), 11 tests. In CI run 47493665486 format, lint, the contract check, typecheck, the breaking-change check and the secret scan had passed; its tests were still running when the documents were pushed after it, which cancels it. The head after it carries the full run.
- **Rate limits:** the end-to-end run now uses 8 of the 10 sign-ups an hour from one address. A further test that creates a business must reuse one.

## Increment 6: the pages the emails link to, the agent's page, set-up screens, the proxy setting

| Built | Tests |
|---|---|
| `/signup`, `/verify-email`, `/forgot-password`, `/reset-password`, `/set-password`, `/accept-invitation`. The token is read from the address's fragment, removed from the address bar, kept in memory and sent in a body | `onboarding.test.tsx`, `server-render.test.tsx`, `e2e/onboarding.spec.ts` |
| `/agent`: sign in, record a collection, own collections. Token in memory only (`WEB_SLICE.md` §2: **an exception to cookies only, please judge it**) | `agent.test.tsx`, `operations.test.ts`, `e2e/refusals.spec.ts` |
| `/setup`: branches, savings packages, roles, invitations | `setup.test.tsx`, `e2e/onboarding.spec.ts` |
| `WEB_TRUSTED_PROXIES`, `WEB_PORT` (`RUNBOOK_WEB.md`) | `client-address.test.ts`; **no real proxy tried** |

- **Product defects the browser tests found and that are fixed:** opening the same email link twice in one tab left the old state on screen; the agent's sign-in touched `window` while rendering on the server; the warning against leaving the recovery codes was set a moment after they showed.
- **Rate limits:** the end-to-end run uses 9 of the 10 sign-ups an hour from one address.

## Increment 7: the second factor against the real API

PR #23 is **merged into this branch** so that the screens run against it: `4830978` (the merge commit's message says `bd1a9f7`, which is wrong) and then `5e56d4b`, two operator documents. **PR #23 is still to be reviewed and merged on its own**; until then this pull request's difference includes its commits. One conflict, a comment in `.gitleaksignore`. Merges and not a rebase, because the branch is pushed and a rewrite would need a force push.

- Screens added: someone signed in may add a factor, after giving the password again (**Second factor** in the header).
- Browser tests: an owner is made to set the factor up and sees the recovery codes once; two-step sign-in with the app's code and with a recovery code; a wrong code refused; a recovery code refused the second time; staff who need none add one with their password. The demonstration set-up enrols its owner and prints the key and recovery codes (synthetic accounts).
- **CI at `3f29cf1`** (with `4830978`, before the password screen): both workflows passed.
- **Not covered:** a non-owner who is forced because of a permission, and the business-choice path to a second step, in a browser (unit and API tests only); a real authenticator app.

## Known intermittent failure on `main`, not from this branch

**P-25:** `apps/api/test/locks/transaction-classes.test.ts`, `TypeError: Cannot read properties of null (reading 'indexOf')` (`packages/db/test/support/lock-analysis.ts:452`), 2085 passed, 19 skipped, in run **47417774581** on `61a2e8c`. This branch changes neither file. Not re-run, test not changed.

## Known gaps

- Second factor: PR #23 not reviewed or merged; the pilot gate G4 is unmet (`MFA_DECISION.md`). A locked-out owner has a pilot-only operator reset (`docs/operations/SECOND_FACTOR_RESET.md`), not rehearsed from this branch.
- No agent app: the agent's page needs a connection and signs out on reload; not tried on a phone.
- Chromium only; no automated accessibility check; not the legacy look; the runbook is not rehearsed.
- `apps/web/server` has no test of upgraded connections; it closes them.
