# Cross-phase integration plan, P9 to P15

## Current programme tracker and handover

The project accepted this operating baseline. P10 and P12 take priority while Paystack-specific work is
on hold. The historical integration plan below still records the technical
dependencies. This update changes the work order and preserves each lane's
review, implementation, and release approvals.

| Lane | Current position and next action |
| --- | --- |
| P9 | **Paystack-specific work on hold.** Preserve the internal payment architecture, adapter boundary, and sandbox checkout and refund evidence. Keep [draft #53 at `8f1eaf97`](https://github.com/paxalpha/alphakolect_web/pull/53) and [settlement draft #36](https://github.com/paxalpha/alphakolect_web/pull/36) available for later review. P9 remains open. |
| P10 | **Priority, design review.** In [draft #52 at `0391569`](https://github.com/paxalpha/alphakolect_web/pull/52), collect attributable P10/P4/P5 technical dispositions for D0-01 through D0-07 against the exact reviewed head. Reconcile the contract and obtain a second independent review. D0-08 still requires explicit base approval and separate implementation authorization. |
| P12 | **Priority, in parallel with P10.** Take the provider-independent outbox foundation in [draft #16 at `05935cff`](https://github.com/paxalpha/alphakolect_web/pull/16) to independent review. The lane requires separate project-lead authorization before coding, a reviewed category 26/27 map, and resolution or authorized risk disposition of P-25 before relying on the guard. |
| P11 | **Slice A blocked.** Keep [draft #15](https://github.com/paxalpha/alphakolect_web/pull/15) in planning. Resume when its entry gates are satisfied, including the approved P10 enforcement dependency and the exact resulting base. Reconcile applicable P12 job dependencies before enabling loan and investment schedules. |
| P13 | Continue payments-disabled frontend integration and verification wherever the API contract is stable. Use [draft #43](https://github.com/paxalpha/alphakolect_web/pull/43) as the integration evidence baseline. Keep provider-dependent journeys gated. |
| P14 | Continue legacy parity, business-rule traceability, and the P-25 closure package in [draft #18](https://github.com/paxalpha/alphakolect_web/pull/18). P-25 remains open at 53/50 qualifying attempts. WP-5/WP-6 remain blocked. |
| P15 | Continue review of backup, restore, rollback, monitoring and runtime-role controls in [draft #19](https://github.com/paxalpha/alphakolect_web/pull/19). Deployment and cutover require separate approval. |

For P12's first review, verify the transactional enqueue boundary, same-key
replay, rejection of a changed payload under the same key, and producer rollback
on enqueue failure. Keep this slice review free of provider adapters, runtime
grants, financial schedules, and identity collection. Later P12 provider or
identity decisions retain their own gates. P0–P8 remain subject to any outstanding
integration and acceptance checks.

Pause Paystack DNS, ingress setup, endpoint registration, replay, DVA and other
provider operations. Retain the approved R8 hostname and port in #53. Resume
only when provider integration is needed and the scope is authorized, starting
from the recorded DNS target, deployment, public TLS and signed-forwarding gaps.
Accounting posting awaits approval, and live DVA activation awaits confirmation
of multi-business eligibility. Keep both Paystack test fields blank and live
payments off. Keep all phase PRs draft and unmerged. Production remains NO-GO
until the applicable release gates pass.

### Parallel review handoff

- **P10, D0-01 through D0-07.** Record each technical owner's written decision
  against the current reviewed head. Resolve the S3 database read boundary and
  refusal contract, S4 authority before mutation, and coverage for scheduled jobs,
  including unclassified operations and explicitly deferred jobs. Confirm the
  trusted apply/lift source, replay ordering, grants, and category 23 lock footprint.
  The existing decision-request comment predates the delegated owner direction;
  ask reviewers to use the [current decision record at `0391569`](https://github.com/paxalpha/alphakolect_web/blob/0391569ee8b312cb31b13bfbdb92c222a15f889a/docs/architecture/P10_RESTRICTION_D0.md#d0-owner-decision-record).
  All technical dispositions remain pending. D0-08 records reconciled independent
  acceptance, exact base approval, and separate authority to start coding.
- **P12, outbox foundation.** Review the [first-slice scope at `05935cff`](https://github.com/paxalpha/alphakolect_web/blob/05935cffc9e92cdb4ad00fa607807f1552a8e2c2/docs/architecture/P12_IMPLEMENTATION_PLAN.md)
  and confirm manifest rows J-01, J-02, J-07, J-13, and J-14. Verify the
  eight-argument enqueue contract, strict deduplication and rollback, tenant
  isolation, and owner-only execution. Before coding, record independent acceptance,
  separate project-lead authorization, the exact implementation base, the reviewed
  category 26/27 map, the P-25 disposition, and the Step 0 guard results with the
  exact main, P9, P10, and P11 comparison SHAs.
- **P15, SSH evidence.** The supplied hardening summary reports root password
  authentication disabled, root key access verified before the change, and
  non-root password authentication preserved. Post-reload root-key verification
  remains pending. Track this as server access evidence. P15 acceptance also
  requires separate deployment, monitoring, backup, restore, and rollback evidence.

### Exact-head review questions

**P10 D0 technical responses.** Use [draft #52 at `0391569ee8b312cb31b13bfbdb92c222a15f889a`](https://github.com/paxalpha/alphakolect_web/pull/52)
as the review target. It includes the delegated owner direction. The discussion
request refers to the earlier draft. No technical responses were present in the
discussion, submitted reviews, or inline comments when checked.

| Decisions | Written disposition needed |
| --- | --- |
| D0-01 | P4 and P5 confirm the exact protected S3 reader entry point, single PostgreSQL statement snapshot, reader inventory, and success/refusal result shape. P10 confirms the proposed billing refusal mapping. |
| D0-02 and D0-03 | P10, P4, and P5 identify the trusted transition record and allowed callers. Confirm the immutable merchant/action/target binding, replay after completion, stale version handling, and the order of these checks under concurrent retries. |
| D0-04 | P4 and P10 confirm how the summary combines concurrent restriction types, preserves unrelated restrictions after a lift, and reports drift. |
| D0-05 | P10 and P5 identify every protected writer and job boundary. Confirm refusal before mutation, deny unclassified operations, and name any job that must remain disabled until coverage is ready. |
| D0-06 and D0-07 | P10, P4, and P5 confirm the issuer and definer caller graph, narrow grants, direct-call refusal, category 23 lock footprints, contested indexes, and cutover conditions. |
| D0-08 | After technical reconciliation, the independent reviewer records the verdict. The project lead separately records the exact base, migration ownership, landing order, and authority to start coding. |

Each responding owner should identify their role, reviewed SHA, decision ID,
date, disposition, and written evidence. Record partial responses by owner and
leave every unsupported disposition pending.

**P12 outbox-only independent review.** Review [draft #16 at `05935cffc9e92cdb4ad00fa607807f1552a8e2c2`](https://github.com/paxalpha/alphakolect_web/pull/16),
including plan sections 5.1, 6.5 and 12.1 and the function manifest. No review
submission or discussion decision was present when checked.

| Topic | Review question and evidence required |
| --- | --- |
| First-slice boundary | Confirm J-01, J-02, J-07, J-13 and J-14 with no runtime EXECUTE. Reconcile J-02 and J-07 eventual runtime grants with the first-slice denial, and J-13's manifest coverage of deliveries and notifications with section 12.1's outbox-only retention. |
| Producer contract | Confirm the eight-argument enqueue signature, unversioned event name plus separate schema version, and tenant identity derived from the producer's locked subject. Decide the dedupe-key namespace and prove that different merchants cannot reuse a key to receive the other's event ID. |
| Atomicity and concurrency | Accept the test matrix for exact duplicate replay, conflicting payload rollback, dense sequence checks, two-connection enqueue and claim races, expired leases, and bounded retention that preserves live or claimed rows. |
| Scope and lock gate | Confirm category 26/27 modes and acquisition order with the combined guard. Record P-25 disposition, Step 0 comparisons and the exact accepted base before coding. Keep dispatch, delivery, runtime grants, providers and financial schedules outside the slice. |

The independent reviewer should return an exact-head disposition and identify
any replacement for an unresolved contract. The project lead records coding
authorization separately after the prerequisites pass.

## Historical integration proposal

**Status:** proposal by the parent for the reviewer, 30 November 2026. **Nothing here is authorized**: no migration, merge, deployment, provider operation or branch restructure. It answers the reviewer's request for one explicit sequence before cross-dependent code starts. The branch bases stay as they are (P10 and P15 on `feat/p9-paystack` at `7a80448`; P11 to P14 on `main` at `031e4db`); this plan says what each lane may rely on and when.

## 1. Dependencies that must exist before a caller is built

| Object | Owner | Needed by | Exists today in | Planned first migration or document | Re-review when it changes |
|---|---|---|---|---|---|
| `util.wat_date`, `util.wat_midnight` | P10 | P9 (deposit date), P10, P11, P12 | no branch | P10 step 0a (its first migration) | any change to either signature or volatility |
| Shared money arithmetic and the range rule | P6 | P9, P10, P11 | no single owner today (P14 inventory) | P6 submission, to be accepted | the rounding or ceiling rule |
| Lock category map 18 to 28 in the guard | P12 (22, 24 to 28), P10 (19, 23), P11 (20, 21), P9 (18) | every lane with a lock | the guard knows 0 to 18 | one reviewed change to the guard's map | any category added or moved |
| `jobs.enqueue_event` and the outbox | P12 | P10 events, P9 `record_inflow` through the limit hook | no branch | P12 outbox foundation | the signature, duplicate policy, sequence rule |
| Restriction state row, `apply_restriction`, `lift_restriction`, `assert_authority` change | P10 builds, P4 and P5 approve | every S5 operation, P11 maturity, P12 | no branch | P10, after P4/P5 approval | the lock mode, the categories, the outcomes |
| `payments.check_settled_share` and the settlement source | P9 | P10 `settle_merchant` | no branch | P9 after the source is decided | the signature, outcomes, source |
| The fee correction and the gross and fee columns (Option B) | P9 | statements, reconciliation, P10 | defect present | P9 fee correction: authorized by the reviewer on 30 November 2026, validity-checked columns before Paystack replies, historical rows NULL; **any policy-specific constraint only after Paystack confirms the treatment and the reviewer approves** | the fee rule |
| P6 chart and templates for the loan charge and billing | P6 | P10, P11 | partial | P6 confirmation | any account or template |
| The role matrix, manifest and validator | P15 with P9 and P14 | every grant | no | P15 | any function added or granted |
| The limit hook in payments order creation | P9 owns, P12 supplies the functions | P12 KYC limits | no | after P9 defines the hook | the hook's signature |

**Existing money-moving operations the restriction lock must cover.** P8's savings withdrawals and wallet movements are S5 and live in a closed phase: the lock (category 23, after their own locks) is a change to P8-owned functions by forward migration. **P10's classification table lists every existing S5 operation, and P14 verifies the list against the code**; a missed one is a hole in the restriction.
## 2. Waves (proposal)

**Wave 0, shared foundations (small, independent, each reviewed alone):** the WAT functions (P10, step 0a); P6's arithmetic and range rule; the guard's category map for 18 to 28 together with a **fixed P-25** (the guard is not evidence until then); the role matrix and manifest skeleton (P15).
**Wave 1, the contracts' first implementations:** P12's outbox and `jobs.enqueue_event` with the strict duplicate policy; P10's restriction record (with P4 and P5 approval); P9's fee correction (once authorized; the schema migration for gross and fee, with the incidence constraint, after Paystack confirms).
**Wave 2, the domains:** P10 billing (needs waves 0 and 1 and P9's settled-share function); P11 loans, its first slice without the charge, then the charge after P6's confirmation (needs wave 0 and the restriction lock); P9's settlement implementation once the source is decided.
**Wave 3, around them:** the rest of P12 (notifications, documents, support, KYC limits through P9's hook); P15 runtimes, the executable validator and the deployment checks; P13 screens, each only against merged and reviewed API contracts.
**Wave 4, combined validation:** P14's journeys and invariants on the integrated result; the closures of P-22, P-24 and P-25 with evidence.
**Work that depends on no open decision may start earlier inside its lane once that lane's plan is approved** (for example P11's products and applications, P13's shell and authentication, P10's invoice calculation, P12's outbox tables).

## 3. How the existing topology is integrated (no restructure now)

The parent-owned integration branch of decision D-11 is created **at the start of wave 1**, from `main`, and merges each lane's reviewed change in the order above, each only after the reviewer's verdict on that slice and green CI on its own head; every integrated SHA is recorded. P10's and P15's older base (`7a80448`, documents only against the current P9) is reconciled by the pin register, not by rebasing. P12, P11, P13 and P14 stay on `main` until their slice is integrated. **Planning-only dependencies** (decisions cited, nothing called) need no code on the base; **implementation-required** ones need the object in the integration base before the caller's migration runs, and a clean database install must apply them in that order. **Which upstream change re-opens a downstream review:** the last column of section 1.

## 4. What this plan does not do

It authorizes no merge and no code. D2a to D2c, wallets, deposits, payouts, tunnels, signing secrets, deployment, identity collection and live provider operations remain separate authorizations that no plan approval grants.
