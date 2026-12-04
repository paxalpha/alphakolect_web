# Merchant second factor: review notes, one per increment

For the independent reviewer. Local checks are type, lint and format only; every test runs in GitHub Actions on PR #23.

## 1. Contract (`bdeebb5`)

Additive: enrolment and confirm open to merchant cookie sessions; new `POST /v1/auth/mfa/totp/enrollment/password`; `403 PASSWORD_CONFIRMATION_REQUIRED` on enrolment for a full session; `403 MFA_REQUIRED` on business selection. A separate endpoint was chosen over an optional body because the OpenAPI generator marks every declared body as required, which would break the published contract.

## 2. Database (migration `20261204000100_merchant_second_factor`)

Look at: `identity.second_factor_required` (asks `identity.permissions_of`, so no new role or kind rule); `begin_merchant_second_factor` and `take_second_factor_challenge`; the added condition in `create_session` and `validate_session` (both otherwise copied unchanged from `20261025000200_customers_core`); `mfa_challenges` now names exactly one membership; the new audit pair. `take_mfa_challenge_attempt` and `create_mfa_challenge` are kept for the platform.

Guard lists updated with the new functions: lock plan classes, the merchant-scope internal list, the function grants.

## 3. API

Look at: `SessionService.login` and `selectMembership` (the database decides challenge, enrolment-only or full); `MfaService` (password confirmation for a full session; **every session of the identity ends at confirmation**, because none proved the new factor); the challenge cookie on `403 MFA_REQUIRED`.
