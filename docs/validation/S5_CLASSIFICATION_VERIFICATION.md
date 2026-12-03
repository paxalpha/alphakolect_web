# P10's re-derived S5 classification, verified against the code (P-30)

**What was checked:** `P10_IMPLEMENTATION_PLAN_REV9.md` §23.21 (with the footprints of §23.20) at P10 `19461097839ee749872c4103bf5e20fb77ea6a02`
(`feat/p10-billing-paystack`). **How:** by **reading** the function bodies, posting templates, `GRANT` statements and `lock-plan.ts` on
`main` `031e4db138c6955d16a17b27998c5dc54a26eb10`. The three migrations P10 cites and `lock-plan.ts` are identical on P10's tree
(`git diff --stat` shows no difference). **Nothing was executed.** (P10 has since moved to `938b8c5`; the two later commits change two lines, marking K9 deferred and replacing the earlier money-moving list in `SUSPENSION_SEMANTICS.md` §9 with the re-derived one. The §23.21 table read here is unchanged.) This is a reading, **not closure evidence**: no catalogue-driven test exists.

## 1. The set of functions

I re-derived the set independently, from the **last definition** of every function in the migrations: those whose body calls a ledger posting
function or inserts a payment order. On `main` (56 migrations), on P10's tree and on `feat/p9-paystack` `274db89` (57 each) the result is the same
**eleven** as P10's table (the posting core itself excluded). `billing.settle_merchant` exists on none of them.

## 2. Function by function

| # | Function | P10's class and lock | What the code shows | Verdict on P10's evidence |
|---|---|---|---|---|
| 1 | `savings.record_collection` | S6b, no lock | Agent session (`audience = 'agent'`, active membership); posts template `collection.cash_recorded` = **Dr 1210 (agent) / Cr 2190**. No 1100, no 2100. `EXECUTE`: `alphakolect_app`. Footprint matches `lock-plan.ts` | **Confirmed.** The template `collection.live` (Dr 1100 / Cr 2100) is posted by none of the eleven |
| 2 | `savings.cancel_collection` | S4, no lock | Merchant session, `merchant.remittances.approve`; returns `invalid_status` unless the collection is `recorded`; reverses the recorded entry (`post_reversal_locked`), so Dr 2190 / Cr 1210 | **Confirmed** |
| 3 | `savings.approve_remittance` | S5, `23:S` | Merchant session, `merchant.remittances.approve`; posts `collection.cash_confirmed` = Dr 1200 / Cr 1210 / Dr 2190 / **Cr 2100**, and `fee.first_contribution` or `fee.percentage` = **Dr 2100** / Cr 4100 or 4110 | **Confirmed** |
| 4 | `savings.move_savings` | S5, `23:S` | Merchant session, `merchant.withdrawals.create`; posts `withdrawal.savings_cash` (Dr 2100 / Cr 1200), `withdrawal.target_cash` (Dr 2110 / Cr 1200) or `savings.to_target` (Dr 2100 / Cr 2110). The `*_to_loan` templates are not used | **Confirmed** |
| 5 | `ledger.post_manual_entry` | S5 pending P6, `23:S` | Merchant session, `merchant.ledger.post`; posts caller-supplied lines through `ledger.post_entry`, which refuses unknown, inactive and **control** accounts. A control account is a system account whose chart template has a subject type; **1100 has none**, and I found no other check against it. So a manual entry **can** touch 1100 | **Confirmed** (read, not run: no test I found posts a manual entry to 1100) |
| 6 | `ledger.reverse_entry` | S5 pending P6, `23:S`; evidence: "**Reverses any entry, wallet movements included**" | Merchant session, `merchant.ledger.post`; reads the entry type and returns **`not_reversible` unless it is `'manual'`**. It therefore **cannot** reverse a collection, a withdrawal, a deposit or a payout | **The evidence sentence is wrong (P-32).** The class can still be defended on a different ground: a manual entry may touch 1100, so reversing one moves it back |
| 7 | `payments.create_order` | S5 when payouts are enabled, `23:S` "before `+18`"; restricted admission "refused" | Inserts a payment order; **posts nothing**. No session or permission check inside the function. `REVOKE ALL ... FROM PUBLIC` and **no `GRANT EXECUTE` to any login role** on `main` | Class **consistent**. Two points for P10 (**P-33**): admission "refused" has **no mechanism in this function** (whatever future caller reaches it must enforce rule (A)); and placing category **23 before the `+18` insert** differs from §15.2's order (share lock **after** the domain locks, payments 18 included) |
| 8 | `payments.record_order` | S7, none | `EXECUTE`: `alphakolect_worker`; posts the result of an order | **Confirmed** (caller and posting; which template per outcome not traced) |
| 9 | `payments.record_event` | S6a, none | `EXECUTE`: `alphakolect_worker`; posts `wallet.received` (Dr 1100 / Cr 2290) or its platform form | **Confirmed** |
| 10 | `payments.classify_receipt` | S4, none | Merchant session, `merchant.wallet.classify`; refuses target accounts 1100, 2290 and subject-type controls; posts Dr 2290 / Cr the chosen account | **Confirmed.** 1100 is not touched |
| 11 | `payments.resolve_unmatched` | S9, none | `EXECUTE`: `alphakolect_app`, platform permission `platform.payments.resolve`; posts `wallet.received`, so it **raises a business's 1100** | **Confirmed** as a platform operation on inbound money; note that it increases a restricted business's wallet share, which is consistent with S9 |

**Footprints:** the eleven "footprint today" strings in §23.20 equal the `planned` arrays in `lock-plan.ts` on `main`.
**Counts:** S5 rows 3 to 7 (five); S4 rows 2 and 10; S6a row 9; S6b row 1; S7 row 8; S9 row 11. Eleven.

## 3. What the code-derived check must now cover (replaces SC-2's list; SC-1 unchanged)

| ID | Given / when | Then | Plan | Evidence |
|---|---|---|---|---|
| **SC-1** | Catalogue: every definer function that posts or inserts a payment order, taken from the **last** definition, joined to the classification | Every one has a class; an unclassified one fails, naming it | `EXECUTABLE_TESTS.md` §8.6 | none |
| **SC-2** (corrected list) | Hold `FOR UPDATE` on the restriction row, then call each of **`approve_remittance`, `move_savings`, `post_manual_entry`, `reverse_entry`, `create_order`** | The call blocks; after a committed restriction it is refused with no entry or order. **`create_order` has no login role**, so the test reaches it through its owner or definer caller, and says so | this | none |
| **SC-7** | Under a committed restriction, call `record_collection` (agent), `cancel_collection`, `classify_receipt` | Each is **refused by the admission rule** (rule A of §23.21), though it takes no lock | this | none |
| **SC-8** | Under a committed restriction, run `record_event`, `record_order`, `resolve_unmatched` | Each **continues** and posts exactly as unrestricted | this | none |
| **SC-9** | After a sequence of every non-S5 function, inspect the posted lines | `record_collection` and `cancel_collection` never touch 1100 or 2100; `classify_receipt` never touches 1100. A new template on one of them that does fails the test | this | none |
| **SC-10** | `reverse_entry` on each non-manual entry type | `not_reversible`, nothing posted; on a manual entry that touched 1100 it is subject to SC-2 | this | none |
| **SC-11** | The race of §4 (SR-1 to SR-3) for the non-locking row 1: admission passes, then a restriction commits, then `record_collection` posts | **Recorded as accepted residual or not, by P10 and the reviewer**: no spendable share moves, but an agent's record can land after the restriction commits | this | none |
| **SC-6** sabotage | Remove the share-lock step from `move_savings`; add an unclassified posting function | SC-2 and SC-1 fail | `EXECUTABLE_TESTS.md` §8.6 | none |

## 4. P-30's state

**P-30 stays OPEN.** The list is now the same eleven, and I have read each row against the code. It stays open because: (a) **P-32** and **P-33** are
for P10 to correct or rule on; (b) the classes of rows 5 and 6 await P6, and of row 7 the payouts switch; (c) **K9 is deferred**; (d) the
catalogue-driven test (SC-1, SC-2, SC-7 to SC-11) **does not exist**, so nothing prevents a twelfth function appearing unclassified.

## 5. Re-verification: P10 at `a750de6`, against `main` and P9 `ff472ea` (4 December 2026)

**What changed since the first reading.** P10 added §23.22 (P9's Option B code) and a few pins; the §23.21 table's classes are unchanged, row 9 gained a note. **P9's code moved:** compared function by function (last definition, whitespace ignored) between `main` `031e4db` and P9 `ff472ea`:
**ten of the eleven bodies are identical; only `payments.record_event` differs** (redefined in `20261130000100_payments_gross_and_fee`). P9 adds one function, `payments.refuse_event`, and changes `record_finding` and the three `claim_*` functions, none of which posts or creates an order. On `ff472ea` my search again finds **the same eleven** posting-or-order functions. No `apps/` or `packages/` file differs between `ff472ea` and the P9 branch head at reading. **P10's branch does not contain `ff472ea`** (its §23.22 says so), so P10's own CI says nothing about Option B. Reading only; nothing executed.

| # | Function | P10 (`a750de6`) | Against `main` | Against P9 `ff472ea` | Verdict |
|---|---|---|---|---|---|
| 1 | `savings.record_collection` | S6b, no lock | as §2 | identical body | **agree** (facts; the class is P10's) |
| 2 | `savings.cancel_collection` | S4, no lock | as §2 | identical | **agree** |
| 3 | `savings.approve_remittance` | S5, `23:S` | as §2 | identical | **agree** |
| 4 | `savings.move_savings` | S5, `23:S` | as §2 | identical | **agree** |
| 5 | `ledger.post_manual_entry` | S5 pending P6 | may touch 1100 (reading) | identical | **agree** |
| 6 | `ledger.reverse_entry` | S5 pending P6, "reverses any entry, wallet movements included" | refuses non-`manual` entries | identical | **DISAGREE on the evidence (P-32, not corrected)**; class defensible on the other ground |
| 7 | `payments.create_order` | S5 when payouts on, `23:S` before `+18`; "refused" while restricted | inserts an order; no session or restriction check; no login role may execute it | identical | **DISAGREE on two points (P-33, not addressed)**: no admission mechanism exists; lock order differs from register §15.2 |
| 8 | `payments.record_order` | S7 | worker only | identical | **agree** |
| 9 | `payments.record_event` | S6a, continue; footprint unchanged | posts `wallet.received` | **new body**: takes gross, fee and credit; posts the same templates with the **net** amount; worker only; planned footprint `14:NKU, 18:NKU, 18:W, +15, +18` as P10 states | **agree** |
| 10 | `payments.classify_receipt` | S4 | refuses 1100 and 2290 | identical | **agree** |
| 11 | `payments.resolve_unmatched` | S9 | raises a business's 1100 | identical | **agree** |
| - | `payments.refuse_event` (new) | outside the set: posts nothing | not on `main` | posts nothing, creates no order; worker only; planned `18:NKU, 18:W, +18` | **agree** |

**Result:** nine rows agree, two disagree (6 and 7). **P-30 stays OPEN.** Agreement here is a reading of documents against code; it does not show that any lock is taken, because no S5 function takes one yet (K9 deferred), and the catalogue test (SC-1, SC-2, SC-7 to SC-11) is not built. When `ff472ea` merges, the catalogue test must run on it, since `record_event`'s signature differs.

## 6. P10 moved again: `1cf411cfd982c4e08b5bdbe6f3a4bb9c55c7d411` (read 4 December 2026)

- **The §23.21 rows 6 and 7 are textually unchanged**, so **P-32 and P-33 stand**, and §5's result stands: nine agree, two disagree.
- **P10's billing design changed** (§23.24 to §23.26): `run_pass`, `sweep_pass`, `warn_pass` and `retry_held_pass` are withdrawn as single looping
  functions; core jobs is to call per-business entry points (among them `billing.settle_due`, which alone calls `settle_merchant` as the owner, and a
  direct `run_business` after a `due_businesses` listing); `settle_merchant` keeps **no runtime EXECUTE**. None of these exists in any migration I read.
  **Consequence for the catalogue test:** when they are built, SC-1 must classify every new posting function among them, and SC-5 (the S7 exception) must
  be asserted on `settle_merchant` as reached through `settle_due` and `pay_now`, not by a direct runtime call, which must be refused.
- P10's `record_event` signature in its newer text matches P9 `ff472ea`.
- **P-30 stays OPEN.**

