# A second sign-in factor for MFI users (TOTP)

**Status:** built on PR #23 (draft); sections 1 to 8 are the design as corrected to what was built, sections 9 to 12 are for the bulk reviewer. Written before the code on 4 December 2026. Decided by the project lead the same day: build it before the pilot (`MVP_SPRINT.md`, gate G4, on `feat/mvp-sprint`). Branch `feat/mvp-merchant-mfa` from `main` (`031e4db`). Security-sensitive: it is reviewed independently before it is relied on, and nothing here is merged or deployed by its author.

**Builds on** ADR-14 D7 (cookies for platform and merchant) and D8 (TOTP, RFC 6238, secret encrypted with AES-256-GCM, 10 hashed recovery codes, a 5-minute challenge with 5 attempts, replay of a time step refused). **ADR-15 T12 said "no agent MFA in P4 (D8 is platform-only)"**: this note extends D8 to the merchant audience only. Agents and customers (bearer) do not change.

## 1. What exists today

`identity.totp_credentials` and `identity.recovery_codes` are per identity. `MfaService` enrols and verifies; `identity.mfa_challenges` holds the password-accepted step but names a **platform** membership only. `SessionService.login` challenges only `audience === 'platform'`; enrolment endpoints are platform-only; `identity.create_session` refuses a full **platform** session without a confirmed factor.

## 2. Who must use it (recommended, recorded; the project lead may change the list)

| Membership | Rule |
|---|---|
| Business **owner** | **must**: forced to enrol at the next sign-in; the session can only enrol until then |
| **Administrator** staff: an active role holding any of `merchant.members.manage`, `merchant.invitations.manage`, `merchant.roles.manage`, `merchant.branches.manage`, `merchant.profile.update`, `merchant.ledger.manage`, `merchant.ledger.post`, `merchant.customers.anonymise`, `merchant.remittances.approve`, `merchant.withdrawals.create`, `merchant.wallet.classify`, `merchant.savings.opening`, `merchant.periods.close` (owner only), `merchant.periods.reopen.confirm` | **must**, the same way. These change who has access, what the books say, or approve money records |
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
2. If the codes are lost too (**pilot only**): the platform operator, with a second person and after checking identity outside the system, runs `docs/operations/second-factor-reset.sql` ([procedure](../operations/SECOND_FACTOR_RESET.md)). In one transaction it calls `identity.reset_second_factor` (owner role only; no API endpoint, no application role), which removes the factor and recovery codes, spends open challenges, ends every session and writes `platform.second_factor_reset`; the next sign-in forces enrolment again. An operator command replaces the manual script before wider rollout.

## 7. Tests (all in GitHub Actions)

An owner cannot get a full session without a code, by login, by business selection, by refresh or by an old session; wrong, replayed and expired codes; challenge attempts and rate limits; recovery code once; enrolment-only session refused everywhere else; password needed to enrol from a full session; promotion to an administrator role takes effect on the next request; another business and another audience unchanged (agents by their own tests, platform and customers by the existing suites, which were not edited for them). Existing suites keep testing what they test: where a fixture signs in an owner, **the fixture gives the owner a second factor** instead of the rule being switched off. Every changed expectation is listed in section 10.

## 8. Not in this slice

SMS or email codes; remembering a device; recovery-code regeneration; a self-service "remove my factor"; agents and customers; removing platform challenges' existing behaviour; consuming outstanding challenges on password reset (a 5-minute window that needs the old password; recorded as a follow-up).

## 9. What changed (read in this order)

- **Migration `20261204000100_merchant_second_factor`**: `second_factor_required` and `second_factor_confirmed` (inner, no grant); `begin_merchant_second_factor` and `take_second_factor_challenge` (the only two new grants, to the app role); one added condition in `create_session` and one in `validate_session`; `mfa_challenges` names exactly one membership; the sessions constraint allows an enrolment-only session for the merchant audience; one audit catalog row. `validate_session` is what `session_authority` and every authority check read, so the rule reaches reads, writes and refresh.
- **Lock guard and grants guard**: both new callable functions are classed with the P3 functions they mirror (`take_…` as a flow in categories 5 and 6, `begin_…` as identity, writing only `mfa_challenges`); the two inner functions are readers; the guards' allowlists were not widened.
- **Migration `20261207000100_second_factor_reset`**: the operator-only reset (section 6) and its audit pair. The script calls a function, not bare statements, because an audit event identifier has one designated writer in the database.
- **API**: `SessionService.login` and `selectMembership`, `MfaService`, one route, the audit catalog entry.
- **Contract**: additive (section 5). **Final** for the web lane as of this note.

**Behaviour changes outside merchants, stated so they are not found by surprise:** confirming an enrolment now ends **every** session of that identity, including a platform administrator's enrolment or a same person's agent mobile session (before, only the session that enrolled). A factor belongs to the identity, so a person enrolled as a merchant is also challenged at platform sign-in with the same factor. `take_mfa_challenge_attempt` keeps its grant so that an API instance still running the old code during a deploy keeps working; the new code no longer calls it.

## 10. Rules and the tests that prove them

API = `apps/api/test/identity/merchant-mfa-api.test.ts`; DB = `packages/db/test/merchant-second-factor.test.ts`.

| Rule | Proved by |
|---|---|
| No full session for an owner or administrator without a factor | DB "who must have a second factor"; API "an owner without a second factor" |
| A session made before the rule, or before a promotion, stops | DB "a full session ends…", "a promotion applies…"; API "loses a session…" and "cannot renew a session…" |
| Enrolment-only session reaches nothing else and never widens | DB first test; API "gets only an enrolment session…", "refreshing the enrolment session…" |
| Enrolled: no session without the code; wrong and replayed codes refused | API "cannot get a session without the code…" |
| 5 attempts, single use, expiry, recovery code once | DB "the merchant challenge"; API "a challenge allows 5 attempts…" |
| Rate limits | API "code attempts are rate limited…", "password guesses at optional enrolment…" |
| Password reset neither removes the factor nor skips enrolment | API "a password reset keeps the factor", "…does not get past enrolment" |
| A full session enrols only with the password | API "may enrol only with the password"; `audit/refusal-paths.test.ts` |
| Tenant separation | DB "nobody can be challenged for another person's membership"; API "several businesses" |
| Agents unchanged and shut out of enrolment | API "other audiences"; DB "agents are unchanged" |
| Platform unchanged | `identity/mfa-api.test.ts`, not edited |
| Locked-out reset: all or nothing, two named people, business accounts only, not callable by the application | `packages/db/test/second-factor-reset.test.ts`, which runs the script file |
| Every merchant permission is decided: forces a factor, or is listed as not forcing | DB "every merchant permission is decided" |
| No secret in a log, response or audit row | `identity/no-secrets-sweep.test.ts`, now including the merchant journeys |

**Existing assertions and expectation lists that changed** (everything else in the fixture changes only gives the identity a factor, or signs in through both steps):

| File | Change | Why |
|---|---|---|
| `db identity-schema` | the refused enrolment-only session is now an agent's, not a merchant's | merchants may now have one, by decision |
| `api sessions-api` | the owner sign-in test asserts two steps (stages `mfa_required` and `auth.mfa_verify`, not `authenticated`); a second test covers the unenrolled owner | the behaviour changed |
| `api audit/coverage` | `auth.login/success` merchant uses a member with no factor; a new case for the owner's challenge | an owner no longer gets a session at the password step |
| `api audit/guards` | writer renamed to `MfaService.newSecret`; new failure pair listed | the writer moved; the pair is new |
| `api authorization-declarations` | 109 to 110 operations | the new endpoint |
| `api isolation-matrix` | the self endpoint list gains `beginTotpEnrollmentWithPassword`; for it, `409 MFA_ALREADY_ENROLLED` is expected instead of success | fixture callers are already enrolled |
| `api invitations-api` | the business assertion reads the second step's answer | the account is an owner |
| `api no-secrets-sweep` | the unexpected-failure filter also tolerates the label "second step required"; business selection picks by name; the D9 injected failure moved to the second step | selection answers 403 for an enrolled account; the session is now inserted at the second step |

## 11. Known gaps (none hidden by a test)

1. **Locked-out owner: manual procedure, pilot only** (project lead's decision, 7 December; section 6). Before wider rollout an operator command replaces the script. The reset is a platform-level event: **the business's own activity record does not show it**. The two names are typed by the operator; the database checks only that they differ.
2. **One release** (project lead's decision, 7 December): API, both migrations and the web screens ship together. With this API deployed and no web screens, **owners and administrators cannot use the web app**.
3. Before the first enrolment, the password (or the email, through a reset) is enough to enrol an authenticator: trust on first use.
4. No recovery-code regeneration; 10 codes and then none.
5. The business's activity record does not show wrong codes or the password step: those events carry no business (as for the platform). Successful verification does.
6. Anyone with the password can use up the identity's code attempts for 15 minutes.
7. `merchant.packages.manage`, `merchant.customers.manage` and `merchant.customers.assign` change things yet do **not** force a factor; the other permissions that do not are reads. The whole list is in the test "every merchant permission is decided", which fails when a new permission is in neither list. The lists are the project lead's to change.
8. A refresh refused because of a promotion has already rotated the token; the session is unusable either way.
9. Outstanding challenges are not consumed on password reset (5 minutes at most).
10. Not tried by hand against a real authenticator app, and the web screens do not exist yet.

Per-increment notes: `docs/mvp/MERCHANT_MFA_REVIEW.md`.
