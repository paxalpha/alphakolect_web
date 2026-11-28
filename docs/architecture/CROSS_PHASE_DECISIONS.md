# Cross-phase decision register, P9 to P15

**Prepared:** 28 November 2026, by the parent session, after the independent reviewer's cross-phase verdict (conditional acceptance: plans may enter formal review; cross-phase architecture not approved; implementation and production not authorized).

**What this is.** The reviewer found real conflicts between the seven plans. Each phase could pass its own review and still produce an incompatible system. This register records one decision per conflict so the seven lanes revise against the same rules instead of seven interpretations.

**Status of every decision below: ADOPTED AS RECOMMENDED, subject to the reviewer's confirmation and the project lead's right to overturn.** The project lead's standing instruction is to take the recommended option and record it. Nothing here authorizes implementation, a merge, a deployment, a provider call or live money.

**Evidence tags.** [V] verified by the parent this session from the repository or GitHub. [R] reviewer's reasoning, taken as given. [U] taken from a lane's report and not re-read.

**Three kinds of ownership (reviewer, adopted as a project rule).** Domain ownership (who defines and implements a capability), integration ownership (who establishes the contract another phase consumes) and operational ownership (who runs, secures, monitors and recovers it). They may belong to different phases; each must be named.

## 1. Ownership principle (project-wide)

| Concern | Owner |
|---|---|
| Business rules | the phase owning the business domain |
| Domain database objects | the phase owning the domain |
| Shared database primitives | their foundational owner (chart of accounts and shared templates: P6) |
| API operation semantics | the phase owning the operation |
| Outbox and delivery infrastructure | P12 |
| Worker runtime, credentials and deployment | P15 |
| Domain event production | the producing domain |
| Settlement and provider-balance semantics | P9 |
| Cross-phase validation | P14 |

A phase that needs a change to something it does not own **submits it to the owner as a reviewed contract change**. It does not edit the owner's object in its own migration.
