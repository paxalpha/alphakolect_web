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
| P9 (`feat/p9-paystack`) | `ae3e7cf35b4219171385ef76cc0070478e022119` reviewed head (branch now `cc71cea9932b82b5cdb9204a4c68dc59db8fca93`) | `lock-plan.ts` footprints; the decisions text (§10, read at `cc71cea`); `worker-role.sql` was read at the earlier `3965061` |
| P10 | `3cec97d1eeb227aad7d3b8ff3ad28ae662326a3e` | Documents; descends from P9 `7a80448`, 49 commits behind `ae3e7cf` |
| P11, P12, P13 | `89b29b8aeb387ba95ed4ca393975ecf1cd51905f`, `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392`, `397b3cb8be1fc43ee5afd5ffde54becdf84bd3a9` | Documents only; cut from `main` |
| P15 | `67f2e96e601c396701d8806c2ad61e5354ba1e5a` | Documents; descends from P9 `7a80448`, 49 commits behind `ae3e7cf` |

(This replaces the earlier pins `7a80448` and `a87efbf`, now stale. The full table, with bases and the ancestry fact, is plan §6.)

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

## 9. Scenarios from the reviewer's findings CF-14 to CF-19 (added 29 November 2026)

Each follows the 12-field form and then the high-risk standard (§2). Evidence is read at the SHAs named; "none" means none found.
Decisions applied: `CROSS_PHASE_DECISIONS.md` §10.1 to §10.5 at `cc71cea`.

### H-34 Nested lock footprints disagree across phases (CF-14) (C, F)
- **Asset:** availability and consistency of payments, billing, policy, restriction and outbox writes. **Actor:** none (concurrency).
- **Entry / preconditions:** an operation crosses phases and takes locks by category in a fixed order. The authoritative map (§10.1): 18 payments (P9), 19 billing (P10), 20 and 21 loans and investments (P11), 22 limits and policy `kyc.*` (P12), 23 restriction rows (P10), 24 documents, 25 support, 26 schedules and relay state, 27 outbox ingress and dedupe keys (**every producer enqueues last**), 28 delivery (all P12).
- **Scenario:** a lane claims a number outside the map (23 was claimed twice: P10 restriction rows and P12 documents); P9's declared footprint is smaller than the chain actually reaches (`payments.create_order` is declared `+18` only, while P12 expects `18, 22`, and `record_event` is `14, 18, +15, +18` and does not mention 22 or 27); P10's charge omits the outbox enqueue; P12's category 26 says P11 producers enqueue though P11 has no event plan. Two chains then take the same categories in opposite orders: a deadlock, or an order the guard approves because the declared footprint understates the real one.
- **Expected control:** one category map as a file; each function's declared footprint equals what it can reach (by the owner of the calling function); the guard passes on the union of branches; every producer enqueues at 27 last.
- **Failure behaviour:** a deadlock aborts one transaction whole and it is retried; never a partial posting; an undeclared or out-of-order footprint fails the guard before merge.
- **Test strategy:** (a) static: the guard run over the union, with the map as the only source and a check that no number outside it appears; (b) dynamic: two-connection tests that force opposite-order interleavings for each declared chain, including 18 → 22 → 27, 14 → 18 → 19 → 23 → 27; (c) sabotage: reorder one acquisition and require the test to fail.
- **Evidence:** `packages/db/test/support/lock-plan.ts` at P9 `ae3e7cf`: `payments.create_order` planned `['+18']`; `payments.record_event` planned `['14:NKU','18:NKU','18:W','+15','+18']`. The map is a decision (§10.1), not yet in the guard. **The lock-order guard is not reliable evidence until P-25 is understood** (the lock-analysis step failed twice in CI without a code change). Combined: none.
- **Trigger / path / invariant:** two concurrent operations in different phases / their lock chains / no two chains acquire locks in an order the map forbids, and every function's declared footprint covers what it reaches.
- **Fails if the control is removed?** The existing guard is claimed mutation-tested by its owner (not re-verified); the combined union check and the dynamic tests are to be proven by sabotage.
- **Owner phase:** P9 (declares `create_order`, `record_order`, `record_event`), P10 (charge `14, 18, 19, 23, 27`), P11 (states whether it enqueues), P12 (renumbers 24 to 28), P14 (union validation). **Sev / Lik:** High (deadlock or an unlocked write path in the money core) / Medium (four lanes edit the same plan).

### H-35 KYC functions are callable only through P9's definers (CF-15) (B, F)
- **Asset:** limits enforcement; payment orders. **Actor:** a compromised or misconfigured runtime; an engineer adding a grant.
- **Entry / preconditions:** P12's `kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text)`, `kyc.settle_outflow(p_order_ref text, p_outcome text)`, `kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text)` are `SECURITY DEFINER`, migrator-owned, `PUBLIC` revoked; P9's own definers call them. P15's matrix lists direct grants to `alphakolect_worker`; P10 proposes `PUBLIC` EXECUTE on the WAT functions.
- **Scenario:** the worker or the API role calls a `kyc` function directly and supplies its own order reference or balance; a new function in a lane inherits PostgreSQL's default `EXECUTE` to `PUBLIC` because its migration forgot the revoke; the matrix is incomplete (P12 `jobs.*`, P10 billing, P11 maturity, `alphakolect_app` beyond payments, read-only, migrator, operator) so effective grants are never compared.
- **Expected control:** the payments runtime holds no direct EXECUTE on any `kyc` function; `PUBLIC` holds none on any function of any lane; the direct call is refused.
- **Failure behaviour:** `permission denied` (SQLSTATE 42501), nothing written, audited by the runtime's error path.
- **Test strategy:** positive: run the P9 operation that calls them and see the effect; negative: as `alphakolect_worker` and `alphakolect_app`, call each `kyc` function directly and require 42501; catalogue: `aclexplode(proacl)` over every function in every lane schema, failing on any `PUBLIC` grant not in the matrix; the deployed-identity check (§7) over the completed matrix; sabotage: grant EXECUTE to `PUBLIC` and to the worker, each must fail.
- **Evidence:** none (P12 unbuilt; the matrix incomplete). `worker-role.sql` at `3965061` does not enumerate function EXECUTE.
- **Trigger / path / invariant:** a direct call to a `kyc` function / runtime → function / only the definer path reaches it; `PUBLIC` EXECUTE count on lane functions is zero except reviewed exceptions.
- **Fails if the control is removed?** To be proven by the sabotage set above.
- **Owner phase:** P12 (definers), P9 (callers), P15 (matrix), P10 (WAT grants). **Sev / Lik:** Critical (a runtime that can write its own limits) / Medium.

### H-36 The event envelope is wrong, duplicated or replayed (CF-16) (A, C, F)
- **Asset:** notifications, deduplication, the audit of what was told to whom. **Actor:** a buggy producer; an attacker who reaches a producer function.
- **Entry / preconditions:** producers (P10, and P11 only if it states events) call `jobs.enqueue_event`; the envelope has `subject_ref` and `sequence` supplied by the producer, exact payload types, nullability, required against optional, accepted versions. Names are closed (the P10 registry blobs at `048936d` and `3cec97d` are reported identical; I did not diff them).
- **Scenario (negative corpus):** wrong types (a string where an integer, a negative amount); unknown fields from the producer; missing required fields; a duplicate event id; a **duplicate dedupe key with a different payload**; a sequence that goes backwards; an unknown version; a producer without the EXECUTE grant; an outbox restored from backup (H-26) re-presenting rows.
- **Expected control:** unknown producer fields **rejected at enqueue**, unknown fields **ignored by consumers**; the same event id is idempotent; the same dedupe key with another payload is a recorded conflict, not an overwrite; versions outside the accepted list refused.
- **Failure behaviour:** enqueue fails whole inside the producer's transaction (so a charge and its event commit or roll back together), or the conflict is recorded; never a silent drop or a half-written envelope.
- **Test strategy:** property-based generation of envelopes from the registry (valid and mutated), run in CI against `jobs.enqueue_event` once it exists; a two-producer race on one dedupe key; restore replay with a remembering mail sink. P12's wrong-types test "can only be written once the types exist" (§10.3).
- **Evidence:** none; the shared registry table of types is not yet agreed.
- **Trigger / path / invariant:** a malformed or repeated event / producer → `jobs.enqueue_event` → outbox → consumer / at most one delivery effect per (event id, dedupe key); nothing accepted that the registry does not describe.
- **Fails if the control is removed?** To prove by sabotage (accept unknown fields; drop the dedupe unique key).
- **Owner phase:** P12 (enqueue, dedupe), P10 (billing event semantics), P11 (scope), P15 (producer grants). **Sev / Lik:** High / Medium.

### H-37 A deposit is reversed after a subscription charge (CF-17) (D, E)
- **Asset:** account 1100 (the business's wallet in the books); the invoice. **Actor:** none (the provider reverses), or a business that deposits and disputes.
- **Entry / preconditions:** a business funds a subscription from a deposit not yet settled (P9-35: "payment received is not money available"); the deposit is then reversed.
- **Scenario and the three alternatives (to be stated identically in P9 and P10):** (1) the subscription stays posted and the business owes AlphaKolect, so 1100 **goes negative**, which conflicts with P6's non-negative invariant unless P6 approves; (2) the subscription is reversed by a person and the invoice reopens, with 1100 non-negative; (3) a subscription **cannot draw on unsettled money**. **Planning default (§10.4): alternative 3.**
- **Expected control:** under alternative 3, the charge is refused while the funds are unsettled; no negative 1100 and no automatic reversal exist. Under 1 or 2, the stated ledger entries and a visible finding.
- **Failure behaviour:** a refused charge is recorded as "awaiting settlement", not as non-payment, and does not suspend the business on that account alone (to confirm with P10).
- **Test strategy:** state-transition over {settled, unsettled, reversed} × {charge, retry}; property: 1100 ≥ 0 at every step (the P6 invariant) under the default; a documentation-consistency check that P9's and P10's plans list the same three alternatives; each alternative's test is written only when the policy is decided.
- **Evidence:** none; P6's non-negative rule is tested for customer savings (`ledger.test.ts` "the non-negative rule … (BR-7.4)"), not for 1100. P9 §16.14 and P10 describe different outcomes as of the reviewer's finding.
- **Trigger / path / invariant:** a reversal after a charge / P9 reversal → 1100 → P10 invoice state / 1100 never negative (unless P6 approves); the invoice state equals the ledger.
- **Fails if the control is removed?** To prove: allow a charge on unsettled funds and require the test to fail.
- **Owner phase:** P6 (invariant), P9 (settlement, 1100 meaning), P10 (charge). **Sev / Lik:** High / Medium. **Class: open** (the policy is the reviewer's, the ledger owner's and the lead's to decide).

### H-38 A restricted business records cash it already received (CF-18) (B, D)
- **Asset:** the books' fidelity; a business's ability to correct them. **Actor:** a business in suspension; a customer.
- **Entry / preconditions:** rule 10.4's restriction; P11 classifies the mixed `POST /repayments` as S5 (blocked), which would stop a suspended business recording cash it already received; P12's summary lists what a restricted business may do (history, support, identity review) while owner question S11b is unanswered.
- **Scenario:** (a) a restricted business receives a cash repayment and cannot record it: the books drift from reality; (b) the opposite ruling lets a savings-funded repayment through while restricted: customer money moves; (c) two documents give different lists of permitted actions.
- **Expected control:** one classification table by operation category, fail closed when absent (D-05); the repayment endpoint split by source (cash received, S6; savings-funded, S5) **only if the reviewer rules it**; until then the strict refusal stands and is documented as a safe refusal, not as the right business rule.
- **Failure behaviour:** refusal with the documented code and a message the business can act on; no partial effect.
- **Test strategy:** matrix: operation × restricted/unrestricted × repayment source, with the expected result per the ruling in force; a consistency check that P10's table, P11's classification and P12's summary list the same permitted actions; negative: no S11b behaviour is in force until answered.
- **Evidence:** none (P10, P11, P12 unbuilt; S11b unanswered).
- **Trigger / path / invariant:** a repayment while restricted / P13 or API → P11 repayment → P10 restriction check / only operations classified permitted are accepted; the classification is the single source.
- **Fails if the control is removed?** To prove by removing the classification (default allow) and requiring failure.
- **Owner phase:** P10 (table), P11 (repayment), P12 (summary text), the owner (S11b). **Sev / Lik:** Medium-High / High (it is a business-rule question as much as a control). **Class: open.**

### H-39 The restriction record lives in P4/P5 objects, built by P10 (CF-19) (B)
- **Asset:** the authorization boundary every phase relies on. **Actor:** a lane changing another lane's objects; a domain reading billing state to decide access.
- **Entry / preconditions:** tenancy (P4) is the authoritative domain for restriction records; P5 owns authorization enforcement; P10 supplies billing semantics and builds the change as reviewed forward migrations under the lead's assignment; each contract change to a P4 or P5 object needs the reviewer's separate approval.
- **Scenario:** a P10 migration edits a P4 table or a P5 function without that approval; a domain (savings, loans, the web) reads billing tables to decide permission, bypassing the resolver; billing says "paid" while the restriction record still restricts, or the reverse; P4 and P5 tests are not re-run on the changed objects.
- **Expected control:** the restriction record is changed only by P10's function inside the transaction that changes billing state; authorization reads only the restriction record, through P5's resolver; no module outside P10 reads billing tables for authorization; P4 and P5 suites re-run and green on the union.
- **Failure behaviour:** the build fails (source and SQL guards) before the change can merge.
- **Test strategy:** a source guard (as `tenant-scope-guard.test.ts` does for tenant tables): no import of the billing repository outside P10, and no billing table in P5's authority function bodies (SQL guard); a consistency property between billing state and the restriction record; the P4 and P5 matrices and authorization-policy guards run on the union; a list of the P4/P5 rules and tests P10 says it will re-read, checked.
- **Evidence:** P5's guards on `main` (`authorization-policy.test.ts`, the SQL authority guard) demonstrate no hard-coded authority outside the resolver for today's code; nothing exists for P10's changes.
- **Trigger / path / invariant:** a P10 migration or a billing read in another domain / P10 → P4/P5 objects / the only writers of restriction state are P10's function and P4's lifecycle; authority is decided only by P5's resolver.
- **Fails if the control is removed?** The existing guards: owner claim of mutation (not re-verified); the new billing guards: to prove by adding a forbidden import and a forbidden table reference.
- **Owner phase:** P10 (changes), P4 (restriction domain), P5 (enforcement), the reviewer (approval of each contract change). **Sev / Lik:** High / Medium. **Class: open** (the approvals are not given).

## 10. Classification of every row

**Rule.** One class per scenario, the **weakest** of the parts it needs, ordered best to worst:

1. **Implemented and demonstrated**: the control exists in code and a CI test I read shows it under the scenario's conditions.
2. **Implemented, not demonstrated**: the control exists in code (on `main` or a lane head) but no test shows it under the *combined* conditions.
3. **Designed, not implemented**: the control is in a plan or a design (this document's included) and the code does not exist.
4. **Open**: a decision, an external answer or an approval is missing, so the control cannot yet be defined.

**No combined scenario is in class 1 today.** Single-phase controls on `main` are demonstrated by the 2,100 API and 909 database tests
read in CI (plan F11), but the interactions between phases have no test, which is the point of this document. The lock-order
guard is **not** relied on for any row until P-25 is understood.

| ID | Scenario | Class | Basis |
|---|---|---|---|
| H-01 | Payment state changes while billing charges | 3 Designed, not implemented | P9 credit and wallet locks exist and are tested (`payments-races.test.ts`); P10's charge does not exist |
| H-02 | Billing retry and duplicate notifications | 3 | P10 and P12 unbuilt |
| H-03 | Loan disbursement while payouts are off | 3 | P11 unbuilt |
| H-04 | Worker started with the wrong runtime or grants | 3 | Role separation is implemented and tested in the database; the runtime half (P15) and the matrix are not |
| H-05 | Suspension enforced only in the browser | 3 | Suspension and the suspended axis do not exist |
| H-06 | Collection in flight while suspended or restored | 3 | P10 unbuilt; depends on a guard under P-25 |
| H-07 | Settlement delay hides drift | 4 Open | Settlement-aware reconciliation is unresolved (P9-35, D-08) |
| H-08 | The old provider's door and keys outlive the switch | 4 | Revocation is an owner action; provider-scoped claims exist on P9's branch but key revocation is not done |
| H-09 | A new endpoint escapes the matrices | 2 Implemented, not demonstrated | The matrices exist on `main` and are demonstrated for `main`'s endpoints; no run on the union |
| H-10 | Anonymisation misses later stores | 3 | P7's part is demonstrated; later stores do not exist |
| H-11 | Idempotency key reuse across operations | 3 | P8's binding is demonstrated; later operations do not exist |
| H-12 | Two ledgers, one posting | 3 | P10 unbuilt |
| H-13 | Audit outage as an outage or a hole | 2 | P5's failure injection exists; later lanes' events do not |
| H-14 | Signup flood | 2 | Limits and verified-only wallets are implemented; no test counts provider calls against signups |
| H-15 | Links and templates built from tenant text | 4 | Known limitation (P4): business names appear in invitation emails as written; templates are P12's |
| H-16 | Uploads and documents | 3 | P12 unbuilt |
| H-17 | Bearer tokens and browser storage | 2 | Rotation and reuse detection are tested; the web storage half (P13) is not built |
| H-18 | Migrations from parallel lanes | 2 | `migrations.test.ts` and `mixed-version.test.ts` exist for `main`; no union run |
| H-19 | Secrets and the harness itself | 2 | Workflow and scan controls exist; no check of the union of workflows |
| H-20 | Time boundaries | 2 | The database clock is the authority (P3 lesson); no Lagos-boundary tests found |
| H-21 | A payout reversed after success | 4 | P9 condition 13; the treatment is P10's decision |
| H-22 | New audiences and enumeration | 2 | Enumeration tests exist for the identity flows; not confirmed for every audience |
| H-23 | Dependencies from several lanes | 2 | Pins and checksums exist; no union scan |
| H-24 | Restore replays what already happened | 3 | No restore procedure or test |
| H-25 | Wrong credentials or grants at worker start | 3 | The three-way identity check is designed (§7) and gated on the matrix |
| H-26 | A restored outbox replays mail | 3 | P12 and P15 unbuilt (D-10) |
| H-27 | A wrong or missing chart entry or template | 3 | Existing templates are tested; the additions do not exist |
| H-28 | A stale contract between the client and payments | 3 | The generated client and the diff check exist; the UI does not |
| H-29 | An unknown or stale KYC state | 3 | P12 unbuilt; the P9 hook is not published |
| H-30 | Two billing workers claim conflicting jobs | 3 | P10 unbuilt (D-01) |
| H-31 | Duplicate and out-of-order provider events | 2 | The P9 controls exist and are tested for single sequences; the permutation harness does not |
| H-32 | Cross-business document access | 3 | P12 unbuilt |
| H-33 | The deployed runtime holds the tenant boundary | 2 | RLS exists and is tested on a direct connection; no pooler or deployed-role test |
| H-34 | Nested lock footprints (CF-14) | 3 | The map is a decision; the footprints are not declared by their owners; the guard is under P-25 |
| H-35 | KYC callable only through P9's definers (CF-15) | 3 | P12 unbuilt; the matrix is incomplete |
| H-36 | The event envelope (CF-16) | 3 | The envelope table is not agreed; no code |
| H-37 | A deposit reversed after a charge (CF-17) | 4 | Policy undecided; planning default is alternative 3 |
| H-38 | A restricted business and repayments (CF-18) | 4 | Owner question S11b unanswered; the reviewer rules on the split |
| H-39 | Restriction record in P4/P5 objects (CF-19) | 4 | The approvals of each contract change are not given |

| H-40 | A suspension against an in-flight money move (S5 race) | 3 | Designed in `EXECUTABLE_TESTS.md` §4 (SR-1 to SR-8); the restriction row, `FOR SHARE` and `FOR UPDATE` are a recommended contract awaiting P4, P5, P10 and the reviewer |
| H-41 | Gross, fee and net (F-1, F-2) | 3 | Designed in `X_ACTION_TESTS.md` §5 and `EXECUTABLE_TESTS.md` §5; the fee defect is **critical** and the correction's code is not authorized |
| H-42 | The reporting-lag item T | 3 | Designed in `EXECUTABLE_TESTS.md` §6; the settlement source is undecided |
| H-43 | The settled-share definer chain | 3 | Designed in `EXECUTABLE_TESTS.md` §7; the function and its figure do not exist |

| H-44 | The reporting-lag residual treated as spendable (candidate residual) | 3 | `EXECUTABLE_TESTS.md` §8.2 (RL-10 to RL-15); the settlement source is undecided |
| H-45 | A runtime starting a task of another runtime (three-runtime separation) | 3 | `EXECUTABLE_TESTS.md` §8.3 (RT-1 to RT-7); the three runtimes are a recommended decision awaiting the lead |
| H-46 | The operator holding the migrator credential | 3 | `EXECUTABLE_TESTS.md` §8.4 (OP-1 to OP-6); the operator role is P15's draft |
| H-47 | A due investment of a restricted business (`deferred_restricted`) | 3 | `EXECUTABLE_TESTS.md` §8.5 (DR-1 to DR-6); P11 and P12 unbuilt |
| H-48 | An S5 operation that does not take the restriction lock (the unlisted closed-phase functions) | 3 | `EXECUTABLE_TESTS.md` §8.6 (SC-1 to SC-6); **the list of S5 operations does not exist (P-30)** |
| H-49 | A caller migrated before the object it calls (integration order) | 3 | `INTEGRATION_ORDER_VALIDATION.md` (IO-1 to IO-10); the integration branch is not created |

**Tally (counted from the table by script, 49 rows):** class 1: 0; class 2 (implemented, not demonstrated): 11 (H-09, H-13, H-14, H-17, H-18, H-19, H-20, H-22, H-23, H-31, H-33); class 3 (designed, not implemented): 31; class 4 (open): 7 (H-07, H-08, H-15, H-21, H-37, H-38, H-39).

## 11. Money primitives: the result of the D-09 / CF-09 inventory (re-read on P9 `9e44a16`, 30 November 2026)

Re-checked against `feat/p9-paystack` `9e44a16` as well as `main` `031e4db`. **Verified:** `apps/api/src/platform/money.ts` and
`packages/contracts/src/primitives.ts` are **unchanged** on the P9 branch (no diff against `main`).

**The existing owners of canonical money code**

| Primitive | Owner by history | Path | Introduced |
|---|---|---|---|
| Wire format of amounts (`AmountMinor`, `SignedAmountMinor`, `Money`, `SignedMoney`) | **P2** (contracts) | `packages/contracts/src/primitives.ts` | `223289a`, 3 October 2026 |
| In-process type and one validation (`Money` as `bigint` kobo, `ngn()`, `assertPositive`) | **P0** (platform; ADR-11) | `apps/api/src/platform/money.ts` (26 lines) | `3106e1f`, 26 September 2026 |
| Fee rounding (integer division, rounds down; BR-6.2, P8 Q2) | **P8** (savings) | `packages/db/prisma/migrations/20261027000200_savings_functions` | P8 |

**No phase is named owner of arithmetic and rounding.** The in-process `Money` type is imported by four files, all in the payments
integration (`fake-provider.ts`, `provider.ts`, `transactpay-provider.ts`, `worker-tasks.ts`); the savings and ledger services do
not use it. Under D-09 the owner is the existing one found by the inventory, "otherwise P6". The inventory found owners of the
*types*, none of the *arithmetic*; so **the fallback applies: P6** (recommendation, for the reviewer to confirm).

**Duplicates and near-duplicates (all by reading code; none is a defect shown by a failing test)**

| # | Where | What it does | Why it matters |
|---|---|---|---|
| 1 | `apps/api/src/integrations/payments/paystack-provider.ts` lines 85 to 88, function `kobo()` (P9 branch) | Parses a provider amount: a JSON number that is a safe integer ≥ 0, or a string of **1 to 18 digits**, into `bigint` | A second amount parser beside the contract's `AmountMinor`, which allows up to **19 digits**: the two disagree at the 19th digit. Provider amounts are small in practice, but the limit differs by source |
| 2 | `paystack-provider.ts` lines 222 to 223 (P9 branch) | Payout guard: `Number.isSafeInteger(Number(amount.amountMinor))` | A third representation (a JavaScript number) used as a check on a `bigint` amount |
| 3 | `apps/api/src/modules/ledger/service.ts` lines 57 to 58 | Signed balance as `BigInt(debit) - BigInt(credit)` or the reverse, in TypeScript, from strings the database returned | Arithmetic outside the database and outside any shared helper |
| 4 | `savings_functions` migration, `(amount_minor * fee_rate_bp) / 10000` | Fee in SQL, rounded down by integer division | The only rounding in the system; P10 (prices, VAT, payout fees) and P11 (interest, instalments) will each need rounding |
| 5 | The contract validators, `assertPositive` and SQL CHECKs | Three definitions of a valid amount | Agree today by construction, not by one test over all three |

No floating-point conversion of an amount was found (no `parseFloat`, `toFixed`, `Math.round` in `apps/api/src` on `main`; the P9
branch adds `Number(...)` only inside the payout guard in item 2).

**P13 (frontend):** its plan states "Presentation-only money in the web; no second arithmetic helper; the API validates and calculates every posted amount" (read at `397b3cb`, D-09 row). **P10, P11, P12:** their plans, as grepped, name no new arithmetic helper, so each would write its own unless P6's helper exists first.

**Findings, routed:** P-21 (updated in the problems log) goes to the owner above. The 18-versus-19-digit difference (item 1) goes to P9 and to P2 to settle which limit is canonical. P14 fixes none.
