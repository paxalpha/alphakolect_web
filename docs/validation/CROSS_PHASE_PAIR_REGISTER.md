# Cross-phase hostile register, organised by boundary and shared state

**Status:** revision for the reviewer's cross-phase review. **Supersedes the ordering (not the content) of §6 of
`HOSTILE_VALIDATION_STRATEGY.md`:** that file keeps the scenario text H-01 to H-24; this file is the **index by boundary pair**,
adds the scenarios the pairs required (H-25 to H-32), and applies the **high-risk standard** to every high-risk row.
**Decisions applied:** `CROSS_PHASE_DECISIONS.md` D-01 to D-11 (read at `origin/feat/p9-paystack` `39650617330041e53b1571b3a276e131dd1a58c8`;
they are "adopted as recommended, subject to the reviewer"). **No code, no test, no run.** Findings go to the owning phase; P14 fixes none.

## 1. Pins used in this file

| Ref | SHA | Used for |
|---|---|---|
| `main` | `031e4db138c6955d16a17b27998c5dc54a26eb10` | Every "existing control" cited |
| `feat/p9-paystack` | `39650617330041e53b1571b3a276e131dd1a58c8` | D-01 to D-11 text; `worker-role.sql`, `roles.sql` as read |
| P9 Paystack content relied on elsewhere | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` | Plan §16 (earlier pin; the branch has since moved to `3965061`, so plan §6 is stale and is re-pinned below) |
| P10 | `ee42e1d7b7ac629bde6c13a0d86dae0339645a2b` | **Stale**: the cross-phase register says P10's head is now `a87efbf`; P14 has not read that head and re-pins only to a head the reviewer has seen (decisions §5) |

## 2. The high-risk standard

Every high-risk row (severity High or Critical) states five things. A row missing any is incomplete, not "lower risk".

| Field | Meaning |
|---|---|
| **Trigger** | The event or action that starts the failure |
| **Path** | The route through components the failure takes, naming the phases it crosses |
| **Invariant** | The sentence that must stay true, in terms a test can check |
| **Evidence at exact SHA** | The test(s) that exist today (file, title, `main` `031e4db` unless stated), or "none"; the combined test, once written, is added with the SHA and CI run id |
| **Fails if the control is removed?** | Whether the test is known to fail when the control is broken. For an existing single-phase test: the owner's claim of mutation-checking (P3 to P5 record counts), **not re-verified by P14**. For a combined test: designed to, and proven only by a deliberate break run in CI (a throwaway sabotage job, never merged) before the row is called evidenced |

A test that passes without its control is worthless, so a combined test is not accepted into the evidence until its sabotage run
has been seen to fail (closure gate G-8 extended).

## 3. Pair coverage: every pair the reviewer named

| Pair | Boundary and shared state | Scenario | Status |
|---|---|---|---|
| P9-P10 | Payment state changing while billing runs: wallet balance, settlement, reversals | H-01 | defined; high-risk table §5 |
| P10-P12 | Billing retry and event registry; durable dedup | H-02 | defined; extended by D-03 |
| P9-P11 | Loan disbursement while payouts are off | H-03 | defined |
| P9-P15 | A worker started with inconsistent credentials or grants | H-04 + **H-25** | H-25 new: wrong role, extra grant, wrong runtime mapping |
| P12-P15 | Outbox restore replaying mail | **H-26** | new (D-10) |
| P11-P6, P10-P6 | Wrong or missing chart entry or posting template | **H-27** | new (D-06) |
| P13-P9 | A stale contract: client built on an old spec, a UI state not matching payment state | **H-28** | new |
| P13-P12 | An unknown KYC state shown or acted on | **H-29** | new |
| P10-P15 | Two billing workers claiming conflicting jobs | **H-30** | new (D-01) |
| P9-P14 | Duplicate or out-of-order provider events, driven by P14's own hostile harness | **H-31** | new |
| P12-P14 | Cross-business document access | H-16 + **H-32** | H-32 new: combined paths (signed URL, outbox attachment, support ticket) |
| P5-P15 | Tenant boundary consistency between CI and the deployed runtime | **H-33** | new |

Pairs from the earlier register that remain (not re-listed in full): H-05 (P10-P13 suspension), H-06 (P10-P8), H-07 (P9-P10
settlement), H-08 (P9-P15 old provider), H-09 (matrices over new endpoints), H-10 (P7-P12-P11 anonymisation), H-11 (idempotency),
H-12 (P10-P6 two ledgers), H-13 (P5-all audit), H-14 to H-24 as written.

### The new scenarios (full 12-field form)

**H-25 A worker starts with credentials or grants that do not match the matrix** (F, B)
- **Asset:** payment orders, provider key, outbox. **Actor:** an operator error, or an attacker who obtains one runtime.
- **Entry / preconditions:** D-02: one image, runtimes with separate identities (payments, platform); the role matrix of D-07 does not exist yet.
- **Scenario:** the payments runtime is given the platform role (or the reverse); a role gains an extra `EXECUTE` through a later
  migration; a lane grants to `alphakolect_worker` before the matrix; a stale role keeps a dropped function's privilege; the API
  is given the worker's connection string.
- **Expected control:** the matrix is the single source; a three-way check (matrix, migrations, live catalog) rejects *excess* and
  *missing* privilege per role (D-07).
- **Failure behaviour:** the runtime refuses to start, or the check fails the pipeline, naming the difference; never a silent grant.
- **Test strategy:** §7 (deployed-identity check): CI against a freshly bootstrapped database; a mutation adds one `EXECUTE`, one
  membership, one table privilege: each must fail the check. **PROD (open):** the same read-only check run by an operator in each real environment.
- **Evidence at SHA:** `worker-role.sql` and `worker-role.test.ts` at `3965061` cover the worker's attributes, memberships, table
  privileges and create rights, **not** function `EXECUTE` and **not** other roles (read from the file's header and checks). Combined: none.
- **Owner phase:** P15 (matrix, runtime mapping), each domain phase (its grants), P9 (worker role). **Sev / Lik:** Critical (a runtime that can do what it must not) / Medium (three lanes will touch grants in parallel).

**H-26 A restored outbox replays mail (F, H, G)**
- **Asset:** customers' inboxes; trust; personal data in message bodies. **Actor:** none (a recovery), or an attacker forcing a restore-like replay.
- **Preconditions:** P12 outbox with delivery state; P15 restores a database to a point before messages were marked sent.
- **Scenario:** pending rows are re-sent after restore: hundreds of "your account is suspended" or reset-link emails, including links that should be dead.
- **Expected control:** at-least-once with durable deduplication keyed by event identity and a recorded delivery marker that survives the restore procedure (D-10); the restore procedure quarantines pending rows and reconciles with the mail provider's sent log before releasing.
- **Failure behaviour:** a duplicate within the dedup window is dropped; outside it, tolerated for non-sensitive kinds and **never** for single-use links (tokens are re-checked at send time and refused if used or expired).
- **Test strategy:** in CI, dump and restore into a scratch database with a fake mail sink that remembers what it received; run the relay: no repeated sensitive message; property: sink count per event ≤ 1 for link-bearing kinds.
- **Evidence at SHA:** none (P12 unbuilt). **Owner:** P12 (dedup), P15 (procedure). **Sev / Lik:** High / Medium.

**H-27 A wrong or missing chart entry or posting template (D)**
- **Asset:** the books of every business and the platform. **Actor:** a lane's migration; none needed.
- **Entry / preconditions:** D-06: P10 and P11 add accounts and templates (VAT, payout fees, loan lines) to P6's chart by forward migration.
- **Scenario:** a template posts to an account that does not exist for a business created before the migration; a duplicate code; a debit/credit direction reversed; a reversal template missing; two lanes add the same account; a business opened before the migration lacks the new account and the first posting fails mid-journey.
- **Expected control:** chart and templates are P6-owned; additions reviewed against D-06's checklist; accounts for existing ledgers are created by the same migration (or lazily and atomically); a posting whose account is missing fails whole.
- **Failure behaviour:** the event is refused and recorded, never half-posted or posted to a fallback account.
- **Test strategy:** property: for every template, post and reverse on (a) a ledger opened before and (b) one opened after each lane's migration; sums to zero, trial balance balances; negative: template pointing at a missing account; uniqueness and direction checks over the whole template table; apply the lanes' migrations in the order the parent fixes (a different order must fail).
- **Evidence at SHA:** `ledger.test.ts`, `ledger-invariants.test.ts` (balanced entries, reversal) on `main`; the template table is in `20261023000100_ledger_core`; combined: none. **Owner:** P6 (chart, templates), P10 and P11 (their additions). **Sev / Lik:** High / Medium.

**H-28 A stale contract between the client and payments (E, B)**
- **Asset:** a user's view of money; an action based on it. **Actor:** a user with an old client; none needed.
- **Preconditions:** P13 builds against a generated client; P9's payment and wallet states change (pending, failed, unknown, settled).
- **Scenario:** the client shows "paid" for an order whose state is "unknown"; an old build sends a request the API now refuses and retries it; a screen treats a 202 as completion; a UI action posts an amount the API should have computed (D-09).
- **Expected control:** the API is the only source of state; the contract is versioned and breaking changes are blocked (oasdiff); unknown states render as unknown; the client never supplies a trusted amount for posting.
- **Failure behaviour:** unknown enum value ⇒ a neutral state, no action offered.
- **Test strategy:** contract: feed the generated client every state including one it does not know; Playwright for each state mapping; spec drift and breaking-change check on the union of lanes.
- **Evidence at SHA:** `client-roundtrip.test.ts`, `contract-conformance.test.ts` and the CI oasdiff job on `main`; UI: none (P13 unbuilt). **Owner:** P13 (mapping), P9 (state contract). **Sev / Lik:** Medium-High / Medium.

**H-29 An unknown or stale KYC state (B, D)**
- **Asset:** limits enforced on money movement. **Actor:** a business; none needed.
- **Preconditions:** D-04: P12 owns the policy, P9 enforces in the backend operation; the policy can be stale or unavailable.
- **Scenario:** KYC status changes (downgrade, expiry, pending review) while a payment order is being created; the policy service is unreachable and the order is allowed; the UI shows an upgraded tier that the backend has not applied.
- **Expected control:** fail closed when the policy is unavailable or the state unknown; the check and the order happen in one transaction against current state; the UI reads state from the API.
- **Failure behaviour:** refusal with a documented code; audited.
- **Test strategy:** state-transition: tier × operation × {known, unknown, unavailable}; concurrency: downgrade racing order creation; negative: client claims a tier.
- **Evidence at SHA:** none (P12 unbuilt; the contract is not yet defined). **Owner:** P12 (policy), P9 (hook), P13 (display). **Sev / Lik:** High / Medium.

**H-30 Two billing workers claim conflicting jobs (C, D)**
- **Asset:** a business's wallet; the Platform ledger. **Actor:** none (a deploy overlap), or a restart storm.
- **Preconditions:** D-01: no universal single-worker rule; P10 must prove overlap safety; P15 may run billing as one instance with stop-then-start releases as a precaution.
- **Scenario:** during a rolling release two instances run; both claim the same subscription and period, or each takes a different job that touches the same wallet; one dies mid-posting; a retry follows an interrupted run.
- **Expected control:** atomic claim; lease with expiry; one logical result per (subscription, period); the charge is one atomic posting in two ledgers; sufficiency check inside the wallet lock.
- **Failure behaviour:** the second claimant gets nothing or is refused at posting; an interrupted run is retried without a second charge.
- **Test strategy:** the D-01 list asserted against database state: different workers on different jobs; two on one job; duplicate delivery; kill mid-process; two attempts same period; rollback and recovery. The precaution (one instance) is **not** accepted as proof.
- **Evidence at SHA:** P9's claim and lease tests (`payments-races.test.ts`, `worker.test.ts`, as cited in P9 §16) for payments only; billing: none. **Owner:** P10 (idempotency), P9 (claim), P15 (runtime). **Sev / Lik:** Critical (double charge) / Medium.

**H-31 Duplicate and out-of-order provider events, driven by P14's own harness (E, C, D)**
- **Asset:** wallet credits and orders. **Actor:** the provider (retries, reordering), or a forger.
- **Scenario:** the same `charge.success` twice, concurrently and a day apart; a reversal before its credit; a transfer-success after a failure; an event for a wallet not yet activated; one with a different amount or currency than the confirmation; an event after restore (H-24); events of two providers interleaved.
- **Expected control:** unique provider reference; confirm-with-provider before credit; the credit is one posting; ordering irrelevant by state-machine design; unmatched money never credited automatically.
- **Failure behaviour:** the second is a no-op, the out-of-order one waits or raises a finding; no balance changes except by the first valid one.
- **Test strategy:** P14's harness generates permutations of an event stream (property-based) against the fake provider and the worker as a child process; invariant check after each; the Paystack variant uses the signed-notification fixtures from P9's tests, never a real call.
- **Evidence at SHA:** `payments.test.ts` "provider events (TA-8; the forged and the replayed)", `payments-races.test.ts` (P9 single sequences); permutation harness: none. **Owner:** P9 (controls), P14 (the independent harness). **Sev / Lik:** Critical / Medium.

**H-32 Cross-business document access through combined paths (B, G)**
- **Asset:** KYC and loan documents, ticket attachments. **Actor:** another business, platform staff without the grant, a former member.
- **Scenario:** a signed URL issued to one tenant works for another; an outbox message carries an attachment link that outlives the member's deactivation; a support ticket links a document of another business; a platform viewer fetches by guessing a storage key; a document survives anonymisation (H-10).
- **Expected control:** keys unguessable; signed URLs short-lived and bound to tenant and actor; access re-checked at fetch; storage private.
- **Failure behaviour:** 404 identical to a missing object; audited.
- **Test strategy:** tenant × path matrix on every endpoint or message that yields a document reference; expiry boundary; deactivation between issue and fetch.
- **Evidence at SHA:** none (P12 unbuilt); the isolation matrix pattern at `main` is the model. **Owner:** P12 (controls), P14 (the independent matrix). **Sev / Lik:** High / Medium.

**H-33 The deployed runtime does not hold the tenant boundary CI proved (B, F)**
- **Asset:** all tenant data. **Actor:** none, or an attacker reaching a runtime misconfiguration.
- **Preconditions:** P4 relies on `set_config('app.merchant_id', …, true)` inside one transaction (`apps/api/src/platform/tenant.ts`) and on `alphakolect_app` being subject to RLS; P15 introduces connection pooling, a managed Postgres, perhaps a different owning role.
- **Scenario:** the API connects as the migrator or a role with `BYPASSRLS` in the environment; a pooler in statement mode drops the transaction-local setting; a pooled connection carries the previous tenant's setting; a read replica lacks the policies; a platform job runs as the app role without a tenant.
- **Expected control:** the app role has no `BYPASSRLS`, is not an owner, and is the only role in the API's configuration; the setting is transaction-local; RLS policies exist on every tenant table in the deployed schema.
- **Failure behaviour:** startup check refuses a connection whose `current_user` is not the expected role or can bypass RLS; a query with no tenant setting returns no rows.
- **Test strategy:** CI: the isolation matrix and `row-level-security.test.ts` run **through a pooler in each mode** (a pgbouncer service container) and with a role-attribute mutation; the deployed-identity check (§7) in each real environment. **PROD (open).**
- **Evidence at SHA:** `row-level-security.test.ts`, `tenant-schema-guard.test.ts`, `isolation-matrix.test.ts` (direct connection only; no pooler test found, a search of docs and tests for "pooler" found nothing relevant). **Owner:** P4/P5 (controls), P15 (runtime). **Sev / Lik:** Critical / Low-Medium.

## 4. P5 to P8: what P14 requires (P6's chart is a foundation)

| Phase | Foundation role | P14 requires of it | Cross-phase scenarios it anchors |
|---|---|---|---|
| **P5** | Authority, audit, retention | Its hostile section covers privilege escalation, revoke-vs-write, audit-write failure, and states which events are atomic; P14 re-runs the authorization matrix over the **union** of lane endpoints | H-09, H-13, H-33 |
| **P6** | **Chart of accounts and posting templates** for P10 and P11; ledger invariants; money arithmetic (D-09 default owner) | A review checklist for chart additions (D-06) as an executable guard: unique codes, direction, reversal template, accounts present for ledgers opened earlier; the platform ledger's isolation rule | H-12, H-27 |
| **P7** | Customers; anonymisation | A registry of every store of personal data that anonymisation must reach, extended by each later phase | H-10, H-32 |
| **P8** | Savings; idempotency pattern; cycles; first use of the posting core | The idempotency binding rule stated generally so P10, P11 reuse it; the time authority (database clock, Lagos business date) | H-06, H-11, H-20 |

Each of P5 to P8 is merged and green on `main`; their **hostile sections are not separate documents today**. Their single-phase hostile coverage is in tests (matrices, races, mutation records). P14's requirement is that each states, in its plan or closure record, what an attacker does to it; P14 reads and judges it (gate G-1), and does not rewrite it.

## 5. The high-risk standard applied

Evidence column: "exists" cites `main` `031e4db` unless stated; the combined test is "to write" until a SHA and run id exist.

| ID | Trigger | Path | Invariant | Evidence at exact SHA | Fails if control removed? |
|---|---|---|---|---|---|
| H-01 | A deposit credited then reversed, or a charge decides during an unsettled credit | P9 credit → P9 wallet account 1100 → P10 sufficiency check → P10 debit | Wallet never below zero by a charge; suspension equals wallet state after settling | Single: `payments-races.test.ts`, `ledger-races.test.ts`. Combined: to write | Single: owner mutation claim (not re-verified). Combined: **sabotage run required** (remove the in-lock sufficiency check) |
| H-02 | Charge job retried after lost acknowledgement | P10 job → ledger posting → P12 event → outbox → mail | ≤ 1 posting per (business, period); ≤ 1 link-bearing message per event | none | to prove by sabotage (key per attempt instead of per period) |
| H-03 | Loan approved while payouts are off | P11 state → P9 order (refused) | No disbursement entry without a confirmed cash record or provider order | none | to prove (mark disbursed without the record) |
| H-04 / H-25 | Worker started under the wrong identity or grant | P15 runtime → role → function grants → P9 tables | Each runtime holds exactly its matrix privileges | `worker-role.test.ts` @ `3965061` (attributes, memberships, table privileges, creates) | Excess `EXECUTE` is **not** covered today; combined check to write (§7) |
| H-05 | Suspended agent calls the API directly | P10 status → P4 status → every endpoint | Suspended actors blocked per audience | matrix has no suspended axis | to prove (remove the status check) |
| H-07 | Settlement lag with an unnoticed shortfall | P9 reconciler vs provider balance | Unexplained difference is zero exactly when books equal settled balance | `payments.test.ts` reconciler drift (not settlement-aware) | not applicable until settlement-aware reconciliation exists (D-08) |
| H-10 | Anonymisation after later phases store personal data | P7 → every later store | A seeded marker is found in no table or file afterwards | `customers.test.ts` (P7 stores only) | to prove per new store |
| H-12 | Failure between the two ledger inserts of a charge | P10 → business ledger and platform ledger | Both or neither; tenants cannot read the platform ledger | none | to prove (insert one side outside the transaction) |
| H-24 | Restore replays events, orders, mail | P15 restore → P9 worker, P12 relay | No second credit, payout or sensitive message | none | to prove (disable the unique reference) |
| H-26 | Restore with pending outbox rows | P15 restore → P12 relay → mail | ≤ 1 link-bearing message per event | none | to prove (drop the dedup key) |
| H-27 | New migration adds a template | P10/P11 → P6 chart → posting | Every template posts and reverses to zero on old and new ledgers | `ledger*.test.ts` (existing templates) | to prove (swap a direction) |
| H-29 | Policy unavailable or state unknown at order creation | P12 policy → P9 `create_order` | Refused when policy unknown | none | to prove (fail open) |
| H-30 | Overlapping billing workers | P15 deploy → P10 claim → posting | One result per (subscription, period) | payments claim tests only | to prove (remove the claim or the period key) |
| H-31 | Duplicate or reordered provider events | Provider → P9 door → worker → ledger | One credit per provider reference regardless of order | single sequences (`payments.test.ts`) | permutation harness to prove; sabotage: remove the unique constraint |
| H-32 | Document fetch across tenants | P12 storage → signed URL | 404 for non-owners; expiry honoured | none | to prove (remove the tenant binding) |
| H-33 | Runtime connects with a bypass role or a pooler | P15 → P4 RLS | RLS applies to every API query | direct-connection tests only | to prove (grant `BYPASSRLS` in CI) |

**Honest note on "fails if removed":** for every combined row it is a *design commitment*, not a result. The row is evidenced only
after the sabotage run is seen to fail in CI and recorded with the run id.

## 6. Money primitives inventory (D-09)

Searched `main` at `031e4db`. **Verified by reading code and grep; the search found no floating-point conversion** (no `parseFloat`, `toFixed` or `Math.round` in `apps/api/src`).

| # | Primitive | Where | What it is | Used by |
|---|---|---|---|---|
| M-1 | `AmountMinor`, `SignedAmountMinor`, `Money`, `SignedMoney` | `packages/contracts/src/primitives.ts` | Wire format: exact decimal digit strings of kobo, currency NGN, optional leading minus (P2 decision) | `ledger.ts`, `savings.ts` endpoint contracts |
| M-2 | `Money` (`bigint` kobo), `ngn()`, `assertPositive`, `InvalidMoneyError` | `apps/api/src/platform/money.ts` (ADR-11) | In-process type and one validation | The payments integration (`provider.ts`, fake and TransactPay providers, `worker-tasks.ts`). **Not** imported by the savings or ledger services |
| M-3 | Amounts as strings passed to SQL | `modules/savings/repository.ts`, ledger service | Amounts are validated by the contract, converted by the database | Savings, ledger |
| M-4 | Fee arithmetic in SQL | `packages/db/prisma/migrations/20261027000200_savings_functions` line ~651: `(amount_minor * fee_rate_bp) / 10000` on `bigint` | **Rounding down by integer division**, in the database function (BR-6.2 / P8 Q2) | Savings only |
| M-5 | `bigint` kobo columns and a `currency` column | P1 baseline, ledger, savings, payments migrations | Storage | All |
| M-6 | Posting templates | `ledger.posting_templates`, `ledger.chart_template` (`20261023000100_ledger_core`) | Which accounts a business event touches | Ledger, savings, payments |
| M-7 | Provider-side fee (`feeMinor`) | Payments integration (P9-14: credit = amount less provider fee) | A *second* source of an amount, supplied by the provider | Payments |

**Findings for the owners (P14 fixes none):**

1. **There is no single shared arithmetic or rounding helper.** Rounding exists once, inside SQL (M-4); the TypeScript type (M-2) is
   used by one module. P10 (tier prices, VAT, payout fees) and P11 (interest, instalments) will each need rounding; with no
   canonical helper each is likely to write its own. **Owner per D-09:** the existing owner found by this inventory. By origin:
   M-1 is P2's (wire format) and M-2 was introduced in P0/P6 under ADR-11, which the ledger owns. **Recommendation:** P6 owns arithmetic
   and rounding (a single SQL function set for in-database use and one TypeScript module for services), P2 keeps the wire format,
   P13 presentation only. Needs the reviewer's confirmation.
2. **Two implementations of "positive amount"** (zod contract, `assertPositive`) and SQL CHECKs; they agree today by construction, not by one test over all three.
3. **VAT and fee rules (P9-34, P10) have no home yet**; P9-34 says fee and VAT are separate ledger entries until Paystack confirms.
4. **The integer-division rounding rule is documented** (owner Q2, rounded down in the customer's favour) but an arithmetic property test across P8, P10, P11 does not exist.

## 7. Deployed identities match actual grants (D-07)

**Purpose:** show that what each runtime *is* (the identity in its connection) equals what the role matrix says it *may do*, in
the database actually deployed, and that no runtime holds more than its matrix row. It checks **excess** as well as sufficiency.

**Inputs:** (1) the role and runtime matrix written by P15 with P9 (D-07). **It does not exist yet; this check is therefore gated.**
(2) the migrations; (3) the live catalogs.

**The check (design; no code written):**

| # | Assertion | Source in the catalogs |
|---|---|---|
| 1 | Each matrix role exists with exactly the matrix attributes: login, not superuser, no createrole/createdb/replication, **no bypassrls** | `pg_roles` |
| 2 | Role memberships equal the matrix (normally none), in either direction | `pg_auth_members` |
| 3 | Table, view and sequence privileges equal the matrix (not merely include it) | `aclexplode` over `pg_class.relacl`, column ACLs |
| 4 | **`EXECUTE` on functions equals the matrix**, including `PUBLIC` default grants and functions added by later migrations | `aclexplode` over `pg_proc.proacl`; default privileges (`pg_default_acl`) |
| 5 | No create rights on schemas or the database; no ownership of any object by a runtime role | `pg_namespace`, `pg_database`, owners |
| 6 | **Identity binding:** each runtime's configured connection resolves to the intended role. In CI each runtime image is started with its configured credentials and asks `current_user`; a runtime configured with another role's credentials fails | runtime start, `SELECT current_user` |
| 7 | The API's role is subject to RLS: not an owner, no `BYPASSRLS`, and a query with no tenant setting returns no tenant rows | `pg_roles`, a probe |
| 8 | **Three-way drift:** matrix = grants written in migrations/bootstrap = live catalog; a difference in any pair fails and names the object | the three sources |

**Where it runs.** In CI against a freshly bootstrapped, migrated database (IMPL). In each real environment as a **read-only**
catalog query run by an operator (PROD, recorded by P15); P14 never connects to production and never holds its credentials.

**Proof it works:** a sabotage set run in CI, each of which must fail the check: add `EXECUTE` of one function to the wrong role; add a role membership; grant a table privilege; set `BYPASSRLS`; point a runtime at another role's credentials; add a migration grant not in the matrix.

**Gap today (read, not run):** `worker-role.sql` at `3965061` checks the *worker only*, for attributes, memberships, table
privileges, create rights and connect (its header lists items 1 to 5); it lists no function-`EXECUTE` enumeration and checks no other
role. D-07 already requires excess-rejection; this design extends it to every role and to the runtime binding.

**Owners:** P15 (matrix, mapping, operator run), P9 (worker role), every domain phase (its grants), P14 (independent check and its sabotage proof).

## 8. Findings go to the owner

1. Each finding gets an ID in the findings register with: scenario ID, the SHA tested, the CI run id, the evidence, and the **owning
   phase** from the scenario's owner field (or the ownership table in the decisions: business rules → domain phase; shared database
   primitives → their foundational owner; outbox → P12; worker runtime and credentials → P15; settlement → P9; cross-phase validation → P14).
2. P14 does not edit another phase's code, migration or plan. A change needed in a phase's object is sent as a **reviewed contract change** to its owner (decisions §1).
3. A finding stays **open** until the owner's fix is merged or pinned **and** the combined test, with its sabotage proof, has passed in CI on that exact head. A fix without a passing combined test is not a closure.
4. P14 reports the finding's severity and the reasoning; the owner and the lead decide the fix, acceptance or deferral in writing.
5. A failed hostile test is never weakened, skipped or retried to green (rule 2.1).
