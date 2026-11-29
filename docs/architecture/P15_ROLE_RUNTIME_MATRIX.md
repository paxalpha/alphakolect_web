# Role and runtime matrix

**Status:** draft 1, for the independent reviewer. **Owner:** P15, with P9 (cross-phase decisions D-02 and D-07, `CROSS_PHASE_DECISIONS.md` on `feat/p9-paystack` at `3965061`). **Written:** 28 November 2026. **Nothing here is implemented, granted or provisioned.** No lane grants EXECUTE to `alphakolect_worker`, and no lane adds a role, until this matrix is approved (D-07).

**What it is for.** One place that says which job runs in which runtime, which database role each runtime uses, what each role may execute or touch, which credentials each runtime receives, how roles are provisioned per environment, and how each statement is tested, rotated and revoked. P9, P12 and the other lanes revise their grants to it; P14 verifies deployed identities against it.

Marks as in the plan: **[V]** read in the code at the named commit; **[E]** an adopted decision; **[R]** recommendation; **[Q]** open question; **[U]** taken from another lane's plan and not re-read since the cross-phase decisions. The role names other than the four that exist are **not approved**.

## 1. Roles that exist today [V at `7a80448`]

| Role | Purpose | Attributes | Who uses it |
|---|---|---|---|
| `alphakolect_migrator` | owns every schema object; applies migrations | login, no superuser, no BYPASSRLS | the release step; the operator machine for the audit purge |
| `alphakolect_app` | the API | login, NOBYPASSRLS, never an owner; per-table grants; identity tables only through functions | the API |
| `alphakolect_worker` | the background worker | login only; no membership either way; **no table, view or sequence privilege; no create right** (checked by `worker-role.sql`) | the worker |
| `alphakolect_readonly` | reporting and support | login, SELECT by grant and policy; no access to `payments.provider_events` | people and, proposed, the monitor through a counts-only function |

A role that does not exist yet and is under discussion (D-02): a role for the **platform runtime** (mail, notifications, scheduler tasks, document housekeeping). Its name `alphakolect_jobs` was P15's provisional suggestion and is **not approved**; this document uses **`<platform-role>`** until it is.

## 2. Runtimes (D-02: one reviewed image, separately configured and separately identified)

| Runtime | Image target | Database role | Holds credentials for | More than one instance? |
|---|---|---|---|---|
| **API** | `api` | `alphakolect_app` | database (app role); token signing and MFA keys; SMTP only if the API still sends mail directly; Paystack secret key (verification) and webhook signing secret | yes |
| **Payments runtime** | `worker` with the payments duties enabled | `alphakolect_worker` | database (worker role); Paystack secret key; nothing else | **Per workload.** Today (D-01, **temporary**) the *billing* workload is deployed as one instance with stop-then-start releases: a precaution on that one workload, not the architecture. It **ends when P10 shows overlap safety in CI** (claim races, duplicate delivery, retry after an interrupted run, termination mid-process, two attempts on one subscription and period). P9's own tasks are lease-claimed and are not limited this way |
| **Platform runtime** | `worker` with the platform duties enabled | `<platform-role>` [not approved] | database (platform role); SMTP; an object-storage credential if its tasks delete or expire objects | yes, once P12 shows its relay dedupes |
| **Migrate step** | `migrate` | `alphakolect_migrator` | database (migrator); exists only during a release | no |
| **Operator** | a named person's machine | `alphakolect_migrator` for the audit purge (`AUDIT_PURGE.md`) | database (migrator) | no |
| **Monitor** | the monitoring tool | a counts-only function through a narrow role (proposal) | its own token | n/a |

The two worker runtimes are **the same image started with different configuration**: a duty list selects which tasks run, and each process's own configuration schema (plan §5.3) refuses every credential outside its duty list. The image is shared; credentials and privileges are not.

## 3. Jobs by runtime (the registry of duties)

Each lane writes its own rows in `infrastructure/worker-duties.md`; this table is the starting content [V for P9; U for the other lanes].

| Duty | Lane | Runtime | Needs from the database | Needs outside |
|---|---|---|---|---|
| Wallet requests and claims, provider event processing, order sending and lookup, wallet reconciliation | P9 | Payments | the ten `payments.*` functions in §4 | Paystack |
| Billing charges and decisions | P10 | Payments (one instance for now, D-01) | functions P10 proposes; **none granted until this matrix is approved** | Paystack only to pay out; a subscription payment is a book entry |
| Investment maturity posting | P11 | Payments [R: it posts money and needs no provider] | a function P11 proposes | none |
| Outbox relay and delivery, notification expiry, scheduled reminders, retention of terminal outbox rows, orphan document expiry | P12 | Platform | `jobs.*` functions P12 proposes | SMTP, storage |
| Outflow and inflow policy decisions: decide an outflow, settle it, record an inflow (the KYC and limits policy) | P12 (called on P9's payment path, D-04) | **Payments** [U: P12's plan, PR #16 §20; a proposal until P12 and P9 agree the contract] | `kyc.decide_outflow`, `kyc.settle_outflow`, `kyc.record_inflow` [U], and **nothing else of P12's** | none |
| Redaction of finished stored provider events (plan §12) | P15 / P9 area | Payments (the table belongs to `payments`) unless the project lead decides otherwise (Q-L8) | one definer function | none |
| The monthly audit purge | P5 | **Neither.** The operator machine (`AUDIT_PURGE.md`) | migrator | none; P12 owns the reminder logic, P15 only the alert transport (D-10) |

## 4. What each role may execute or touch [V for the existing grants]

**`alphakolect_worker`** may execute exactly these ten functions, from `20261028000200_payments_functions` and `20261119000100_payments_provider_scoped_claims`: `payments.request_wallets`, `claim_wallets`, `record_wallet_created`, `record_wallet_failed`, `claim_events`, `record_event`, `claim_orders`, `record_order`, `reconcile_wallets`, `record_finding`. Nothing else, and no table, view or sequence privilege.

**`alphakolect_app`** (payments only; its identity, tenancy, audit and other-domain grants are listed by the owning phases, not in this first draft): `payments.store_event`, `merchant_wallet`, `list_receipts`, `classify_receipt`, `request_platform_wallet`, `platform_list_wallets`, `platform_list_findings`, `platform_list_unmatched`, `resolve_finding`, `resolve_unmatched`. It has **no** privilege on `provider_events` or any other raw payments table (revoked in `…000100`). It cannot execute the worker's ten.

**`alphakolect_readonly`**: SELECT on `live_wallets`, `provider_transactions`, `receipts`, `payment_orders`, `reconciliation_findings` by policy; **no grant on `provider_events`**.

**`alphakolect_worker`, the additional P12 rows [U]:** P12's plan (PR #16, §20) requires the **payments runtime** to execute three more functions, `kyc.decide_outflow`, `kyc.settle_outflow` and `kyc.record_inflow`, and nothing else of P12's. These are **proposals, not grants**: they come from P12's plan and are not re-read here, no migration may grant them until this matrix is approved (D-07), and the P9/P12 contract of D-04 (what is evaluated, staleness, fail closed when the policy is unavailable) must exist first. If approved, the worker's list in the check becomes the ten payments functions **plus these three**, and no other `kyc.*`, `jobs.*` or other-schema function.

**`<platform-role>`** [proposal]: EXECUTE on the `jobs.*` relay functions P12 names and nothing in `payments` **and none of the three `kyc.*` functions above**; no table privilege; no create right. P12 supplies the list; this document records it when approved.

**The rule every row obeys:** a function is executable by a role only if this document lists it for that role. PUBLIC has no EXECUTE on any function the migrator creates (`database.sql` default privileges) [V].

## 5. Credentials per runtime

| Credential | API | Payments | Platform | Migrate | Operator |
|---|---|---|---|---|---|
| App-role database URL | yes | **no** | **no** | no | no |
| Worker-role database URL | **no** (the API refuses it in production) | yes | **no** | no | no |
| Platform-role database URL | no | no | yes | no | no |
| Migrator URL | no | no | no | yes | yes |
| Token signing and MFA keys | yes | **no** | **no** | no | no |
| Paystack secret key | yes (verification) | yes | **no** | no | no |
| Paystack webhook signing secret | yes | no | no | no | no |
| SMTP credential | yes if the API sends | no | yes | no | no |
| Storage credential | yes (uploads, signed access) | no | only if a platform task needs it | no | no |

A cell marked **no** is a test (plan §13 jobs I2 and I4), not an intention. This table is the allowed-names list of plan §6.3 in prose.

## 6. Provisioning per environment

1. `bootstrap.psql` creates and re-asserts the roles with fresh passwords per environment; the bootstrap strips every membership of `alphakolect_worker` (P9-27) and, when approved, of the platform role by the same rule.
2. Migrations grant functions to roles; they stop if a role is missing.
3. The role check (§7) runs after every bootstrap and migration, in every environment, and after every restore.
4. Each environment has its own passwords, keys and provider keys (plan §7.3). A managed database that cannot run `roles.sql` as written changes this section by a reviewed commit, not on the day.

## 7. The check: reject excess, not only confirm sufficiency (D-07)

**This is required work, not an existing control.** `worker-role.sql` today checks attributes, memberships, table/view/sequence privileges and create rights for the worker [V]. **It does not reject excess function privilege**: it does not list the functions the worker can execute, so an extra EXECUTE grant would pass it (finding HV-6 in the plan). P9's own dependency contract (item 7) says the same [U: stated by the parent, not re-read here]. Until the per-role check below is built and green in CI, **no statement in this document that a role holds only its listed functions is a verified control**; it is the intended state. The revised check, one parameterised script per role:

1. For the role, enumerate every function in every non-system schema whose EXECUTE the role holds (directly or through PUBLIC) and **compare the set to the list in §4**: a missing function is a failure, **an extra function is a failure**.
2. The same attribute, membership, table, sequence and create checks, per role.
3. For `alphakolect_app`, assert it cannot execute any function in the worker's list, and for the worker that it cannot execute the app's.
4. Print no secret; stop with the name of what is wrong.

Test strategy (CI, plan §13 job I3): bootstrap and migrate a clean database; the check passes; then **mutate** (grant one extra function, a PUBLIC execute, a membership, a table privilege, a create right, revoke one required function) and require the check to fail each time with the right reason. P14 verifies a deployed environment's actual grants against this document. Changes to `worker-role.sql` and `roles.sql` are P9-area edits and go to the P9 lane as a reviewed contract change (plan §17).

### 7.1 Negative tests this matrix implies

Each test runs in CI (plan §13 job I3) against a migrated database, as the role named, through `has_function_privilege` **and** by actually calling the function, and expects a refusal (SQLSTATE 42501). The rule is one sentence: **each role is denied every function outside its own row.**

| Role | Must be denied | Why it matters |
|---|---|---|
| `alphakolect_app` | all ten of the worker's `payments.*` functions; the three `kyc.*` functions [U]; every `jobs.*` function [U] | A flaw in the API must not fabricate a confirmed credit, decide a limit or release an outbox row |
| `alphakolect_worker` (payments runtime) | every `alphakolect_app` function in `payments`, identity, tenancy, audit and other schemas; every `jobs.*` function [U]; **every `kyc.*` function except the three listed** [U]; every function in a schema no row names | The strongest runtime role must hold only what it needs |
| `<platform-role>` [not approved] | every `payments.*` function; **all three `kyc.*` functions** [U]; every app function; every function in a schema no row names | The mail and notification runtime must never reach money or policy |
| `alphakolect_readonly` | every function not on its own short list, and every raw table it has no grant on (`provider_events`) | Reporting must not write or read raw provider text |
| PUBLIC | every function the migrator creates | Default privileges (`database.sql`) make EXECUTE opt-in |
| Every role | any create right in any schema or the database; any membership either way; any table, view or sequence privilege not in its row | Existing checks, applied per role |

Two further tests protect the matrix itself: **a function added by a later migration and granted to no row fails the check** (a lane cannot add a grant silently), and **the allowed list in the check is generated from or compared against this document's tables**, so the document and the database cannot drift apart unnoticed. A failed negative test is a finding (plan §21.9) and is never weakened.


## 8. Rotation and revocation

| Event | What happens | Proof |
|---|---|---|
| Routine rotation of one role | `ALTER ROLE … PASSWORD` by the bootstrap; new env file for that runtime only; restart that runtime; no other runtime touched | plan I4 drill |
| Suspected leak of the worker or platform credential | rotate that role first; stop the runtime; run the reconciliation and ledger projection checks; review the audit | plan §7.4 emergency page |
| A runtime is retired | `REVOKE` its functions, `ALTER ROLE … NOLOGIN`, remove its env file and secret entries; the check then expects the role locked | check variant |
| A duty moves from one runtime to another | a reviewed change to §3 and §4 first, then the grants, then the registry, in that order | review |

## 9. Open points

- **Q-L10 (project lead):** the platform role's name, and whether it is approved at all after the matrix review.
- P12 must list the exact `jobs.*` functions and say which role calls each; its plan grants them to `alphakolect_worker`, which D-02 says it must revise.
- Whether the API sends mail directly (today, after commit) or only through the outbox once P12 exists decides whether the API keeps `SMTP_URL`.
- The monitor's counts-only function (plan §9.1 M4, M5) needs its own row once approved.
