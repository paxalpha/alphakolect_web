# Dependency pins, by path and the commit that last changed it

**Status:** refreshed 30 November 2026 to the heads in the parent's order. **Supersedes the head-only table in plan §6** (which
keeps the ancestry fact). A pin here is **a version P14 relies on, not code present in P14's tree** (P14 branches from `main`).
Each pin records the path, the last commit that changed it on the branch named, and the branch head it was read at, so a later
head that does not touch the path leaves the pin valid. **What would invalidate a pin:** a later commit that changes that path.
Everything below was read with `git log -1 <ref> -- <path>`; "documents only" means no file outside `docs/` in the interval.

## 1. Branch heads at this refresh

| Lane | Branch | Head | Base |
|---|---|---|---|
| main | `main` | `031e4db138c6955d16a17b27998c5dc54a26eb10` | n/a |
| P9 | `feat/p9-paystack` (PR #13) | `9e44a16c356a508ae47cac0a9844a0d66ec94043` | `main` |
| P10 | `feat/p10-billing-paystack` (PR #14) | `655b16893d39346c1e32f3ab9ad65460bb50fd9c` | `feat/p9-paystack` |
| P11 | `feat/p11-loans-investments` (PR #15) | `8c204b91e976dcf93324fde74f428b63bf56570c` | `main` |
| P12 | `feat/p12-platform-services` (PR #16) | `7c5c4f4d132ea9dc72c3456e7c0bf2760a2cb08b` | `main` |
| P13 | `feat/p13-frontend` (PR #17) | `397b3cb8be1fc43ee5afd5ffde54becdf84bd3a9` (unchanged since the last refresh) | `main` |
| P15 | `feat/p15-infrastructure` (PR #19) | `db9281959185c94a83cce6674c20212fe0950c21` ("or newer": this is the head I read) | `feat/p9-paystack` |

## 2. The pins

Kind: **PO** planning-only (P14 reads the document; nothing runs); **IR** implementation-required (P14 needs the code in the tree
under test before it can produce evidence).

| Relied on | Path | Last changed by | Branch | Kind | Used for | Would invalidate |
|---|---|---|---|---|---|---|
| P9 dependency contract | `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `1277975` | P9 `9e44a16` | PO | What downstream may rely on; account 1100; nested footprints (§9); the kyc call chain (§10); the two-sided role check (§6.1) | Any later commit to this file |
| P9 cross-phase contract | `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | `13f551a` | P9 | PO | The three operations of the financial flow | A later commit |
| P9 hostile validation | `docs/architecture/P9_HOSTILE_VALIDATION.md` | `379830e` | P9 | PO | P9's own hostile section (gate G-1 reading) | A later commit |
| P9 implementation plan | `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `0225ce9` | P9 | PO | Paystack decisions, conditions, D2 gates | A later commit. P10 and P15 trees hold an older copy (last changed `7a80448`); P11, P12, P13 hold `10d7243` |
| P9 money-flow matrix | `docs/architecture/P9_MONEY_FLOW_MATRIX.md` | `0e97374` | P9 | PO | Fund flows | A later commit |
| P9 DVA research | `docs/architecture/P9_PAYSTACK_DVA_RESEARCH.md` | `a87c47f` | P9 | PO | Settlement, identity, fee | A later commit |
| Cross-phase decisions | `docs/architecture/CROSS_PHASE_DECISIONS.md` | `9e44a16` | P9 | PO | D-01 to D-11, §10, §11 | A later commit |
| Review package | `docs/architecture/CROSS_PHASE_REVIEW_PACKAGE.md` | `7511faa` | P9 | PO | The heads the reviewer read | A later commit |
| Head update | `docs/architecture/CROSS_PHASE_HEAD_UPDATE.md` | `c94848f` | P9 | PO | The 64-commit interval from `7a80448` (documents only, per the reviewer) | A later commit |
| P9 lock plan (code) | `packages/db/test/support/lock-plan.ts` | `426fc43` | P9 `9e44a16` and `main` (same commit) | IR | The declared lock footprints. **Not changed on P9's branch since `main`'s version**: the nested footprints P9 states in its contract (§9) are in the document only, not in the guard | A later commit to the file |
| Worker role check (code) | `packages/db/sql/checks/worker-role.sql` | `d3391ff` | P9 | IR | The check P-22 says does not reject excess function grants | A later commit |
| Role bootstrap (code) | `packages/db/sql/bootstrap/roles.sql` | `dc3934e` | P9 | IR | The four roles | A later commit |
| Paystack adapter (code) | `apps/api/src/integrations/payments/paystack-provider.ts` | `3a162bb` | P9 | IR | Provider behaviour; the `kobo()` parser (register §11) | A later commit |
| Money type (code) | `apps/api/src/platform/money.ts` | `3106e1f` | P9 and `main` | IR | D-09 inventory | A later commit |
| OpenAPI spec | `packages/contracts/openapi/v1.json` | `5c53edb` on P9 | P9 | IR | The Paystack-era API surface | A later commit; `main`'s spec is older |
| P10 plan, revision 9 | `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `655b168` | P10 `655b168` | PO | Billing design, restriction, events | A later commit |
| P10 plan (earlier) | `docs/architecture/P10_IMPLEMENTATION_PLAN.md` | `d147dbc` | P10 | PO | Earlier text, superseded by revision 9 where they differ | n/a |
| P10 contract requests to P9 | `docs/architecture/P10_P9_CONTRACT_REQUESTS.md` | `96ff04c` | P10 | PO | What P10 asks of P9 | A later commit |
| P10 chart submission to P6 | `docs/architecture/P10_P6_CHART_SUBMISSION.md` | `ed20d29` | P10 | PO | Chart and template additions (D-06) | A later commit |
| P11 plan | `docs/architecture/P11_IMPLEMENTATION_PLAN.md` | `8c204b9` | P11 `8c204b9` | PO | Loans, repayments, maturity, event scope | A later commit |
| P12 plan | `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `7c5c4f4` | P12 `7c5c4f4` | PO | Outbox, kyc functions, documents, locks | A later commit |
| P13 plan | `docs/architecture/P13_IMPLEMENTATION_PLAN.md` | `397b3cb` | P13 | PO | Frontend; presentation-only money | A later commit |
| P15 plan | `docs/architecture/P15_IMPLEMENTATION_PLAN.md` | `db92819` | P15 `db92819` | PO | Runtime, deployment | A later commit |
| P15 role and runtime matrix | `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `9d9bb3f` | P15 | PO | The matrix the deployed-identity check is gated on (reviewer: still incomplete, still lists a P10 `PUBLIC` EXECUTE and `IMMUTABLE` for both WAT functions) | A later commit |
| Lock analysis (code) | `packages/db/test/support/lock-analysis.ts` | `426fc43` | `main` and P9 | IR | The guard under P-25 | A later commit |
| Business rules | `docs/business/BUSINESS_RULES.md` | `a3e801a` | `main` | PO | The rules and their sentences (wallet wording) | A later commit (the owner's approved rules) |
| Restructuring map | `docs/architecture/RESTRUCTURING_MAP.md` | `e9c6882` | `main` | PO | Phase exit criteria | A later commit |

P14's own documents are pinned by the head named in each report, not here (a document cannot pin its own commit).

## 3. What the table says about the trees

1. **P9's code and documents are on `feat/p9-paystack`, not on `main`.** Verified at this refresh: P10 (`655b168`) and P15
   (`db92819`) still have merge-base **`7a80448`** with P9's head `9e44a16`, and are each **70 commits behind it** (the reviewer
   counted 64 at `c94848f`; six more commits since). The interval `7a80448..9e44a16` changes **no file outside `docs/`** (0 of the
   changed files). So P10 and P15 lack current P9 **documents** and contracts, **not** P9 code that differs from what they hold.
2. **P11, P12, P13 hold only the `10d7243` copies of the P9 documents**, from `main`'s lineage: any P9 statement they quote is a
   snapshot, and the path-and-commit column shows how far each is from the current copy.
3. **No pin is an approval.** P14 relies on a version; whether the version is right is for each phase's reviewer.
