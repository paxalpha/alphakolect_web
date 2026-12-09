# Merchant second factor: review notes, one per increment

For the independent reviewer. Local checks are type, lint and format only; every test runs in GitHub Actions on PR #23.

## 1. Contract (`bdeebb5`)

Additive: enrolment and confirm open to merchant cookie sessions; new `POST /v1/auth/mfa/totp/enrollment/password`; `403 PASSWORD_CONFIRMATION_REQUIRED` on enrolment for a full session; `403 MFA_REQUIRED` on business selection. A separate endpoint was chosen over an optional body because the OpenAPI generator marks every declared body as required, which would break the published contract.

## 2. Database (migration `20261204000100_merchant_second_factor`)

Look at: `identity.second_factor_required` (asks `identity.permissions_of`, so no new role or kind rule); `begin_merchant_second_factor` and `take_second_factor_challenge`; the added condition in `create_session` and `validate_session` (both otherwise copied unchanged from `20261025000200_customers_core`); `mfa_challenges` now names exactly one membership; the new audit pair. `create_mfa_challenge` is still the platform's; `take_mfa_challenge_attempt` is no longer called by the new code and keeps its grant only for an old instance during a deploy.

Guard lists updated with the new functions: lock plan classes, the merchant-scope internal list, the function grants.

## 3. API

Look at: `SessionService.login` and `selectMembership` (the database decides challenge, enrolment-only or full); `MfaService` (password confirmation for a full session; **every session of the identity ends at confirmation**, because none proved the new factor); the challenge cookie on `403 MFA_REQUIRED`.

## 4. First CI run, and the database suites (run 47426800888 on `38909b9`)

Secret scan failed on two fingerprints from the P9 branch (the scan reads every branch): the same two reviewed entries other lanes carry were cherry-picked (`37547a5`), nothing wider. Format, lint and type checks passed; the database suites failed (251 tests in 22 files) because their fixtures sign owners and administrators in without a second factor, which the database now refuses; and the lock guard refused `num_nonnulls` in the new check constraint, which was rewritten without it (the guard's allowlist is unchanged).

**Reviewer, please look at `packages/db/test/support/second-factor.ts`.** The suites that test something else now give the identity a confirmed factor before creating a full merchant session. No assertion was changed or removed. The rule itself has its own suite, `merchant-second-factor.test.ts`.

## 5. Run 47427782400 (`d983592`)

All 47 existing database files passed. The two failures were in the new suite, and the first was a real gap: a table constraint (`sessions_enrollment_scope_is_platform`, P3) allowed an enrolment-only session for the platform only. The migration replaces it with `sessions_enrollment_scope_is_web` (platform and merchant).

**Reviewer, please look:** one existing assertion in `identity-schema.test.ts` stated that rule. It now asserts that an **agent** enrolment-only session is refused. This is the only existing assertion changed on this branch, and it changes because the rule itself was changed by decision.

## 6. API suites adapted to the rule (runs 47493291597 and 47698531750)

Existing API suites failed because fixtures sign owners and administrators in, which now takes a second factor. Nothing was switched off. The fixtures enrol through the product's own repository path (`support/second-factor.ts`, `enrolSecondFactor`), and a new helper `completeSecondStep` answers the challenge over HTTP with a recovery code of that factor.

**Reviewer, please look at each place an existing assertion or expectation list changed:**

- `identity/sessions-api.test.ts`: the "merchant owner signs in" test now asserts the two steps: the password step answers `mfa_required` with only the challenge cookie and the audit stage `mfa_required`; the second step carries every former assertion (cookies, max-age, body, no secrets, the `auth.mfa_verify` event, the session read). A new test covers the owner with no factor (enrolment-only session). The refresh and logout tests used full sessions and still do (they would otherwise have passed silently with an enrolment session).
- `identity/passwords-api.test.ts`: reset and change tests keep their full sessions through both steps.
- `identity/agent-auth-api.test.ts` and `tenancy/invitations-api.test.ts`: the web refresh token and the owner session come from the second step.
- `tenancy/isolation-matrix.test.ts`: the new self endpoint has a sample body; **the list of non-permission merchant endpoints gained `beginTotpEnrollmentWithPassword`** (self class: touches only the caller's identity); because every fixture caller is already enrolled, the matrix expects exactly `409 MFA_ALREADY_ENROLLED` from it, plus an unchanged tenant snapshot. The endpoint is not moved out of the matrix.
- `audit/coverage.test.ts`: the `auth.login/success` merchant case now uses a member with no factor who needs none (a full session at the password step); a new case covers the owner's challenge; owner fixtures for refresh and logout sign in through both steps.
- `identity/no-secrets-sweep.test.ts` (**D9 and secrets sweeps, none weakened**): the owner journey now includes enrolment (its secret and recovery codes are collected and allowed in exactly those two answers, like the platform's), the second step on every later sign-in, and business selection with the challenge. One expectation widened: the "unexpected failure" filter also tolerates the label "second step required" (the 403 that selection answers for an enrolled account). The D9 journey signs in in two steps, and its injected database failure moved to the second step, where the session insert now happens; the leak checks are unchanged.

## 7. Run 47699207078 (`db548b0`): the concurrency step

Contracts (106), database (918) and API (2118) tests all passed. The separate `pnpm test:concurrency` step failed in the five two-connection race suites, which create full owner sessions directly in the database: the same cause as in section 4, and the same fix (`giveSecondFactor` before the session, no assertion touched). Both the earlier API failures and these were the rule doing its job.

## 8. Self-review of the whole PR (7 December)

No defect found in the product code. Four rules the notes claimed had no test; each now has one, in its own commit: an expired challenge, refresh after a promotion, the rate limit on password-confirmed enrolment, and an agent token against the endpoints whose audience was widened (also: reset does not skip enrolment). Two statements in the notes were wrong and are corrected: the operator reset is not built, and the old challenge function is not used by the new code. This is the author's own review, not an independent one.

## 9. Locked-out reset and the permission lists (7 December)

On the project lead's decisions (design note, section 11). Look at: `identity.reset_second_factor` (what it refuses, and that no role is granted it); `docs/operations/second-factor-reset.sql` and its procedure; the new audit pair and lock plan. The contract is unchanged. The new test of the permission lists reads the forcing names from the function's source, so it follows the function, not a copy of it.
