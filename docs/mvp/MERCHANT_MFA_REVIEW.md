# Merchant second factor: review notes, one per increment

For the independent reviewer. Local checks are type, lint and format only; every test runs in GitHub Actions on PR #23.

## 1. Contract (`bdeebb5`)

Additive: enrolment and confirm open to merchant cookie sessions; new `POST /v1/auth/mfa/totp/enrollment/password`; `403 PASSWORD_CONFIRMATION_REQUIRED` on enrolment for a full session; `403 MFA_REQUIRED` on business selection. A separate endpoint was chosen over an optional body because the OpenAPI generator marks every declared body as required, which would break the published contract.

## 2. Database (migration `20261204000100_merchant_second_factor`)

Look at: `identity.second_factor_required` (asks `identity.permissions_of`, so no new role or kind rule); `begin_merchant_second_factor` and `take_second_factor_challenge`; the added condition in `create_session` and `validate_session` (both otherwise copied unchanged from `20261025000200_customers_core`); `mfa_challenges` now names exactly one membership; the new audit pair. `take_mfa_challenge_attempt` and `create_mfa_challenge` are kept for the platform.

Guard lists updated with the new functions: lock plan classes, the merchant-scope internal list, the function grants.

## 3. API

Look at: `SessionService.login` and `selectMembership` (the database decides challenge, enrolment-only or full); `MfaService` (password confirmation for a full session; **every session of the identity ends at confirmation**, because none proved the new factor); the challenge cookie on `403 MFA_REQUIRED`.

## 4. First CI run, and the database suites (run 47426800888 on `38909b9`)

Secret scan failed on two fingerprints from the P9 branch (the scan reads every branch): the same two reviewed entries other lanes carry were cherry-picked (`37547a5`), nothing wider. Format, lint and type checks passed; the database suites failed (251 tests in 22 files) because their fixtures sign owners and administrators in without a second factor, which the database now refuses; and the lock guard refused `num_nonnulls` in the new check constraint, which was rewritten without it (the guard's allowlist is unchanged).

**Reviewer, please look at `packages/db/test/support/second-factor.ts`.** The suites that test something else now give the identity a confirmed factor before creating a full merchant session. No assertion was changed or removed. The rule itself has its own suite, `merchant-second-factor.test.ts`.
