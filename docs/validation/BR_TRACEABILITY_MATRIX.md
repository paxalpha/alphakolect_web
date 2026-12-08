# Business-rule traceability matrix: design and first pass

**Purpose.** The restructuring map's P14 exit is "BR traceability report: every BR-x.y covered". This document says how that
report is built and shows its first pass, over the tests that exist on `main` at `031e4db`. **Status:** draft for the
independent reviewer. The first pass is **title-level** for most rows (see the depth column); WP-2 in the plan upgrades it.

## 1. What the matrix traces

**Rows (50):** the 46 numbered rules of `BUSINESS_RULES.md` (10.6a and 10.6b counted apart), the permissions table of section
3 (row `3.0`), and the three TransactPay questions T1 to T3.

**The specification is the rules *as amended by the owner's later decisions*.** The rules say that once confirmed "these rules
become the specification", but the owner has since answered further questions that refine them, in forms under
`docs/business/` (for example P8 Q4 refines rule 6.1; D1 moved the assigned-customer rule from P5 to P7/P8; D9 added the
two-year exception to 11.2). Only one amendment (11.2) was written back into `BUSINESS_RULES.md`. So each row's last column
names **the amendment that applies**, and §5 lists the amendments found. A matrix that checked code against the bare rule
text would flag correct code as wrong (rule 6.1 is the example) and would miss real drift.

## 2. Design

### 2.1 Columns

| Column | Content |
|---|---|
| Rule | The number, as in `BUSINESS_RULES.md` |
| Rule (short) | Its content in a few words; the file is authoritative |
| Coverage kind | **SW** software test · **PROC** process or document evidence · **EXT** an external fact or decision |
| Status | One of the values below |
| Evidence at `031e4db` | The test file and the test or describe **title** (never only a rule tag); for PROC/EXT, the document |
| Depth | **B** the test body was read in this session and asserts the rule · **T** title, tag or describe read only |
| Gap, amendment or note | What is missing; the owner decision that refines the rule; a rewording problem |

### 2.2 Status values (no blank cells; every row has exactly one)

| Status | Meaning |
|---|---|
| **COVERED** | A test on `main` asserts the rule. IMPL evidence, not PROD |
| **PARTIAL** | Part of the rule is asserted; the rest is named in the last column |
| **GAP** | The rule is buildable now and has no test. Written as a gap, with who should add the test |
| **NOT BUILT (Pn)** | The feature the rule governs does not exist yet; the phase that will build it is named |
| **EXTERNAL** | The rule cannot be shown until an outside decision or fact exists (provider, lawyer, owner) |
| **PROCESS** | Not a software property; evidence is a document, a record or the owner's confirmation |

A flag may be added to any status: **REWORDING** (the rule's text names something that no longer holds, such as TransactPay,
so the test checks the observable effect and the owner is asked to confirm the reading, problem P-01).

### 2.3 Naming and finding tests

1. **Cite by file, title and commit.** Line numbers drift; titles are searchable; the commit pins the tree. After a lane merges,
   citations are re-verified (plan WP-7).
2. **Convention proposed for new tests** (to the lanes that write them, since P14 writes no code): put the rule number in the
   test title, `BR-5.6: …`, as the P8 and P9 tests already do. Today a search for the number finds the title in only 20 rules
   (plan §2, F7).
3. **A header comment is not evidence.** `savings.test.ts` names BR-5.3, 5.5, 5.6, 6.1 and 6.2 in a header; each is counted
   only where a test body asserts it.

### 2.4 Checks the matrix itself needs (proposed; each would be a CI guard written by a lane, not by this phase)

1. Every rule number in `BUSINESS_RULES.md` has a row, and every row's rule number exists.
2. Every test file cited exists, and every cited title is found in it at the commit stated.
3. No row is blank, and no row is COVERED without a file and a title.
4. A rule newly tagged in a test title appears in its row.

Until such a guard exists the matrix is checked by hand at each lane merge. This is the same pattern as the repository's other
registry guards (spec drift, route parity): a document that can drift is tied to the code by a failing check.

### 2.5 From the matrix to the report

The final report is the matrix, with each COVERED row re-run in CI on a named commit and each PROCESS/EXTERNAL row carrying its
evidence, and then **split by evidence class** (plan §1): how many rows are IMPL-proven, how many SANDBOX-observed, how many
UAT-accepted, and which are PROD gates still open. The words "every rule covered" are used only if no row is GAP, and with the
unbuilt and external rows named beside them.

## 3. First pass (pin `031e4db`)

Depth **B** rows were read in full for this pass; all others are **T**. Test files are under `packages/db/test` (`db:`) or
`apps/api/test` (`api:`).

| Rule | Rule (short) | Kind | Status | Evidence at `031e4db` | Depth | Gap, amendment or note |
|---|---|---|---|---|---|---|
| 1.1 | Nothing is live; all data is test data | PROC | PROCESS | Owner statement F-A1; parity inventory §5; owner form Q1 | - | Confirmed again at UAT |
| 1.2 | Test data may be reset; nothing carried over | PROC | PROCESS | Same; TARGET_ARCHITECTURE §25 (no data migration) | - | Confirmed at UAT |
| 1.3 | Automatic billing paused until the new billing is ready | SW | NOT BUILT (P10) | Map P10 exit: "BR-1.3 (global pause flag)" | - | Nothing bills on `main`, so it holds vacuously; the test arrives with P10 |
| 1.4 | The owner owns every account; the son has a separate login | PROC/EXT | PROCESS | Map §6 SEC-1, SEC-12 (owner: done; verification pending) | - | A PROD fact, not a code property |
| 2.1 | Anyone may sign up | SW | COVERED | api: `identity/accounts-api.test.ts` "audits the signup and the verification"; "answers a signup for an existing email exactly like a new one…"; "limits signups per email (D13)" | T | Abuse limits (D13, D14 CAPTCHA hook) are by design; the September signup wave (inventory §0.2) argues for an abuse test at integration |
| 2.2 | A business is real only after confirming its email | SW | COVERED | api: `tenancy/merchant-lifecycle-api.test.ts` "reactivating a never-verified signup returns it to pending verification (BR-2.2)"; db: `merchant-lifecycle.test.ts` "an unverified signup can be deactivated, and reactivation returns it to pending_verification (BR-2.2)"; the activation on verification is asserted in `accounts-api.test.ts` (title above) | T | Read the activation assertion's body (WP-2) |
| 2.3 | A Live wallet only after confirming email; nothing for unconfirmed | SW | COVERED | db: `payments.test.ts` "BR-2.3: a business gets a wallet only once its email is confirmed, and only one" (an unverified business gets no wallet; a verified one gets exactly one); api: `payments/worker.test.ts` "wallets (BR-2.3)" | B | **Provider-specific**: wallet creation is switched **off** in P9 until Paystack answers (P9-23); re-pin on PR #13. Legacy defect X1 |
| 2.4 | Close the ~197 virtual accounts made for fake sign-ups | PROC/EXT | EXTERNAL **REWORDING** | P9 plan §16.12 workstream G: a checklist is written, nothing done | - | Names TransactPay; owner Q7. A PROD action, never a test |
| 2.5 | 90-day free trial from sign-up | SW | NOT BUILT (P10) | Map P10 exit; TARGET_ARCHITECTURE D2 ("trial start, OPEN-10") | - | The legacy hard-coded 90 days |
| 3.0 | Who can do what (the permissions table) | SW | PARTIAL | api: `authorization-matrix.test.ts` (every permission endpoint × 13 kinds of actor), `authorization-declarations.test.ts`, `authorization-policy.test.ts`; `tenancy/role-permissions-api.test.ts`; `platform/platform-staff-api.test.ts`; db: `row-level-security.test.ts`, `role-permissions.test.ts`; agents: `savings.test.ts` "D1: an agent records only for their own customers now" and "BR-3: agents never approve" | T | Customers "pay contributions and loan repayments from their Live wallet" is not built (P8b/P11). **Amendment D1**: the assigned-customer rule moved from P5 to P7/P8 |
| 3.1 | Nobody sees or changes another business's data | SW | COVERED | api: `tenancy/isolation-matrix.test.ts` ("another tenant's resources are not found (T15)"; "the matrix covers every tenant endpoint in the registry"; "collections show nothing of another tenant"), `tenancy/tenant-scope-guard.test.ts`; db: `row-level-security.test.ts`, `tenant-schema-guard.test.ts` | T | Not named by rule number. Legacy defect X10. Platform cross-tenant reads are permission-gated and audited (P5): the integration plan re-checks them |
| 4.1 | Only Live wallets hold real money; each is a provider virtual account | SW | PARTIAL **REWORDING** | db: `payments.test.ts` describe "Live wallets (BR-2.3, 4.1–4.3)"; api: `payments/payments-api.test.ts` | T | Names TransactPay (P-01). That *only* Live wallets hold money is a design property of the ledger (savings movements post to books, not to the provider); no negative test. Custody (OPEN-12) is EXTERNAL |
| 4.2 | Every customer gets a Live wallet | SW | EXTERNAL | db: `payments.test.ts` "customer wallets (Q7, OPEN-12): money is held, off the books" (the **gated** state only) | T | Cannot be shown until custody (OPEN-12) and Paystack's customer-identity answer (P9-30, P-02) |
| 4.3 | Every business and the platform have a Live wallet | SW | COVERED | db: `payments.test.ts` describe "the Platform Live wallet (Q6, BR-4.3)", "Live wallets (BR-2.3, 4.1–4.3)"; api: `POST /v1/platform/wallet` in `payments/payments-api.test.ts` | T | Wallet **creation** is gated off pending Paystack (P9-23) |
| 4.4 | Collection, Target Savings and Loan wallets are records only | SW | PARTIAL | db: `savings.test.ts` "every projection equals its lines"; ledger accounts 2100 (collection) and target savings are ledger projections; `ledger.test.ts` | T | Loan wallet: NOT BUILT (P11). No provider call is made by a savings movement; not asserted by name |
| 4.5 | Money never moves from a Live wallet into a Collection or Target wallet | SW | GAP | None: it holds because no operation does it (Live-wallet collection is P8b) | - | When P8b lands it needs a negative test: a Live-wallet collection moves Live-to-Live and **records** in the Collection wallet |
| 5.1 | One package at a time | SW | COVERED | db: `savings.test.ts` describe "enrolment (BR-5.1, Q10)" "one package at a time; a change with no cycle running takes effect now"; api: `savings/savings-api.test.ts` "packages and enrolment (…BR-5.1…)" | T | **Amendment Q10**: a change during a running cycle waits for the next cycle |
| 5.2 | A savings cycle is 31 days | SW | COVERED | db: `savings.test.ts` "BR-5.2, Q3: a cycle is 31 days from the first contribution; the next starts with the first after them" | T | **Amendment Q3** (cycle start). Legacy default was 31 as well |
| 5.3 | Cash collection: agent records, hands cash over, business approves | SW | COVERED | db: `savings.test.ts` describe "cash collections (BR-3, 5.3, 5.6; D1)" and "remittances and fees (…)", "approves the collections the cash covers; the rest stay recorded; savings grow only on approval"; api: `savings-api.test.ts` "the agent records for their own customer; the customer is credited only when the remittance is approved" | B | **Amendment Q5** (a shortfall: collections the cash covers are approved, the rest stay recorded) |
| 5.4 | Live-wallet collection: customer's wallet to the business's, and recorded in the Collection wallet | SW | NOT BUILT (P8b) **REWORDING** | Map P8b: "production flag off until OPEN-12" | - | The provider cannot transfer between accounts (P-01); it will be a book entry. Gated by custody |
| 5.5 | Remittance and approval apply only to cash | SW | PARTIAL | db: `savings.test.ts` describe "remittances and fees (… BR-5.5 …)" | T | Only the cash channel exists, so "Live-wallet collections need no remittance" is untestable until P8b. Owner approved 5.5 inline |
| 5.6 | A cash collection counts on approval; a Live-wallet collection counts immediately | SW | PARTIAL | db: `savings.test.ts` "the customer's agent records: cash with the agent and awaiting confirmation; savings do not move (BR-5.6)", "…savings grow only on approval" (balance 2100 is 400,000 after approving 500,000 with a 100,000 fee); api: `savings-api.test.ts` describe "the customer's own savings (BR-5.6)" | B | Live-wallet half NOT BUILT (P8b). Owner approved 5.6 inline |
| 6.1 | One fee type per package; first-contribution fee, or percentage | SW | COVERED | db: `savings.test.ts` "BR-6.1 in the schema: a package never holds both fee rules"; "a fixed or a flexible package, with exactly one fee rule"; "on a flexible package the whole first contribution of a cycle is the fee"; first-contribution fee read in the 5.3 test (fee 100,000 to account 4100, savings 400,000) | B | **Amendment Q4**: on a *fixed* package the first-contribution fee is **one day's amount**, not "the whole first contribution" as the rule's text says (the owner answered 25 Oct 2026). The rule text and the code differ by an owner decision, recorded here (P-20) |
| 6.2 | Each percentage deduction is its own entry with a transaction ID and a description | SW | COVERED | db: `savings.test.ts` "Q2, BR-6.2: the percentage, rounded down to the kobo, as its own entry with its narrative" | T | **Amendment Q2**: rounded down to the kobo, in the customer's favour. Read the body for the transaction ID and the example narrative |
| 7.1 | Withdraw from the Collection or the Target Savings wallet | SW | COVERED | db: `savings.test.ts` describe "withdrawals and target savings (BR-7.1–7.4; …)", "savings moved into target savings, and withdrawn from there at any time"; api: `savings-api.test.ts` "pays cash, moves to target savings, never above the balance; a retry pays once" | T | |
| 7.2 | A withdrawal goes to cash, or to loan repayment | SW | PARTIAL | Cash: same tests as 7.1. Loan repayment: none | - | **NOT BUILT (P11)** for the loan destination; problem P-05 |
| 7.3 | A withdrawal reduces the wallet's balance straight away | SW | COVERED | db: `savings.test.ts` "cash from savings: the balance down at once, never above it (BR-7.3, 7.4)" (balance 590,000 after a 400,000 withdrawal) | B | Legacy defect X3 (the withdrawal never reduced the customer's balance) |
| 7.4 | No withdrawal above the balance | SW | COVERED | Same test (a 590,001 withdrawal is refused `insufficient_balance`, balance unchanged); `savings-races.test.ts` "two withdrawals of the whole balance at once — one paid, the other refused (BR-7.4; … runs)"; `ledger.test.ts` "the non-negative rule: a customer's savings never go below zero (BR-7.4)" | B | Owner approved 7.4 inline. A concurrency suite proves it under race |
| 8.1 | Loans, applications, approvals, repayments are in scope | SW | NOT BUILT (P11) | None | - | |
| 8.2 | A repayment from the Live wallet: customer down, business up, loan down | SW | NOT BUILT (P11) **REWORDING** | None | - | Book entries, not a provider transfer (P-01) |
| 8.3 | A repayment can come from a withdrawal (rule 7.2) | SW | NOT BUILT (P11) | None | - | |
| 9.1 | Investments, charges, tiers/KYC, support, FAQs, announcements, accounting are all kept | SW | PARTIAL | Accounting: db `ledger.test.ts` "a business's own account: renamed, archived, restored, never deleted (§3.1, BR-9.1)", "a merchant-defined account (BR-9.1)…"; api `ledger/ledger-api.test.ts` "the business adds its own account (BR-9.1)…" | T | Investments P11; KYC, tiers, support, FAQs, announcements P12; **charges and fees: no phase (P-11)** |
| 10.1 | Price depends on the number of agents (the tier table) | SW | NOT BUILT (P10) | None | - | |
| 10.2 | Prices viewed and edited in the platform admin; billing uses the current prices | SW | NOT BUILT (P10) | None | - | Legacy defect X17 |
| 10.3 | After the trial, billed monthly from the business's Live wallet to the Platform Live wallet | SW | NOT BUILT (P10) **REWORDING** | None | - | With Paystack this is a book entry between two wallets, no provider call (P9 §16.6, owner Q5) |
| 10.4 | Insufficient funds ⇒ suspended; owner/staff see the Subscription page with the exact amount; agents blocked; customers view-only | SW | NOT BUILT (P10, P13) | None | - | Behaviour per audience; needs the frontend (P13) for the redirect |
| 10.5 | Paying restores access automatically and immediately | SW | NOT BUILT (P10) | None | - | |
| 10.6 | Only active agents are counted in the price | SW | see 10.6a and 10.6b | The clarification replaced this wording (P-03) | - | Kept as a pointer |
| 10.6a | Billing: an agent with no activity for 15 days or more is inactive and not billed | SW | NOT BUILT (P10) | None | - | "Activity" is undefined (the rule says "still to define"; proposed: a login or a recorded collection) |
| 10.6b | A deactivated agent cannot log in to the mobile app, from the moment of deactivation | SW | COVERED | api: `identity/agent-auth-api.test.ts` describe "deactivation (BR-10.6b, T5)"; `identity/authenticate.test.ts` "a deactivated membership, on the very next request (BR-10.6b)"; db: `audience-checked-refresh.test.ts` "a deactivated agent cannot refresh (BR-10.6b)"; `identity-session-functions.test.ts` "a disabled identity or a deactivated membership invalidates live sessions immediately (BR-10.6b)" | T | The strongest-covered rule: four tests at two levels |
| 11.1 | Money records are never deleted; a mistake is a visible reversing entry | SW | COVERED | db: `ledger.test.ts` describe "reversal (TA-4, BR-11.1)"; `ledger-invariants.test.ts` "immutability applies even to the table owner"; `savings.test.ts` "before approval, with a reason: reversed in the books; after approval, refused"; api: `ledger/ledger-api.test.ts` describe "reversal (TA-4, BR-11.1)" | T | Legacy defect X6 |
| 11.2 | Records are kept indefinitely; one exception: the activity record, two years | SW | PARTIAL | The exception: `retention-rules.test.ts`, `retention-states.test.ts`, `retention-reports.test.ts`, `retention-concurrency.test.ts`, `retention.test.ts` (db) and `audit/purge*.test.ts` (api). "Nothing else is deleted automatically": no test by name | T | **Amendment D9** (written into the rule). The negative half could be shown from the privilege tests (the app role cannot delete) and the absence of other jobs; the reviewer to confirm that is enough |
| 11.3 | A customer's personal details are removed on request; money records stay without the name | SW | COVERED | db: `customers.test.ts` describe "removing a customer's personal details (BR-11.3, Q9)", "TA-14: the activity record never holds a customer's personal details"; api: `customers/customers-api.test.ts` (the anonymisation endpoint) | T | Owner approved 11.3 inline |
| 11.4 | Every action that changes money or permissions records who and when | SW | COVERED | api: `audit/coverage.test.ts`, `audit/guards.test.ts`; db: `event-catalog.test.ts`, `payments.test.ts` describe "coverage: these events commit with their change, and fail it when they fail" | T | Named only in `audit-log.ts`, not in a test (P-10). The audit catalogue is closed and registry-driven; confirm it lists every money-changing operation |
| 12.1 | Businesses' data is kept safe and secure | PROC | PROCESS | The security review (`SECURITY_REVIEW_PLAN.md`) and P15's controls | - | A claim about the whole system; evidence is the review and the production controls (PROD) |
| 12.2 | Businesses are told in advance of new features and price changes | PROC | PROCESS | The process is defined (decision Q7, the lead): email and in-app notice at least 30 days ahead; security fixes at once with notice after. Record: `docs/business/SERVICE_TERMS_AND_CHANGES.md` | - | **No evidence yet**: no notice has been sent, and both channels belong to P12. When built: a test that a material change cannot take effect without a notice 30 days older |
| 12.3 | Any promise to a business is written down and honoured | PROC | PROCESS | One versioned document, `docs/business/SERVICE_TERMS_AND_CHANGES.md` (decision Q7, the lead) | - | It holds **no entry** yet. Evidence is its dated entries; whether a promise is honoured is not something software shows |
| T1 | Money can move between virtual accounts | EXT | EXTERNAL **REWORDING** | Owner's note: "between virtual and normal bank accounts"; P9 §16.2: Paystack has no transfer between accounts | - | The answer on the form is moot after the provider change; see P-01 |
| T2 | How the provider tells us money arrived and how we verify it | EXT | PARTIAL | db: `payments.test.ts` "provider events (TA-8; the forged and the replayed)"; api: `payments/transactpay-provider.test.ts`; Paystack: signature on the exact bytes, then confirmed (P9 §16.3) | T | **TransactPay on `main`; Paystack on PR #13**. **Downgraded from COVERED:** the tests that cover forged and replayed events are real, but on the Paystack path a missing fee is read as zero and credited (**F-1**, critical), so "verified and credited correctly" is not shown; the P9 adapter acceptance is conditional on the correction. The real deposit through the provider is a SANDBOX/PROD item, not yet observed (P9 §16.4 condition 1) |
| T3 | Virtual account cost; can unused ones be closed | EXT | EXTERNAL | P9-34: the DVA fee is modelled at the published 1% (capped ₦300), unconfirmed | - | Awaits Paystack's reply (sent 28 November 2026) |

## 4. Summary of the first pass

Counted from the table above by a script that read the Status column (50 rows):

| Status | Rows | Which |
|---|---|---|
| COVERED | 17 | 2.1, 2.2, 2.3, 3.1, 4.3, 5.1, 5.2, 5.3, 6.1, 6.2, 7.1, 7.3, 7.4, 10.6b, 11.1, 11.3, 11.4 |
| PARTIAL | 9 | 3.0, 4.1, 4.4, 5.5, 5.6, 7.2, 9.1, 11.2, T2 (F-1) |
| GAP | 1 | 4.5 (a negative test, due when P8b lands) |
| NOT BUILT | 12 | 1.3, 2.5, 5.4, 8.1, 8.2, 8.3, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6a |
| EXTERNAL | 4 | 2.4, 4.2, T1, T3 |
| PROCESS | 6 | 1.1, 1.2, 1.4, 12.1, 12.2, 12.3 |
| Pointer | 1 | 10.6 (replaced by 10.6a and 10.6b) |

**What this does and does not say.**

- **17 COVERED is implementation evidence at title depth.** Only five of them (2.3, 5.3, 6.1, 7.3, 7.4) had their test body read
  in this pass. The rest are COVERED on the strength of a title that matches the rule; WP-2 reads each body and either confirms
  or downgrades the row.
- **Billing (10.1 to 10.6a, 2.5, 1.3) and loans (8.x) are entirely unbuilt**, which is 11 of the 12 NOT BUILT rows. Of the
  46 numbered rules, none of the billing rules and none of the loan rules can be validated until P10 and P11 merge.
- **Three rules cannot reach PROD evidence by software at all** (1.4, 12.1 for the production half, 2.4): their evidence is
  an owner or operator action.
- **The 4 EXTERNAL rows depend on Paystack and custody**, not on code. 4.2 ("every customer gets a Live wallet") is the one with
  the largest consequence: the product's customer-facing wallet cannot be shown until Paystack's answer arrives.
- **Nothing here is "ready for production".** COVERED rows are IMPL; the evidence classes in plan §1 apply to every row.

## 5. Amendments to the rules found in the owner's later decisions

| Rule | Amendment | Source | Effect on the matrix |
|---|---|---|---|
| 3 (agents) | The rule that agents record only for their assigned customers moved from P5 to P7/P8 | Owner decision D1, 11 October 2026 (map §7.2 P5 row) | Row 3.0: tested in P8 (`savings.test.ts` "D1: …") |
| 5.1 | A package change during a running cycle takes effect with the next cycle | `P8_OWNER_SAVINGS.md` Q10 | Row 5.1 |
| 5.2 | The cycle runs 31 days from the first contribution; the next starts with the first one after | `P8_OWNER_SAVINGS.md` Q3 | Row 5.2 |
| 5.3 | A shortfall: the business approves the collections the cash covers; the rest stay recorded; each is recorded against the agent | `P8_OWNER_SAVINGS.md` Q5 | Row 5.3 |
| 6.1 | On a fixed package the first-contribution fee is one day's amount; on a flexible package, the whole first contribution | `P8_OWNER_SAVINGS.md` Q4, answered 25 October 2026 | Row 6.1; **the rule's text and the code differ by this decision** |
| 6.2 | A percentage fee is rounded down to the kobo, in the customer's favour | `P8_OWNER_SAVINGS.md` Q2 | Row 6.2 |
| 11.2 | The activity record is kept two years, then deleted in full | Owner decision D9, 12 October 2026 | Written into the rule; row 11.2 |
| 11.4 | The business's activity record is owner-only; platform sees all; reads audited | ADR-16, owner D8′ and O3 | Row 11.4 |
| 8, 9.1 (loans) | **The loan charge is taken from the customer's Collection wallet when the loan is handed over; if the wallet holds less than the charge, the loan is not handed over until it does.** Answered "I go with your suggestions" by the owner on 30 November 2026 | `P11_OWNER_Q4_CLARIFICATION.md` at P11 `5137bda` (verified in the file; its **header still says "Status: NOT ANSWERED"**, a stale line against the answer below it) | Rows 8.1 to 8.3: NOT BUILT (P11); the charge is a P11 design input, not a tested behaviour |

This list is what the reviewer should extend: it comes from the documents read in this session (P5 and P8 forms, the map's P5
record), not from all of `docs/business/`. WP-2 reads the rest (P5, P6, P7, P9 owner forms) and completes the register.

## 6. Owner decisions: what is answered, what is not (checked against the forms on each branch at the heads of 30 November 2026; re-read after the fourth verdict)

Nothing below is called confirmed unless its form is **answered in the repository**. "Reported" means the parent told me; I did not
find the answer in the branch I read, so it is **not treated as in force**.

| Decision | Form and branch head read | State | Effect on rows |
|---|---|---|---|
| Loan charge (P11 Q4) | `P11_OWNER_Q4_CLARIFICATION.md`, P11 `d9ad774` | **Answered and resolved** 30 November 2026 ("I go with your suggestions": the Collection wallet; P11's plan §14.3 records it). The file's header still says "NOT ANSWERED": stale documentation, the owner's words untouched (P-26) | Amendment recorded above; rows 8.x stay NOT BUILT |
| Cash repayment while suspended (P11) | `P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md`, P11 `d9ad774` | **Ambiguous, so unresolved.** Neither option is marked as recommended, the answer reads "I go with what you recommend best", and the file's status says NOT ANSWERED and **the stricter rule applies (refused)** | Row 10.4 and scenario H-38: the refusal stands; not confirmed |
| Wallet flow (P9) | `P9_OWNER_WALLET_FLOW_CONFIRMATION.md`, P9 `bfa338a` | **Unanswered** ("not answered yet") | Rows 4.1, 5.4, 8.2, 10.3, T1 and 3.0 stay flagged REWORDING |
| Suspension access (P10 S11) | `P10_OWNER_SUSPENSION_ACCESS.md`, P10 `3cc3f91` | **Unanswered** (blank) | Rows 10.4, 10.5; scenario H-38; no S11b behaviour in force |
| P12 platform services | `P12_OWNER_PLATFORM_SERVICES.md`, P12 `18e2268` | **Answered** 30 November 2026: "I go with your suggestions" on every question | Row 9.1 (KYC, support, notifications): decided as suggested; the build is still P12's (not built) |
| P13 frontend | `P13_OWNER_FRONTEND.md`, P13 `df8a3fa` | **Answered** 30 November 2026 ("I choose this" on Q1 to Q5: charges left out; agents record on the phone and the website only approves; supported phones and browsers; screens; exports). **Q6 (anything else on the first screens) is open** | UI-dependent rows and scripts are no longer blocked on the form; the legacy charges routes are DROPPED by this decision |
| P11 loans and investments (29 November) | `P11_OWNER_LOANS_INVESTMENTS.md`, P11 `5137bda` | Answered 29 November 2026, with choices marked per question (for example one running loan per customer). I read only part of it | WP-2 reads it in full and adds each answer to the register |
| P14's own form | `P14_OWNER_UAT.md` | **Unanswered by the owner, and no answer is awaited**: nine questions decided under the standing rule (`DECISIONS_TAKEN.md`); Q5 and Q7 escalated to the lead | Decisions are not owner confirmations: rows that depend on wording (Q3) stay flagged until the rules are amended; rows 12.2 and 12.3 stay PROCESS |
