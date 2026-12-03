# P9 fee correction plan (F-1, F-2): a plan only, no code

**Prepared:** 30 November 2026, P9 lane session, for the reviewer's authorization (register `CROSS_PHASE_DECISIONS.md` §14.1 and §14.2). **Nothing here is built, authorized or run.** The correction's code, and the forward migration of option B, wait for the reviewer's and the project lead's authorization. Wallet creation, payouts, deposits, tunnels and D2a to D2c stay off and unauthorized.

Tags: **[V]** read by me in the code or a migration at the head named in section 1; **[A]** an assumption; **[R]** a recommendation.

## 1. The defect, in every place it lives [V]

Read at `7a80448`'s code (last code change `2f567c7`, unchanged since). **The ambiguity is in four places, not one:**

| # | Where | What it does |
|---|---|---|
| 1 | `apps/api/src/integrations/payments/paystack-provider.ts:291`, the transaction lookup | `const fee = data.fees === null \|\| data.fees === undefined ? 0n : kobo(data.fees, 'The fee')`: **a fee that is absent or `null` becomes `0n`** |
| 2 | the same file, `:305` | `...(fee > 0n ? { feeMinor: fee } : {})`: **a fee of zero is omitted from the answer**, so "the provider said zero", "the provider said nothing" and a real fee of zero all look the same to the caller |
| 3 | `apps/api/src/modules/payments/worker-tasks.ts:183`, `confirmEvents` | `money.amount.amountMinor - (money.feeMinor ?? 0n)`: **an absent `feeMinor` is again read as zero** and the gross is passed to `payments.record_event` as the amount to credit |
| 4 | `apps/api/test/payments/paystack-provider.test.ts:223-225`, the test "no fee is no fee; a fee beyond the payment, or one that is not an amount, is no event" | asserts that `fees: null` and `fees: 0` both give `feeMinor` undefined: **the test encodes the defect** |

Consequence today: a confirmed deposit whose response lacks a fee is **credited at the gross amount** (a fee assumed to be zero), which would put the books above Paystack's balance by the unstated fee. **Ruling (reviewer): critical; the earlier adapter acceptance is conditional on the correction.** A second defect sits beside it, found while reading the same path (section 6).

## 2. The rule the correction must establish

**"The provider said zero" and "the provider said nothing" must stay apart, in the type, in the adapter, in the worker, in the tests and in the fake provider.**

1. **The fee is required on a verified deposit.** The port's `ProviderTransaction` carries `feeMinor: bigint` as a **required** field for an inbound deposit, so that "no fee stated" cannot be represented and cannot reach the worker. (This is a change to the port's type: a contract change for P9's own consumers only; no other lane reads `feeMinor`: **[V] a search of the P10, P11, P12 and P15 branches finds it only in P9's own adapter, port, worker and test (the copies P10 and P15 inherit), and in one unrelated field of `schema.prisma`** (`fee_minor`, line 980 of the schema, a different model).)
2. **An explicit zero.** Only the literal `0` or the string `"0"` is "the provider said zero". **Until Paystack's written reply permits a zero fee on a dedicated-account deposit, an explicit zero is treated as an incomplete answer: not credited, a finding opens** (the same path as an invalid fee). The reviewer's wording is that a zero is accepted only if the reply permits it; **I recommend [R] the strict reading** because a zero fee on a deposit whose published fee is 1% capped at ₦300 needs explaining. If the reply permits zero, the gate is lifted by a reviewed change, and the zero test flips.
3. **Nothing is defaulted.** No fee, no amount, no currency is filled in from a default, a published rate or the gross.

### 2.1 The invalid cases and what each must produce

| Case | Example | Result of the lookup | Credit |
|---|---|---|---|
| Fee **absent** | no `fees` key | refused (`INVALID_EVENT`, reason `fee_absent`) | **none** |
| Fee **null** | `fees: null` | refused (`fee_absent`) | none |
| Fee **negative** | `-1` | refused (`fee_invalid`) | none |
| Fee **decimal** | `1.5`, `"1.5"` | refused | none |
| Fee **wrong type** | `"abc"`, `true`, `[]`, `{}` | refused | none |
| Fee **unsafe number** | above 2^53 − 1 as a JSON number | refused | none |
| Fee **greater than the gross** | fee 150,051 on 150,050 | refused | none |
| **Fee equal to the gross** (my addition: net would be 0) | fee = gross | refused (`net_below_one`) | none |
| **Wrong currency** | not `NGN` | refused (already so) | none |
| **Explicit zero**, before the written reply | `0`, `"0"` | refused (`fee_zero_unconfirmed`) | none |
| **Net below one kobo** (register §16.1, F-4) | fee equal to the gross, or a gross of 0 | refused (`net_below_one`): **an invalid answer like an invalid fee** | none |
| **Net above the table ceiling** (10^13 kobo) | a gross whose net exceeds 10,000,000,000,000 | refused (`net_above_ceiling`): the same | none |
| **Gross invalid** | absent, null, negative, decimal, wrong type, unsafe number | refused | none |

A typed `reason` accompanies `INVALID_EVENT` for logs and the finding; **no value, key or response body is logged** (the existing rule).

## 3. What the worker does about a refused fee

`confirmEvents` today treats any error other than `NOT_FOUND` as "unavailable": the event stays `pending` with a backoff, and a finding opens only **after eight looks** (`EVENT_STUCK_ATTEMPTS`). **That behaviour stands for the unavailable case and changes for an invalid fee:**

| Requirement (register §14.1) | Behaviour |
|---|---|
| **Not `NOT_FOUND`** | An invalid fee is never read as "the provider does not know this payment": Paystack knows the money. The event is never `rejected` by this path |
| **Not a silent discard** | The event row is kept with its raw body and reference |
| **The event stays pending and retries** | `pending`, with the backoff already built (`record_event` sets `next_check_at`); a later correct answer credits it once |
| **An explicit finding opens at once** | At the first refusal of an invalid fee, not at the eighth look, naming the event (log line and finding), so a person sees it |
| **No ledger credit** | Nothing is passed to `record_event` as an amount |
| **Resolved by a person** or by a controlled reconciliation | A person decides (the transaction can be credited by hand through the review path once Paystack states the fee) |

**Limit of the existing finding, found by me [V]:** `payments.reconciliation_findings` has a unique index on `(scope, coalesce(wallet_id, zero-uuid)) WHERE status = 'open'`, and `scope = 'event'` carries no wallet and **no event reference**. **There can be only one open `event` finding in the whole system**, it names no event (the log does), and a second invalid event only refreshes it (`seen_again`). So "an explicit finding at once" **cannot name its event** without a schema change: that is option B's third part (section 5).


### 3.1 One finding per event, naming it: a structural change (F-5, register §16.1)

**Status: proposed in the plan; not authorized; nothing is written.** Today at most one open `event` finding can exist in the whole system and it names no event (section 3). **The proposal is one finding per event, each naming it:**

| Part | Change |
|---|---|
| A reference | a column `provider_event_id uuid` on `payments.reconciliation_findings`, a foreign key to `payments.provider_events`, **required when `scope = 'event'` and null otherwise** (a `CHECK`, like the existing scope rule) |
| Uniqueness | a second unique index: one open finding **per event** `(provider_event_id) WHERE status = 'open' AND scope = 'event'`; **the existing "one open per scope and wallet" index no longer covers `event`** rows (it is limited to the `wallet` and `pooled` scopes), so several events can have open findings at once |
| The function | `record_finding` (or a sibling) takes the event id; a repeat for the same event refreshes it (`seen_again`); a finding is opened **at the first refusal**, not at the eighth look |
| The marker | the old shared marker row (provider 1, books 0) is no longer written. A finding for an event states the **reason** (`fee_absent`, `net_below_one`, ...) and **no amount from the response**, so nothing sensitive or invented is stored |
| Who sees it | the platform team's list (`platform_list_findings`) shows the event reference and reason; a business is not told (Q5) |
| Resolution | a person resolves it with a note (the existing `resolve_finding`), after Paystack states the fee or the event is dismissed through the review path |

It is a forward migration (part of option B, §7), reviewed like any migration; the worker's grant, `function-grants.test.ts`, `lock-plan.ts` (`record_finding`) and P15's matrix row change together. **Tests (CI):** two invalid events give two open findings, each naming its event; a repeat refreshes, not duplicates; resolving one leaves the other open; the old marker is gone; a finding for a wallet or the pool is unaffected.

## 4. The fake provider

`FakeProvider` has **no fee concept** [V: the file has no mention of `fee`]. Every deposit through the fake therefore carries no fee, which is exactly the shape the correction refuses. The fake must be changed in the same step:
- **its deposits carry the same required fee as Paystack's: a test must state the fee, there is no default and no omitted-fee shortcut** (F-6, register §16.1);
- it can be told to **omit, null, make negative or decimal, exceed the gross, equal the gross, or state zero**, so that every row of 2.1 runs through the same worker code path as Paystack's;
- the port's contract suite, which runs against every adapter (plan §3.1), asserts the same distinction for both.

## 5. Tests (all in GitHub Actions on PR #13, when authorized; none on a laptop)

| Test | Where | Passes when |
|---|---|---|
| **The replaced test** (`:223-225`) | adapter | **deleted and replaced, not supplemented:** `fees: null` and absent are refused, `fees: 0` is refused until the written reply, a valid fee is returned as `feeMinor` |
| Each invalid case of 2.1 | adapter | the lookup throws `INVALID_EVENT` with the stated reason |
| Gross, fee and net, **property-based** | adapter and worker | for random gross and 0 < fee < gross, the credit is exactly `gross − fee`, in one balanced entry, once |
| **No credit on any invalid case** | worker with the fake | zero journal entries and zero receipts; the event row still `pending` with its body; a finding at the first refusal |
| **Finding at once** | worker | the finding exists after one pass, not eight; and (option B) names the event |
| **A later correct answer credits once** | worker | the same event, then valid, credits exactly once |
| **Explicit zero** | adapter and worker | refused today; accepted only after the reviewed change that follows Paystack's written reply (the test flips with it) |
| **Never `NOT_FOUND` and never `rejected`** | worker | an event with an invalid fee is never `rejected`, however many looks |
| **The fake keeps the distinction** | contract suite | the same cases give the same results for both adapters |
| **Negative control** | worker | a deliberately broken worker that credits the gross makes these tests fail |
| Worker never passes a net below 1 or above the database ceiling to `record_event` | worker | see section 6 |

A failing test is a finding, never weakened or skipped.

## 6. Two further defects on the same path, found by reading [V]

**G-A. A net of zero, or above the ceiling, makes `record_event` raise, and nothing handles it. Ruling (register §16.1): a net below one kobo or above the table ceiling is an invalid answer like an invalid fee: no credit, the event backs off, and a finding opens at once.** `record_event` raises `payments: an unusable confirmation` when the net is below 1, and the table `CHECK`s (`amount_minor BETWEEN 1 AND 10000000000000`) reject a net above 10^13 kobo (₦100 billion). The adapter accepts a fee **equal** to the gross (net 0), and a gross up to 18 digits. In `confirmEvents` the call to `record_event` is **not inside a try block**: the exception leaves the event leased with no backoff and no finding (the "stuck" finding sits in the branch after the call, which is not reached), and aborts the rest of the pass. The event is claimed again after its lease with `attempts` rising and **nothing reports it**. *By reading; not run.* Correction: the adapter refuses net below 1 and above the ceiling (rows of 2.1), the worker guards the call, and a raising `record_event` is caught, logged without its content, backed off and recorded as a finding. In option B the function itself returns `pending` with a backoff instead of raising.

**G-B. The amount ceiling is a fourth range rule.** The table `CHECK` is 10^13 kobo; the parser accepts 18 digits; the wire contract 19 digits; SQL `bigint` 9,223,372,036,854,775,807. `P9_DEPENDENCY_CONTRACT.md` §15.3 listed three; the fourth is added there. The ceiling is a business decision (is ₦100 billion a safe maximum for one deposit?), and belongs to the range rule P6 will own.

## 7. Option A and option B for what the books store (F-2)

**The fact [V]:** `payments.provider_transactions` has one amount column, `amount_minor`, which is the **net**; `payments.receipts.amount_minor` is also net. **Gross and fee are not recorded anywhere** (the worker passes only the net to `record_event`). A statement cannot show gross, fee and net, and a Paystack settlement report, which lists gross and fees, **cannot be matched** to a row that stores only the net.

| | **A. The narrow fix only** | **B. The narrow fix plus a forward migration** |
|---|---|---|
| What changes | Sections 2 to 5 and the defect of 6, in the adapter, the port type, the worker, the fake and the tests | A, and a forward migration: **B1** `gross_amount_minor` and `provider_fee_minor` on `payments.provider_transactions` with validity checks only (exact semantics in 7.1; the equality is not frozen, 7.2) and the range checks; `record_event` takes gross and fee and derives the net it posts. **B2** `record_event` returns `pending` with a backoff instead of raising on an unusable answer. **B3** a per-event reference on `payments.reconciliation_findings` (a column, and uniqueness per event beside the existing one) so a finding names its event |
| Fee recorded as the provider stated it | **No**: only the net survives | **Yes**, with the identity enforced by the database |
| Statement showing gross, fee, net | Not possible | Possible (join of the receipt and the transaction) |
| Settlement-report match (P9-35) | Not possible on gross or fee | Possible: reference, gross, fee and net |
| A contradiction in the split with the same net | Not detectable (the duplicate check compares net only) | Detectable (gross and fee compared too) |
| An invalid-fee finding names its event | **No** (one shared marker, section 3) | **Yes** (B3) |
| Schema change | **None** | Forward migration only (never an edit of the three payments migrations, which are on `main`); `record_event`'s signature changes, so the worker's grant, `function-grants.test.ts`, `lock-plan.ts`, P15's matrix row and the contract's §16 are all updated in the same step |
| Risk | The books stay net-only: the owner-facing model's "gross, fee, net, who bears it" cannot be shown | A larger step needing the full migration review; no live data exists to migrate (no real deposit has been made), so the cost is lowest now |

**Recommendation [R]: B**, as the register recommends, **both options need the reviewer's authorization, and B goes through the same plan review as any migration.** Nothing is built before then.


### 7.1 Option B: the exact semantics (register §15.1)

**Status: recommended; not authorized; nothing is written.** The forward migration's name is not allocated.

| Rule | Semantics |
|---|---|
| **`amount_minor` keeps its present meaning: the net credited.** | No existing financial record is redefined. The posted ledger entry, the receipt (`payments.receipts.amount_minor`) and the reconciler's books figure all stay net |
| **New columns** | `payments.provider_transactions.gross_amount_minor bigint` and `payments.provider_transactions.provider_fee_minor bigint`, both nullable, whole minor units |
| **A fee of zero is a value; a missing or null fee is invalid.** | `provider_fee_minor = 0` records that the provider reported zero. Absent or `null` is never stored as zero and is never credited (section 2). Until Paystack's written reply permits a zero fee, the adapter refuses one (section 2, item 2); the column can hold it once the reviewed change lifts that gate |
| **Historical rows stay explicitly unknown.** | A row made before this migration has **both columns `NULL`, meaning "recorded before gross and fee were stored; the provider's split was not kept"**. They are **not** backfilled, derived from a published rate or computed from the net. A check makes a row **fully known or fully unknown**: `(gross_amount_minor IS NULL) = (provider_fee_minor IS NULL)` |
| **All values whole non-negative minor units** | `gross_amount_minor >= 1`, `provider_fee_minor >= 0`, integers (the `bigint` type), inside the one range rule P6 will own (`P9_DEPENDENCY_CONTRACT.md` §15.3) |
| **A fee greater than the gross is refused** | and so is a fee equal to the gross, because the net must be at least 1 |
| **The relation between gross, fee and the credited amount** | **`amount_minor = gross_amount_minor − provider_fee_minor` is NOT a table constraint in this migration** (register §17.1). It holds under the fee treatment as built (the provider deducts the fee, the business bears it), which Paystack has **not** confirmed. The migration carries **only validity checks**: whole non-negative units, fee not above the gross, fully known or fully unknown. The credited amount is derived by the function under a recorded fee policy (7.2), so a different confirmed treatment changes a policy, not a frozen constraint |
| **No credit on any validation failure** | `record_event` takes gross and fee instead of a net amount. A missing, null, negative, decimal, wrong-typed or oversized figure, a fee at or above the gross, or a wrong currency: **nothing posts**, the event stays pending with a backoff and a finding naming the event opens at once (B2 and B3 below). It never raises out of the worker's pass |
| **A repeat is compared on all three** | A second confirmation of the same transaction with a different gross, fee or net goes to `review`, as a different net does today. Same values: a duplicate |
| **What it does not do** | **Recording gross and fee improves the audit trail. It does not show that the money has settled or is available:** settlement is its own state (`P9_DEPENDENCY_CONTRACT.md` §14 and §19). It changes **no** posted ledger entry, no receipt, and not the pooled reconciliation |

**What else B contains.** **B2:** an unusable answer makes `record_event` return `pending` with a backoff instead of raising (section 6, G-A). **B3:** a per-event reference on `payments.reconciliation_findings`, with uniqueness per event beside the existing one, so a finding names its event (section 3).

**How the migration is tested (CI, when authorized), on a throwaway database:**

| Case | Passes when |
|---|---|
| **Existing rows** | rows created by the earlier function before the migration keep `amount_minor`, get `NULL` in both new columns, satisfy every new check, and **their ledger entries, receipts and journal lines are identical, byte for byte, before and after** (a hash of the entries compared) |
| **Duplicate webhook delivery** | the same signed notification delivered twice, and concurrently, gives one transaction, one entry, one receipt, with the gross and fee of the first |
| **Retries** | an event refused for an invalid fee, then confirmed correctly, credits exactly once with `gross − fee = net`; an event refused then never fixed stays pending |
| **Reconciliation** | the pooled and per-wallet comparisons give the same result before and after, on the same data; no new finding appears from the migration |
| **The checks refuse** | a direct insert with only one of the two columns, a fee above the gross, a negative fee or a gross below one is refused by the database, not only by the function. **There is no test that the net equals gross minus fee as a table rule**: that relation is tested against the function under the recorded policy (7.2) |
| **A contradiction** | a repeat with a different fee goes to `review` and changes no ledger entry |
| **Grants and lock plan** | the new `record_event` signature is granted to `alphakolect_worker` only; `function-grants.test.ts` and `lock-plan.ts` are updated and pass; the old signature is dropped, as `20261119000100` dropped the claims'  two-argument forms |
| **Never alters a posted entry** | a test that runs the migration over a database with posted entries and asserts none is updated or deleted |


### 7.2 Fee incidence: five distinct meanings (register §17.1)

**Status: definitions for the reviewer; the treatment is unconfirmed (owner's answer on who bears the fee, and Paystack's written reply on how the fee is collected). Nothing is frozen and nothing is built.** `gross − fee = net credited` is true **only** if the provider deducts the fee from what is credited. It is not true if the platform bears the fee (the wallet is credited the whole amount and the fee is an AlphaKolect expense), or if Paystack collects the fee at settlement instead of at the deposit.

| # | Meaning | Where it lives | Source |
|---|---|---|---|
| 1 | **The amount received in the provider transaction** | `gross_amount_minor` (option B) | Paystack's confirmed transaction (`amount`), as the provider states it |
| 2 | **The fee the provider charged** | `provider_fee_minor` (option B) | Paystack's confirmed transaction (`fees`): a stated figure, an explicit zero a value, a missing figure invalid |
| 3 | **The amount settled to the merchant balance** | **not a column of this migration**: the settlement report's line, matched when the report arrives (`P9_DEPENDENCY_CONTRACT.md` §14, §19) | the settlement report, **undecided** |
| 4 | **The amount credited to the wallet** | `amount_minor` (its present meaning), which is also the ledger entry and the receipt | AlphaKolect's rule under the recorded fee policy, **as built: the provider's amount less the fee** |
| 5 | **Who bears the fee** | **an attribute of the transaction, or a reference to a versioned fee policy** | the owner's decision and Paystack's collection method |

**Recommendation [R] for (5): a reference to a versioned fee policy** (`payments.fee_policies`: a version, who bears the fee, how the provider collects it, the date it takes effect), recorded on each transaction **at the moment it is credited** (`fee_policy_version`). A policy is more truthful than a free-text attribute because a business can be told which policy applied to a deposit, and a policy that changes does not rewrite past rows. The policy table and the reference are **not** part of the first migration: they wait for the treatment to be confirmed, and until then every credit follows **policy v1, the treatment as built** (the provider deducts the fee; the business bears it, owner Q2 of the earlier Paystack form), written down as such.

| If the treatment is... | Credited to the wallet (4) | Settled to the merchant balance (3) | The fee |
|---|---|---|---|
| **v1 as built: the provider deducts the fee from the amount; the business bears it** | gross − fee | gross − fee | the business's cost, already inside the net |
| **The platform bears the fee** (the owner's alternative) | gross | gross − fee (the provider still keeps it) | **an AlphaKolect expense**, posted separately; (4) ≠ (1) − (2) |
| **The provider collects the fee at settlement, not at the deposit** | gross at confirmation | gross − fee later | recognised at settlement; (4) differs from (3) until then |
| **The payer adds the fee on top** | the amount excluding the fee | the amount excluding the fee | borne by the payer; (1) already includes it |

**What follows.** The columns record (1) and (2) as the provider stated them, **independently of how (4) is derived**, so the books can always show what Paystack said even if the policy changes. The relation among (1), (2) and (4) is written in the policy and tested against the function, never frozen in the table before the treatment is confirmed. Canonical column names in every place (register, migration specification, manifest): **`gross_amount_minor` and `provider_fee_minor`**.

## 8. What this plan does not do

It does not change any other payment behaviour, switch anything on, define the settlement source (`P9_DEPENDENCY_CONTRACT.md` §14), or decide whether Paystack permits a zero fee. Whether a null fee can legitimately mean "no fee" for a dedicated-account deposit is for Paystack's written reply and a real test deposit (D2c), neither of which exists.

## 9. What was built under the authorization (register §19.1)

**Status: code written on `feat/p9-paystack`; the result is whatever CI says on the head that carries it, not this section.** Disposable databases only; the migration is applied to no shared or live database; no provider was called.

| Part | What |
|---|---|
| One rule for a deposit's fee | `deposit-fee.ts`: stated, whole, non-zero, not above the gross, a net of at least 1; used by the Paystack adapter and the fake alike. The port's `feeMinor` is required |
| Adapter | a deposit into a dedicated account is answered only with a usable fee; a missing or null fee is never zero (F-1) |
| Fake provider | every deposit states its fee, with no default; `stateFee` gives any raw answer (F-6) |
| Migration `20261130000100_payments_gross_and_fee` | `gross_amount_minor`, `provider_fee_minor` (both null on older rows, nothing backfilled), validity checks, **no gross-minus-fee constraint**; event findings keyed by the provider's reference, with the event and a reason; `record_finding` and `record_event` replaced (grants to `alphakolect_worker` only) |
| `record_event` | takes gross, fee and credit; unusable figures credit nothing, raise nothing, back off and open the finding at once (F-4); a repeat with another gross or fee goes to review; an older row is never filled in |
| Worker | records the three figures (credit = gross less fee, **a provisional policy**); a refused answer opens the event's finding at the first look; an event the books cannot take is caught, backed off and found, and the pass goes on (F-4, F-5) |
| Tests | the test that read null and zero as the same is replaced; adapter, fake, worker, database (the migration over recorded money in a database of its own), grant inventory and lock plan |

**Differences from the plan above, stated.** (1) A finding is keyed by the provider's reference, not the stored row, because the same notification delivered twice is two rows and must be one finding. (2) `record_finding` kept its name and gained two defaulted arguments, so the audit event keeps one writer; no `record_event_finding` exists. (3) The database accepts a fee of zero as a value; the **rejection of zero is the adapter's** (and the fake's). (4) `platform_list_findings` was **not** changed, so the platform list does not yet show the event or the reason (a contract change, not authorized here). (5) The old shared event marker is no longer written by the worker; rows that exist are left as they are. (6) F-9 and F-10 are not addressed.

**Not tested:** a database failure forced inside `record_event` to exercise the worker's catch (the refusals above it make it hard to reach); nothing against Paystack.

### 9.1 Correction after the first CI run (run 47020065532 on `d79c0ff`, failed)

The database suite failed with 12 tests (925 passed); the API suite did not run. Two causes, both mine:

| Cause | Correction |
|---|---|
| The audit catalog is closed: `payments.finding_recorded` may not carry a `reason` in its summary | The summary is as it was; the event and the reason are kept on the finding row. The catalog is not changed |
| The lock-order guard: `record_event` inserted a finding (a contested insert) and then still had a lock to wait for (L3) | `record_event` writes nothing for unusable figures and answers `invalid:<rule>`; a new operation **`payments.refuse_event(uuid, uuid, text)`** (granted to `alphakolect_worker` only) locks the event, backs it off and records the finding, the contested insert last. The guard is unchanged; `lock-plan.ts` carries `refuse_event` and `record_event`'s earlier footprint |

**What this changes in the description above.** The refusal is no longer one transaction with `record_event` when the books themselves refuse: the worker refuses under the same claim in a second transaction (a crash between the two leaves the event claimed, and it is looked at again; nothing is credited). An answer the adapter refuses goes straight to `refuse_event`. The worker has one new transaction, named in `transaction-classes.test.ts`, and each of its transactions remains one operation. There are now **eleven** functions granted to `alphakolect_worker` and 24 payments functions.

### 9.2 Correction after the second CI run (run 47020929131 on `becd9c4`, failed)

Contracts and the database suite passed; the API suite had 25 failures (2183 passed, 3 skipped) in `worker.test.ts` (24) and `fake-provider.test.ts` (1). **One cause, mine:** the fake provider passed its stored fee, a `bigint`, to the rule that reads a provider's raw answer (a number or digits), so **every fake deposit was refused** as `fee_invalid` and nothing was credited. The fee rule is unchanged and no test was changed: the fake now states its stored fee as digits. The real adapter passes raw JSON and was not affected.
