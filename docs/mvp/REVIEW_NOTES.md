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
| R-A second factor | **Not buildable on `main` for business users**: `MFA_DECISION.md`. The form lets nothing through on either status and ends an enrolment-only session | `screens.test.tsx` |
| R-B failed sign-out | The page stays and says so; a 401 (no session left) goes to sign-in. A failed renewal is no longer reported as an ended session | `screens.test.tsx`, `session-fetch.test.ts` |
| R-C caller's address | **Confirmed by reading Next 16.5.0:** it keeps a browser's own `X-Forwarded-For`, and the API trusts the web server's address, so a browser could choose the address in limits and audit. `apps/web/server` replaces every forwarding header with the connection's address | `client-address.test.ts`, `e2e/client-address.spec.ts` |
| R-D secure cookies on one machine | `RUNBOOK_WEB.md`; CI sets `WEB_ORIGINS=http://localhost:3000` | the end-to-end journey runs on that origin |
| R-E internal detail | An error code without a sentence of its own shows a general one; the server's words are never shown | `screens.test.tsx` |

- **CI at `61a2e8c`:** run 47417774581: format, lint and typecheck passed; `apps/web` tests 7 files, 54 passed; `packages/db` 909 and `packages/contracts` 105 passed; **`apps/api` failed in one file** (below), so the build step did not run.

## Known intermittent failure on `main`, not from this branch

**P-25:** `apps/api/test/locks/transaction-classes.test.ts`, `TypeError: Cannot read properties of null (reading 'indexOf')` (`packages/db/test/support/lock-analysis.ts:452`), 2085 passed, 19 skipped, in run **47417774581** on `61a2e8c`. This branch changes neither file. Not re-run, test not changed.

## Known gaps

- No second factor for business users (`MFA_DECISION.md`); the pilot gate G4 is unmet.
- No agent app: collections cannot be recorded through any screen (`WEB_SLICE.md` §2).
- Chromium only; no automated accessibility check; not the legacy look; the runbook is not rehearsed.
- `apps/web/server` has no test of upgraded connections; it closes them.
