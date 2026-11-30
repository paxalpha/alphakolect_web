# The tenancy restriction record: compatibility analysis against P4 and P5

**From:** P10 (billing). **For the reviewer's approval** (decisions §8.3, §9.4, CF-19; register §11 at `9e44a16`). **Status:** analysis only; nothing is built; the contract changes K1 to K6 (plan rev 9 §23.13) are approved **separately** after this analysis is.

**Read at** (path and last-change commit in P10's tree): `packages/db/prisma/migrations/20261013000600_assert_authority` (`a68cece`), `…/20261013001100_authority` (`50bcdc8`), `…/20261013000500_session_authority`, `…/20261014000200_containment`, `packages/db/test/support/lock-plan.ts` (`426fc43`). **[V]** unless marked.

## 1. What exists today

| Object | What it does today |
|---|---|
| **`tenancy.assert_authority(session, permission) RETURNS text`** (`…000600`) | Answers inside the caller's transaction whether the session's actor holds the permission **now**. Outcomes: `'ok'`, `'unauthenticated'` (session ended or expired, or its membership or merchant deactivated), `'forbidden'`. A refusal is **returned, never raised**; an uncatalogued permission raises. It is a **nested function that waits for nothing** (L6): it re-asserts the rows that carry the authority (the merchant, the actor's membership, a staff actor's role) with `FOR SHARE NOWAIT`, then re-reads. The decision is **`identity.permissions_of`**, "the same as the API's resolver". Not executable by the app; only definer functions call it |
| **Its callers** | **49 call sites** across the migrations, **every one written `assert_authority(...) <> 'ok'`**: anything other than `ok` is a refusal. No call site tests for `'forbidden'` specifically |
| **`identity.permissions_of(audience, scope, kind, membership, merchant, role)`** (`…000500`, replaced in `20261014000200_containment`) | Returns the permission set; the single place where a role's permissions become a decision |
| **`tenancy.set_merchant_status(session, merchant, action, reason, …)`** (`…001100`, line 350) | **A platform actor's** `deactivate` or `reactivate` of a business. Footprint `A1:S, 2:NKU, 6:S` (the actor's platform membership, the merchant, the owner's identity). Calls `assert_authority(session, 'platform.merchants.lifecycle')`. Changes `tenancy.merchants.status` between `pending_verification`, `active` and `deactivated`, with the reason, and writes an audit event. **It has no concept of a billing restriction and is not the suspension function.** A deactivated merchant ends its sessions: `assert_authority` then returns `unauthenticated` |
| **The API's resolver** | Calls the same `permissions_of`, so the API and the database agree on a permission |
| **The lock guard** (`lock-plan.ts`, `lock-order-guard`) | Pins each function's footprint; `assert_authority` is a nested function that waits for nothing |

## 2. What P10 changes, and what it does not

| # | Change | What stays exactly as it is |
|---|---|---|
| K1 | A new **table of restriction records** in the tenancy domain (type, scope, status, times, issuing authority, `suspension_seq`; row-level security; category 23) | `tenancy.merchants` and its `status` values are **untouched**: a restriction is not a merchant status, and deactivation keeps its own causes, people and way back |
| K2, K3 | Two writers, **`tenancy.apply_restriction`** and **`tenancy.lift_restriction`**, definer functions, callable only by an issuing authority's own definer function (billing's) | `set_merchant_status` is not changed by them |
| K4 | **`assert_authority` gains one input:** it asks "is this operation's category blocked by an active restriction on the session's merchant?" **before it answers `ok`**, and returns a **new outcome, `'restricted'`**, instead of `ok`. Signature and return type (`text`) are unchanged | `unauthenticated` and `forbidden` keep their meaning and precedence: **deactivation (unauthenticated) first, then lack of the permission (forbidden), then a restriction (restricted)**. Its locks, its NOWAIT re-assertion and its footprint are unchanged; the restriction is **read without a row lock**, as the plan's P10-4 and TA-12 already accept (a request that has passed the check completes; the next sees the change) |
| K5 | The **permission catalog gains a category** per permission (the S-categories of `SUSPENSION_SEMANTICS.md`), which is how a restriction's scope applies to a permission | The catalog's identifiers and descriptions, and the descriptions test, stay; the new column defaults to the blocked categories (**fail closed**) |
| K6 | `identity.verify_email` and `tenancy.set_merchant_status` each gain billing-row work (row creation; lifecycle history and a mirror flag) | their existing outcomes, audit events and authority checks |

**Callers need no change.** All 49 call sites already refuse on anything but `ok`, so `'restricted'` is refused by every existing caller **without editing a single one**: this is the compatibility argument, and it is **verified by a test** that scans every call site for the `<> 'ok'` form and fails on any other. An operation that wants to tell the user *why* (402 and the amount owed) maps `'restricted'` itself at the API layer.

## 3. Why this is not a second authorization system

1. **One decision function.** The only place that turns a session and an operation into `ok`, a refusal or `restricted` remains `assert_authority`, which delegates the permission part to `permissions_of` and now the restriction part to **one read function, `tenancy.is_category_blocked(merchant, category)`**. The API's resolver and the database call the same two.
2. **No domain reads a restriction directly, and none reads billing's state for authorization.** P14's check (register §9.4) is made enforceable by a guard test: **no function outside the tenancy and identity schemas selects from the restriction table or from `billing.merchant_billing` for an authorization purpose**; the writers' grants allow only the issuing authority's functions.
3. **Jobs** (which have no session) use the same read function by category, at the start of a job and at each step boundary, instead of inventing their own check. That is a second *call shape* of the same decision, not a second decision: stated so the reviewer can reject it.
4. **Billing's own `suspended` state is the cause, not the decision.** It is changed in the transaction that applies the restriction and a consistency check lists any disagreement; authorization never reads it.
5. **Nothing is added to the API-side checks that the database does not also enforce**, so the API cannot be bypassed (ADR-16).

## 4. Tests that prove authorization still has one decision point

| Test | Asserts |
|---|---|
| Call-site scan | all `assert_authority` call sites use `<> 'ok'` (49 today); a new call site in any other form fails |
| Precedence | a deactivated merchant gives `unauthenticated`; a valid session without the permission gives `forbidden` even under a restriction; the permission held and the category blocked gives `restricted`; held and not blocked gives `ok` |
| Fail closed | a permission with no category, and a category added later, are blocked under a restriction |
| One reader | the guard test of §3.2: no direct reads of the restriction table or billing state outside tenancy and identity |
| API and database agree | for every operation in the registry, the API resolver and `assert_authority` return the same decision under no restriction, an active billing restriction, and a lifted one |
| Bypass | a blocked operation called directly in the database with the API's check skipped is refused |
| Race | a restriction raised while a request is between its authority check and its write: the request completes, and the next one is refused (TA-12) |
| Lock guard | `assert_authority`'s footprint is unchanged; the apply and lift functions' footprints are pinned (category 23 last, then the outbox at 27) |
| Existing suites | `enforcement`, `session-authority`, `containment`, `merchant-lifecycle`, `privileged-functions`, `function-grants`, `permission-descriptions` pass **extended, never loosened** |

## 5. What the reviewer is asked to approve

1. **This analysis** as the basis of the restriction design.
2. Then, **separately**, each contract change K1 to K6 when its migration is written (plan rev 9 §23.13).
3. In particular the two points that go beyond a data change: the **new outcome `'restricted'`** (K4) and the **second call shape for jobs** (§3.3).

**Not asked:** any change to `set_merchant_status`'s status values or to who may deactivate a business.

## 6. The exact contract (X-11; plan rev 9 §23.15)

The phrase "gains one input" in §2 meant **data read inside the function, not an argument**. Stated exactly:

- `tenancy.assert_authority(p_session_id uuid, p_permission text) RETURNS text` keeps **the same signature**. **No overload and no default argument is added.** It reads the permission's operation category (the catalog column of K5) and the merchant's active restrictions (K1) internally.
- It returns `'ok'`, `'unauthenticated'`, `'forbidden'` and the new `'restricted'`.
- **Jobs** call a separate `tenancy.is_category_blocked(p_merchant_id uuid, p_category text) RETURNS boolean` (`STABLE`, definer, no `PUBLIC`), which `assert_authority` also calls, so the decision logic exists once.
- **The 49 call sites** each test `<> 'ok'` and refuse `'restricted'` unedited; the scan test of §4 enforces the form.
- **The race:** a request that passed its check before a restriction committed completes (TA-12); one whose write function re-checks after the commit is refused; the next request is refused. Nothing waits on the restriction row.

## 7. Register §15: the state row and the S5 lock

- **K1 is two tables:** `tenancy.restrictions` (the records) and **`tenancy.restriction_state`** (one row per merchant: `version`, `blocked_categories`), created with the merchant and backfilled. `identity.signup_merchant_owner` is added to K6's list for that.
- **`assert_authority` and `is_category_blocked` read `restriction_state` without a lock**, as §6 says: this is the admission check. The decision logic is still in one place.
- **A new interaction:** an S5 money-moving operation takes `FOR SHARE` on its merchant's state row (category 23), after its own locks and before the outbox (27); apply and lift take it `FOR NO KEY UPDATE`. **Authorization still has one decision point**: the lock does not decide, it makes the decision stay true until the operation commits. The reader of the state row remains the one tenancy function; no domain reads it directly except through that function plus the share lock on the same row.
- **Added tests** (plan rev 9 §23.17): both orders of suspension against an in-flight S5 operation, lift against S5, `assert_authority` not waiting on the lock, the footprints, and a regression test that fails if the share lock is removed.
