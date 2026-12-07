# A second sign-in factor for MFI users (TOTP)

**Status:** built on PR #23 (draft); sections 1 to 8 are the design as corrected to what was built, sections 9 to 12 are for the bulk reviewer. Written before the code on 4 December 2026. Decided by the project lead the same day: build it before the pilot (`MVP_SPRINT.md`, gate G4, on `feat/mvp-sprint`). Branch `feat/mvp-merchant-mfa` from `main` (`031e4db`). Security-sensitive: it is reviewed independently before it is relied on, and nothing here is merged or deployed by its author.

**Builds on** ADR-14 D7 (cookies for platform and merchant) and D8 (TOTP, RFC 6238, secret encrypted with AES-256-GCM, 10 hashed recovery codes, a 5-minute challenge with 5 attempts, replay of a time step refused). **ADR-15 T12 said "no agent MFA in P4 (D8 is platform-only)"**: this note extends D8 to the merchant audience only. Agents and customers (bearer) do not change.

## 1. What exists today

`identity.totp_credentials` and `identity.recovery_codes` are per identity. `MfaService` enrols and verifies; `identity.mfa_challenges` holds the password-accepted step but names a **platform** membership only. `SessionService.login` challenges only `audience === 'platform'`; enrolment endpoints are platform-only; `identity.create_session` refuses a full **platform** session without a confirmed factor.

## 2. Who must use it (recommended, recorded; the project lead may change the list)

| Membership | Rule |
|---|---|
| Business **owner** | **must**: forced to enrol at the next sign-in; the session can only enrol until then |
| **Administrator** staff: an active role holding any of `merchant.members.manage`, `merchant.invitations.manage`, `merchant.roles.manage`, `merchant.branches.manage`, `merchant.profile.update`, `merchant.ledger.manage`, `merchant.ledger.post`, `merchant.customers.anonymise`, `merchant.remittances.approve`, `merchant.withdrawals.create`, `merchant.wallet.classify` | **must**, the same way. These change who has access, what the books say, or approve money records |
| Other staff | **may** enrol; once enrolled they are challenged like anyone else |
| Agents, customers | no change |

The list lives in **one database function** (`identity.second_factor_required`), so the API and the database cannot disagree. It is read on every request, never cached: a promotion to an administrator role takes effect at once.

## 3. Rules, and where each is enforced

| Rule | Database | API |
|---|---|---|
| A required membership gets **no full session** without a confirmed factor | `create_session` refuses; `validate_session` returns nothing for such a full session (covers sessions that existed before, and promotions) | sign-in answers `mfa_enrollment_required` with an **enrolment-only** session (15 minutes) |
| An enrolled identity gets a full merchant session only **after a code** | challenge, attempt count, single use, replay protection: the existing functions, extended to a merchant membership | sign-in and the business-selection step answer with a challenge, never a session |
| An enrolment-only session can do nothing else | `permissions_of` already gives nothing to a non-full scope | `authenticate` already answers `403 MFA_ENROLLMENT_REQUIRED` except on the enrolment, session and sign-out endpoints |
| Optional enrolment from a **full** session needs the password again | | a stolen cookie alone must not be able to enrol the thief's authenticator and lock the owner out |
| Tenant separation | a challenge names one membership; completing it yields a session of that membership only | the usual tests |

## 4. What changes

- **Sign-in (merchant):** after the password and the membership resolution: enrolled → `mfa_required` and the challenge cookie; required and not enrolled → `mfa_enrollment_required` and an enrolment-only session; otherwise as today.
- **Business selection:** after the choice is validated: enrolled → **`403 MFA_REQUIRED`** with the challenge cookie, continue at `/v1/auth/mfa/verify`; required and not enrolled → `200` whose `session.scope` is `mfa_enrollment`; otherwise as today.
- **Enrolment** (`/v1/auth/mfa/totp/enrollment`, `/confirm`): open to platform and merchant cookie sessions. From the enrolment-only session `enrollment` answers directly. From a **full** merchant session it answers `403 PASSWORD_CONFIRMATION_REQUIRED` (or `409 MFA_ALREADY_ENROLLED`); the optional enrolment goes through the separate `/v1/auth/mfa/totp/enrollment/password` with `{ "password": … }`. Confirming ends the current session and starts a full one in the same audience and membership, and returns the 10 recovery codes once.
- **Verify** (`/v1/auth/mfa/verify`): completes a platform or a merchant challenge. Same body, same answer.
- **Recovery codes:** as today (single use). Regeneration is not in this slice.
- **Rate limits:** the existing `mfa` limiter (15 minutes: 30 per address, 10 per identity) on password-confirmed enrolment, confirm and verify; 5 attempts per challenge.
- **Password reset or change:** unchanged: sessions are revoked, **the factor stays**. A reset link alone never removes a second factor.
- **Audit:** the catalog stays closed. `auth.login` (stage `mfa_required` / `mfa_enrollment_required`), `auth.mfa_enrollment_started`, `auth.mfa_enrollment_confirmed`, `auth.mfa_verify` are reused, with the business recorded for merchant sessions; one new pair, `auth.mfa_enrollment_started` / failure (a wrong password at optional enrolment).
- **Permissions:** no new permission. Enrolment is a `self` action.
- **Session lifetimes:** unchanged (merchant full 24 h idle, 14 d; enrolment 15 min).

## 5. The contract for the web (additive only; the breaking-change check must pass)

| Endpoint | Change |
|---|---|
| `POST /v1/auth/login` (`audience: "merchant"`) | no schema change: may now answer `200 {status:"mfa_required"}` or `200 {status:"mfa_enrollment_required", session}` (both already in `LoginResponse`) |
| `POST /v1/auth/login/select` | **new** error `403 MFA_REQUIRED` (challenge cookie set; go to verify). `200` may carry `session.scope: "mfa_enrollment"`: **the web must read the scope**, not only the status |
| `GET /v1/auth/session` | unchanged; `scope` tells an enrolment-only session |
| `POST /v1/auth/mfa/totp/enrollment` | now also merchant cookie sessions, **no body** (unchanged). From the enrolment-only session: `200 TotpEnrollment`. From a full merchant session: new `403 PASSWORD_CONFIRMATION_REQUIRED` (use the next row) or `409 MFA_ALREADY_ENROLLED` |
| `POST /v1/auth/mfa/totp/enrollment/password` | **new**, merchant cookie session, body `{password}`: `200 TotpEnrollment` (no-store); `401 INVALID_CREDENTIALS`, `409 MFA_ALREADY_ENROLLED`, `429`. A separate path because the OpenAPI generator marks every declared body as required, so an optional body would have broken the published contract |
| `POST /v1/auth/mfa/totp/confirm` | now also merchant cookie sessions; body and answer unchanged |
| `POST /v1/auth/mfa/verify` | unchanged; also completes merchant challenges |
| Any other endpoint with an enrolment-only session | `403 MFA_ENROLLMENT_REQUIRED` (existing behaviour) |

**Web flow:** `mfa_enrollment_required` → enrolment screen: call enrollment (no body), show the QR code from `otpauthUri` (and `secret` for manual entry), confirm with a code, **show the 10 recovery codes once and require the user to say they saved them**, then continue with the returned session. `mfa_required` or `403 MFA_REQUIRED` → code screen (code or recovery code). `401 INVALID_OR_EXPIRED_TOKEN` → sign in again.

## 6. A locked-out owner

1. Use a **recovery code** at the code screen (each works once).
2. If the codes are lost too: **there is no supported way back in yet.** The design is an operator command (no API endpoint, no role): after the person is verified outside the system by a written procedure, it removes the factor, revokes every session of the identity and writes an audit event, so the next sign-in forces enrolment again. **It is not built on this branch** (section 11).

## 7. Tests (all in GitHub Actions)

An owner cannot get a full session without a code, by login, by business selection, by refresh or by an old session; wrong, replayed and expired codes; challenge attempts and rate limits; recovery code once; enrolment-only session refused everywhere else; password needed to enrol from a full session; promotion to an administrator role takes effect on the next request; another business and another audience unchanged (agents by their own tests, platform and customers by the existing suites, which were not edited for them). Existing suites keep testing what they test: where a fixture signs in an owner, **the fixture gives the owner a second factor** instead of the rule being switched off. Every changed expectation is listed in section 10.

## 8. Not in this slice

SMS or email codes; remembering a device; recovery-code regeneration; a self-service "remove my factor"; agents and customers; removing platform challenges' existing behaviour; consuming outstanding challenges on password reset (a 5-minute window that needs the old password; recorded as a follow-up).

## 9. Review notes

Each increment adds its note to `docs/mvp/MERCHANT_MFA_REVIEW.md`: what changed, what to look at, what CI showed.
