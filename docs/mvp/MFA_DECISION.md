# Second factor for business users: pilot gate G4 cannot be met on `main`

**Status: open, for the project lead.** Recorded 4 December 2026.

## What the code does

Read from `main`:

- `apps/api/src/modules/identity/sessions.ts` asks for a second factor only when the audience is `platform`: an enrolled platform administrator gets `mfa_required`, any other gets `mfa_enrollment_required`.
- The enrolment operations (begin and confirm TOTP) are `platform` operations. There is none a business owner or staff member may call.
- A business (`merchant`) sign-in therefore answers `authenticated` or asks for a business choice. It never asks for a second factor.

## What follows

Gate G4 says "administrators use the second factor". **For the owners and staff of a microfinance business, who are this pilot's users, there is no second factor to use.** The web app cannot add one: the rule and the endpoints are the API's. If the API ever answered with a second-factor status, the sign-in screen lets nothing through (tested).

## Choices

| | Choice | Effect |
|---|---|---|
| A | Add a second factor for business users in `apps/api` (rules, enrolment and verification operations, tests, independent review), then the two screens here | G4 can be met. Not a one-week certainty; it is identity code |
| B | The project lead changes G4 for this pilot in writing, with named compensating measures (for example: one machine in a locked room, named accounts, strong unique passwords, screen lock, activity record read daily) | Pilot could start on time with weaker accountability against a stolen password |
| C | Keep G4 as written | The delivery of 11 December is on synthetic data; the pilot starts after A |

**Recommendation of the web session: C, with A planned.** Nothing here decides it, and no real record is to be entered while G4 is unmet and unchanged.

## Platform administrators

This web app has no platform screens, so their existing second factor is not exercised by it.
