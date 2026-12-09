# Cross-phase integration plan, P9 to P15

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
