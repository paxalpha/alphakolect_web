# Cross-phase review package, P9 to P15

**Prepared:** 29 November 2026, by the parent session, for the independent reviewer. **Companion to** `CROSS_PHASE_DECISIONS.md` (the decisions and the reasoning) in this directory.
**It authorizes nothing:** no implementation, no merge of any PR, no D2a, D2b or D2c, no provider call, no real money, no deployment, no credential or DNS change. It is a request for an evidence-based verdict on the seven exact heads below.

**Four kinds of evidence, never mixed.** (1) *Plan and documentation*: what a lane intends. (2) *Cross-lane contract*: whether another lane may safely depend on that intention. (3) *Executable tests*: whether a behaviour is demonstrated. (4) *CI result*: whether the revision passes its configured checks. Every head below is documents only, so a green CI proves the build was not broken and **nothing about any design**.

**Honest limits of this package.** The parent read the cross-phase sections, the new contracts and the registers in full; it did **not** read every hostile-validation row or test body, and no control has been built. Statements marked **[V]** were read from the branches or GitHub on 29 November 2026; **[U]** are taken from a lane's own report.

## 1. The seven heads reviewed (read from GitHub, 29 November 2026 **[V]**)

| PR | Lane | Exact head | Base | CI on that exact head |
|---|---|---|---|---|
| #13 | P9 payments | `ae3e7cf35b4219171385ef76cc0070478e022119` (at the time of reading; this file is a later commit on the same branch) | `main` | 3 of 3 green |
| #14 | P10 billing | `3cec97d1eeb227aad7d3b8ff3ad28ae662326a3e` | `feat/p9-paystack` | 3 of 3 green |
| #15 | P11 loans and investments | `89b29b8aeb387ba95ed4ca393975ecf1cd51905f` | `main` | 3 of 3 green |
| #16 | P12 platform services | `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392` | `main` | 3 of 3 green, **after a re-run** (see section 3) |
| #17 | P13 frontend | `397b3cb8be1fc43ee5afd5ffde54becdf84bd3a9` | `main` | 3 of 3 green |
| #18 | P14 validation | `8ce7f8beb8365dec5500d030f5333b97a68545a3` | `main` | 3 of 3 green |
| #19 | P15 infrastructure | `67f2e96e601c396701d8806c2ad61e5354ba1e5a` | `feat/p9-paystack` | 3 of 3 green |

All seven are draft. **The branch topology is a review requirement, not administration.** P10 and P15 inherit P9's code; P11, P12, P13 and P14 are cut from `main` (`031e4db`), which still holds the TransactPay-era P9, and do not. The plans cannot be approved and merged in an arbitrary order; each dependency must exist on the base where its dependent runs. P9's baseline: `7a80448` **is an ancestor** of P9's head, 28 commits earlier, and the commits between change documents only **[V]**; the current head, not the historical one, is the review target.

## 2. Integration dependency the reviewer is asked to rule on first (CF-04)

P10 creates `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date` (`STABLE`) and `util.wat_midnight(p_date date) RETURNS timestamptz` (`IMMUTABLE`) in **its first migration**, before any billing table (P10 plan section 23.12) **[V]**. P11 and P12 cite those names as implementation-required dependencies (class b) **[V]**. But **P11 and P12 are cut from `main`, where the functions do not exist**. A dependency written in a plan does not exist on another branch.

**Questions for the reviewer.** Does any P11 or P12 migration or runtime code call the functions? Does the integration plan guarantee P10's migration is applied first, and does the migration runner order it so? Can P11 and P12 be validated alone, and what do they use meanwhile? Does a clean installation from the intended integration base work? The same question applies to every shared object that crosses a branch base: schemas, tables, functions, types, triggers, grants, ledger primitives and event registries. For each, the reviewer is asked to name the owning phase, the exact source revision, the migration that introduces it, and the order that makes it available. **The parent's proposal** (not decided): the parent-owned integration branch (decision D-11), created only when the first implementation units exist, merges heads in dependency order and records every integrated SHA; until then P11 and P12 plan against the cited names and declare the dependency, and neither writes an inline time-zone expression.

## 3. Open findings and what each blocks

| ID | Finding | Status | Blocks |
|---|---|---|---|
| CF-01 | **Event contract (P10 producer, P12 registry).** Names now match: P12 uses `billing.subscription.suspended.v1` and `.restored.v1`. The rest of the contract (payload fields and types, event id **and separate** deduplication key, delivery and retry, retention, version handling, out-of-order, relay restart, restored outbox) is not yet compared field by field | partially resolved | the notification contract only |
| CF-02 | **KYC functions in the role matrix.** `kyc.decide_outflow`, `kyc.settle_outflow`, `kyc.record_inflow` are named in P15's matrix. Not yet read: each function's purpose, caller, privilege rationale, security context, forbidden privileges, negative tests | names resolved, privileges unverified | P12 and P15 role design |
| CF-03 | **Intermittent test failure P-25, root cause unconfirmed.** `apps/api/test/locks/transaction-classes.test.ts` fails at `packages/db/test/support/lock-analysis.ts:452` (`TypeError`, a function definition read as null). Occurrence 1: PR #16, run 46228214842, attempt 1, head `f2f28b5`. Occurrence 2: PR #16, run 46232889157, attempt 1, head `1c1d6dfc9b`; both passed on re-run. No occurrence seen on the other six PRs. The concentration is an observation, not a cause; the suspected shared-database interference is **unconfirmed**. Logged by P14 as recurring | open | evidence value of the lock-analysis test |
| CF-04 | The WAT functions on a branch that lacks them (section 2) | integration decision required | P11 and P12 migration design |
| CF-05 | **Lock categories.** P12 claims 22 to 27 and lists the transactions that take 22; existing categories are 18 payments, 19 billing, 20 and 21 P11. Nothing shows the real lock-order guard accepts them; the guard check is a pre-build step in P12's plan | claimed, not demonstrated | P12 build |
| CF-06 | **Restriction enforcement.** One authoritative restriction record in the tenancy domain (O-1, provisional). Each lane must still classify and enforce each operation, with a test that the restriction is checked before any state change | direction only | per-lane operations |
| CF-07 | **May a subscription draw on money that has not settled?** A product and accounting decision. P9 gives options and a recommendation (against the ledger share only), **not adopted**. Open questions: does the ledger share mean confirmed entitlement or settled funds; effect if the deposit is reversed or never settles; double use of the same value; reconciliation of pending against committed | unresolved | only the affected funding behaviour |
| CF-08 | **Account 1100 and P9-35.** Defined provisionally, single account, worked entries reported consistent (arithmetic only); settlement and reconciliation behaviour **unresolved and unbuilt** | provisional | P10 postings to or reliance on 1100 only |
| CF-09 | **Least-privilege check.** Rejection of excess function privilege is **designed, not implemented**; P9's current check does not do it | not implemented | any claim that roles are least-privilege |
| CF-10 | **Frontend contracts (P13).** No new conflict reported, none verified: operation names, error codes, restriction presentation, KYC states, pending against settled against confirmed, duplicate submission | unverified | P13 contract review |
| CF-11 | **Owner decisions.** S11 (notices, support, identity review for a billing-restricted business) is out of force until the owner answers P10's form; the original Q13 scope is preserved. **Q4, the loan charge (P11),** is unresolved: the owner's marked option contradicts the sign-off that all suggestions are accepted; it returns to the owner, nobody chooses | open | the affected rule only |
| CF-12 | **Validation coverage (P14).** Whether its hostile rows exercise the real cross-phase contracts; each row should be classed: implemented and demonstrated, implemented not demonstrated, designed not implemented, open or deferred | unverified | P14 sign-off |

## 4. Decisions taken by the parent under the standing instruction to adopt the recommended option

Recorded in `CROSS_PHASE_DECISIONS.md`; each is **provisional until the reviewer confirms it**, and the project lead may overturn any: D-01 concurrency proved per job and operation (no universal single-worker rule); D-02 one worker image, separate workload identities (the platform role's name stays **unapproved**); D-03 P10 owns billing event meaning, P12 the registry, outbox and delivery, P15 the runtime; D-04 P9 solely owns the payment-order and credit path; D-05 explicit classification, fail closed, the extension never means "permitted"; D-06 P6 owns the chart and shared templates; D-07 one role and privilege matrix first, then grants; D-08 account 1100 stays single and provisional; D-09 one backend money implementation (owner confirmed by P14's inventory); D-10 safe at-least-once with durable deduplication, no blind replay; D-11 a parent-owned integration branch later; O-1 one restriction record in tenancy, built by the P10 lane by forward migration; O-2 P9 owns external provider credits and payouts only; O-3 as D-08; O-4 the ancestry check; X-1 lock categories; X-2 one WAT calendar function owned by P10; X-3 explicit classification in P11.

## 5. What the parent asks the reviewer to return

An evidence-based verdict on the seven exact heads, not another documentation round. For every finding: ID; affected PR and exact SHA; document section or code location; evidence examined; why it matters; required correction or decision; responsible lane; whether it blocks the whole phase or one operation; the condition for closure. Classify each section as **A approved**, **B approved with conditions** (name the prerequisite, owner decision, migration order or gate), **C corrections required**, or **D not demonstrated** (described but with no implementation or test evidence).

**Scoping the blocks.** The unsettled-subscription decision blocks the affected funding behaviour, not every P10 task. Q4 blocks the loan-charge design, not all of P11. The unresolved owner decisions are not turned into engineering assumptions by anyone.

**Please read, not assume:** the hostile-validation rows and test bodies in all seven lanes (a row is a proposed scenario until an executable test shows the rejection or invariant, and a test that cannot fail when the control is removed proves nothing); the per-function privilege rationale in P15's matrix; P12's categories against the real lock-order guard; the event contract field by field. **A fresh search for conflicts beyond this register is requested:** schemas, migrations, ownership and grants; shared ledger primitives and money calculations; worker identity, concurrency and runtime; API contracts and operation names; event production, consumption and deduplication; restrictions, KYC and account limits; deployment assumptions, secrets and recovery; P14's coverage against what each lane promises.

**Nothing in the verdict implies** implementation approval, a merge, D2 authorization, real-money readiness or production release.
