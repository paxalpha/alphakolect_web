# P10 implementation plan, revision 9: billing on Paystack

**Status: revision 9 (28 November 2026), a draft for the independent reviewer's plan review. Nothing is built. No code is written until the reviewer approves this plan and the project lead authorizes the build.** **Revision 10 (29 November 2026) applies the cross-phase decisions D-01 to D-11: see §23, which governs where it conflicts with earlier sections.**

This document is complete on its own: it is the plan the reviewer reads. Revision 8 (`P10_IMPLEMENTATION_PLAN.md`, 1,283 lines, written around TransactPay) stays in the repository as history. Where this plan says a rev 8 section "stands", it means the rule is carried here in a summary and rev 8 holds the long reasoning and the race arguments behind it.

## 0. Baseline and how to read this plan

| | |
|---|---|
| Phase, branch, pull request | P10 (billing), branch `feat/p10-billing-paystack`, draft PR #14, base `feat/p9-paystack` |
| P10 head when this revision began | `ee42e1d7b7ac629bde6c13a0d86dae0339645a2b` (the recovery review, §1 to §6). CI on that head: the three checks (`Format, lint, typecheck, test, build`; `API contract (breaking-change check)`; `Secret scan (gitleaks)`) all SUCCESS, run 46094715045, read with `gh pr view 14` on 28 November 2026 |
| **P9 baseline, pinned** | **`7a80448022bd88d4c34d99645b4066f0b18aaf9d`** (`origin/feat/p9-paystack` on 28 November 2026; it is the merge base of this branch, so every line P10 builds on is that commit). If P9 moves, §15.3 says what to assess |
| Earlier plan | `docs/architecture/P10_IMPLEMENTATION_PLAN.md`, revision 8 (TransactPay), six reviews, history only |
| The review this plan answers | `docs/architecture/P10_RECOVERY_REVIEW.md`. §1 below challenges it |
| The owner's answers | `docs/business/P10_OWNER_BILLING.md` (Q1 to Q14), `…_FOLLOWUP.md` (F1 to F5), `…_CONFIRMATION.md` (C1, F6), `…_SECOND_FOLLOWUP.md` (G1, G2), `…_RULE_NOTES.md` (N1, N2), and the Paystack form of 19 November (`P9_OWNER_PAYSTACK.md`, Q5 and Q9). New questions this revision raises are in `docs/business/P10_OWNER_BILLING_PAYSTACK.md` (§18) |

**Tags.** Every statement that a reader might act on carries one of these where it matters:

- **[V]** verified: read in the repository at the pinned commits, or in CI, with the file named;
- **[O]** the owner's recorded answer;
- **[A]** an assumption, to be confirmed by the person named;
- **[R]** a recommendation, taken under the project lead's standing instruction to choose the recommended option (§17), except where an owner form is also needed.

**Standing limits, unchanged:** payouts off (P9-22), wallet creation off (P9-23), no tunnel, no deposit, nothing live, no real money. Billing stays paused (BR-1.3) until the owner switches it on, last (§9). All testing runs in GitHub Actions on PR #14; a laptop runs only small checks while writing.

## 1. What changed, and where this plan departs from the recovery review

**The change.** The owner decided (Paystack form, Q5, 19 November 2026) **[O]** that a subscription payment is a book entry between two wallets, with no provider call. Paystack has one pooled balance and no transfer between accounts (P9 plan §16.2) **[V]**. So the charge is no longer something that can be in flight at a provider. It is two ledger postings in one database transaction, committed together or not at all. Everything rev 8 built to survive a provider's doubt (orders, claims, `unknown`, "not found is final", a reversal window, a status table, a reservation, order findings, six changes to P9) has no subject left.

**The recovery review is right about the direction.** Its outline (one transaction, two ledgers, idempotent by period, the sufficiency check inside the locks, no worker claim) is adopted. Reading it against the code, these points need correcting or adding. Each is a finding of this revision, with the evidence.

| # | The review says, or leaves out | Finding | Resolved in |
|---|---|---|---|
| C1 | §4.4: the locks are "taken in the order the lock guard pins ... the posting core already refuses to wait (L6)" | **[V]** L6 is true only of the `_locked` posting functions, after a caller has taken the projections itself. `ledger.post_entry` takes one ledger's projections in one sorted call (`20261027000300_savings_review`, lines 193 to 218), and `ledger.lock_projections` filters by account id alone, not by ledger (`20261023000200_ledger_posting`, line 131). Two calls to `post_entry`, one per ledger, would take the business's accounts, then the platform's, in two acquisitions: a deadlock with any path that holds the platform account first. The charge must take **all four accounts in one sorted call** and post through `ledger.post_template_locked` twice | §6.2, §7 |
| C2 | §4.3: sufficiency "under the locks the posting takes" | **[V]** Both charts mark 1100 `non_negative` (`20261023000100_ledger_core`, lines 65 and 88), and `post_entry_locked` refuses `insufficient_balance` on the held projection. So no charge can overdraw, whatever billing does. What the ledger does not know is the owner's rule **[O]** (Q5, Q6) that a business pays **everything owed or nothing**. Billing checks that aggregate under the same lock, and the ledger's own refusal is the backstop. The rev 8 reservation (P10-17) is void: it existed because an order stays unfinished at a provider | §6.4 |
| C3 | §2.1 and §4.6: the charge changes nothing at Paystack | **[V]** True, but the reconciler can only agree if both wallets count. For a pooled provider it compares Paystack's one balance with the sum of the 1100 balances **of the active wallets in `payments.live_wallets`** (`apps/api/src/modules/payments/worker-tasks.ts`, lines 310 to 318; `payments.reconcile_wallets`, `20261028000200_payments_functions`, lines 492 to 505). A charge that debits a business and credits a platform ledger whose wallet row is not active changes that sum, and the reconciler records a difference for the amount. So **both wallets must be active** before a charge is posted | §6.1, §9 **[At `ff472ea` the pooled comparison is unchanged but sits at about lines 332 to 366 (§23.22).]** |
| C4 | §4.5: "no worker claim for a charge" | Agreed, but the review names no trigger for the **restore** after a deposit (BR-10.5, "automatically and immediately"). Without a claim, something must call the charge. Three triggers are defined: the run, a short sweep, and the business's own "pay now", which now posts inside the request | §6.5, §8 |
| C5 | §3: the table of what is kept and redone | It omits what else disappears: `waiver_pending`, the runtime half of the release guard (`BILLING_CHARGES`, the four capabilities, `billing.guard_history`), the reason `charges_held`, and **all six changes rev 8 made to P9** (`create_order`'s reservation, the `cancelled` and `reversed` states, the not-found resolution, order findings, the reconciler's in-flight rule). Net effect: **P10 changes no P9 object at all**. Appendix A is the complete disposition of rev 8's 34 decisions | App. A, §15 |
| C6 | Not raised | **[V]** Wallet creation is off by default (P9-23) and Paystack's answer on identity is awaited (P9 §16.4 item 3, §16.14). A business may therefore have no Live wallet, and BR-10.4 would suspend it for not loading a wallet that does not exist, with no way out. This is a product gap, and an owner decision (H1) | §10, §18 |
| C7 | §5 #1: carry the owner's answers over, ask again where "failed" meant a provider doubt | Agreed, with a sharper reading. G2 **[O]** put a month "on hold" when a charge failed for a reason that is not the business's (the provider down, a setup fault). Now the only such reason is a fault in our own posting, which is deterministic. The retry schedule of rev 8 (1 hour, 6 hours, 24 hours, held after four) was the plan's own recommendation (P10-21), **not an owner answer**, so it can be simplified without asking. G2's principle (a fault never suspends) is kept and confirmed once (H2) | §6.6 |
| C8 | Not raised | **[V]** P9's functions post with `current_date` and do not pin the session `TimeZone` (`payments_functions`, lines 325, 471, 668), where the retention functions pin UTC (`retention_core`, line 38). A posting near midnight Lagos time can land on a different calendar day than the business sees. P10 posts with the explicit WAT date (ADR-11). A note for the P9 lane, not a P10 change | §6.3, §15.3 |
| C9 | §5 #4: P10 builds the payout fee and stamp-duty posting | **[V]** P9 plan P9-34 says "P10 books the fee and any tax as separate ledger entries until Paystack confirms", but P9-14, as built, credits a deposit net of the fee. The two disagree. Neither touches a subscription (no provider fee on a book entry). It matters only for the payout posting (§11), which is design-only here, because payouts are off. Flagged to the P9 lane | §11, §15.3 **[Updated by §23.22: Option B now records gross and fee beside the net; netting stays provisional.]** |
| C10 | §5 #3: a deposit reversed after a charge | Agreed that a person decides. The review leaves open how a person undoes a charge. Rev 8's whole reversal watch (P10-27) is replaced by one Super Admin function that reverses both postings with a reason (BR-11.1: a mistake is a visible reversing entry) | §11 |
| C11 | §1 and §3: the plan "mentions TransactPay 56 times" | **[V]** 59 (`grep -o TransactPay`). Immaterial, recorded because the redo is sized by it | App. A |

**What does not change.** The business rules, the owner's answers, prices, the trial, agent counting, billing dates and the run's decision moment, the suspension gate in the API and the database, the exemptions and the switch. Those are carried below with their reasons in brief.

## 2. Scope

**In P10:**

- **Prices:** versioned, editable, with a future start date (BR-10.1, 10.2, 12.2), and a custom price for 21 or more agents.
- **Each business's billing state,** with every transition defined (§5.1), kept apart from the merchant lifecycle.
- **The 90-day trial,** from email confirmation (Q1; BR-2.5's dated note).
- **Billing dates** in WAT, each decided at a defined moment from recorded history (§5.4).
- **The billable-agent count** (BR-10.6a, with its dated note).
- **Billing periods:** one row per business per billing date, an invoice or an unbilled date with its reason.
- **The upcoming charge,** shown from 7 days before the billing date (Q7).
- **The charge:** one atomic posting in the business's ledger and the platform's, idempotent per business and period, the sufficiency check inside the locks (§6).
- **Suspension and restore,** enforced in the API and the database (BR-10.4, 10.5; TA-12, TA-25) (§8).
- **The switch, exemptions, deactivation and the release guard** (BR-1.3; Q11, Q12; F1, F2, F4, F6; G1) (§9).
- **A reversal** of a posted charge by the Super Admin, with a reason (§11).
- **The design of the payout fee and stamp-duty postings** (owner Q9), design and ledger tests only; payouts stay off (§11).
- **A preview** of what billing would charge, while it is off.

**Not in P10:**

- **Any call to a payment provider.** A subscription never touches Paystack. P10 adds no adapter code, no webhook, no order and no change to P9.
- **Moving real money, or enabling payouts** (P9-22 stays; OPEN-7).
- **Wallet creation** (P9-23) and the identity checks behind it (P9 §16.14). P10 needs a business to *have* a wallet to be charged, and says what happens when it has none (§10, H1).
- **Settlement-aware reconciliation** (P9-35). It is P9's gate; P10 depends on it for live money (§9, §15).
- **Emails and reminders** (P12), the Subscription page and its redirect (P13), invoice PDFs (P12), refunds paid out to a bank (OPEN-7).
- **The customer audience's suspension behaviour.** Customers have no sessions yet. As rev 8's P10-16 settled, BR-10.4's customer rule moves to the phase that builds customer sign-in, by an explicit amendment of the RESTRUCTURING_MAP row when this plan is approved.

## 3. Existing state

Everything below was read at the pinned commits (§0). **[V]** unless marked.

**Billing itself: nothing is built.** No migration, table, function, route or test exists for P10. The `billing` schema, the permission names, and lock category 19 appear only in rev 8's plan. `grep` finds no `billing` token in `lock-plan.ts` or `lock-analysis.ts`.

**What P10 builds on:**

| Piece | Where | What it gives P10 |
|---|---|---|
| Two ledgers, one posting core | `ledger.ledgers` (`owner_kind` merchant or platform), `20261023000100_ledger_core` | A business ledger and the platform ledger, each with its own chart |
| The chart | same, lines 63 to 92 | Business: **1100 Business wallet** (asset, `non_negative`), **5100 Platform subscription** (expense). Platform: **1100 Platform wallet** (asset, `non_negative`), **4100 Subscription income** (revenue). No account for a payout fee (§11) |
| The templates, already seeded | same, lines 155 to 162 | `subscription.paid` (business: Dr 5100 / Cr 1100) and `platform.subscription_received` (platform: Dr 1100 / Cr 4100). **P10 posts these two; it adds no template for the charge** |
| Posting | `ledger.post_entry_locked`, `post_template_locked`, `post_reversal_locked` (`20261027000300_savings_review`) | A posting that re-asserts the held projections with NOWAIT and waits for nothing (L6); keyed per ledger by `idempotency_key` (`replayed` for the same lines, `key_reused` otherwise); refuses `insufficient_balance` on a `non_negative` account; the entry and lines and the audit rows in one statement group |
| The projection lock | `ledger.lock_projections(share[], nku[])` | One sorted acquisition of any set of accounts, across ledgers |
| Wallets | `payments.live_wallets` (`owner_kind`, `merchant_id`, `status` provisioning, active, failed or closed) | Whether a business or the platform has an active wallet |
| The reconciler | `payments.reconcile_wallets`, `worker-tasks.ts` | A pooled provider's one balance against the sum of active wallets' 1100 (§1, C3) |
| The worker | `apps/api/src/worker.ts`, `modules/payments/worker-loop.ts`, `worker-tasks.ts`; role `alphakolect_worker` | Where P10's periodic tasks run, as P9's do |
| Authority | P5's `tenancy.assert_authority`, the permission catalog, the contract registry | Where the suspension gate lands (§8) |
| Lock guard | `packages/db/test/support/lock-plan.ts` (1,089 lines), `lock-analysis.ts`; categories 2 to 10 identity and tenancy, 12 to 15 ledger (12 idempotency, 13 ledgers and accounts, 14 projections, 15 entries), 16 customers, 17 savings, 18 payments | The footprints P10's functions must be added to; **19 is free** |

**Gaps in the existing state that P10 must handle, not assume away:**

1. **Wallet creation is off** (P9-23) and awaits Paystack (§16.4 item 3). Until it is on, no business has a wallet to load or to be charged (§10, H1).
2. **The reconciler's sum covers only active wallet rows** (C3), so the platform's wallet must be active before any charge.
3. **Books credit at confirmation, not at settlement** (P9-35). A business's 1100 may hold money Paystack has not yet settled. **An internal charge calls no provider, and that does not permit spending unsettled money:** by the planning default a charge spends only the settled share (§23.16), and a settlement-aware reconciliation is P9's gate before live money.
4. **P9 itself is open** (PR #13). Its live-money conditions (§16.4, 13 items) are unmet or provisional: custody, identity, the live account, the first real deposit.

## 4. Business rules and the owner's answers, mapped to the new design

Rule 10.3 says the subscription is taken "from the business's Live wallet and moved to the Platform Live wallet". With one pooled Paystack balance, "moved" is a book entry in both wallets' ledgers (§1). `BUSINESS_RULES.md` carries no note saying so **[V]** (its dated notes under 1.4, 2.4 and 4.1 name only the provider). A dated note under 10.3 needs the owner's approval, as N1 and N2 had (H7).

| Source | Answer or rule | Under this plan |
|---|---|---|
| BR-1.3 | Billing is paused for everyone until the new system is ready | **Stands.** `billing.settings.enabled` false by default; only the Super Admin changes it (§9) |
| BR-2.5, Q1, N1 | The 90-day trial starts when the business confirms its email | **Stands** (§5.1) |
| BR-10.1, Q4, Q9 | Prices by agent band; no agents pays the lowest band; 21 or more is custom, not charged until set | **Stands** (§5.2) |
| BR-10.2, 12.2, Q8 | Prices edited in the platform admin; a new version starts at least 30 days away; the business sees the coming price | **Stands** (§5.2) |
| BR-10.3 | Taken monthly from the business's wallet into the platform wallet | **Changes in mechanism only:** a two-ledger book entry, no provider call (§6). H7 asks for the dated note |
| BR-10.4, Q7, Q13 | No grace; a warning from 7 days before; suspended owners and staff can sign in and see the subscription and the wallet's details; agents blocked | **Stands** (§8) |
| BR-10.5, F-B3b | Access returns automatically and immediately when paid | **Stands, with a defined meaning of "immediately"** (§6.5, §8, H3) |
| BR-10.6a, Q2, N2 | An agent with no activity in the 15 days before the billing date is not billed; activity is a sign-in or a collection | **Stands** (§5.3) |
| Q3 | Each business on its own day, the trial's end day each month, the month's last day when shorter | **Stands** (§5.4) |
| Q5 | Several unpaid months: access returns only when everything owed is paid | **Stands**, and is now structural: one transaction takes every month owed or none (§6.4) |
| Q6 | Not enough money for the whole amount: take nothing | **Stands,** and cannot be violated: there is no half-taken state to leave (§6.4) |
| Q10 | The prices include any tax; the accountant confirms VAT | **Stands.** A release approval and a recorded treatment (§9) |
| Q11 | Only the Super Admin switches billing and marks a business "not billed" | **Stands** (§9) |
| Q12, F6 | Nothing backdated; the first date is the later of trial end and switch-on day; a date that is the switch-on day is charged that day | **Stands** (§5.4) |
| Q14 | The owner and any staff given the subscription permissions | **Stands** (§12) |
| F1 | A business marked "not billed" has its unpaid months waived, with the reason; access returns at once | **Stands.** `waiver_pending` is void: an exemption and a charge each hold the business's billing row, so one commits first and the other sees it (§9) |
| F2 | Lifting "not billed" bills from the next date; never suspends by itself | **Stands** |
| F3 | A 21-plus business is billed from the first date after its price is set | **Stands** |
| F4 | Switching billing off restores suspended businesses; what is owed stays owed; "a payment already sent is finished" | **Stands.** The last clause has nothing left to describe: a charge is either committed or absent |
| F5 | AlphaKolect pays the provider's fee; the business pays exactly the price | **Stands, and is trivially true:** a book entry has no fee. Paystack's fees fall only on deposits (P9-14, owner Q2 of the Paystack form) and payouts (§11) |
| G1 | A deactivated business keeps its debt, is not charged for the deactivated time, and resumes at its next date | **Stands** (§5.4, §9) |
| G2 | A month on hold for a failure that is not the business's never suspends it; access returns once everything else is paid | **The principle stands.** Its cause changes from "the provider is down" to "our own posting faulted" (§6.6). H2 asks for one confirmation |
| Paystack Q5 | A subscription is a book entry between two wallets, no provider call | **The basis of this plan** |
| Paystack Q9 | The business bears the transfer fee and the stamp duty on a payout | **Designed here, not enabled** (§11) |
| Paystack Q2 | A deposit is credited net of Paystack's fee, borne by the business | Unchanged; the balance a charge checks is that net balance |
| New | A business with no Live wallet; what "immediately" means; a deposit reversed after a charge; charging an unsettled share; the note under 10.3 | **Not answered by any form.** Owner form `P10_OWNER_BILLING_PAYSTACK.md` (H1 to H7, §18). Until answered, the recommended option is the working assumption and nothing builds on a different one |

## 5. The design that carries over (rev 8 §3.1 to §3.4, simplified)

All dates are WAT (Africa/Lagos, UTC+1, no daylight saving; ADR-11). A "day" is a WAT calendar day.

### 5.1 Billing state and invoices (P10-2)

- **`billing.merchant_billing`,** one row per business, created in the transaction in which the business first becomes `active` (P10-31, unchanged from rev 8 §3.1): in `identity.verify_email`, and in the lifecycle function when a business deactivated before its owner confirmed is reactivated after. The trial runs from the later of the business's `created_at` and its owner's `email_verified_at`, plus 90 days (Q1). Creating the row takes `billing.settings` for share, so a row made at the moment of the first switch-on either is seen by it or sees it. A migration creates rows for businesses that already exist (`active`, or `deactivated` with a confirmed owner), in `trial`, with no date until billing is first switched on, and lists each one. In every environment so far this is test data (BR-1.1). If a real business exists in production before the migration runs there, P15 shows the owner its trial dates before billing can be switched on.
- **Columns:** the state (`trial`, `current`, `suspended`, `exempt`); `trial_ends_on`; `anchor_day`; `next_billing_on`; the exemption's reason and author; and **`deactivated`**, a mirror of the merchant's lifecycle, set by the lifecycle function under this row's lock. The charge reads the mirror, so it needs nothing from the merchants category (§7).
- **Kept apart from the merchant lifecycle** (`tenancy.merchants.status`): a suspended business is still `active`. Unconfirmed businesses have no billing row.
- **`billing.periods`,** one row per business and billing date, primary key `(merchant_id, billing_on)`. Its `outcome` is `invoiced` or `unbilled`:
  - an **invoice** holds the price-list version, the band, the price in kobo and the agents counted, and its state: **`open`, `paid` or `waived`**. It also holds `charge_seq` (how many times it has been charged and reversed, §6.3), `held` with its `hold_reason` (`faults` or `reversed`), `fault_count`, `next_try_at`, and, once paid, the two ledger entries it posted;
  - an **unbilled** row holds its reason (§5.4) and nothing else;
  - a check constraint ties each outcome to its columns; a trigger refuses any change to a row's outcome, reason, amounts or decision moment once written; only an invoice's state and its charge fields change; and a paid invoice must carry both entry ids (a check).
- **"Invoice" means an invoiced period;** `billing.invoices` is a view. The amount owed is the sum of the `open` invoices.
- **`billing.charge_attempts`** records each attempt, with no order and no provider: the business, when, the outcome (`paid`, `insufficient`, `wallet_inactive`, `fault`), the amount owed, the balance seen and the invoices covered. It is a record for the business, the platform team and the tests, and drives nothing.
- **Every state change** is made by a billing function, in the same transaction as its cause, and recorded in the activity record.
- **Nothing is deleted** (BR-11.1, 11.2): periods, attempts, histories, approvals and the ledger entries a charge made are kept indefinitely; a mistake is corrected by a visible reversal (§11.1). The activity record's two-year rule (D9) applies to the activity events only. Attempts carry the business's balance at the time, so they are visible only to that business and the platform team.

**The transitions** (a test covers each row):

| From | Event | To | Invoices |
|---|---|---|---|
| none | the business's email is confirmed | `trial` | none; `trial_ends_on` = the confirmation day + 90 days |
| `trial` | its first billing date is decided invoiced | `current` | the first invoice, `open`. The trial ends here, whatever the charge then does |
| `trial` | its first date is decided unbilled | `trial` | none; the date is recorded unbilled and the next follows |
| `current` | a billing date is decided invoiced | `current` | a new invoice, `open`; an earlier open one stays owed |
| `suspended` | a billing date is decided invoiced | `suspended` | a new invoice, `open`, added to what is owed (Q5) |
| `current`, `suspended` | a charge finds the wallet short of what is owed for months not held | `suspended` | all stay `open`; the attempt is `insufficient` |
| `current`, `suspended` | a charge finds the business or the platform without an active wallet | unchanged | stay `open`; the attempt is `wallet_inactive`; never suspends (H1) |
| `current`, `suspended` | a charge faults in our own posting | unchanged | stays `open`; `fault_count` rises; at 3 the invoice is **held** (G2); never suspends |
| `current` | a charge succeeds | `current` | every non-held `open` invoice `paid`, together |
| `suspended` | a charge succeeds | `current` | every non-held `open` invoice `paid`, together. A held invoice stays owed and does not keep the business suspended (G2) |
| `current`, `suspended` | a charge covers a held invoice too (the wallet covers everything owed) | as above | the held invoice `paid` and its hold ends |
| any but `exempt` | the Super Admin marks the business "not billed" (Q11) | `exempt` | every `open` invoice becomes `waived`, with the reason (F1) |
| `exempt` | a date whose decision moment came before the exemption is processed after it | `exempt` | issued `waived`, with the exemption's reason (F1) |
| `exempt` | the exemption is lifted | `trial` if `trial_ends_on` has not passed, otherwise `current` | none for the exempt time; billing restarts at the next date after today (F2). Lifting never suspends |
| `suspended` | billing is switched off | `current` | stay `open` and visible; nothing is taken while off (F4) |
| `current`, `suspended` | the Super Admin reverses a paid invoice (§11) | unchanged | back to `open`, **held** with the reason `reversed`, so nothing retakes it by itself; a reversal never suspends |
| `exempt` | the same, for a paid invoice | `exempt` | `waived` |

**Nothing else changes a state.** Rev 8's `waiver_pending` and its transitions are void (Appendix A): an exemption and a charge each hold the business's billing row for update, so one commits first and the other sees it; there is no money past a point of no return.

### 5.2 Prices (BR-10.1, 10.2, 12.2; Q8, Q9, F3)

- **`billing.price_lists`** (a version, a start date, its author) and **`billing.price_tiers`** (each band and its price in kobo), seeded from BR-10.1: 1 to 3 agents ₦5,000; 4 to 6 ₦10,000; 7 to 10 ₦15,000; 11 to 20 ₦40,000; 21 or more custom.
- **A price change is a new version,** never an edit to one in force. Its start date is at least 30 days away (Q8); a version that has not started can be withdrawn. A database check makes the bands cover 1 to 20 with no gap or overlap.
- **A business is charged the version in force on its billing date** (Q8). The version in force 30 days ahead is always known, so the 7-day warning can always state it.
- **The custom price** for 21 or more agents is `billing.custom_prices`, per business, versioned. On a date with 21 or more agents and no price, no invoice is issued; the date is recorded unbilled with the reason `awaiting_price`; the business is listed for the platform team (Q9); billing starts at the first date after the price is set (F3). A custom price applies only on a date with 21 or more agents.
- **An invoice records the version, band, price and agents it used,** so a later price change never alters it.

### 5.3 Billable agents (BR-10.6a; Q2, Q4, N2; P10-7)

- **An agent is active** if, in the window, an agent-audience session was created for its membership (a sign-in to the mobile app), or it recorded a collection (`savings.collections.agent_membership_id` at `created_at`, whatever the collection's later status). Both come from rows that exist already; nothing is added to the sign-in or collection paths, and no `tenancy.agent_activity` table is kept (a departure from TARGET_ARCHITECTURE §11, recorded in rev 8 and unchanged).
- **The window** for billing date D is activity strictly after D 00:00 minus 15 days and before D 00:00. Activity exactly 15 days before D does not count; activity on D belongs to the next date. Both ends are WAT instants taken with `util.wat_midnight(D)` (§23.12), never an inline zone expression.
- **A guard test pins the evidence** (rev 8 §3.3): no function or migration deletes from `identity.sessions`, `tenancy.merchant_memberships` or `savings.collections`, and only the agent sign-in creates an agent-audience session.
- **A deactivated agent** cannot sign in (BR-10.6b, since P4) and is billed by the activity rule alone. **With no active agents** the business pays the lowest band (Q4). **An invoice stores the count and the agents counted.**

### 5.4 Billing dates, the run and the upcoming charge (Q3, Q7, Q12, F2, F4, F6, G1; P10-19, P10-26)

**Dates.**
- **No date exists before billing is first switched on.** Switching on for the first time sets each business's first date to the later of `trial_ends_on` and the switch-on day (Q12), in the switch-on's own transaction, holding the settings row for update. A business confirmed after the first switch-on gets `trial_ends_on` as its first date when its row is created.
- **Later dates come from the anchor.** The first date's day of the month is `anchor_day`; each later date is that day of the following month, or that month's last day if shorter (Q3). Every date is computed from `anchor_day`, never from the previous date, so the day never drifts (anchor 31: 31 January, 28 or 29 February, 31 March). The anchor survives exemptions, deactivations and switch-offs.

**When a date is decided.** Each date D has one **decision moment** m(D): the first moment of day D at which billing is on (D 00:00 if it was on when the day began; the switch-on moment if it was switched on during D; none if it was off for all of D, F6 and Q12). D is invoiced only if, at m(D):
1. the business is not deactivated, by `billing.lifecycle_history` (G1);
2. the business is not exempt, by `billing.exemption_history`;
3. a price exists (with 21 or more agents, a custom price set before m(D), F3).

Otherwise D is unbilled with the first reason that applies: `billing_off`, `deactivated`, `exempt`, `awaiting_price`. **Rev 8's fourth input, the worker's runtime guard (`billing.guard_history`) and its reason `charges_held`, are void** (§9): a charge no longer depends on a worker's environment or a provider's capabilities, so nothing about the worker's state can change what a date means. **Every input is recorded history** written in the same transaction as its change (`billing.switch_history`, `lifecycle_history`, `exemption_history`, custom-price versions), so D's outcome depends only on what was true at m(D), never on when the run happens to process it. The same history processed at different times gives the same rows (a test).

**The run decides D only once m(D) has come,** or once D has ended with billing off. A date on a day still in progress with billing off waits, since billing may be switched on that day. The cases rev 8 settled all hold: a delayed run invoices late for the date's own window and version; an intentional pause (billing off, deactivated, exempt at m(D)) is never invoiced, even if the state changes before the run gets to it; an exemption after m(D) waives the invoice (issued `waived` if processed after).

**The run** is one database function per business, with no lease and no claim (review decision 5). A worker task finds businesses with a date ready (`next_billing_on` reached) and calls the function for each, one transaction each, skipping a business whose row another run holds (`FOR NO KEY UPDATE SKIP LOCKED`). In one transaction, holding the business's `merchant_billing` row: decide the date; if invoiced, count agents for D's window (never "now"), pick the band and the version in force on D; insert the period row; move `next_billing_on`. The row lock serializes runs for a business and the primary key refuses a second row for a date, so a repeated run, or two at once, produce one row per business and date (a test). A business several dates behind gets one row per date; more than one late invoice at once is listed for the platform team. A business with no date yet (billing never switched on) is not touched; the preview computes without writing.

**The upcoming charge (Q7).** From 7 days before `next_billing_on`, `GET /v1/merchant/subscription` returns `upcoming`: `billingOn`; `agentsSoFar` (the count for the window ending now, marked an estimate); the band and version in force on that date; the amount, or `awaitingPrice: true`; and `walletShort`, whether the Live wallet's **confirmed share** is below what is owed for months not held plus the upcoming amount (the shortfall that would suspend, G2); money confirmed but not yet settled is shown as **awaiting settlement**, not as short. A held month is shown separately as owed. It is not shown while billing is off or the business is exempt. With no wallet, it says so (H1).

## 6. The charge (BR-10.3; P10-8, P10-10, P10-11)

### 6.1 The principle and its preconditions

A charge is **one database transaction** that, for every month a business owes and the plan says to take, posts `subscription.paid` in the business's ledger (Dr 5100 / Cr 1100) and `platform.subscription_received` in the platform's (Dr 1100 / Cr 4100), marks the invoices paid and restores access. Committed, all of it is true; not committed, none of it is. No provider is called, so there is no state between "taken" and "not taken" for anyone to recover from.

A charge is attempted only when **all** of these hold, each checked **under the locks** of §6.2:

1. `billing.settings.enabled` is true (§9);
2. the business is neither `exempt` nor `deactivated` (§5.1, G1);
3. **the business has an active Live wallet and so has the platform** (`payments.live_wallets.status = 'active'`). The second is required so the reconciler's sum stays whole (§1, C3); the first is H1's case;
4. there is at least one `open` invoice;
5. the business's **spendable (settled) share** covers what the plan says to take (§6.4, §23.16). Money confirmed but unsettled gives `awaiting_settlement`; an unknown answer from P9 is never sufficient.

Anything else is a defined outcome (§6.6), never a half posting.

### 6.2 The settle function, step by step

One function, `billing.settle_merchant(merchant, trigger)`, executable by the worker's role alone. The business's "pay now" reaches it through a session-checked wrapper (§6.5). It is the only code that posts a subscription.

1. **Unlocked reads, to know what to lock.** The business's billing row; its ledger and the platform's; the four accounts (business 1100 and 5100, platform 1100 and 4100, each with no subject); the two wallet rows. Nothing is decided from these reads.
2. **Locks, in the category order** (§7): **category 14**, one `ledger.lock_projections(NULL, ...)` over all four accounts, sorted by id, across both ledgers (C1); **category 18**, the two `payments.live_wallets` rows `FOR SHARE`, sorted by id; **category 19**, `billing.settings` `FOR SHARE`, then the business's `merchant_billing` row `FOR NO KEY UPDATE`, then its `open` invoice rows `FOR NO KEY UPDATE` in `billing_on` order, **selected by a query run after the business's row is held**, so an invoice the run committed an instant earlier is locked and counted, and the run cannot add one while the charge holds the row.
3. **Re-read under the locks:** the state and the `deactivated` mirror, `settings.enabled`, both wallets' status, and the open invoices, split into those **not held** (their sum is N) and those **held** (their sum is H).
4. **Gates** (§6.1): any failing gate returns its outcome and writes nothing but, where §6.6 says so, an attempt row.
5. **The sufficiency check** (a suspension below is written by billing and, in the same transaction, raised as a tenancy restriction through K2; the restore of step 8 lifts it through K3; §23.10): read business 1100's projection balance **L**, held under the lock from step 2, and call `payments.check_settled_share(merchant, amount)` for the merchant **taken from this locked row** (§23.16, §23.19). If L is below N: record the attempt `insufficient`, move `current` to `suspended`, and return the shortfall. If L covers N but the settled share **S** does not, or P9 answers `unknown`: record the attempt `awaiting_settlement`, **do not suspend**, post nothing. Nothing is posted in either case.
6. **What to take:** every non-held invoice. Held invoices are added only when the balance covers N + H and their retry is due (§6.6).
7. **Post, oldest first, each invoice through one internal function:** the business's entry, then the platform's, both through `ledger.post_template_locked` (the `_locked` core re-asserts the held projections with NOWAIT and waits for nothing). Any outcome other than `ok` from either, including `replayed`, `key_reused`, `insufficient_balance` and `inactive_account`, **raises an exception naming the invoice**. The exception rolls back the whole transaction, including the postings of earlier invoices in the loop. This is what makes "everything owed or nothing" structural (Q5, Q6).
8. **Settle the books of the invoices:** mark each `paid` with `paid_at`, both entry ids and a cleared hold; if the business was `suspended`, move it to `current` (no non-held invoice remains by construction); record the attempt `paid`; write the activity events (`billing.invoice_paid` per invoice, `billing.restored` if access returned).
9. **Commit.** Return the outcome and the invoices taken.

A fault (step 7's exception) is recorded by a second, separate transaction, `billing.record_fault`, which the caller invokes after the rollback (§6.6). Recording a fault never needs the projections, so it takes only category 19. **[Amended by 23.24: `settle_due` and `pay_now` run the charge in a sub-transaction and record the fault in the same transaction; no runtime role calls `record_fault`.]**

### 6.3 The postings, the keys, and idempotency per period

**Amounts.** Both postings are for the invoice's price in kobo, exactly (F5: the business pays the price and nothing more). There is no fee, so there is no fee model, no split, and no capability to declare.

**Keys.** The idempotency key, used in **both** ledgers (a key is unique per ledger, so the same string cannot collide), is

`billing.sub.<merchant_id>.<billing_on>.<charge_seq>`

`charge_seq` starts at 1 and rises only when a staff reversal reopens the invoice (§11), so a re-charge after a reversal has a new key and a reversed entry's key is never reused.

**Idempotent by period, three independent ways.** A second worker, a retry, or a crash after commit can post a period once only:

1. **The invoice row's state, read under the lock.** A second settle waits on the business's row or the projections, then finds the invoice `paid` and takes nothing.
2. **The ledger's own key.** If a posting were attempted twice, the ledger answers `replayed` for the same lines. P10 treats `replayed` on an *open* invoice as an integrity fault, not a success: it can only mean an entry exists that the invoice does not know about, which a person must look at (§10).
3. **Unique constraints:** the primary key `(merchant_id, billing_on)` of the period, and uniqueness of each recorded entry id, so one entry can never belong to two invoices.

**The effective date** is the WAT calendar day on which the charge is taken, `util.wat_date()` (§23.12), never `current_date` (§1, C8). The invoice keeps its own billing date. **The narrative** names the billing date; `source_type` is `billing_period` and `source_id` is `<merchant_id>:<billing_on>:<charge_seq>`, so either entry leads a reader to the other.

**Tax (Q10).** The price is the whole amount charged. If the accountant's written treatment says VAT is inside the price, the **platform's** posting splits (Dr 1100 for the price; Cr 4100 for the price less the VAT; Cr a new VAT-payable account for the VAT), through a second platform template and a new platform account the migration adds, unused until the recorded treatment says so. The rate and the VAT amount in kobo are fixed on the invoice when it is issued, so a later rate change never alters a posting. The business's posting is the same either way. **[A]** the accountant's answer decides the treatment; the design carries both. **[Amended by §23.7: the VAT account and template are a submission to P6 (`P10_P6_CHART_SUBMISSION.md`), not added by P10's migration.]**

**Both ledgers, one tenant rule.** The platform ledger has no merchant (`merchant_id` null), as P9's `platform.wallet_received` credit already posts **[V]** (`payments.record_event`). The function is `SECURITY DEFINER`, as every posting function is, and a business's row-level view of the ledger still shows only its own entry.

### 6.4 Sufficiency, inside the locks

**Definitions** (under the held locks): **L**, the confirmed ledger share, is business 1100's projection; **S**, the settled share, is what P9's function reports (§23.16); **N** is the sum of `open`, non-held invoices; **H** is the sum of the held ones. Wherever this plan says "balance" below, it means **S** for what may be spent and **L** for whether the business is short; the two are never swapped.

- **Non-held invoices are taken only if S ≥ N**, all together. If **L < N**, none is taken (Q6) and the business is suspended (Q5, BR-10.4). If **L ≥ N but S < N** (or P9 answers `unknown`), none is taken, **nothing is suspended**, and the outcome is `awaiting_settlement`.
- **A held invoice is taken only when balance ≥ N + H**, after the others, and its retry is due (§6.6). A held month never counts towards the shortfall that suspends, and so cannot suspend a business by itself (G2).
- **Why the check cannot be stale.** The check and the postings run under one exclusive hold on business 1100's projection. Every other writer to that balance (a deposit credited by P9's worker, a manual entry, anything a later phase adds) takes the same lock first, so it either commits before the check and is counted, or waits and is counted by the next attempt. Nothing can change the balance between the check and the posts. **A check made before the transaction, or before the lock, is never trusted** (review §4.3).
- **The ledger is the second wall.** If the aggregate check passed and the ledger still refused (`insufficient_balance`), the check and the ledger disagree. That is a fault in our code, never a business being short: it raises, rolls back, and is recorded as a fault (§6.6), not as a suspension.
- **A reservation is not needed** (rev 8 P10-17 is void): nothing is in flight to reserve against.
- **Edges that have tests:** a balance of exactly N pays and leaves zero; a balance of N minus one kobo takes nothing; two months owed with a balance covering one takes neither.

**Settled or not (P9-35, decision 2 of the review).** The balance is the books' 1100, which P9 credits when it confirms a deposit, before Paystack settles it. **An internal charge calls no provider, but by the planning default it does not spend unsettled money** (§23.16); H6 asks the owner. The platform's share, once credited, is AlphaKolect's revenue sitting in the pooled balance; sending it to a bank is a payout, which is off. **[Withdrawn as a decision by §23.5: what 1100 holds before settlement is P9's to define (D-08); this is a hypothesis until then.]**

### 6.5 What triggers a charge

There is no order to claim and no lease to hold (review decision 5), so three callers invoke the same function, none of which can post twice (§6.3):

1. **The run, after it issues an invoice.** The billing task calls `settle_merchant(m, 'run')` for each business it just invoiced, so a business whose wallet already covers the month is charged on its billing date (Q3) with no delay.
2. **The sweep.** A worker task, every `BILLING_SWEEP_SECONDS` (60 by default), finds businesses that owe something and whose confirmed share L now covers N, using a join of the open invoices to the balance projections (a cheap unlocked read that only chooses candidates; step 5 of §6.2 asks the settled share, and a business with only unsettled money gets `awaiting_settlement` and is tried again at the next sweep, never suspended) and calls `settle_merchant(m, 'sweep')`. This is what restores a suspended business after a confirmed deposit: **a deposit alone never restores** (TA-12), but a deposit that makes the wallet cover what is owed is followed, within one sweep, by the charge that does. A business whose wallet still does not cover N is not selected, so the sweep costs nothing for it.
3. **"Pay now."** `POST /v1/merchant/subscription/payment` (owner, or staff with `merchant.subscription.pay`; allowed while suspended) calls a session-checked wrapper that, after the authority check, calls `settle_merchant(m, 'self')` **inside the request** and answers with the outcome. If the wallet covers what is owed, access returns in that request. It carries an `Idempotency-Key`; a repeat returns the first answer. Because a charge is cheap and calls nothing outside the database, rev 8's limit of one acted-on request an hour is dropped; the ordinary rate limiter applies.

**What "immediately" means (BR-10.5) [R].** Access returns **in the same request** when the business presses "pay now", and **within one sweep (about a minute)** when money arrives by deposit and nobody presses anything. Making the deposit path instant would mean P9's worker calling `settle_merchant` right after it credits a business wallet: no P9 SQL changes, but P9's worker code does. That is P9's lane to decide and is not assumed. The owner is asked whether a minute is acceptable (H3).

**The trigger decides what may be taken, never whether it is safe.** `'run'` and `'sweep'` take non-held invoices, and held invoices whose `faults` retry is due; `'self'` also takes held invoices of either reason if the wallet covers everything (§6.4). A held invoice with the reason `reversed` is taken only by `'self'` or by the `'run'` at the business's next billing date, so a staff reversal is never undone by the sweep (§11).

### 6.6 Outcomes, faults and holds

**Every call returns one outcome and records at most one attempt.**

| Outcome | When | State change | Recorded |
|---|---|---|---|
| `paid` | the wallet covered what the plan says to take | per §5.1 | attempt `paid`; `billing.invoice_paid`, and `billing.restored` if access returned |
| `insufficient` | L < N | `current` becomes `suspended`; `suspended` stays | attempt `insufficient` with the owed amount, the balance and the shortfall |
| `awaiting_settlement` | L ≥ N but S < N, or P9's function answers `unknown` | **none: never a suspension** | attempt `awaiting_settlement`, listed on the platform status; tried again at the next trigger |
| `wallet_inactive` | the business or the platform has no active wallet | none (H1) | attempt `wallet_inactive`, listed on the platform status when the platform's wallet is the cause |
| `not_enabled`, `exempt`, `deactivated`, `nothing_due` | a gate fails | none | nothing (no attempt row), so the sweep leaves no noise |
| `busy` | a lock could not be had at once (`55P03`), or a deadlock was reported (`40P01`) | none | nothing; the next trigger tries again. **It is not a fault** and does not count |
| `fault` | the function raised: the ledger refused a posting it should accept, a key was `replayed`, an account is missing, or the amounts disagree | none: the transaction rolled back | `billing.record_fault`, below |

**Faults, held invoices and G2.** A fault is a deterministic defect in our own books or code, not a business's doing and not a provider's doubt. The caller records it after the rollback, in its own transaction, which takes the business's billing row and the invoice named in the exception: **[Amended by §23.24: recorded in the same transaction, after the charge’s sub-transaction rolls back.]**

- `fault_count` rises, `next_try_at` is set one hour ahead, and the attempt `fault` is written with the fault code (never the exception text with data in it);
- **at the third fault in a row** (at the first, for an integrity fault: a `replayed` or `key_reused` answer on an open invoice, which is never transient) the invoice becomes **held** with the reason `faults`, and the platform status lists it with the faults' codes. This is G2's "put on hold": it no longer counts towards N, so the business's other months can be taken, and **a held invoice never suspends and never keeps a business suspended** (§5.1);
- a held invoice with the reason `faults` is retried once an hour by the sweep, only when the wallet covers N + H; a success clears the hold and the count;
- **a fault changes no state, ever.** Suspension is written only on the `insufficient` outcome.

**A crash needs no recovery.** If the worker dies, loses its connection, or hits a timeout between steps 2 and 8 of §6.2, PostgreSQL rolls the transaction back: no entry, no paid invoice, no state change. The next trigger re-evaluates from the committed state. There is no `unknown`. The function sets `lock_timeout` (5 seconds) and `statement_timeout` (30 seconds), so a stuck lock or a runaway statement ends as `busy` or a fault rather than holding the worker.

## 7. Lock footprints (P10-12)

`billing` takes **lock category 19, after payments (18)**; categories 1 to 18 are as they stand **[V]** (`lock-plan.ts`, P6 plan §TA-7: 12 idempotency records, 13 ledgers and accounts, 14 balance projections, 15 journal entries, 16 customers, 17 savings, 18 payments). Within category 19 the order is: **settings, then the business's `merchant_billing` row, then its invoice (`periods`) rows, then histories and attempts.** Every function acquires every row of a category in one sorted acquisition (L5), and contested inserts last (L3). The tokens are `<category>:<mode>` as `lock-plan.ts` writes them (`S` for share, `NKU` for no key update, `A` the authority lock, `+` a contested insert).

| Function | Planned footprint | Why it is in this order |
|---|---|---|
| `billing.settle_merchant` | `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, `+15` | The four accounts of **both** ledgers in one `lock_projections` call (C1); the two wallet rows; the settings; the business's row; its invoices; then the journal entries |
| `billing.pay_now` (the request wrapper) | `2:S`, `A3:NKU`, `7:S`, `12:NKU`, `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, `+15` | The authority checks every request takes, the idempotency record (12), then `settle_merchant`'s footprint |
| `billing.record_fault` | `19:NKU`, `19:NKU` | The business's row, then the invoice. No ledger lock: it writes only counters and an attempt |
| `billing.run_business` | `19:NKU`, `+19` | The business's row; the period insert is contested (the primary key) and last. Reads the append-only histories and the price lists without locks |
| `billing.set_enabled` (switch on or off) | `A1:S`, `19:NKU`, `19:NKU`, `+19` | The Super Admin's membership; the settings row; then **every** business row it must touch, in one sorted acquisition (L5); the history row last |
| `billing.set_exemption`, `billing.lift_exemption` | `A1:S`, `19:NKU`, `19:NKU`, `+19` | The business's row, its open invoices, the history row |
| `tenancy.set_merchant_status` (P4, extended) | `A1:S`, `2:NKU`, `6:S`, `19:NKU`, `+19` | Its current footprint, then the business's billing row and the lifecycle history |
| `identity.verify_email` (P3, extended) and the reactivation path | its current footprint, then `19:S`, `+19` | The settings for share, then the new billing row (P10-31) |
| `billing.reverse_charge` | `A1:S`, `12:NKU`, `14:NKU`, `18:S`, `19:NKU`, `19:NKU`, `+15` | As `settle_merchant`, with the Super Admin as the actor (§11) |
| `tenancy.assert_authority` (P5, extended) | unchanged | Reads the business's billing state **without a row lock** (P10-4), so the check adds nothing to any request's footprint; TA-12 accepts that a request already admitted completes |

**Why there is no cycle.** Taken together, every function above acquires categories in strictly ascending order, and nothing takes a lower category after a higher one:

- A charge holds 14, 18, 19. Nothing in billing takes 14 or 18 *after* 19; the switch, the exemptions, the lifecycle and `verify_email` take 19 and never 14 or 18, so a charge waiting for one of them waits for a function that is not waiting for the charge.
- The platform's projections (the hot rows) are taken by `settle_merchant` and `reverse_charge` in the same sorted call as the business's, and by P9's `record_event`, `classify_receipt` and `resolve_unmatched` in sorted calls of their own. Sorted acquisition of any set of ids is deadlock-free against any other sorted acquisition (L5), so the platform row's contention is **waiting, never a deadlock**.
- `ledger.post_template_locked` re-asserts the held projections with NOWAIT: an unheld one is an error, never a wait. A caller that forgot a lock fails loudly in a test.

**Serialization the footprints give, each with a race test (§13):**

- **A charge and a switch-off:** the charge holds the settings for share, the switch-off needs it for update. The switch-off waits for in-flight charges and blocks new ones until it commits. Either a charge commits before billing goes off, or it finds billing off and posts nothing.
- **A charge and an exemption, or a deactivation:** both need the business's row, the charge holds it. Either the charge commits first (its invoices are paid; the exemption then waives nothing) or the exemption commits first (the charge finds `exempt` and posts nothing). **No charge is ever past a point of no return**, so rev 8's `waiver_pending` and claim-time cancellation are void.
- **Two charges for one business** (the run, the sweep, "pay now" at once): the second waits on the projections, then finds the invoices paid.
- **A charge and a deposit to the same wallet:** both take 1100's projection; one waits for the other; the later one sees the earlier one's result (§6.4).

**Platform throughput.** Every charge holds the platform's 1100 and 4100 projections for the length of its transaction (a few statements, no network call). Charges therefore run one after another through those two rows. At one charge per business per month that is negligible, and a test with 50 concurrent businesses shows it (§13). If the number of businesses ever made this a bottleneck, the answer is batching, which keeps the same footprint.

**Pinned in the lock-order guard.** Each row above is added to `lock-plan.ts` with its writes, and the guard's coverage and writer checks (the matrices, the transaction-class inventory) are extended in the same change. A loop that posts several invoices in one function is a case the analyser's static tokens may report once or repeatedly; the first build step is a spike that settles one and two invoices and pins whatever the analyser reports, before anything else is built on it (§16, step 3).

## 8. Suspension and restore (BR-10.4, BR-10.5; TA-12, TA-25; P10-3, P10-4, P10-5)

**What suspends.** Only the `insufficient` outcome of a charge (§6.6): the wallet does not cover what is owed for months not held. No grace period (Q7); the 7-day warning is on the Subscription page (§5.4). A fault, a missing wallet, a held month, a deactivation and a switch-off never suspend.

**In the API (TA-25).** Every operation in the contract registry gains a required `whileSuspended` declaration, published as the OpenAPI extension `x-while-suspended`: `allowed` or `blocked`. The registry will not build without it, and a guard test checks every operation. Missing means blocked, as ADR-16's fail-closed rule says; there is no separate middleware with an exception list. **Allowed** (Q13): signing in and out, refreshing, the session and its membership; the subscription reads and invoices; "pay now"; the Live wallet's details (`GET /v1/merchant/wallet`), so a business can load it. Everything else is blocked. **[Amended by §23.4: other lanes classify only after the table in `SUSPENSION_SEMANTICS.md` is approved; absent means blocked.]**

**In the database.** The permission catalog gains an **operation category** per permission (K5, default blocked; §23.15, `SUSPENSION_SEMANTICS.md`). `tenancy.assert_authority` returns **`restricted`** (not `suspended`) when the session's business has an active restriction that blocks the permission's category (K4). A guard test checks each endpoint's declaration agrees with its permission's flag, and a blocked call is refused by the database even if the API's check is bypassed. This changes a P5 function; its tests (enforcement, session authority, containment) are extended, not loosened. The state is read **without a row lock**, so the check adds nothing to any lock footprint (P10-4).

| Audience | While suspended |
|---|---|
| Business owner and staff | `402 SUBSCRIPTION_SUSPENDED` with **the amount owed** (everything owed, N and the held months, the held ones shown separately) and the Live wallet's account details, on every blocked call. Signing in still works, so the web app (P13) can go straight to the Subscription page |
| Agent | `403 MERCHANT_SUSPENDED` on everything but signing in and out and the session |
| Platform | Unaffected |
| Customer | Not in P10 (P10-16). Customers have no sessions yet; the phase that builds customer sign-in implements BR-10.4's view-only rule with `423 MERCHANT_SUSPENDED` and "Please contact the company." |

**Restore (BR-10.5; TA-12).**
- Access returns **in the same transaction that pays the last non-held open invoice**: the state moves from `suspended` to `current` in step 8 of §6.2. There is no later step that could fail between "paid" and "restored".
- **A deposit alone never restores.** A deposit makes the wallet able to pay; the charge (the sweep, or "pay now") takes the money and restores. Within one sweep, or at once on "pay now" (§6.5, H3).
- **Sessions are not revoked or reissued.** The state is read on each call, so the next request after the commit succeeds. A request that has already passed the check completes (TA-12).
- **Several unpaid months** are taken together or not at all (Q5, Q6). A month on hold does not keep the business suspended (G2).
- Rev 8's `unknown` charge, which "changes no state until resolved", has no counterpart: a charge is committed or absent.

**A suspended business with no usable wallet** (its wallet closed or never made) cannot be shown account details. It is suspended only if it was suspended while it had one; the Subscription page says the wallet is unavailable, and the platform status lists the business for the team. A business that never had a wallet is never suspended (H1).

## 9. The switch, exemptions, deactivation and the release guard (BR-1.3; Q11, Q12; F1, F2, F4, F6; G1; P10-9, P10-18, P10-25)

**The switch.** `billing.settings` is one row: `enabled` false by default, plus the recorded VAT treatment. Only the non-grantable `platform.billing.switch` permission (the Super Admin's, like P5's reserved actions) changes it, only through `billing.set_enabled`; the application role has no privilege on the table. Every change is appended to `billing.switch_history`.

**Turning it on is refused** by that function unless **all** of these are recorded or true:

1. the VAT treatment is recorded (§6.3);
2. both release approvals below are recorded;
3. **the platform's Live wallet is `active`** (C3). This is a system check made at the switch, and made again by every charge (§6.1), so a platform wallet closed later turns each charge into `wallet_inactive` and a line on the platform status, not a reconciler difference.

**Release approvals (P10-25).** Two conditions are a person's judgment, which the system cannot check; it enforces only that each is **recorded with its evidence** before billing can be switched on. `billing.release_approvals` records the condition, who recorded it, when, and a reference to the written evidence, written only by the Super Admin's function.

| # | Condition | Kind | Evidence the approval cites |
|---|---|---|---|
| A | **P9's conditions for live money are closed** (P9 plan §16.4, items 1 to 13: a real test deposit, custody confirmed in writing with Paystack and a lawyer, the live account, wallet creation resolved, settlement-aware reconciliation (P9-35), the worker's isolation, and the rest) | approval | the independent reviewer's closure of P9's live-money gate |
| B | **The accountant confirms in writing how subscription income is accounted for VAT** (Q10) | approval, and a system check that a treatment is recorded | the accountant's letter |

**The conditions, all in one place** (replacing rev 8 §9, whose conditions 1 to 5 were TransactPay's answers and are void):

| # | Condition | Kind | Enforced by |
|---|---|---|---|
| 1 | The owner's answers, and the signed rules agreeing with them, including `P10_OWNER_BILLING_PAYSTACK.md` (H1 to H7) | approval | Checked by the plan review and the project lead. Q1 to Q14, F1 to F6, G1, G2, N1, N2 are answered and in `BUSINESS_RULES.md`; **H1 to H7 are not yet answered** |
| 2 | P9's live-money conditions closed | approval A | the recorded approval |
| 3 | VAT treatment confirmed | approval B + system | the recorded approval and treatment |
| 4 | The platform wallet is active | system | `set_enabled` and every charge |
| 5 | P10's own build reviewed and closed | gate | the independent reviewer (§20) |
| 6 | The owner switches billing on, as Super Admin, from the platform admin, last | system | `enabled` false by default; only `platform.billing.switch` changes it |

**What the release guard no longer has.** Rev 8's guard had four conditions, two of them the worker's runtime: `BILLING_CHARGES=on` and four provider capabilities (`walletTransfer`, `finalFailureIsFinal`, `notFoundFinal`, `reversalWindow`), with `billing.guard_history` recording the worker's state so a date's outcome could be decided from history. All of that guarded a provider call. **Void** (Appendix A): `BILLING_CHARGES`, the capabilities, the fee model, `billing.guard_history` and the reason `charges_held`. The worker's billing tasks are started by one operational setting, `BILLING_TASKS` (off by default), that decides only whether this process runs them. It is not a guard condition and not part of any date's history: a date missed while it was off is decided late, from its own moment, exactly as for a stopped worker (§5.4). Tests set `enabled` directly in the database with the setting off, and with no active platform wallet, and see no posting.

**Switching off (F4).** In one transaction holding `billing.settings` for update: every `suspended` business becomes `current`; open invoices stay open and visible; nothing is taken while off. Charges in flight cannot exist apart from a transaction that holds the settings for share: the switch-off waits for them to commit (their money moved, as F4 wanted) and every later charge finds billing off.

**Exempting a business (F1).** In one transaction holding its `merchant_billing` row for update: its open invoices become `waived` with the reason; while it is exempt, its dates are unbilled. A charge for it either committed first (the invoices are paid and stay paid) or finds `exempt` and posts nothing (§7). **Lifting an exemption (F2)** follows §5.1.

**Deactivation (G1).** P4's lifecycle function appends each deactivation and reactivation to `billing.lifecycle_history` and sets the row's `deactivated` mirror, holding the business's billing row for update. A date whose decision moment falls while deactivated is unbilled (`deactivated`); what the business owes stays owed; no charge is taken while it is deactivated; once reactivated it is billed from its next date and what it owes is taken as usual.

**Visibility.** The platform view shows whether billing is on, the approvals, the platform wallet's status, the switch history, the businesses owing, held and suspended, any business with no active wallet, and any fault. "Billing switched on but something wrong" is visible, never silent.

## 10. Failure handling and edge cases

Each row says what happens, who sees it, and what is **not** done automatically. Every row has a test (§13).

| Situation | What happens |
|---|---|
| **The wallet is short** | `insufficient`: nothing posted, `suspended`, the shortfall shown (§6.6). The retry is the sweep, after a deposit that covers it, or "pay now" |
| **The worker crashes or loses its connection mid-charge** | PostgreSQL rolls back: no entry, nothing paid, no state change. The next trigger re-evaluates. No recovery code exists because no state needs recovering |
| **Two charges for one business at once** | The second waits, then finds the invoices paid and takes nothing (§6.3, layer 1). Two *different* businesses run in parallel, serialized only on the platform rows (§7) |
| **A lock cannot be had at once, or a deadlock is reported** | `busy`: no state change, no fault counted, the next trigger tries again |
| **Our own posting faults** (the ledger refuses a posting it should accept, an account is missing, the amounts disagree) | Rolled back; `billing.record_fault` counts it; the third in a row **holds** the invoice (G2); the platform status lists it with the fault code. Never suspends |
| **`replayed` or `key_reused` on an open invoice** | An integrity fault: an entry with this period's key exists that the invoice does not know. Nothing is overwritten. The invoice is **held at once** (reason `faults`, without waiting for three), listed for a person, and resolved by a person with a note; nothing is posted until then |
| **A business has no active Live wallet** (wallet creation off, a wallet failed or closed) | `wallet_inactive`: the invoice stays `open`, the state is unchanged, **the business is not suspended** (H1 **[R]**: owed, never suspended while it has no wallet to load). Once it has an active wallet it is treated as any business: owed months are taken if the wallet covers them, and if it does not, it is suspended then |
| **The platform has no active Live wallet** | `wallet_inactive` for every charge, listed on the platform status as the cause; billing cannot have been switched on without it (§9) |
| **Billing is off, or the business is exempt or deactivated** | No charge; dates are recorded unbilled (§5.4); owed months stay owed (F4, G1) |
| **A deposit is reversed or charged back after a charge used it** | P9's contradiction path sends the deposit to a person (P9 plan E1); **nothing is undone automatically** (review §5, decision 3). If the business's 1100 can no longer carry the reversal, the ledger's non-negative rule refuses it and the person resolves it. What happens to a posted charge depends on the alternative chosen (§23.13): under the planning default no charge draws on unsettled money; under alternative 2 the Super Admin reverses it (§11, H4) |
| **A charge was posted in error** | The Super Admin reverses both postings with a reason (§11) |
| **A confirmed deposit is credited but Paystack has not settled it** | `awaiting_settlement`: nothing is charged and nothing suspended until P9 reports the money settled (the planning default, §23.13 and §23.16; H6 asks the owner). An internal charge calls no provider, yet it does not spend unsettled money. The reconciler's own settlement-awareness is P9's gate (§15) |
| **The price changes between issue and charge** | Nothing: the invoice fixed its version, band and price when issued (§5.2) |
| **The business's agent count changes** | Nothing: the invoice fixed the count for its own window (§5.3) |
| **The run is behind by several dates** | One invoice per date, each for its own window; they are taken together by the next charge if the wallet covers all (Q5), and listed for the platform team |
| **The sweep and "pay now" race** | Two charges for one business: one wins, the other takes nothing (above) |
| **A midnight WAT charge** | The entry's effective date is the WAT day on which it is taken (§6.3); a test runs it at 23:30 and 00:30 WAT |

**A consistency check that watches all of this.** `billing.verify_charges()`, read by the platform status and run hourly by the worker, returns every disagreement:

- a `paid` invoice without both entries, or whose entries' amounts differ from its price (the platform's by the recorded VAT split);
- an entry whose key starts `billing.sub.` that no invoice owns;
- an invoice `paid` whose entries are reversed, or `open` with an unreversed pair;
- for each ledger, the sum of subscription expense (business 5100) against subscription income (platform 4100 and VAT payable), which must agree.

A disagreement is a finding for a person, recorded once per cause as P9's reconciliation findings are. It is a separate check from P9's reconciler, which compares the provider's balance with the books; **a charge leaves the reconciler's sum unchanged** (a business share down, the platform share up by the same amount), and a test pins it (§13).

## 11. Reversing a charge, and the payout charges (design only; P10-27 replaced, P10-8)

### 11.1 Reversing a posted charge

Rev 8 watched every successful provider charge for a reversal by the provider (P10-27: three scheduled checks, a window, two clocks). A book entry is not reversed by anyone but us, so the watch is **void**. What remains is the ordinary correction of BR-11.1: "a mistake is corrected with a visible reversing entry". It is one function:

- **`billing.reverse_charge(session, merchant, billing_on, reason, idempotency_key)`**, `platform.billing.switch`'s holder only (the Super Admin; **not grantable**, because it moves value between two ledgers). It takes the same footprint as a charge (§7) and refuses unless both wallets are active.
- It reverses **both** entries through `ledger.post_reversal_locked`, in one transaction, keyed `billing.sub.rev.<merchant_id>.<billing_on>.<charge_seq>`; the ledger refuses a second reversal of an entry (`already_reversed`).
- The invoice returns from `paid` to `open`, `charge_seq` rises by one, and the invoice is **held with the reason `reversed`**, so the sweep never retakes it. It is taken again only by the business's "pay now", or by the run at the business's next billing date (§6.5), or, if the reversal was a mistake, the Super Admin's note says so and the invoice may be released by a second function that clears only that hold. For an exempt business the invoice becomes `waived`.
- **A reversal never suspends** (§5.1), and writes `billing.charge_reversed` with the reason.
- If the business's 1100 cannot cover what the reversal takes back from the platform side, that is the platform's 1100 going negative: the ledger refuses (`insufficient_balance`), and a person resolves it (the platform has paid the money out, which payouts being off makes impossible today).

This is also the answer to a deposit reversed after a charge (H4): a person decides, case by case, and this function is the tool when the decision is to undo the charge.

### 11.2 The payout fee and the stamp duty (owner Q9): the design, built last, off

Owner Q9 **[O]**: the business bears the transfer fee and the stamp duty; its wallet is debited the amount, the fee and the stamp duty. P9 left the posting to P10 (P9-22, §16.4 item 8) and kept payouts **off**. The recovery review asked P10 to build the posting. **This plan designs it and builds only its ledger side, with payouts staying off**, because:

- the merchant chart has **no account for provider charges** (`5100` there is the platform subscription, **[V]** `ledger_core`, line 84), so a payout's fee has nowhere to post. A new account and templates are needed; **[Amended by §23.7: accounts and templates are submitted to P6.]**
- there is **no payout path** in P9 or P10 to call them (`PAYSTACK_PAYOUTS` off, refused in production, P9-22), so they cannot be exercised end to end;
- two P9 statements disagree about the *deposit* fee (§1, C9), and the payout posting should be written once that is settled.

**The design.** For one payout of amount A with Paystack's transfer fee F and stamp duty D (both the provider's own figures, never computed by us), a payout posts in the business's ledger:

| Line | Debit | Credit |
|---|---|---|
| The payout to the business's bank | 1000 Cash at bank (or the account the business names) | 1100 Business wallet, A |
| The transfer fee | a new 5400 Provider transfer charges | 1100, F |
| The stamp duty | 5400 (or its own 5410), D | 1100, D |

The business's 1100 falls by A + F + D, as does Paystack's one balance, so the **reconciler's sum stays equal** and the platform ledger posts nothing. All three are posted in one entry, keyed by the payout. A payout **reversed after success** (P9 §16.4 item 13) is the same function's reversal of that entry (`post_reversal_locked`), by a person, because P9 makes an order final once it succeeds.

**Scope decision (P10-39) [R]:** the chart account, the templates and their ledger tests are built in P10, as the last build step and independent of billing; no payout path is added and `PAYSTACK_PAYOUTS` stays off. **If the reviewer or the lead prefers, this moves whole to the payouts phase (OPEN-7)** without touching anything else in this plan. It is listed as a decision for them (§17).

## 12. Interfaces

| Endpoint | Who | While suspended | Does |
|---|---|---|---|
| `GET /v1/merchant/subscription` | `merchant.subscription.read` | allowed | The state, trial end, band, price, next billing date, the coming price (Q8), the amount owed (held months shown apart), `upcoming` (§5.4) and the Live wallet's details for loading it, or that it has none |
| `GET /v1/merchant/subscription/invoices` | `merchant.subscription.read` | allowed | The invoices, with the agents counted and their attempts |
| `POST /v1/merchant/subscription/payment` | `merchant.subscription.pay` | allowed | **Takes what is owed now, inside the request** (§6.5). `Idempotency-Key`; a repeat returns the first answer. `200` with the outcome (`paid`, `insufficient` with the shortfall, `wallet_inactive`, `nothing_due`, `not_enabled`) and the invoices taken; `503 BILLING_UNAVAILABLE` for a fault, with the business's state unchanged |
| `GET /v1/platform/billing/businesses` · `…/{merchantId}/invoices` · `/preview` · `/status` | `platform.billing.read` | n/a | Every business's state and amount owed; a business's periods (invoices, unbilled dates, held months); what a run would charge; and the **status**: whether billing is on, the approvals, the platform wallet's status, businesses owing, suspended and held, businesses with no active wallet, faults, late-run dates, and `verify_charges` findings (§10) |
| `GET` · `POST /v1/platform/billing/prices` · `POST …/prices/{id}/withdrawal` | `platform.billing.read` / `platform.billing.prices` | n/a | The versions; a new version with its start date; withdrawing one not yet started |
| `PUT /v1/platform/billing/businesses/{merchantId}/custom-price` | `platform.billing.custom_price` | n/a | The price for 21 or more agents (Q9, F3) |
| `PUT /v1/platform/billing/settings` · `POST /v1/platform/billing/release-approvals` · `POST` · `DELETE …/businesses/{merchantId}/exemption` | `platform.billing.switch` (Super Admin; not grantable) | n/a | Switching billing on or off and recording the VAT treatment; recording a release approval with its evidence (§9); an exemption and lifting it |
| `POST /v1/platform/billing/businesses/{merchantId}/invoices/{billingOn}/reversal` · `…/hold-release` | `platform.billing.switch` | n/a | **New.** Reversing a charge with a reason, and releasing a held invoice (§11, §6.6). `Idempotency-Key` on both |

**The six permissions and their approved wording are unchanged** **[O]** (`P10_OWNER_BILLING.md`, "The permissions' wording": `merchant.subscription.read`, `merchant.subscription.pay`, `platform.billing.read`, `platform.billing.prices`, `platform.billing.custom_price`, `platform.billing.switch`). No new permission is added, so no new wording needs approval; the reversal and the hold release use `platform.billing.switch`.

**Activity events** (atomic; identifiers and amounts only): `billing.invoice_issued`, `billing.date_unbilled`, `billing.release_approved`, `billing.charge_requested` (a "pay now"), `billing.invoice_paid`, `billing.invoice_waived`, `billing.suspended`, `billing.restored`, `billing.charge_faulted`, `billing.charge_held`, `billing.hold_released`, `billing.charge_reversed`, `billing.prices_set`, `billing.prices_withdrawn`, `billing.custom_price_set`, `billing.switched`, `billing.exempted`, `billing.exemption_lifted`. Rev 8's `billing.charge_cancelled` and `payments.order_finding_recorded` are void. **Sensitive reads** are recorded once per page, as in P9. The P9 Live-wallet read (`GET /v1/merchant/wallet`) is declared allowed while suspended; this is a change to that route's declaration in the registry, not to its code or its database function.

**Contracts.** `x-while-suspended` on every existing operation and every new one; the OpenAPI spec regenerated; CI's breaking-change check on the pull request. **[Amended by §23.4.]**

## 13. Tests

**Where they run.** All of them run in GitHub Actions on PR #14 (the main job on every push; the contract and secret checks). A laptop runs only a small check while writing. A check is cited as passed only after its result on the exact head commit has been read. The database suites are `packages/db/test` (the ledger, lock-order and race tests live there, and the concurrency suite is `test:concurrency`); the API suites are in `apps/api`. **No test calls a provider**, and a test shows `settle_merchant` works with the payment provider configured as unavailable.

**The charge and its ledgers**
- A charge posts, for a business and a period, exactly one `subscription.paid` entry (Dr 5100 / Cr 1100) and one `platform.subscription_received` entry (Dr 1100 / Cr 4100), each for exactly the price; the invoice is `paid` with both entry ids; the business's 1100 falls and the platform's rises by the same amount.
- With the recorded VAT treatment "inside the price", the platform's entry splits 4100 and VAT payable at the invoice's recorded amount, and the business's entry is unchanged.
- **Atomicity.** A fault forced at the platform's posting (an archived platform 4100) leaves **no** business entry, no paid invoice, no state change. A fault on the second of three invoices rolls back the first.
- **A crash.** A connection terminated mid-charge (`pg_terminate_backend` between the two postings) leaves nothing; the next attempt takes the invoices.
- **Idempotency per period.** Two sequential settles, and N concurrent ones, for one business and period leave exactly one entry in each ledger. A `replayed` key on an open invoice is an integrity fault, held and listed, not paid. Unique entry ids refuse one entry on two invoices.
- A reversed-and-retaken invoice uses a new key (`charge_seq` 2) and does not collide with the reversed entry.
- **The reconciler's sum is unchanged by a charge:** `payments.reconcile_wallets` summed over active wallets before and after a charge is equal. With the platform's wallet row not active, the charge returns `wallet_inactive` and posts nothing, and a deliberately forced posting (a test-only direct call) is shown to be the case that would break the sum.

**Sufficiency (Q5, Q6, G2)**
- Settled share exactly N pays and leaves zero. With L below N by one kobo it takes nothing, suspends, and reports the shortfall. With L covering N and S one kobo short it takes nothing, **does not suspend**, and returns `awaiting_settlement`.
- Two months owed, a wallet covering one: neither is taken, the state is `suspended`. Covering both: both, together, oldest first.
- A held month and a new month, the wallet covering only the new one: the new one is taken, the held one is not, the business is not suspended and not kept suspended. The wallet covering both takes both and ends the hold.
- **Inside the locks.** A concurrent debit of business 1100 and a concurrent deposit credit, each racing the charge, are serialized by the projection lock: the check never sees a stale balance and the balance never goes negative (the ledger's own refusal is exercised separately by forcing the aggregate check to agree with a ledger that disagrees: a fault, never a suspension).
- Money confirmed but unsettled is **not charged**: `awaiting_settlement`, nothing posted, no suspension. A stub of P9's function is run for each of its four results (`ok`, `awaiting_settlement`, `insufficient`, `unknown`); `unknown` is never sufficient and never suspends; the API role and the worker role cannot call the function directly.

**Triggers.** The run charges a business it just invoiced. The sweep selects a business only when its balance covers N, and not before. "Pay now" charges inside the request, restores in it, and returns the shortfall when short; a repeated `Idempotency-Key` returns the first answer; a held `reversed` invoice is untouched by the sweep and taken by "pay now".

**Faults.** A fault changes no state. Three in a row hold the invoice; a held invoice never suspends and never keeps a suspended business suspended; an hourly retry clears it when the cause is gone. `busy` (55P03 and 40P01) counts nothing.

**State transitions.** Every row of §5.1's table, each by its own test, including a suspended business accruing a second invoice, a business with no wallet that owes and is not suspended, and the first charge after its wallet appears.

**Lock order (the guard).** Every footprint of §7 pinned in `lock-plan.ts` and checked by the guard; the coverage and writer matrices and the transaction-class inventory extended; and these races (db, in `test:concurrency`): a charge against a switch-off; against an exemption; against a deactivation; two charges for one business; a charge against a deposit to the same wallet; **50 businesses charged at once through the platform's two hot rows with no deadlock and a final platform balance equal to the sum of the prices**; a charge against `verify_email`'s and the lifecycle function's new billing locks.

**Suspension and restore (BR-10.4, BR-10.5).** Insufficient suspends from `trial`'s first invoice as from `current`. Owner and staff get 402 with the amount and can still sign in and read the wallet; an agent gets 403; every registry operation has a declaration and it matches its permission's database flag; a blocked call is refused by the database even if the API's check is bypassed. A charge that pays the last non-held invoice restores, and the next request succeeds; a deposit alone does not restore; the sweep restores after a deposit that covers what is owed.

**Dates, prices, agents, trial** (rev 8 §5, carried): the decision moment (switched on at 14:00 on a first date is invoiced, Q12, F6); billing off for the whole of D is `billing_off`; a missed date invoiced late for its own window; exempt or deactivated at m(D) is not invoiced even if lifted before processing; one history processed at different times gives the same rows; the anchors 28 to 31 through a leap February never drift; the price at 0, 1, 3, 4, 6, 7, 10, 11, 20 and 21 agents; 21 or more with no price is unbilled and is billed from the first date after it is set (F3); a new version applies from its start date and the 30-day notice is enforced; the trial ends 90 days after the confirmation day; activity exactly 15 days before D is not counted; the first switch-on bills nothing backdated; the billing row is created by `verify_email` and by a reactivation that first makes a business active, and the migration's rows are listed. **The guard tests of §5.3** (no deletions; only the agent sign-in creates an agent session).

**The switch and exemptions.** Switching on is refused without the VAT treatment, either approval, or an active platform wallet. With `enabled` set directly in the database, `BILLING_TASKS` off and no platform wallet: no invoice posted, no charge. Switching off restores suspended businesses; exempting waives open invoices; lifting resumes at the next date without suspending.

**Reversal.** `reverse_charge` reverses both entries, once; the invoice is `open` and held `reversed`; the sweep does not retake it; nothing suspends; for an exempt business the invoice is `waived`; a second reversal of the same entry is refused.

**The consistency check.** `verify_charges` returns nothing on clean data and one finding for each seeded disagreement (a missing entry, a wrong amount, an orphan key, an unreversed pair, a sum that disagrees).

**Isolation and grants.** A business sees only its own subscription and entries; the worker's three entry points (`run_pass`, `sweep_pass`, `warn_pass`) are executable by the billing worker identity the D-07 matrix names (§23.17), and the internal functions by no login role; the application role has no privilege on any billing table; only the switch function writes `billing.release_approvals`. **[Amended by §23.8: executable by the role the D-07 matrix names, once it exists; no grant to `alphakolect_worker` in P10.]** **[Entry points as in the function table (23.24); there are no `run_pass`, `sweep_pass` or `warn_pass` functions.]**

**The payout charge's templates (§11.2, if kept in P10).** Each posts balanced entries, the business's 1100 falls by A + F + D, a reversal restores it, and the reconciler's sum is equal before and after.

**P9 is untouched.** A guard check confirms no file under `apps/api/src/integrations/payments` and no payments migration is modified by P10's commits (§15.2).

## 14. Acceptance criteria

P10's build is accepted when each of these is shown by a test that ran in CI on the exact head commit, or by the named inspection. Each is checkable; none depends on a provider.

| # | Criterion | Shown by |
|---|---|---|
| AC-1 | **Nothing charges while billing is off.** With `enabled` false, with `BILLING_TASKS` off, with `enabled` set directly in the database and no platform wallet: no invoice is posted and no entry is written. Before billing is first switched on, no date exists and nothing is written | §13, the switch tests |
| AC-2 | **The charge is two exact postings in one transaction.** One `subscription.paid` entry and one `platform.subscription_received` entry, each for exactly the invoice's price (the VAT split on the platform side when so recorded), the invoice `paid` with both entry ids, the business's 1100 down and the platform's up by the same amount | §13, the charge tests |
| AC-3 | **Idempotent per period.** However many times, and however concurrently, a business's settle runs for a period, exactly one pair of entries exists; a repeated key is an integrity fault, never a second posting; one entry never belongs to two invoices | §13, idempotency and concurrency tests |
| AC-4 | **All or nothing, never overdrawn, never spending unsettled money.** Settled share N pays; L below N suspends; L covering N with S short returns `awaiting_settlement` and suspends no one; `unknown` is never sufficient; several months are taken together or not at all; no concurrent debit or deposit can make the check stale or the balance negative; the ledger's own refusal, if it ever fires, is a fault and never a suspension | §13, sufficiency tests |
| AC-5 | **Lock order is pinned and holds.** Every billing function's footprint is in `lock-plan.ts` and passes the lock-order guard; the guard's coverage and writer checks pass; the 50-business concurrent test ends with no deadlock and the platform balance equal to the sum of the prices | §7, §13, CI |
| AC-6 | **Suspension is enforced in both layers, and only for lack of money.** Only `insufficient` suspends; owner and staff get 402 with the amount owed and the wallet's details; an agent gets 403; every registry operation has `x-while-suspended` matching its permission's flag; a blocked call is refused by the database with the API's check bypassed | §8, §13 |
| AC-7 | **Restore is automatic and in the charge's transaction.** A charge that pays the last non-held invoice restores; a deposit alone does not; the sweep restores after a deposit that covers what is owed, within one sweep; "pay now" restores in the request | §8, §13 |
| AC-8 | **A fault never suspends and never half-posts.** A forced fault leaves no entry and no state change; three in a row hold an invoice; a held invoice neither suspends nor keeps a business suspended; the hourly retry clears it | §6.6, §13 |
| AC-9 | **Wallet preconditions.** A business with no active wallet is not suspended and is charged when it has one; with the platform's wallet not active a charge posts nothing; and a charge leaves the reconciler's sum unchanged | §6.1, §10, §13 |
| AC-10 | **Dates, prices, agents and the trial behave as the owner decided.** Every case in §13 passes: Q1 to Q4, Q8, Q9, Q12, F2, F3, F6, G1, N1, N2, with one history giving the same rows at any processing time | §5, §13 |
| AC-11 | **Exemption, deactivation and switch-off are serialized with a charge.** Each race ends with the charge either committed before or finding the change; none leaves a charge partly posted | §7, §13 |
| AC-12 | **A charge can be reversed visibly.** `reverse_charge` reverses both entries once, reopens the invoice held `reversed`, never suspends, and is limited to the Super Admin | §11.1, §13 |
| AC-13 | **The books agree with the invoices.** `verify_charges` returns nothing on clean data and one finding for each seeded disagreement | §10, §13 |
| AC-14 | **P9 is untouched.** No file under `apps/api/src/integrations/payments`, no migration of `payments` (`20261028000100`, `20261028000200`, `20261119000100`) and no P9 function is changed by P10's commits; P10 changes only P3's `verify_email`, P4's lifecycle function, P5's `assert_authority` and the contract registry. **The one touch of P9's surface is a declaration:** every existing operation in the shared registry, P9's routes included, gains `x-while-suspended` (§12). That adds a line of metadata to each; it changes no route's behaviour, handler or database function | inspection of the diff, and the guard of §13 |
| AC-15 | **No provider is called.** The billing module imports no provider code; its tests pass with the payment provider unavailable | §13, an import check |
| AC-16 | **The contract.** The OpenAPI spec is regenerated, every operation has `x-while-suspended`, and CI's breaking-change check passes | CI |
| AC-17 | **The gate, in CI, on the exact head.** `format:check`, `lint`, `typecheck`, `build`, `openapi:check`, `test`, `test:concurrency`, and the gitleaks scan all pass, with the counts (contracts, db, API, concurrency) recorded in the plan's closing section against P9's baseline of contracts 105, db 910, API 2126 passed and 3 skipped, concurrency 38 | CI run on the exact head, read |
| AC-18 | **Nothing is live.** No wallet creation, deposit, payout, tunnel or production action was made or enabled by P10; billing remains off at close | the closure record (§20) |

## 15. Dependencies, pinned commits, and what P10 changes

### 15.1 What P10 depends on (pinned)

| Depends on | Pinned at | What P10 uses | If it changes |
|---|---|---|---|
| **P9 (Paystack line)** | **`7a80448022bd88d4c34d99645b4066f0b18aaf9d`** (`feat/p9-paystack`) | `payments.live_wallets` (its `owner_kind`, `merchant_id`, `status`), `payments.reconcile_wallets()` and the pooled comparison in `worker-tasks.ts`, the worker's harness (`apps/api/src/worker.ts`, `worker-loop.ts`), `GET /v1/merchant/wallet`, the role `alphakolect_worker` and its grants pattern, the lock footprints of P9's functions (`lock-plan.ts`), and the live-money conditions of plan §16.4 | §15.3 **[P9's payments code moved at `ff472ea`; see §23.22 for the new pins and the impact assessment.]** |
| P6 and P8 (ledger) | in the same commit; migrations `20261023000100`, `…0200`, `…0300`, `20261025000100`, `20261027000300` | The two charts, the seeded templates `subscription.paid` and `platform.subscription_received`, `lock_projections`, `post_template_locked`, `post_reversal_locked`, `non_negative` 1100 | Any change to a template, to 1100's `non_negative`, or to the `_locked` functions' signatures is a change to this plan |
| P3, P4, P5 | same | `identity.verify_email`, `tenancy.set_merchant_status` and the reactivation path, `tenancy.assert_authority`, the permission catalog, the registry, ADR-16 | P10 extends these three functions; a change by another lane to the same functions is a merge to be planned |
| The owner | forms in `docs/business/` | H1 to H7 (§18) | the recommended option is the working assumption |
| The independent reviewer | this plan, then the build | approval of the plan; review of the build | no code before the first |
| The project lead | | authorization to build; decisions P10-38, P10-39 (§17) | |
| The accountant | | VAT treatment (release approval B) | billing cannot be switched on without it |
| Paystack (through P9) | open | wallet creation and the identity question; settlement; custody. **P10 asks Paystack nothing itself.** P9's open questions gate going live and whether any business has a wallet, not the design of the charge | H1 applies until wallets exist |

**Cross-lane notes.** P12 sends the billing emails (the 7-day warning, suspension, restore, a held month). P13 builds the Subscription page and the redirect while suspended, and must handle the "no wallet yet" state (H1) and the synchronous "pay now" answer. P15 runs the worker's billing tasks (`BILLING_TASKS`), one worker process or several (the charge needs no single-process rule), and keeps the servers' clocks reasonable (the WAT date is taken from the database). P11 (loans) adds postings that may debit business 1100; they take the same projection lock, so a charge and a loan posting serialize and neither overdraws. **[Amended by §23.2: no single-process rule is claimed; safety is shown per operation.]**

### 15.2 What P10 changes

- **Adds:** the `billing` schema (tables, functions, grants, RLS), the `modules/billing` API module, the worker's billing tasks, the contract's new operations and `x-while-suspended`, the permission flag, the new platform account and template for VAT (unused until a treatment is recorded), and, if §11.2 stays, the payout-charge account and templates.
- **Extends, with the existing tests extended and none loosened:** P3's `identity.verify_email` (the billing row), P4's lifecycle function (history and mirror, and the billing row on a first activation by reactivation), P5's `tenancy.assert_authority` (the `suspended` outcome), the permission catalog and the contract registry.
- **Does not change: any P9 object.** No `payments` function, table, migration, adapter, route or worker file is edited. This is AC-14 and a change from rev 8, which changed six.

### 15.3 If P9 moves

P10 is pinned at the P9 commit above, and nothing in P10 is written until the plan is approved, so a move now changes only this document. The impact assessment, to be made on any P9 push and reported to the lead and the reviewer:

1. **`payments.live_wallets`:** a column or status value changed or added, or wallet creation switched on in an environment (the H1 case ends there).
2. **The reconciler:** any change to `reconcile_wallets` or the pooled sum. **The settlement-aware reconciliation of P9-35 is the one most likely to matter:** if P9 splits the ledger into credited-but-unsettled and available balances (a new account, or a change to what 1100 holds), the balance this plan checks, and decision P10-38 (a confirmed, unsettled share may be charged), must be reviewed again before the build, and the reconciler test of AC-9 rewritten.
3. **The fee on deposits:** P9-14 (net credit, as built) against P9-34 (a separate entry, as written). A change affects only §11.2.
4. **The worker harness,** if P10's tasks are to sit beside P9's.
5. **`current_date` and the session time zone** in P9's functions (§1, C8): any pinned zone is welcome and changes nothing in P10, which uses its own WAT date.
6. **The ledger or lock plan,** if P9 adds categories, footprints or `payments` functions whose locks overlap §7's.

**Not a P10 concern:** anything P9 changes in its adapter, webhook, claims or payouts, since a subscription touches none of them.

## 16. The build sequence, once approved

**Nothing here starts until the reviewer approves this plan and the project lead authorizes the build.** Each step is its own run of small commits (a function, a test block, a document line each; none padded), pushed to PR #14, with CI read on the exact head before the next step relies on it. Migrations are forward-only; earlier migrations are untouched. Local runs are limited to small checks while writing.

| Step | What | Depends on | Proven by (in CI) |
|---|---|---|---|
| 0 | The reviewer approves this plan; the lead authorizes; the owner's H1 to H7 are answered or their recommended options confirmed as working assumptions | | the written approval |
| 0a | **The WAT calendar function** (§23.12): the first migration P10 writes, `util.wat_date` and `util.wat_midnight`, and their boundary tests; P11 and P12 depend on it | 0 | the boundary tests in CI |
| 1 | **Migration `billing_core`:** the `billing` schema; the tables of §5 and their constraints, triggers, row-level security and grants; the price seed; the permission flag; the rows for existing businesses; the VAT account and template (unused); histories; `billing.settings` and `release_approvals` | 0 | schema, constraint, trigger, grant and RLS tests; the migration test with its listing of created rows |
| 2 | **Prices, agents, dates and the run:** the functions of §5.2 to §5.4 and `run_business`; the guard test of §5.3; the preview | 1 | the date, price, agent, trial and history tests of §13 |
| 3 | **Lifecycle and `verify_email`:** the billing row on first activation, the history and the mirror | 1 | the existing P3 and P4 suites extended; the race with the first switch-on |
| 4 | **The charge:** `settle_merchant`, `record_fault`, `reverse_charge`, `verify_charges`. **First, a spike:** one and two invoices through the loop and its footprint, to see how the lock analyser tokenizes it (§7); pin the result in `lock-plan.ts` before anything else relies on it | 1, 2 | the charge, sufficiency, idempotency, fault, reversal and consistency tests; the lock-order guard; the 50-business and the race tests in `test:concurrency` |
| 5 | **Suspension:** the permission flag's use in `assert_authority`, the registry's `x-while-suspended` on every operation, the 402 and 403 envelopes | 1, 4 | the enforcement, session-authority and containment suites extended; the declaration guard |
| 6 | **The switch, exemptions, approvals and the sweep:** `set_enabled`, the exemption functions, the approvals, the worker tasks (run, sweep, hold retries, `verify_charges`), `BILLING_TASKS` | 2, 4 | the switch and exemption tests; the worker tests against the in-process database |
| 7 | **API and contract:** `modules/billing`, the routes of §12, "pay now" and the platform's routes, the regenerated OpenAPI | 4, 5, 6 | the API suites; `openapi:check`; the breaking-change check |
| 8 | **The payout charge's templates** (§11.2), if the lead keeps them in P10 | 1 | the ledger tests; the reconciler-sum test |
| 9 | **The gate:** the full gate in CI on the final head, the counts recorded (AC-17); the evidence written; the plan's closing section filled in | all | the CI run on the exact head, read |
| 10 | The independent reviewer's build review; the lead's closure (§20) | 9 | their written verdicts |

Steps 2, 3 and 8 are independent of each other after step 1, and can proceed in parallel by different sessions if the reviewer wants speed, each touching its own files; steps 4 to 7 follow in order.

## 17. Decisions (recommended options, the project lead's standing instruction)

New decisions of this revision, numbered after rev 8's 34. The "Whose" column says who may overrule; the lead's standing instruction means the recommended option is taken and recorded, but **owner decisions are still asked** (§18) and the reviewer's judgment is never inferred.

| # | Decision | Taken | Whose |
|---|---|---|---|
| P10-35 | How a subscription is paid | One database transaction posting `subscription.paid` and `platform.subscription_received` (already seeded), no provider call. Reverses rev 8's P10-10 | Owner, answered (Paystack form Q5, 19 Nov 2026) |
| P10-36 | What runs a charge | One `settle_merchant` function with three callers (the run, a 60-second sweep, "pay now"); no claim, no lease, no order. Review decision 5 | Reviewer to confirm |
| P10-37 | The locks | All four accounts of both ledgers in one sorted `lock_projections` call, then the two wallet rows (18, share), then category 19 (settings, the business, its invoices); the `_locked` posting functions. Reverses nothing; corrects the review's §4.4 | Reviewer |
| P10-38 | May billing charge a share that is credited but not yet settled | **No, by default (planning default, §23.13 and §23.16):** no drawing on unsettled money; the outcome is `awaiting_settlement`. (Rev 9 said yes; that is withdrawn.) To be revisited if P9's settlement-aware reconciliation changes what 1100 holds (§15.3) | Project lead; the owner is told (H6) | **[Withdrawn as a decision by §23.5 (D-08).]**
| P10-39 | The payout fee and stamp-duty posting | Designed here (§11.2); built last in P10 with payouts staying off, **or moved whole to the payouts phase** | Lead and reviewer |
| P10-40 | A fault in our own posting | Rolls back; counted separately; the third in a row holds the invoice; never suspends; an hour's retry; replaces rev 8's 1 h / 6 h / 24 h schedule and its four-failure hold (P10-21). G2's principle kept | Reviewer; the owner is asked to confirm G2's principle (H2) |
| P10-41 | A business with no active wallet | Owed, not suspended, and charged once it has one. **A working assumption pending H1** | Owner (H1) |
| P10-42 | What "immediately" means for restore | In the same request on "pay now"; within one sweep (about a minute) after a deposit. **A working assumption pending H3.** An instant deposit path would be P9's worker calling the function, which is P9's lane to decide | Owner (H3); P9's lane for the optional hook |
| P10-43 | Undoing a posted charge | One Super Admin function reversing both entries with a reason; the invoice reopens held `reversed`; never automatic. Replaces rev 8's reversal watch (P10-27) | Lead and owner (H4 asks the owner) |
| P10-44 | The release guard | Two recorded approvals (P9's live-money conditions closed; the accountant's VAT treatment), a recorded VAT treatment, an active platform wallet, and the Super Admin's switch. `BILLING_TASKS` is operational and not part of any date's history. Replaces rev 8's P10-18 | Lead |
| P10-45 | The date of a posting | The WAT calendar day on which the charge is taken, never `current_date` | Reviewer |
| P10-46 | P9 | **No P9 object is changed.** Replaces rev 8's P10-14's six changes. P10 still does not close before P9 closes | Lead |

**Rev 8's decisions** (P10-1 to P10-34) are each kept, changed or void, with the reason, in Appendix A.

**What the lead and the reviewer are asked to decide now:** P10-38 and P10-39 (lead); P10-36, P10-37, P10-40, P10-45 (reviewer). Everything else is recorded as taken.

## 18. Questions out

| To | Document or channel | State |
|---|---|---|
| The owner | **`docs/business/P10_OWNER_BILLING_PAYSTACK.md`**: H1 a business with no wallet; H2 a posting fault never suspends; H3 what "immediately" means; H4 a deposit reversed after a charge; H5 the older answers (F4, F5, G2) as the Paystack design now works; H6 charging a confirmed, unsettled share; H7 the dated note under rule 10.3 | **Written, not answered.** The suggested option of each is this plan's working assumption; none is inferred as an answer |
| The owner | `P10_OWNER_BILLING*.md` (Q1 to Q14, F1 to F6, G1, G2, N1, N2) | answered and carried (§4) |
| Paystack | none for billing, which calls Paystack for nothing | P9's questions (identity, settlement, custody, the DVA fee) are open in P9's lane and gate going live |
| TransactPay | `P10_TRANSACTPAY_QUESTIONS.md` | **Void. It was never sent.** Kept as history |
| The accountant | VAT treatment (Q10) | open; release approval B |
| The project lead | P10-38, P10-39 and the lane's gating | in this plan, §17 |
| The independent reviewer | this plan | the next step |

## 19. Risks

| # | Risk | Effect | What this plan does |
|---|---|---|---|
| R1 | **No business can get a wallet yet** (P9-23; Paystack's identity answer awaited, §16.14) | Nobody can load money, so nobody can pay; a billing switch-on would suspend everyone under BR-10.4 | H1's suggested option (owed, never suspended without a wallet); billing cannot be switched on without P9's live-money approval (A), which includes wallet creation resolved. **A product dependency the owner and lead should see:** billing is worthless until wallets exist |
| R2 | **The platform's two projections are hot rows** | Charges serialize through them | Waiting, never a deadlock (§7); negligible at one charge per business per month; a 50-business concurrency test; batching if ever needed, same footprint |
| R3 | **The lock analyser may tokenize a loop of postings unexpectedly** | A footprint that cannot be pinned as written | A spike first (§16, step 4); whatever it reports is pinned before more is built |
| R4 | **P9's settlement-aware reconciliation (P9-35) may change what 1100 holds** | the planning default (spend only the settled share) and the sufficiency check would need review | Named in §15.3 as the P9 change that triggers an impact assessment; the reconciler test is rewritten then |
| R5 | **The owner's H1 to H7 are unanswered** | The working assumptions could differ from his answers | Each assumption is the suggested option; nothing is built on a different one; an answer that differs returns to the reviewer before the step it touches |
| R6 | **P9 is open and may move** | The pinned baseline goes stale | §15.3's impact assessment on each P9 push; P10 builds only on the pinned commit until told otherwise |
| R7 | **"Immediately" read as instant for deposits** | A minute's wait may not satisfy BR-10.5 | "Pay now" is instant; the deposit path is a minute, and H3 asks; an instant deposit hook is P9's lane to decide |
| R8 | **VAT is unconfirmed** | The platform posting might need a split | The design carries both (§6.3); billing cannot be switched on without a recorded treatment and the accountant's approval |
| R9 | **A deposit reversed after a charge could leave a negative share** | The ledger refuses the correcting entry | A person resolves it (H4); `reverse_charge` is the tool; nothing is automatic |
| R10 | **Custody and the legal position of holding one pooled balance** | Not P10's to settle, but it gates going live | P9 condition 11; carried in release approval A |
| R11 | **Rev 8's 1,283 lines of TransactPay text remain in the repository** | A reader may take a void rule for a live one | Rev 8's header is marked superseded (a commit of this revision); Appendix A is the disposition |
| R12 | **A later phase debits a business's 1100** (loans, P11; any new command) | It could race a charge | It takes the same projection lock (L5), so it serializes; a note in each plan's review |
| R13 | **Test data only** in existing environments (BR-1.1) | A real business created before the migration would get a trial date from the rule | The migration lists every row it creates; P15 shows the owner trial dates first |
| R14 | **The fault path is rarely exercised** | A real fault may behave differently from the forced one | Several forced faults of different kinds in the tests (§13); the platform status lists them |

## 20. Closure

**P10 closes when all of these are true, and not before:**

1. the independent reviewer has approved this plan (the gate before any code);
2. the project lead has authorized the build;
3. the build (§16) is done in small commits on `feat/p10-billing-paystack`, the gate of AC-17 is green **in CI on the exact head**, and every criterion AC-1 to AC-18 is shown;
4. the independent reviewer has reviewed the build and said so in writing;
5. **P9 is closed.** Rev 8's rule stands (P10-14): P10's payment primitives are P9's, and billing's live use depends on P9's live-money conditions (release approval A), so P10 does not close before P9 does;
6. the lead closes the phase.

**What closure does not do:** billing stays **off**. The owner switches it on, last, from the platform admin, only after both release approvals are recorded and the platform's wallet is active (§9). No deposit, wallet, payout, tunnel or production action is taken by P10 at any point.

**No self-approval.** This session writes the plan and the build; it does not approve either. The reviewer's verdicts and the lead's closure are theirs to give and are recorded as given.

**Evidence kept at closure:** the CI run on the final head with its counts against the baseline in AC-17; the plan's closing section with the commit range; the reviewer's verdicts; the owner's answers to H1 to H7 and the approvals recorded in the system; and a line stating that billing was off at the close.

## Appendix A. What happened to each of revision 8's decisions

**K** kept, **C** changed, **V** void (it guarded a provider call that no longer exists).

| Rev 8 | Decision | | Under revision 9 |
|---|---|---|---|
| P10-1 | The job runner: P9's worker and leases, not pg-boss | C | P9's worker harness hosts the tasks; no leases or claims (P10-36) |
| P10-2 | Suspension in its own billing state | K | §5.1 |
| P10-3 | The gate: a per-endpoint declaration plus a per-permission flag | K | §8 |
| P10-4 | The state read without a row lock | K | §7, §8 |
| P10-5 | What triggers a restore: a confirmed provider charge | C | The charge's own transaction; the sweep after a deposit; "pay now" (§6.5, §8) |
| P10-6 | Price changes are versions, 30 days' notice | K | §5.2 |
| P10-7 | Agent activity from existing rows, with a guard test | K | §5.3 |
| P10-8 | Posting a subscription: P9's order gains the platform's posting by the fee model | V | P10-35: two seeded templates, no fee model |
| P10-9 | Billing off: nothing invoiced or charged; a preview | K | §5.4, §9 |
| P10-10 | How money moves: a provider transfer; books alone **not** chosen | V | **Reversed:** books alone is the design (owner Q5, 19 Nov 2026) |
| P10-11 | Not enough money: N, N + H, the reservation as the last check | C | N and N + H kept (§6.4); the reservation is void, the lock is the check |
| P10-12 | Billing's lock category 19 | K | §7 |
| P10-13 | Businesses billing leaves alone | K | §5.1, §9; the claim clause is void |
| P10-14 | P10 changes six things in P9, and in P3, P4, P5; does not close before P9 | C | **P9: no change** (P10-46). P3, P4, P5 changes kept. "Does not close before P9" kept (§20) |
| P10-15 | Gate: this plan's review now; one review of the build | K | §20 |
| P10-16 | The customer audience leaves P10 by amendment | K | §2, §8 |
| P10-17 | Concurrent spending: every outbound order reserves | V | §6.4 |
| P10-18 | The release guard: four conditions, checked in the run, the task, `create_order`, the claim, the send | C | §9: the switch, an active platform wallet, two approvals |
| P10-19 | Deciding a date from recorded history | K | §5.4, without the guard's history |
| P10-20 | Retry only with a provider's guarantee that a final failure is final | V | |
| P10-21 | Bounded retries at 1 h, 6 h and 24 h; hold after four; never suspending | C | P10-40: faults, hold at three, hourly retry, never suspending |
| P10-22 | The point of no return, and cancelling a created order | V | No order exists; a charge is committed or absent (§7) |
| P10-23 | One row per billing date | K | §5.1 |
| P10-24 | An order the provider never received; "not found" final | V | |
| P10-25 | Judgments recorded as release approvals | K | §9, two approvals redefined |
| P10-26 | The decision moment | K | §5.4 |
| P10-27 | A success later reversed: a watch, a window, two clocks | V | §11.1: one Super Admin function |
| P10-28 | The status table of TransactPay | V | |
| P10-29 | Order findings | V | `verify_charges` and the platform status (§10) |
| P10-30 | The reconciler with charges in flight | V | A charge leaves the reconciler's sum unchanged (§6.1, §13) |
| P10-31 | When the billing row is created | K | §5.1 |
| P10-32 | Held months and what is owed | K | §6.4, §6.6; its cause is now a fault |
| P10-33 | The clock allowance K = 5 minutes | V | |
| P10-34 | Declaring a provider capability only in a reviewed adapter release | V | No capability exists |

**Also void from rev 8:** §9.1 ("when TransactPay answers"), the document `P10_TRANSACTPAY_QUESTIONS.md` (never sent), the status table and capabilities, the `cancelled` and `reversed` order states, `payments.order_findings`, `billing.guard_history`, the reasons `charges_held` and the claim's cancellation, `waiver_pending`, the reservation, the request-to-pay's one-an-hour limit, and rev 8's baseline gate figures (history). **Still true from rev 8, and carried:** §3.1 (the transitions, minus the void rows), §3.2 to §3.4, §3.6 and §3.7 in substance, and the owner's answers in full.

## 21. Cross-phase architecture statement (for the parent's cross-phase review)

Added at the reviewer's request. A pin records which version P10 relies on; it does not put that code on P10's branch. Branch fact **[V]**: `feat/p10-billing-paystack` already contains the whole P9 line, since P9's head `7a80448` is the merge-base, so every (b) dependency below is physically present today.

### 21.1 Every dependency, classified

**(a) Planning-only** (cited, not called):

| What | At | Use |
|---|---|---|
| P9 plan §16 (P9-14, P9-22, P9-23, P9-34, P9-35, §16.4 conditions) | `7a80448` | Release approval A, H1, decision P10-38, the payout design (§11.2) |
| `BUSINESS_RULES.md`, owner forms, ADR-11 and ADR-16, TARGET_ARCHITECTURE §11 | this branch | Rules and conventions |
| Paystack facts (one pooled balance, no transfer between accounts) | P9 §16.2 | The reason the charge is a book entry |

**(b) Implementation-required** (P10 code needs the object):

| Needed | From (SHA) | Exactly what | Integration strategy proposed |
|---|---|---|---|
| Ledger posting core, charts, seeded templates | P6/P8 migrations, in `7a80448` | `lock_projections`, `post_template_locked`, `post_reversal_locked`, templates `subscription.paid`, `platform.subscription_received`, non-negative 1100 | Already on the branch. No action |
| `payments.live_wallets`, `reconcile_wallets()`, `GET /v1/merchant/wallet` | `7a80448` | Read-only: wallet status per owner; the wallet read route stays callable while suspended | Already on the branch (base `feat/p9-paystack`). Keep PR #14's base on P9 until P9 merges to main, then retarget to main; rebase if P9 is rewritten |
| Worker harness (`apps/api/src/worker.ts`, `worker-loop.ts`), role `alphakolect_worker` | `7a80448` | Where P10's tasks run; execute grants on P10 functions | Same |
| P3 `identity.verify_email`, P4 `tenancy.set_merchant_status`, P5 `tenancy.assert_authority`, permission catalog, contract registry | on `main` at `031e4db`, in the line | P10 **modifies** these (billing row, history, `suspended` outcome, flag, declaration) | Forward-only migrations by P10. Any other lane editing the same functions or the registry must be merged in order, not in parallel (§21.4) |

No (b) dependency needs a merge or a wait that the branch structure does not already give. I propose no branch change; I note PR #14 will need retargeting when P9 merges.

### 21.2 What P10 owns

- **Schema `billing` (new, wholly P10's):** tables `settings`, `switch_history`, `merchant_billing`, `periods` (view `invoices`), `charge_attempts`, `price_lists`, `price_tiers`, `custom_prices`, `exemption_history`, `lifecycle_history`, `release_approvals`; functions `run_business`, `settle_merchant`, `pay_now`, `record_fault`, `reverse_charge`, `release_hold`, `set_enabled`, the exemption, price and approval functions, `verify_charges`, and the reads. Lock category 19.
- **Shared objects P10 extends:** the permission catalog (the operation-category column of K5), the platform chart (a VAT-payable account and a template, unused until a treatment is recorded) and, if §11.2 stays, a merchant chart account and templates for payout charges. **Chart and template rows belong to the ledger's owner (P6); P10 adds rows by forward migration and asks that other lanes' chart migrations be ordered with it.**
- **Modified functions (P3, P4, P5):** listed in §15.2.
- **Not owned and not touched:** everything in `payments` and the Paystack adapter.

### 21.3 Shared services used, duplicates avoided

Uses: the ledger posting core and idempotency keys, the lock helpers and guard, `payments.live_wallets` (read), the worker harness, the activity record, the permission and registry machinery, the existing rate limiter. **Duplicates nothing:** no second ledger, no second job runner (rev 8's own leases are gone), no provider code, no notification system (P12 owns emails; P10 emits activity events only).

### 21.4 Contracts, wallet and ledger duties, worker and deployment

- **API contracts added:** the routes of §12 under `/v1/merchant/subscription*` and `/v1/platform/billing*`, the error codes `SUBSCRIPTION_SUSPENDED` (402), `MERCHANT_SUSPENDED` (403) and `BILLING_UNAVAILABLE` (503), and the extension `x-while-suspended` **on every operation of every lane**. Conflict to resolve: any route another lane adds (P11, P12, P13) must declare it, or the registry will not build. P13 consumes the Subscription page's contracts and the "no wallet" and synchronous "pay now" answers. **[Amended by §23.4: other lanes add `x-while-suspended` only after the classification table is approved and published (D-05).]**
- **Wallet and ledger responsibilities:** P10 creates no wallet and calls no provider. It posts only to business 1100 and 5100 and platform 1100 and 4100 (and VAT payable if recorded), in one transaction, and reverses them by a Super Admin function. It relies on P9 for wallet existence, deposits and reconciliation. Its payout-fee postings are design-only and payouts stay off.
- **Worker and deployment assumptions:** the existing worker process runs P10's tasks (the run, a 60-second sweep, hold retries, an hourly `verify_charges`) only when `BILLING_TASKS=on` (off by default); `alphakolect_worker` gets execute on the worker-only billing functions and nothing else; several worker processes are safe (no lease needed; locks serialize); no new service, queue or port; the database holds the WAT date logic, so server clocks need only be sane. Billing stays switched off in every environment until the Super Admin switches it on after both approvals. **[Amended by §23.2 and §23.8: several workers are safe only as the per-operation tests show; grants follow the D-07 matrix; the single instance is a temporary precaution.]**

### 21.5 Conflict watch for the cross-phase review

1. **Registry and `assert_authority`:** every lane adding routes collides with P10's declaration requirement.
2. **Ledger chart and templates:** P11 (loans) and P10 may both add rows; order the migrations.
3. **Debits of business 1100** by P11 or later: safe (same lock) but must use the `_locked` core with 14 taken first.
4. **P12:** billing emails read P10's events and tables; agree the event names (§12) before P12 builds them.
5. **P15:** deploys the worker with `BILLING_TASKS` and the extra function grants; P9's role-bootstrap check (`worker-role.sql`) should be re-run after P10's grants.
6. **P9 settlement-aware reconciliation** may change what 1100 means (§15.3).

## 22. Hostile validation

Added at the reviewer's request. Each row names an asset, who attacks it, the control, what happens when the control fails, and the test that must prove it. **Rules:** the tests run in GitHub Actions on PR #14 (docker only for small checks while writing); data is synthetic and the database isolated; no real money, production system, live credential or deployment is involved. **A failed hostile test is a finding, never weakened or skipped.** **Evidence** for every row is the CI run on the exact head at which the build closes, recorded in the closing section with the pinned baselines (P9 `7a80448`; P10 plan head `47fbdf6` at the time of writing); nothing below has been run yet, because nothing is built. Severity/likelihood are **H**igh, **M**edium, **L**ow, with the reason in the scenario. "Owner" is the phase that owns the control; a shared control has one owner.

Categories: **A** input hostility; **B** identity, authorization, tenant isolation; **C** concurrency, duplicates, idempotency, restarts; **D** financial integrity; **E** provider hostility where P9 state is touched; **F** worker hostility; **G** privacy; **H** abuse.

### 22.1 The charge (settle, pay now, reversal)

| ID | Cat | Asset | Actor | Entry | Preconditions | Scenario | Expected control | Failure behaviour | Test | Sev/Lik | Owner |
|---|---|---|---|---|---|---|---|---|---|---|---|
| X1 | C | One period's books | Our run, sweep and "pay now"; a malicious owner hammering pay now | `settle_merchant` | Funded business, one open invoice | 50 concurrent settles for one business and period | Business row lock; invoice state re-read under lock; ledger key; unique entry ids (§6.3) | Extras find it paid and post nothing | Concurrency test: exactly two entries, one paid invoice | H/M (double charge is the worst outcome) | P10 |
| X2 | C | Books after a crash | Infrastructure | worker or DB connection | Charge mid-flight | Backend terminated between the two postings, then restart | One transaction | Rollback: no entry, invoice open, state unchanged; next trigger takes it | `pg_terminate_backend` test, then retry | H/M | P10 |
| X3 | C | A posted charge | Super Admin, sweep | `reverse_charge` vs sweep | Paid invoice | Reversal races a retake | Same footprint as a charge; reversed invoice is held `reversed` | Sweep never retakes; a second reversal refused (`already_reversed`) | Race test; double-reversal test | M/L | P10 |
| X4 | C | Access state | Business, P9's deposit, our run | restore vs new invoice vs deposit | Suspended business | A deposit, a pay-now and a newly issued invoice at once | State changes only inside billing functions holding the business row | Final state equals one serial order; never `current` with a non-held open invoice taken | Three-way race test; invariant query | H/M | P10 (the deposit is P9's) |
| X5 | D | Amounts | Anyone with DB access, a buggy migration | `periods` | Issued invoice | Change price, version or VAT after issue | Immutability trigger; check constraint | Update refused | Update-refusal tests | H/L | P10 |
| X6 | D | Books | Bug or hostile edit | ledger | Paid invoices | A missing or extra entry, a wrong amount, an orphan key, an unreversed pair, 5100 vs 4100 mismatch | `billing.verify_charges`; ledger refuses unbalanced entries | Finding listed for a person, never auto-fixed | Seed each disagreement; clean data returns none | H/L | P10 (balance rule: P6) |
| X7 | D | Wallet share | Concurrent debit or deposit | business 1100 | Balance near N | A debit races the charge | One exclusive projection lock; aggregate check under it; ledger non-negative as second wall | Never negative; a ledger refusal after a passing check is a fault, never a suspension | Race test; N, N−1 kobo | H/M | P10 (ledger rule: P6) |
| X8 | D | Reconciler's sum | Platform misconfiguration | platform wallet | Platform wallet closed | Charge posts while the platform wallet row is not active | Precondition under lock (§6.1) | `wallet_inactive`; no posting | Sum-before-equals-after test; inactive-wallet test | M/L | P10 check; P9 reconciler |
| X9 | E | Share backing a charge | Provider or payer | P9 deposit reversal / unsettled money | A charge used the deposit | Deposit reversed or unsettled after charge | **By alternative (§23.13):** (3, the planning default) no charge was funded from unsettled money, so a later reversal touches no subscription; (2) P9 sends the contradiction to a person (E1) and `reverse_charge` reverses and reopens; (1) the ledger refuses a correction that would take 1100 below zero, so it needs P6 to approve a change first | Nothing automatic; platform status shows it | Tests, one per alternative: under 3 an unsettled deposit funds nothing; under 2 reverse-and-reopen restores 1100 and the invoice; under 1 the ledger refuses the negative | M/L | P9 detects; P10 supplies the tool |
| X10 | E | Wallet status | Provider/P9 | `live_wallets` | Charging | Wallet closes mid-charge | `18:S` on both wallet rows in the footprint | Closing waits, or the charge sees it closed | Race test | M/L | P10 |
| X11 | D | Duplicate key | Hostile or buggy poster | ledger | Open invoice | An entry with this period's key already exists | `replayed` / `key_reused` is an integrity fault | Held at once, listed, nothing posted | Seeded-key test | M/L | P10 |

### 22.2 Identity, authorization, tenant isolation (B) and input (A)

| ID | Cat | Asset | Actor | Entry point | Scenario | Expected control | Failure behaviour | Test | Sev/Lik | Owner |
|---|---|---|---|---|---|---|---|---|---|---|
| Y1 | B | Another business's invoices | Business A's owner | `GET/POST /v1/merchant/subscription*` | Guess business B's ids, edit the path or body | Session-scoped functions, row-level security | 404/empty, no leak | Cross-tenant tests on every read and on pay-now | H/M | P10 with P5 |
| Y2 | B | Switch, exemption, reversal, release approval | Platform staff, a business owner | `platform.billing.switch` routes | Call without the non-grantable permission, or grant it | Permission is not grantable; checked in the database too | Refused, `authz_denied` event | Permission and grant tests, including a direct DB call under the app role | H/M | P10 with P5 |
| Y3 | B | Billing tables | A compromised API process | direct SQL | Update `merchant_billing`, `periods`, `settings` | No privilege for the app role; only SECURITY DEFINER functions | Permission denied | Privilege tests | H/L | P10 |
| Y4 | B | "Pay now" | A suspended or low-permission user | the route | Staff without `merchant.subscription.pay`, an agent, a suspended agent | Registry declaration plus database flag; fail closed | 403/402 | Declaration and bypass tests | M/M | P10 with P5 |
| Y5 | B,C | Idempotency | Attacker | `Idempotency-Key` | Reuse a key across businesses or with a different body | Keys scoped to session and fingerprint | Conflict, no cross-replay | Reuse tests | M/L | P5's idempotency; P10 uses it |
| Y6 | A | Prices, custom prices, dates | Hostile or careless platform user | price routes | Negative, zero, huge (beyond bigint), gaps and overlaps in bands, start date under 30 days, 21+ band edited | Contract validation and database checks | 422, nothing stored | Boundary and fuzz tests | M/M | P10 |
| Y7 | A | Path and body inputs | Anyone | `billingOn`, ids, reasons, notes | Malformed dates and UUIDs, 1 MB reasons, control characters, script text | Strict schemas, length limits; reasons stored as data and escaped on display | 422; nothing executed | Schema tests | M/M | P10 (rendering: P13) |

### 22.3 Abuse (H), privacy (G)

| ID | Cat | Asset | Actor | Scenario | Expected control | Failure behaviour | Test | Sev/Lik | Owner |
|---|---|---|---|---|---|---|---|---|---|
| Z1 | H | Price band | A business | Deactivate agents or stop activity just before the date; or create many fake agents | The count is taken from sessions and collections in the 15 days before the date, never "now"; only real agent sign-ins create agent sessions; guard test pins the evidence | Count fixed on the invoice | Window-edge and guard tests. **Accepted residual risk (owner, N2):** a business may legitimately have fewer active agents; one recorded collection counts as activity. Reported to the owner, not hidden | M/M | P10 |
| Z2 | H | State transitions | Anyone | Force `current` from `suspended` without paying | Transitions only inside billing functions; app role has no write | Refused | Transition tests per row; privilege tests | H/L | P10 |
| Z3 | H | Billing dates | Super Admin only, or compromise | Switch billing off and on to skip a charge | Decision moment from recorded history; every change in `switch_history` and the activity record; only the Super Admin | Visible, audited. **Accepted by the owner (Q12, F4, F6)**: a day off is not billed | History test | M/L | P10 |
| Z4 | H | Gaps between frontend, API, worker | A client that hides the page | Call a blocked API while suspended; call worker functions as the app role | Enforcement in the API registry and the database; worker functions executable by the worker role only | 402/403; permission denied | Bypass and grant tests | H/M | P10 |
| Z5 | G | Balances, other tenants | Anyone reading logs, errors, 402 bodies | A fault message or log line carrying a balance, an id of another tenant or SQL text | Fault codes only, never exception text with data; 402 shows only the caller's own amount; activity events carry ids and amounts only; attempts visible to that business and the platform team only | Redacted | Response-body and log-capture tests | M/M | P10; log redaction at the edge: P15 |

### 22.4 Worker hostility (F) and notification duplicates

| ID | Cat | Asset | Scenario | Expected control | Failure behaviour | Test | Sev/Lik | Owner |
|---|---|---|---|---|---|---|---|---|
| W1 | F | The month's charges | Worker crashes mid-run or mid-sweep | One transaction per business; no lease | Rollback; next pass | Kill test; run restart test | M/M | P10 |
| W2 | F | Duplicate execution | Two or more workers, or a restart overlapping | Row locks; skip locked in the run; idempotent settle | One result | Two-worker concurrency test | H/M | P10 |
| W3 | F | A poison invoice | One business's invoice always faults | Third fault holds it (first, for an integrity fault); the loop raises naming the invoice; other businesses and other invoices continue | Never blocks the sweep, never suspends | Ten businesses, one poisoned: nine paid | H/M | P10 |
| W4 | F | Worker liveness | A lock held for a long time | `lock_timeout` 5 s, `statement_timeout` 30 s; `busy` counts nothing | Next trigger tries again | Held-lock test | M/M | P10 |
| W5 | F | Dates | Clock or zone skew; midnight WAT | Explicit WAT date from the database, never `current_date` | Correct day | Tests at 23:30 and 00:30 WAT | M/L | P10 (P9's `current_date`: P9) |
| W6 | C | Notifications (P12) | An operation retried | Each event is written in the same transaction as the state it describes, so exactly once per `(merchant, billing_on, charge_seq, type)`; a retried or replayed charge emits nothing | P12's consumer must also dedupe on that key | P10: retry emits one event. P12: its own duplicate test | M/M | **Shared:** emission exactly-once is P10's; consumption dedupe is P12's |
| W7 | F | Worker's privileges | Compromised worker role | Execute on worker functions only; no table privileges beyond them; P9's role check re-run after P10's grants | Denied | Privilege tests; `worker-role.sql` | H/L | P10 grants; P9/P15 role bootstrap |

### 22.5 Dependencies of these controls

- **P9:** deposit reversal detection (X9), wallet status (X10), the reconciler (X8), role bootstrap (W7), `current_date` (W5). P10 consumes these and tests its side; it does not reimplement them.
- **P6 (ledger):** the balance rule and the non-negative check (X6, X7); one owner, P6, tested again from P10's side.
- **P5:** authority, idempotency records, the registry (Y1 to Y5, Z4).
- **P12:** notification dedupe (W6). **P13:** escaping and the suspended screens (Y7). **P15:** log redaction and the deployed role grants (Z5, W7).

### 22.6 Acceptance criteria added

| # | Criterion |
|---|---|
| AC-19 | **Every row X1 to W7 has a named test that runs in CI on the exact head and passes.** The closing section lists each test, the head SHA and the run. A row with no test, or a weakened or skipped one, blocks closure |
| AC-20 | **A failed hostile test is recorded as a finding** in the closing section with its fix commit; no test is loosened to pass |
| AC-21 | **Only synthetic data, an isolated database and no provider** are used; no real money, production system, live credential or deployment appears in any test or step |
| AC-22 | **The accepted residual risks** (Z1, Z3) are listed to the owner in the closing report, not silently carried |

## 23. Revision 10: the cross-phase decisions applied (D-01 to D-11)

**Source:** `docs/architecture/CROSS_PHASE_DECISIONS.md` at P9's `3965061`, read with `git show` on 29 November 2026 **[V]**; **planning-only** (a). It adopts the reviewer's cross-phase verdict: plans may enter formal review; the cross-phase architecture is not approved; nothing is authorized to build. **Where this section conflicts with an earlier section, this section governs**, and the earlier text is amended in separate commits (§23.9). Revision 10 changes the plan only; no code.

### 23.1 Pins (the pin policy, decisions §5)

| Upstream | Pin | Class | Relied on | Would invalidate it | How P10 is told |
|---|---|---|---|---|---|
| P9 | `7a80448` | (b) implementation-required, for the objects in `P10_P9_CONTRACT_REQUESTS.md` R2 and R4 | `payments.live_wallets`, the pooled reconciler, the wallet read route | any change to those objects (§15.3) | P9's dependency contract (R5) |
| P9 decisions | `3965061` | (a) planning-only | `CROSS_PHASE_DECISIONS.md` | a new revision of the register | the parent |
| P6 ledger | in `7a80448` | (b) | `lock_projections`, `post_template_locked`, `post_reversal_locked` | a change to their signatures or to 1100's `non_negative` | the parent |

**P10 re-pins only to heads the reviewer has seen.** `7a80448` is the P9 head P9's plan §16.14 and the DVA research cite; if the reviewer has not seen it, P10 treats it as provisional and says so. The "P10 head `ee42e1d`" in §0 records where this revision began; it is not a dependency. The head of this PR at report time is stated in the report, and is the only SHA a reader should take for P10's plan.

### 23.2 Concurrency, by job and by operation (D-01)

**No universal single-worker claim is made anywhere in this plan.** Rev 8's "one billing worker process at a time" is void, and §21.4's "several worker processes are safe" is replaced by this table: safety is shown per operation, in CI, against database state. **Temporary precaution (D-01):** until these tests pass, P15 may run the billing workload as one instance with stop-then-start releases. That is an operational limit on one workload, not the architecture.

**The claim, stated.** P10 has no lease because no unit of work outlives one transaction. The claim is **the row lock inside the transaction**: `FOR NO KEY UPDATE SKIP LOCKED` on the business's billing row for the run; the business's row plus the projections for a charge. A worker that dies loses its locks with its transaction, so no expiry is needed.

| Operation | Competing-workers behaviour | Duplicate delivery | Interrupted run | Database state asserted by the test |
|---|---|---|---|---|
| `run_business` (issue a date) | Two workers over ten due businesses claim **disjoint** sets by skip locked; every business processed once | The same business and date again: the primary key refuses a second row | Kill mid-transaction: no period row, `next_billing_on` unmoved; next pass issues it | one `periods` row per business and date; `next_billing_on` advanced exactly once; no business processed twice or missed |
| `settle_merchant` | Two workers on **one** business: the second waits, then finds the invoices paid | Same period twice (run, sweep, pay-now at once) | Kill between the two postings: nothing | exactly one `subscription.paid` and one `platform.subscription_received` entry per `(merchant, billing_on, charge_seq)`; invoice `paid` once; balances moved once; state consistent |
| `settle_merchant`, different businesses | Run in parallel, serialized only on the platform rows | n/a | One killed, others unaffected | each paid once; platform 1100 equals the sum |
| `pay_now` | Same business, same `Idempotency-Key` twice | Returns the first answer | Interrupted request: retry returns the real outcome | one charge; one stored answer |
| `record_fault` | Two workers faulting one invoice | Counter increments under the row lock, never lost | Killed after rollback: the fault is recorded by the next fault | `fault_count` equals the number of distinct faults; held at three |
| hold retries, `verify_charges` | Read-mostly; a finding written once per cause | Same finding again updates, not duplicates | Killed: nothing partial | one finding row per cause |
| `reverse_charge` | Against the sweep and a second reversal | Same reversal key twice | Killed mid-way: both entries or neither | both entries reversed once or neither; invoice reopened once |
| `set_enabled`, exemptions | Against a charge | Repeated | Killed | serialized per §7; no half state |

**Two attempts on one subscription and period** is the settle row above: the assertion is on the ledger and the invoice, not on a process exit code. Every row is a test in `test:concurrency` or the db suite, run in GitHub Actions on the exact head (hostile rows W1 to W3 are the same scenarios).

### 23.3 Billing events (D-03)

P10 owns what a billing event means; P12 persists and delivers; P15 runs delivery. The draft registry is `BILLING_EVENT_REGISTRY.md` (names, versions, dedupe identity, payload, content requirements). Rev 9 §12's activity-record events remain audit records. **Neither plan is final until P12's registry matches** (names, versions, identities). P10 writes to P12's outbox only through P12's published interface, in the same transaction as the state change; until it exists, no billing notification is sent.

### 23.4 Suspension (D-05)

Semantics and the operation-category table are in `SUSPENSION_SEMANTICS.md`: business-wide; API and jobs; default fail closed (blocked, or deferred); the next operation boundary; in-flight transactions complete; money arriving is never blocked; what a suspended business may read. **Rev 9 §8's rule that every operation of every lane gains `x-while-suspended` is amended:** the extension is **not required of other lanes until the table is approved and published**, and the registry's build check turns on only then. **Open point O-1 for the reviewer:** suspension state lives in billing's table, not P4's status (P4's holds only `pending_verification`, `active`, `deactivated`); the semantics document explains why and offers the alternative. **[O-1 answered in §23.10: the state is one tenancy restriction record; billing's state is its cause.]**

### 23.5 Account 1100 and P9-35 (D-08)

P10 does not infer what 1100 means. **The gate covers exactly the work that posts to, relies on or changes 1100:**

| Gated until P9 documents 1100 and resolves P9-35 | Proceeds now |
|---|---|
| `settle_merchant`, its sufficiency check, `pay_now`, the sweep, `reverse_charge`, the upcoming charge's `walletShort`, `verify_charges`' reconciliation against 1100 | the billing schema, prices, custom prices, agent counting, billing dates and the run, the trial, invoices and periods, lifecycle and `verify_email` changes, exemptions, the switch and approvals, the suspension *mechanism* (flag, read function, classification), the event registry, the P6 submission, and the read routes that do not show a balance |

**Decision P10-38 (rev 9 §17: a confirmed, unsettled share may be charged) is withdrawn as a decision and recorded as a hypothesis.** It depends on what 1100 holds before settlement, which P9 defines (request R1). Owner question H6 stays on the form but is unasked until P9 answers. Build steps 4 and 6 (§16) split accordingly: the gated functions wait; the rest does not.

### 23.6 Payment orders and the credit path (D-04)

P10 does not edit `payments.create_order` or the credit path. The reservation (rev 8's P10-17 and P10-14) is **withdrawn**, not moved (`P10_P9_CONTRACT_REQUESTS.md` §1). A subscription posts through the ledger core as an internal book entry; request R3 asks P9 to confirm that this is outside "financial credit posting". **Open point O-2 for the reviewer:** is an internal transfer between two shares P10's to post, or must it go through a P9 interface? **[O-2 answered in §23.10: yes, an internal transfer posted by P10 through P6's core.]**

### 23.7 Chart and templates (D-06)

The VAT account and the payout-fee accounts and templates are **not** added by P10's migration. They are a submission to P6 (`P10_P6_CHART_SUBMISSION.md`) with their accounting meaning, direction, reversal and order. Rev 9 §6.3's "a new platform account the migration adds" and §11.2's "a new account and templates" are amended to say so. VAT posting uses explicit lines through `post_entry_locked` unless P6 extends templates.

### 23.8 Grants (D-07)

**P10 grants nothing to `alphakolect_worker`** in this plan. Its worker-only functions (`settle_merchant`, `record_fault`, `run_business`, hold retries, `verify_charges`) have their `EXECUTE` privilege assigned **to the role the D-07 matrix names, after the matrix exists** (P15 with P9). Until then tests call them as the migration owner and a test role, and the privilege tests of §13 (W7, Y3) assert the **absence** of grants to the application role. P10 owns the grants for its own functions once the matrix exists; it asks P15 which runtime runs the billing tasks (the D-02 split) and does not assume `alphakolect_jobs`.

### 23.9 Acceptance criteria added

| # | Criterion |
|---|---|
| AC-23 | Every row of §23.2's table is a CI test asserting database state (periods, entries, invoices, counters), run on the exact head; **no document or test claims a universal one-worker rule** |
| AC-24 | The suspension semantics and the classification table are approved before any other lane is required to classify; the registry's build check turns on only after |
| AC-25 | The event names, versions and dedupe identities match P12's registry; no billing notification is sent before P12's outbox interface exists |
| AC-26 | No P10 commit modifies `payments.create_order`, the credit path, the chart or the templates; chart additions arrive only through P6's accepted submission |
| AC-27 | No P10 migration grants `EXECUTE` to `alphakolect_worker`; grants follow the role matrix |
| AC-28 | No gated function (§23.5) is built before P9 documents 1100 and resolves P9-35; the ungated work proceeds |

**Questions to the reviewer:** O-1 (where the suspension state lives), O-2 (the posting path for an internal transfer), and whether `7a80448` is a head the reviewer has seen. **[O-1 and O-2 are answered in §23.10; what remains for the reviewer is S11 (SUSPENSION_SEMANTICS.md), the tenancy owners' acceptance of the restriction contract, and confirmation of the P9 head.]**

### 23.10 The second assessment applied (`CROSS_PHASE_DECISIONS.md` §8 at `ec9c131`)

**CF-01, event names and fields.** `BILLING_EVENT_REGISTRY.md` is rewritten to the project convention `<domain>.<subject>.<event>.vN` (for example `billing.invoice.issued.v1`), with a rename map, the full set of required fields (canonical name, producer, consumer, subject, trigger, schema version, a **separate event id and deduplication key**, delivery policy, retention, owner) and answers to P12's nine questions. `suspension_seq` joins the suspended and restored identities. Final names are P10's and P12's to agree; any change after agreement is a new version.

**O-1, answered: where suspension lives.** One authoritative **restriction record** in the tenancy domain, of type `billing`, evaluated through P5's `tenancy.assert_authority`; billing's `merchant_billing.state = 'suspended'` is the **cause** and billing's own lifecycle fact, changed in the same transaction and never read by authorization. `SUSPENSION_SEMANTICS.md` is aligned (record fields, scope per operation category, fail closed, queued operations re-checked at the next boundary). Consequences for this plan: §8's "billing state read by `assert_authority`" and §7's footprint for `assert_authority` are amended: it reads active restrictions, not billing's table, and **a charge's footprint gains a last step, the restriction (a new category after 19, proposed to the tenancy owners)**: `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, `23:NKU`, `+23`, `+15` (category 23, see §23.11). Apply and lift of a restriction are **contract requests to P4 and P5's owners**, built only by their reviewed forward migration. P10 therefore **depends on a tenancy change it does not own** (an implementation-required dependency, class (b), pinned to no commit yet because none exists); the suspension mechanism (build step 5) waits for it.

**O-2, answered: internal transfers.** P9 owns only **external provider credits** and the order and payout path. The subscription book entry is an **internal ledger transfer** that P10 posts through P6's shared posting core; request R3 is answered **yes**, and §23.6's open point is closed. P9 confirms the classification in its dependency contract. P10 still posts only through `ledger.post_template_locked` or `post_entry_locked` and adds no second posting mechanism.

**O-3, account 1100.** 1100 **keeps its single-account definition, provisionally**, until P9-35 is resolved. **Every P10 posting to, and every reliance on, 1100 stays gated until P9's contract is approved** (not merely written): the gate of §23.5 is unchanged and now waits on P9's approval, which will include worked journal entries for each state and a comparison of one account against a separate pending-settlement account. If the reviewer chooses a split, P10's sufficiency check, `walletShort` and reconciler test are redone against the chosen accounts.

**O-4, the P9 baseline.** The parent verified that `7a80448` is an ancestor of P9's head `322135d` and that the 28 commits between them change documents only. P10's (b) dependencies on P9 code therefore hold at `322135d` as at `7a80448`. **P10 cites `7a80448` as the historical baseline its branch contains and `322135d` as P9's current review target**; it does not claim to have read the documents added since, and re-pins in a commit once the reviewer confirms. **[A]**: the ancestry and the documents-only diff are the parent's verification, not P10's.

### 23.11 The third consistency pass (`CROSS_PHASE_DECISIONS.md` §9 at `f7cf725`)

**S11 and the owner (§9.3).** The notices-and-support category widened the owner's Q13 answer, so **nothing beyond the suspension notice is in force**. The owner form is `docs/business/P10_OWNER_SUSPENSION_ACCESS.md` (J1: the suspension notice only [default] / plus support, notices and invoice documents / plus identity review). `SUSPENSION_SEMANTICS.md` splits the category: S11a (the suspension and restore notices, in force) and S11b (everything else, refused until J1 is answered). P12's classification answers follow that split.

**Who builds the restriction record (§9.4).** P4 and P5 are closed phases whose owners are not running, so **the P10 lane builds, as reviewed forward migrations**, the restriction record, the apply and lift functions and the change to `tenancy.assert_authority`. They are the tenancy domain's single mechanism, not a billing-private table and not a second one; the reviewer's verdict on P10 includes them; P14 verifies no domain reads billing's own state for authorization. **Rules to re-read before any of it is written** (a build step of its own, and the reviewer may ask for the notes):

- P5 plan §7.2: L1 (no `FOR UPDATE`), L2, L3 (contested inserts last), L5 (each category's rows in one sorted acquisition), L6 (nested functions never wait; the `_locked` convention) and the category order; §7.3 and the planned-footprint tables; §8.5 (actor attribution, R19 merchant-scoped reads).
- ADR-16 (fail-closed authorization), TA-12 (a request that passed the check completes) and TA-25, in `TARGET_ARCHITECTURE.md` and `TARGET_ARCHITECTURE_REVIEW.md`.
- The migrations `20261009000100_merchant_lifecycle` (P4's `set_merchant_status` and the merchant statuses), `20261013001000_lock_order`, `20261013001100_authority` and `20261013001200_enforcement` (P5's authority and enforcement), and their tests: the lock-order guard, `enforcement`, `session-authority`, `containment`, `merchant-lifecycle`.
- The permission catalog and the descriptions test, since the flag rides with them.

**The lock position.** Categories in use or claimed: 1 to 19 as built; **20 and 21 are P11's (loans, investments); 22 is P12's (limits and usage), proposed** (decisions §9.1). Rev 10's earlier "a new category after 19" is therefore settled as **category 23, the last: restriction rows**, so a charge's footprint stays ascending: `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, `23:NKU`, `+23`, `+15`. §23.10's "`20:NKU`, `+20`" is corrected to 23 in the next commit. P10 declares category 23 in `lock-plan.ts` and checks it against the tips of the P9, P11 and P12 branches before a build, as P11 plans for its own.

**The calendar (§9.2).** P10 already uses WAT, computed in the database (§6.3); nothing changes. P11 aligns to it.

**Suspension coverage (X-3).** Consistent with P10's rule: no lane relies on a middleware that covers unclassified endpoints; absent means refused.

**May a subscription draw on pending-settlement money? (P9 contract §2.5; mine and the reviewer's to decide.)** **P10's recommendation to the decision-makers is alternative 2 (reverse and reopen); the planning default is alternative 3 and nothing is built on this paragraph. If alternative 2 were ever adopted, the conditions below would apply.** Reasons: the entry moves value between two shares inside one Paystack balance and no money leaves Paystack, so settlement is irrelevant to it; refusing would suspend a business for a settlement delay it cannot see or control; and nothing that actually leaves Paystack (a payout) passes this path, because P9's available check gates payouts. The conditions: **[Superseded as the planning default by §23.13 (CF-17): alternative 3, no drawing on unsettled money, until the decision is made; this recommendation is alternative 2.]**

1. **Single 1100 stays provisional** (O-3). If P9 splits it into a pending account and 1100, the check reads whichever account the reviewer says a subscription may draw on, and the sufficiency check, `walletShort` and the reconciler test are redone.
2. **A later reversal of the deposit is a finding, never an automatic correction.** P9 fears a negative 1100. The ledger cannot go negative (1100 is non-negative): a person's correcting entry that would take 1100 below zero is **refused by the ledger**, and that refusal is the finding. The resolution is a person's: first `reverse_charge` (returns the share and reopens the invoice held `reversed`), then the correcting entry.
3. **The platform's share of a charge made against unsettled money is not payable out** until P9's available check passes on the payout path (payouts are off).
4. **Owner form H6** puts it to the owner in plain words; it is asked only once P9's contract is approved.
5. **If the reviewer decides no**, a subscription draws only on settled money, which requires P9 to publish a settled-share figure per business; P10's charge then waits on that figure and suspends no one while it is unavailable (the `wallet_inactive`-style outcome).

### 23.12 The WAT calendar function (`CROSS_PHASE_DECISIONS.md` §9.6 at `ae3e7cf`)

ADR-11 fixes WAT (Africa/Lagos, UTC+1, no daylight saving) as the business calendar, but no lane defined a shared function **[V on the branches, per the register]**. **P10 creates it first**, because the charge needs it; P11 and P12 call it and write none of their own. **An inline `AT TIME ZONE 'Africa/Lagos'` expression for a business date anywhere in a lane is a defect.**

**Proposed names and signatures** (the reviewer confirms; any rename before the migration is written is a change to this plan):

| Function | Signature | Meaning |
|---|---|---|
| **`util.wat_date`** | `util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date`, `LANGUAGE sql`, **`STABLE`** | The WAT calendar date of an instant. Body: `(p_at AT TIME ZONE 'Africa/Lagos')::date`. `STABLE` (not `IMMUTABLE`) because the default `now()` is read at call time; a controlled instant makes it deterministic. Returns null for a null instant |
| **`util.wat_midnight`** | `util.wat_midnight(p_date date) RETURNS timestamptz`, `LANGUAGE sql`, `IMMUTABLE` | The instant at which a WAT calendar date begins: `(p_date::timestamp AT TIME ZONE 'Africa/Lagos')`. The agent window of §5.3 and the decision moments of §5.4 use it, so no billing code builds an instant by hand |

Both are `SECURITY INVOKER`, with `search_path` pinned to `pg_catalog, pg_temp`, so the session's `TimeZone` setting cannot change the result. They read no table and take no lock, so they add nothing to any lock footprint. Execute privilege: **no `PUBLIC`** (§23.13, CF-15); definer callers need no grant, and a direct grant is a reviewed exception in P15's matrix.

**The forward migration:** `<timestamp>_wat_calendar`, the **first migration P10 writes**, before `billing_core`, adding only these two functions in the existing `util` schema. It does not touch any earlier migration. Build order: step 0a (§16).

**Replaced in this plan:** every business-date computation. §6.3's effective date is `util.wat_date()`; §5.3's window ends and §5.4's decision moments use `util.wat_midnight`; `billing_on`, the anchor-day calculation and the 7-day warning take their "today" from `util.wat_date()`. The remaining mentions of `Africa/Lagos` in this plan are descriptions of ADR-11 and of this function's body, not business-date expressions.

**Boundary tests** (db suite, controlled instants, run in CI on the exact head; each asserts the returned value):

| Instant (UTC) | WAT local | `wat_date` |
|---|---|---|
| 2026-03-01 22:59:59 | 23:59:59 on 1 March | 2026-03-01 |
| 2026-03-01 22:59:59.999999 | 23:59:59.999999 | 2026-03-01 |
| 2026-03-01 23:00:00 | 00:00:00 on 2 March | 2026-03-02 |
| 2026-03-01 23:00:01 | 00:00:01 | 2026-03-02 |
| 2026-12-31 23:00:00 | 00:00:00 on 1 January 2027 | 2027-01-01 |
| 2028-02-28 23:00:00 | 00:00:00 on 29 February 2028 | 2028-02-29 |

Further tests: the result is identical when the session `TimeZone` is `UTC`, `Africa/Lagos` and `America/New_York`; the default argument equals `wat_date(now())` within one transaction; `provolatile` is `s` for `wat_date` and `i` for `wat_midnight`; `wat_midnight(2026-03-02)` is 2026-03-01 23:00:00 UTC; and `wat_date(wat_midnight(d))` is `d` while `wat_date(wat_midnight(d) - interval '1 microsecond')` is `d - 1` for a range of dates including the anchor days 28 to 31. **A guard test** scans the source of every `billing` function and every P10 migration and fails on any `AT TIME ZONE 'Africa/Lagos'` or `current_date` outside the two definitions.

**Dependencies.** **P11 and P12 depend on this function and this migration as implementation-required (class b)**: they cite `util.wat_date` and its migration, each with a boundary test of its own on its own use. P10 offers the migration as a small unit that can be reviewed and merged ahead of the rest of billing, so P11 and P12 are not held by the charge. P8's cycle days (`current_date`) are not changed by P10; any difference is P14's finding for P8's owner (register §9.2).

**Two items asked for here, already in the plan:** the **owner form for S11** is `docs/business/P10_OWNER_SUSPENSION_ACCESS.md` (J1); only the suspension notice is in force until he answers (§23.11). **P10's recommendation on drawing on pending-settlement money is yes**, against the ledger share, with five conditions (§23.11).

### 23.13 The reviewer's verdict applied (`CROSS_PHASE_DECISIONS.md` §10 at `cc71cea`; P10 class C, no sign-off)

**CF-14, lock categories.** P10 adopts the single category map of register §10.1 and claims no number outside it:

| Category | Owner | | Category | Owner |
|---|---|---|---|---|
| 18 payments | P9 | | 24 documents | P12 |
| **19 billing** | **P10** | | 25 support | P12 |
| 20, 21 loans, investments | P11 | | 26 schedules and relay state | P12 |
| 22 limits and policy | P12 | | **27 outbox ingress and dedupe keys: the highest a producer reaches; every producer enqueues last** | P12 |
| **23 restriction rows (tenancy)** | **P10** | | 28 delivery side | P12 |

**P10 keeps 23; P12 renumbers upward.** Footprints P10 now declares, with the outbox enqueue added (P12's `jobs.enqueue_event`, category 27, always last):

| Function | Footprint |
|---|---|
| `billing.settle_merchant`, a charge that **raises a restriction** | `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, **`23:NKU`, `+23`**, `+15`, **`+27`** |
| `billing.settle_merchant`, a charge that pays and **lifts** a restriction | `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, `23:NKU`, `+15`, `+27` |
| `billing.settle_merchant`, a charge that pays and changes no restriction | `14:NKU`, `18:S`, `19:S`, `19:NKU`, `19:NKU`, `+15`, `+27` |
| `billing.run_business` (issues an invoice; the 7-day warning) | `19:NKU`, `+19`, `+27` |
| `billing.record_fault` (a hold) | `19:NKU`, `19:NKU`, `+27` |
| `billing.reverse_charge` | as a paying charge, with `+27` |
| `billing.set_exemption` | `A1:S`, `19:NKU`, `19:NKU`, `+19`, `+27` |

§7's table is read with these additions: the outbox enqueue is the last acquisition of every function that emits an event, so a producer never holds 27 while waiting for a lower category. **P10 declares no footprint for a P9 or P12 function**; P9 declares `create_order`, `record_order` and `record_event` (register §10.1) and P12 declares 22 to 28. Category numbers are not evidence: the guard must pass on the branch tips, and **the guard is not treated as reliable evidence until P-25 is resolved or accepted by its owner**; this plan makes no claim from it.

**CF-15, no `PUBLIC` on the WAT functions.** §23.12's proposal of `PUBLIC` EXECUTE is **withdrawn**. P15's rule is that `PUBLIC` holds none, and P10 does not override P15's matrix. The migration `REVOKE ALL ... FROM PUBLIC` on both functions. **Who needs them:** nobody directly. Every caller in this plan is a `SECURITY DEFINER` function owned by the same migrator that owns `util.wat_date` and `util.wat_midnight`, and a definer function runs with its owner's privileges, so **no grant is required for billing, and P11's and P12's definer functions are the same**. **Explicit list proposed to P15's matrix:** no role holds EXECUTE on either function directly. **If a lane needs an invoker-rights or application-role call** (for example a read the API role makes outside a definer function), that lane lists the role and the function in P15's matrix, and the matrix records it as a reviewed exception; P10 does not add the grant itself. The positive test calls the function through a billing function; the negative test proves the application and worker roles cannot call it directly. P10's own worker-only functions follow D-07: their grants are written after the matrix names the runtime, and the matrix is **incomplete until it lists P10's billing functions** (P10 supplies them: `settle_merchant`, `record_fault`, `run_business`, `warn_upcoming`, the hold retry, `verify_charges`, with schema, name, intended runtime, privilege, purpose, whether it touches sensitive data, whether it modifies state, why that runtime needs it, and how it is tested).

**CF-17, a deposit reversed after a subscription was charged against it: the same three alternatives as P9.** P9 and P10 now state one set, with the ledger consequence of each:

| # | Alternative | Ledger consequence | Status |
|---|---|---|---|
| 1 | **The subscription stays posted and the business owes AlphaKolect** | The business's 1100 would go **negative** once the deposit is reversed. This **conflicts with P6's non-negative invariant on 1100** (`non_negative`, `ledger_core` lines 65 and 88) unless P6 approves a change or a receivable account | Not chosen; needs P6 |
| 2 | **The subscription is reversed and the invoice reopens** | `reverse_charge` reverses both entries, the invoice is `open` and held `reversed`; 1100 stays non-negative; a person decides each case; the business is not suspended by the reversal | P10's **recommendation** to the reviewer, the ledger owner and the lead |
| 3 | **A subscription cannot draw on unsettled money** | No charge funded from money P9 has not marked settled; nothing needs a negative balance or a reversal | **The interim planning default** (decisions §10.4) |

**Until the reviewer, the ledger owner and the lead decide, the plan is built for alternative 3.** Consequences, recorded here and replacing the "yes" of §23.11 as the planning default (the recommendation of alternative 2 stands as a recommendation only):

- The sufficiency check reads **settled share** (the lower of 1100 and what P9 has marked settled for that business), which P9 does not yet provide: a **new contract request R7** (`P10_P9_CONTRACT_REQUESTS.md`): a per-business settled figure, its source and its lag. Until P9 provides it, the charge is gated (D-08), as before.
- A business whose only shortfall is unsettled money gets the outcome **`awaiting_settlement`**: nothing posted, **no suspension** (the cause is a settlement delay it cannot control), listed on the platform status; an interim assumption until the owner answers H6. A business short of even its credited share is suspended as before.
- Hostile rows that said "the charge stands" are corrected to say what the charge does **on each alternative** (next commit).

**CF-19, the boundary with tenancy and P5.** **Tenancy remains the authoritative domain for restriction records. P5 remains the owner of authorization enforcement. P10 supplies the billing semantics** (`SUSPENSION_SEMANTICS.md`) **and builds the changes as reviewed forward migrations under the project lead's assignment** (register §9.4); there is no second restriction mechanism and no billing-private authorization state. **P10 asks the reviewer to approve each contract change to those objects separately**, one decision each:

| # | Contract change | Object (owner) | Why it is separate |
|---|---|---|---|
| K1 | The restriction table: columns of `SUSPENSION_SEMANTICS.md` §1, row-level security, grants, category 23 | tenancy (P4) | a new authoritative record |
| K2 | `tenancy.apply_restriction` | tenancy (P4) | writes the record |
| K3 | `tenancy.lift_restriction` | tenancy (P4) | writes the record |
| K4 | `tenancy.assert_authority` evaluates active restrictions by operation category, failing closed | authorization (P5) | changes enforcement for every request |
| K5 | The permission catalog's per-permission category flag | authorization (P5) | changes the catalog the descriptions test pins |
| K6 | `identity.verify_email` and `tenancy.set_merchant_status` extended (billing row, lifecycle history and mirror) | identity (P3), tenancy (P4) | changes two closed phases' functions |

**Rules and tests P10 re-reads before writing any of them** (a build step of its own, whose notes the reviewer may read): P5 plan §7.2 (L1 to L6, the category order) and its planned-footprint tables, §8.5; ADR-16, TA-12, TA-25; the migrations `20261009000100_merchant_lifecycle`, `20261013001000_lock_order`, `20261013001100_authority`, `20261013001200_enforcement`; and the tests `lock-order-guard`, `enforcement`, `session-authority`, `containment`, `merchant-lifecycle`, `privileged-functions`, `function-grants`, `permission-descriptions`, `one-owner`, `ownership-transfer`. Existing tests are extended and never loosened.

**CF-13, what is in P10's tree and what is not.** P10's branch **descends from P9 `7a80448`** (the merge-base, **[V]** `git merge-base`). P9's head is now `cc71cea`: **59 commits ahead of this branch** by `git rev-list` today (the parent counted 49 at `ae3e7cf`), a diff of **7 files, documents only** at the time I checked. **The P9 documents below are therefore not in P10's tree**; P10 reads them with `git show` from P9's branch, and the branch structure does not change and nothing is rebased automatically.

| P9 document P10 relies on | Read at | Used for | In P10's tree? | Class |
|---|---|---|---|---|
| `P9_DEPENDENCY_CONTRACT.md` (1100's definition, settlement lifecycles, §2.5, the status table) | `f7cf725` and later heads | D-08's gate; CF-17; R1, R4, R7 | **No** | (a) planning-only, until P9 approves it; then the gate lifts for the dependent work |
| `P9_CROSS_PHASE_CONTRACT.md` | `ae3e7cf` | the classification of an internal transfer (O-2) | **No** | (a) |
| `CROSS_PHASE_DECISIONS.md` (§1 to §10) | `cc71cea` | D-01 to D-11, the category map, CF-13 to CF-19 | **No** | (a) |
| `CROSS_PHASE_REVIEW_PACKAGE.md` | read by the parent, not by P10 | none | **No** | not relied on |
| P9 code and migrations: `payments.live_wallets`, `reconcile_wallets()`, the wallet read route, the worker harness | `7a80448` | the charge's preconditions | **Yes** | (b) implementation-required; code unchanged since `7a80448` per the parent's check |
| P6 ledger functions and charts | in `7a80448` | the posting core | **Yes** | (b) |

**What would change this:** any P9 code change after `7a80448` (the impact assessment of §15.3); the approval of P9's contract; the reviewer re-pinning P10 to a head they name. P10 re-pins only to heads the reviewer has seen, in a commit that says so.

### 23.14 The 30 November verdict applied (register §11 at `9e44a16`)

**One exact `jobs.enqueue_event` contract (with P12; read at P12's plan `7c5c4f4`, path `docs/architecture/P12_IMPLEMENTATION_PLAN.md`, last changed at that commit).** What P12's plan says today, what P10 needs, and where they differ:

| Item | P12's plan today **[V]** | P10's requirement, and the question where P12 is silent |
|---|---|---|
| **Schema-qualified signature** | `jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)` (P12's plan at `a16f9f2`, line 454) | **Accepted (§23.15, X-01).** P10's earlier four- and six-argument descriptions are removed; a version is never encoded twice |
| **Owner** | P12 (migrator-owned definer function) | agreed |
| **Intended caller** | the producer definer functions, "P10's billing functions" | P10's: `billing.warn_upcoming`, `run_business`, `settle_merchant`, `record_fault`, `reverse_charge`, `set_exemption` (registry §5, one event type each; **a function enqueues only its own types**, which P12's catalog row names as the allowed producer) |
| **EXECUTE grant** | "no runtime role gets `EXECUTE`"; owner path only; no `PUBLIC` | agreed: P10's functions are definer functions owned by the migrator, so they run it as the owner; **P10 grants nothing**, and the worker and application roles hold none |
| **Lock category and order** | category 27, last (P12 §5.1) | agreed: a producer takes 27 **after 23 and after every P10 category**; the enqueue is the last statement (§23.13) |
| **Cannot enqueue for another tenant** | "`merchant_id` is taken from the session context for tenant events (the caller cannot name another business)"; elsewhere "taken from the producer's row" (§19.6 table) | **Q2 to P12:** the two statements differ, and a worker-run billing function has **no session context**. P10 passes `merchant_id` read from the business row the function holds under lock, never from a request. How does the enqueue refuse a `merchant_id` that is not the caller's subject? P10 suggests it checks that `subject_ref` embeds the same merchant id and that the type's catalog row allows the caller as producer | **[Closed by §23.15: strict duplicate policy, rollback on rejection, sequence is the next counter value, merchant from the locked row.]**
| **Duplicate event id** | not stated | The event id is assigned inside the outbox; P10 supplies none, so a producer cannot collide. **Q3:** confirm, and the id's generator (uuid v7) |
| **Duplicate dedupe key** | unique `(event_type, dedupe_key)`; "the same business fact enqueued twice makes one event" | **Q4:** P10 requires the second call with the same payload to return `outcome = 'duplicate'` and the first `event_id`, **without error**; and the same key with a **different** payload to **raise** (an integrity fault, never silently dropped). Is that P12's behaviour? | **[Closed by §23.15: strict duplicate policy, rollback on rejection, sequence is the next counter value, merchant from the locked row.]**
| **Failure** | not stated | **Q5:** P10 requires that a rejected enqueue (unknown type, key outside the allow-list, wrong type, unknown field) **raises, failing the producer's transaction**, so no state change commits without its event | **[Closed by §23.15: strict duplicate policy, rollback on rejection, sequence is the next counter value, merchant from the locked row.]**
| **Sequence stored** | not stated | **Q6:** `sequence` is stored on the event row, because P12's supersession rule decides from event rows alone | **[Closed by §23.15: strict duplicate policy, rollback on rejection, sequence is the next counter value, merchant from the locked row.]**
| **Test** | "a runtime role and `alphakolect_app` are refused; each P10 function can enqueue only its own eight types" | agreed, and P10 owns these: **T1** a billing function enqueues inside its transaction and a rollback removes the event; **T2** the worker role and the application role calling `jobs.enqueue_event` directly are refused by privilege; **T3** a P10 function enqueueing another function's type is refused; **T4** an enqueue naming another tenant's `merchant_id` is refused; **T5** the duplicate-key outcomes of Q4; **T6** a malformed envelope raises and rolls back the producer |

P10 states no more than this; every "Q" is a question to P12, answered by P12's plan or its owner, and none is assumed.

**WAT functions: explicit grants and volatility (register §11 priority 2).** Confirmed from §23.12 and §23.13: **`util.wat_date` is `STABLE`; `util.wat_midnight` is `IMMUTABLE`** (P15's matrix wrongly described both as immutable and is being fixed there). **Explicit grants: none.** The migration revokes everything from `PUBLIC`; no role holds `EXECUTE` directly; every caller is a definer function owned by the same migrator. Any direct caller is a reviewed exception in P15's matrix, proposed by that lane, not granted by P10. A test reads `pg_proc` for the two volatilities and `proacl` for the absence of a `PUBLIC` entry and of any role entry.

**Unsettled-funds charging (priority 4).** The reviewer says it is a recommendation, not policy. **The planning default is unchanged: no drawing on unsettled money** (alternative 3 of §23.13); P10's recommendation of alternative 2 remains a recommendation, and nothing is built on it.

**Pins by path and the commit that last changed it (register §11 priority 5; CF-13).** A branch head is not a pin. Each row is read with `git show <commit>:<path>` from the named branch; "In P10's tree" says whether the file is present on this branch. **[Superseded by the refreshed table of §23.15 (X-20), with full SHAs.]**

| Path | Last-change commit | Branch | In P10's tree? | Class |
|---|---|---|---|---|
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `1277975` | `feat/p9-paystack` | No | (a) planning-only |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | `13f551a` | `feat/p9-paystack` | No | (a) |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `9e44a16` | `feat/p9-paystack` | No | (a) |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `7c5c4f4` | `feat/p12-platform-services` | No | (a) |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `9d9bb3f` | `feat/p15-infrastructure` | No | (a) |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` (§16) | `7a80448` | in P10's tree | Yes | (a) |
| `packages/db/prisma/migrations/20261023000100_ledger_core` | `f2f2557` | in P10's tree | Yes | (b) |
| `packages/db/prisma/migrations/20261027000300_savings_review` (the `_locked` posting core) | `8d272f0` | in P10's tree | Yes | (b) |
| `packages/db/prisma/migrations/20261028000100_payments_core` (`live_wallets`) | `426fc43` | in P10's tree | Yes | (b) |
| `packages/db/prisma/migrations/20261028000200_payments_functions` (`reconcile_wallets`) | `426fc43` | in P10's tree | Yes | (b) |
| `apps/api/src/modules/payments/worker-tasks.ts` (the pooled comparison) | `3a162bb` | in P10's tree | Yes | (b) |
| `packages/db/prisma/migrations/20261013000600_assert_authority`, `…001100_authority` | `a68cece`, `50bcdc8` | in P10's tree | Yes | (b), modified by K4 and K6 |
| `packages/db/test/support/lock-plan.ts` | `426fc43` | in P10's tree | Yes | (b) |
| `docs/business/BUSINESS_RULES.md` | `d4e5c01` | in P10's tree | Yes | (a) |

Branch heads at the time of writing (for orientation only, not pins): P9 `9e44a16`, P12 `7c5c4f4`, P15 `db92819`. P10 re-pins a row only when the file's last-change commit changes and the reviewer has seen the new one.

**The compatibility analysis** of the restriction record against P4 and P5 is `P10_RESTRICTION_COMPATIBILITY.md`; the reviewer is asked to approve it (CF-19), and then each of K1 to K6 separately.

### 23.15 The way-forward applied (register §12 at `0d0341f`)

**X-01, one outbox contract.** P10 **accepts P12's eight-argument function** and removes its own earlier descriptions (the four-argument one quoted in §23.14's first row, and the six-argument proposal that was in this section's Q1):

`jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)`

**A version is never encoded twice.** The registry key is the pair (name, version). In documents it is written `name.vN` (`billing.invoice.issued.v1`); in the call, `p_event_name` is `billing.invoice.issued` and `p_schema_version` is `1`. §23.14's Q1 is closed by this; the registry's envelope table is aligned to the arguments (`BILLING_EVENT_REGISTRY.md` §6).

**X-02, a strict transactional outbox.** The same `(p_event_name, p_dedupe_key)` with the **same canonical payload** returns the first event with `outcome = 'duplicate'`, and P10's producer carries on. The same key with a **different payload raises a dedicated integrity error**, and P10's transaction **rolls back**, with the state change it described. An unknown name or version, a missing or wrongly typed field, a wrong merchant or subject raises. P12 withdraws its conflict counter. §23.14's Q4 and Q5 are closed by this.

**X-03, where each producer's merchant and sequence come from.** The three caller-supplied merchants (`p_merchant_id`, the payload's, and the one in `subject_ref`) are a **consistency check, not proof of entitlement**. For **every** P10 producer, the merchant comes from the **locked subject row** the function is changing, **never from a request value**:

| Producer | The locked row it takes the merchant from |
|---|---|
| `billing.warn_upcoming` | the business's `merchant_billing` row (`19:NKU`) |
| `billing.run_business` | the same row |
| `billing.settle_merchant` | the same row, and the invoices it pays (`19:NKU`) |
| `billing.record_fault` | the same row and the invoice named by the fault |
| `billing.reverse_charge` | the same row and the invoice being reversed |
| `billing.set_exemption` | the same row |

**The sequence rule** (replacing the formula of the registry's first envelope table). Every producer already holds the business's `merchant_billing` row. Under that lock it reads the **last sequence for the `subject_ref`** from `billing.event_sequences(subject_ref primary key, last_sequence)`, requires **the next one** (`last_sequence + 1`, starting at 1), passes it as `p_sequence`, and writes it back in the same transaction. Only emitted events advance it, so there is no gap by design. A rolled-back transaction leaves the counter where it was. P12 verifies `p_sequence` equals its own stored last for that subject plus one, so a gap, a repeat and a regress are all refused by both sides.

**Tests added (db suite, CI):** a billing producer acting for business A **cannot** enqueue for business B (a call naming B's `merchant_id` or a `subject_ref` for B raises, for each of the six producers); a **sequence gap**, a **repeat** and a **regress** are each refused; a duplicate key with the same payload returns `duplicate` and creates nothing; the same key with a different payload raises and **the producer's state change rolls back** (the invoice is not paid, no entry is posted); a rejected enqueue leaves no state change.

**X-11, the exact restriction contract.** The compatibility analysis said `assert_authority` "gains one input" and the signature is "unchanged". Stated exactly:

- **Signature: unchanged.** `tenancy.assert_authority(p_session_id uuid, p_permission text) RETURNS text`. **No overload and no default argument is added.** The "input" is data it reads inside, not an argument: the permission's operation category (the catalog column of K5) and the merchant's active restrictions (K1). The caller never supplies a category.
- **Return values:** `'ok'`, `'unauthenticated'`, `'forbidden'` as today, plus **`'restricted'`**.
- **Jobs have no session**, so they do not call `assert_authority`: **a separate function**, `tenancy.is_category_blocked(p_merchant_id uuid, p_category text) RETURNS boolean`, `STABLE`, definer, with no `PUBLIC`; it is also what `assert_authority` calls internally, so there is one piece of decision logic.
- **The 49 call sites stay compatible** because each is written `assert_authority(...) <> 'ok'` **[V]**: `'restricted'` is a refusal for every one without an edit. A test scans for the form and fails on any other, so a future call site written `= 'forbidden'` cannot let a restricted business through.
- **The race: a suspension raised in the middle of a request.** The restriction is read **without a row lock**. A request whose check passed before the restricting transaction committed **completes** (TA-12, accepted since rev 8). A request that reaches a write function's own re-check after the commit is **refused**, because at READ COMMITTED that statement sees it. The next request is refused at its check. Raising and lifting never wait on a request, and a request never waits on them. The test starts a request, commits a restriction between its check and its write, and asserts both outcomes by where the commit falls.

**X-08 to X-10, settlement and the three amounts.** P10 keeps **three amounts apart** and never substitutes one for another:

| Amount | Meaning | Source |
|---|---|---|
| **Confirmed ledger share** | the business's 1100 balance: what the books credit | the ledger (P6), as P9 posts it at confirmation |
| **Settled share** | the part of that share Paystack has settled | **P9's per-business settled-share figure (request R7), with its source and its lag; it does not exist yet** |
| **Provider available balance** | Paystack's one balance | Paystack, through P9's reconciler; P10 never reads or adjusts it |

**P10 needs the per-business settled-share figure from P9, with its source** (a Paystack field, a settlement report, or a T+1 rule) **and its lag**; until P9 provides and approves it, the charge is gated (§23.5). For money that is **confirmed but unsettled**, **P10 returns `awaiting_settlement` and never suspends** (§23.13): the outcome posts nothing, lists the business on the platform status, and leaves its state unchanged.

**The late-reversal policy is P10's recommendation, not a decision.** Reverse and reopen (alternative 2) is recommended; the decision belongs to the reviewer, the ledger owner and the lead. **P6's non-negative rule stays visible and unchanged**: 1100 cannot go below zero, and alternative 1 (a negative balance as a receivable) needs P6's approval. The planning default stays alternative 3.

**X-16, arithmetic.** **P6 owns shared money arithmetic and rounding** (one SQL function set and one TypeScript module; the wire contract is the reference for range, per register §12.2). P10 therefore **does not fix a private rule**: §6.3's VAT split (`round(price × rate / (1 + rate))`, half up) is **a proposal that waits for P6's rounding function**, and P10 calls P6's function once it exists; the kobo range in the registry's payload types follows the wire contract, not the 9007199254740991 JSON-safe bound written earlier (that bound is withdrawn), and a range test runs in all three places (the TypeScript validation, the SQL and the event payload). Price, band and agent arithmetic involve only integer kobo and counts and need no rounding.

**The build, split in two (replacing the order of §16 where they differ).**

| Group | Steps | Waits on |
|---|---|---|
| **A. Independent of upstream contracts**, which may start once the plan is approved | the WAT functions (§23.12); the `billing` schema and tables; prices, tiers, custom prices and agent counting; the billing dates and the run; the trial and the billing row on first activation, with histories; the invoice lifecycle and pricing snapshots; the exemptions; the switch and the release approvals; the event **definitions** and the sequence table; the read routes that show no balance; the hostile and guard tests for these | the plan's approval only (and P6's accepted chart submission for nothing in this group) |
| **B. Waiting on upstream contracts**, which do not start until each contract is approved | **postings to 1100, the sufficiency check, `settle_merchant`, pay now, the sweep and the wallet-short warning** (P9's approved 1100 contract and the settled-share figure, R1 and R7); **reversal** (the same, and the ledger owner's decision on late reversals); **the restriction migrations K1 to K6** (the reviewer's approval of each, §23.13); **outbox integration** (P12's `jobs.enqueue_event`, P15's matrix rows, the role matrix); **the VAT account and payout templates** (P6's acceptance and rounding function); **grants to any runtime role** (D-07's matrix) | each named contract |

Nothing in group B is started on an assumption about an open decision.

**X-20, every pin refreshed from `git log -1 --format=%H -- <path>` on the lane branch** (30 November 2026). This table **replaces** §23.14's pin table. "Present" means the path exists in P10's tree at its head.

| Path | Lane branch | Last-change commit (full) | In P10's tree | Class |
|---|---|---|---|---|
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `feat/p9-paystack` | `540532b343d8c76f59776f62cc5295fffa9ace40` | **absent** | (a) planning-only |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | `feat/p9-paystack` | `13f551a5cd8b161d795ed75d708a86cca9d183b8` | **absent** | (a) |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `feat/p9-paystack` | `0d0341f0cab2e87be2233a79d094f3db20fe30b8` | **absent** | (a) |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `feat/p12-platform-services` | `a16f9f21a7deae446cd1ad51291b43cdc3ce7670` | **absent** | (a) |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | `feat/p15-infrastructure` | `87f3c33bc664eb2a119ca25963b0214eae3f4e41` | **absent** | (a) |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | P10's own branch | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` | present | (a) |
| `packages/db/prisma/migrations/20261023000100_ledger_core` | P10's own branch | `f2f2557adba547e29d0058db0a16bc0c45e23470` | present | (b) implementation-required |
| `packages/db/prisma/migrations/20261027000300_savings_review` | P10's own branch | `8d272f03e8b9edaf5a5f137d7a36670d9a8da40e` | present | (b) |
| `packages/db/prisma/migrations/20261028000100_payments_core` | P10's own branch | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | present | (b) |
| `packages/db/prisma/migrations/20261028000200_payments_functions` | P10's own branch | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | present | (b) |
| `apps/api/src/modules/payments/worker-tasks.ts` | P10's own branch | `3a162bb75459df9bf68c46b61b0a6500baeacee7` | present | (b) |
| `packages/db/prisma/migrations/20261013000600_assert_authority` | P10's own branch | `a68cece67a1bd1b56561205eed6cda2637fbc88c` | present | (b), modified by K4 |
| `packages/db/prisma/migrations/20261013001100_authority` | P10's own branch | `50bcdc8419d18aa161d28f5aced5934238fe211a` | present | (b), modified by K6 |
| `packages/db/test/support/lock-plan.ts` | P10's own branch | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | present | (b) |
| `docs/business/BUSINESS_RULES.md` | P10's own branch | `d4e5c012d80ede1d7925d4b684af4c3c7b8ac816` | present | (a) |

**Changed since the previous table:** `P9_DEPENDENCY_CONTRACT.md` (was `1277975`, now `540532b`), `CROSS_PHASE_DECISIONS.md` (was `9e44a16`, now `0d0341f`), `P12_IMPLEMENTATION_PLAN.md` (was `7c5c4f4`, now `a16f9f2`, which carries the eight-argument contract), `P15_ROLE_RUNTIME_MATRIX.md` (was `9d9bb3f`, now `87f3c33`). **P10 has read the P12 plan at `a16f9f2` for the enqueue contract**; it has not re-read the other changed documents in full, and says so: the reviewer should treat P10's reliance on the new P9 contract revision as unverified until P10 reads it.


## 6. The call, as accepted (register §12.1, X-01 to X-03)

Superseding §5's field names and the sequence rule. **One contract, P12's eight-argument function:**

`jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)`

| Argument | What billing supplies |
|---|---|
| `p_event_name` | the canonical name **without** the version: `billing.invoice.issued` |
| `p_schema_version` | `1`. **A version is never encoded twice**; in documents the pair is written `name.v1` |
| `p_merchant_id` | from the **locked subject row** the producer is changing, never from a request |
| `p_subject_ref` | `invoice:<merchant_id>:<billing_on>` or `merchant:<merchant_id>` |
| `p_sequence` | the **next** value of the subject's counter (`billing.event_sequences`), read and advanced under the business's `merchant_billing` row lock; starts at 1; no gaps (only emitted events advance it) |
| `p_dedupe_key` | §2's key |
| `p_occurred_on` | `util.wat_date()` |
| `p_payload` | §5's payload fields; the kobo range follows the wire contract, not a JSON-safe bound; **VAT or other rounded amounts wait for P6's rounding function** |

**Strict duplicate policy:** the same key and canonical payload returns `duplicate` with the first event; the same key with a different payload **raises**, rolling back the billing transaction. Anything unknown, missing, mistyped or for the wrong merchant raises. The sequence is **strictly** the next one: a gap, a repeat or a regress is refused. §5's earlier `sequence` formula (`(charge_seq - 1) * 100 + rank`, and `2 * suspension_seq ± 1`) is **withdrawn**; ordering is the counter. Plan §23.15 states the producer rules and the tests.

### 23.16 The third verdict applied (register §14 at `c0cd988`; the last reconciliation round)

**Two statements, both true everywhere in this plan:** **(1) an internal charge calls no provider** (no adapter call, no order, no provider fee), and **(2) an internal charge still obeys the spendable-share rule: by the planning default it never spends unsettled money.** The first never implies the second. Every sentence in the plan that said "it moves no Paystack money, so it may be charged" was searched for and corrected (§3, §6.1, §6.2, §6.4, §6.5, §6.6, §5.4, §10, §13, §17 P10-38, R4, AC-4); the one remaining place that argues the other side, §23.11's recommendation, is stated as a recommendation to the decision-makers, not as policy.

**The settled-share call (§14.3; P9's function, P10 consumes).**

| Item | Statement |
|---|---|
| **What P10 calls** | P9's settled-share function, which returns the confirmed ledger share **L**, the settled share **S**, pending **P** and held **D** for one business (P9 dependency contract §14, path `docs/architecture/P9_DEPENDENCY_CONTRACT.md`). **P9 owns it; P10 does not build it.** **Exact call (P9's signature, §23.19):** `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint) RETURNS TABLE (outcome text, confirmed_minor bigint, settled_minor bigint, pending_minor bigint, held_minor bigint)`, with outcomes `ok`, `awaiting_settlement`, `insufficient` or `unknown` |
| **Who calls it** | only `billing.settle_merchant` (and `reverse_charge` where it needs the same figure), a **definer function**: **no login role holds EXECUTE**; the API role and the worker role cannot call it directly |
| **Where the merchant comes from** | **my own locked billing row** (`merchant_billing`, `19:NKU`), passed as the argument; never a request value; P9's function is **not a general balance query**: it is callable only through the owner path, so a caller cannot ask about an arbitrary business. |
| **Results** | `ok` (S covers the amount): proceed. `awaiting_settlement` (L covers it, S does not): post nothing; **never a suspension**; `insufficient` (L does not): the ordinary shortage, suspension as before; `unknown` (the settlement source is unavailable or undecided): **fail closed: treated as `awaiting_settlement`, never as `ok`** |
| **Lock footprint** | P9 states it (**question to P9**). P10 calls it after `14:NKU` and `18:S` and before `19`, or after `19`; P10 asks P9 which, because the order within the transaction must stay ascending |
| **Test** | a stub of the function for each of the four results through `settle_merchant`: `ok` posts; `awaiting_settlement` and `unknown` post nothing and **do not suspend**; `insufficient` suspends; plus a negative test that the API role and the worker role calling it directly are refused |

**Restriction race and the S5 recheck (§14.3).** The authorization check is the point at which an operation is permitted; a request that passed before a restriction committed may finish. **[Replaced by §23.17: a recheck alone leaves the race. S5 operations take `FOR SHARE` on the merchant's restriction state row, category 23, after their own locks and before the outbox (27).]** **Which of P10's operations are S5: none.** `settle_merchant` is billing's own job (S7, continue) and is the cure, so a restriction must **not** block it; `pay now` is S2 (allowed); `reverse_charge` and the exemptions are platform operations (S9). **P10's design-only payout postings (§11.2), if ever wired, would be S5** and must recheck; that work belongs to the payouts phase. P4, P5 and the project lead are asked to accept this explicitly, or revise it (table below).

**K1 to K6: approval asked explicitly.** P4 and P5's owners are not running; the request goes to the reviewer, P4's and P5's former owners' successors as the parent names them, and the project lead, and **each row is a separate decision**:

| # | Change | Owner phase | What must be approved |
|---|---|---|---|
| K1 | the restriction records table and the per-merchant `tenancy.restriction_state` row (columns, RLS, grants, category 23; created with the merchant and backfilled) (§23.17) | P4 (tenancy) | a new authoritative record in the tenancy domain, and that billing is an issuing authority of type `billing` |
| K2 | `tenancy.apply_restriction` | P4 | a writer callable only by an issuing authority's own definer function |
| K3 | `tenancy.lift_restriction` | P4 | the same, for lifting |
| K4 | `assert_authority` returns the new outcome `restricted`, same signature, no overload (`P10_RESTRICTION_COMPATIBILITY.md` §6); and the job-side `is_category_blocked` | P5 (authorization) | one new return value; all 49 call sites unchanged because each tests `<> 'ok'`; one decision function with two call shapes |
| K5 | the permission catalog's operation category column, defaulting to blocked | P5 | that an unclassified permission is refused under a restriction, and the descriptions test is extended not loosened |
| K6 | `identity.verify_email` and `tenancy.set_merchant_status` extended (billing row; lifecycle history and mirror); `identity.signup_merchant_owner` creates the restriction state row | P3, P4 | additions to two closed phases' functions with their existing outcomes and audit events unchanged |
| K7 | the S5 share-lock rule (§23.17): a money-moving operation takes `FOR SHARE` on the merchant's restriction state row, category 23, after its own locks and before the outbox (27); apply and lift take the row `FOR NO KEY UPDATE` | P5 and each S5 owner | the rule itself (register §15.2), including the cost: a suspension waits for in-flight money moves |

**S11 stays isolated.** The owner's Q13 scope is in force: a billing-suspended business sees the subscription, the amount owed, its invoices and its wallet details, and the suspension and restore notices (S11a). **S11b (support, announcements, invoice documents, identity review) is refused until the owner answers form J1**; nothing in this plan assumes it.

**Staff-recorded cash repayment while suspended** (P11's question): **allowed for a billing restriction**, replacing the earlier default of refusal. Ruled by the lead on 8 December 2026 under the user's standing rule (P9 plan §16.15, D-14, on `feat/p9-paystack`): the owner had delegated it ("I go with what you recommend best", 30 November). S6b; audited like any repayment; the one action added to the Q13 list. `SUSPENSION_SEMANTICS.md` states the row. Not built.

**Late reversal.** **Reverse and reopen stays P10's recommendation, not a decision.** **P6's non-negative rule on 1100 stays visible and unchanged** (alternative 1 needs P6's approval); **P9's planning default is alternative 3** and P10's is the same. Nothing is built on alternative 2.

**The first implementation slice: what P10 may build once the plan is approved, independent of every upstream contract.** Nothing in it posts to or relies on 1100, calls an outbox, touches P4 or P5, or grants a role. **[Corrected by §23.25: the billing row on activation needs K6, and API routes need the role matrix.]**

| # | Slice | Contents | Proven by (CI) |
|---|---|---|---|
| 1 | **The WAT functions** | `util.wat_date`, `util.wat_midnight`, no `PUBLIC`, boundary tests (§23.12) | the boundary and catalogue tests |
| 2 | **The billing schema** | tables for settings, histories, `merchant_billing`, `periods`, `charge_attempts`, prices, tiers, custom prices, approvals, `event_sequences`; constraints, immutability triggers, RLS, **no grants to any runtime role** | schema, constraint, trigger and privilege tests |
| 3 | **Prices and agent counting** | versions, tiers, custom prices, the agent window and its guard test, using `util.wat_midnight` | the price, band and window tests |
| 4 | **Dates, the run and the trial** | billing dates, the decision moment from history, the run as one idempotent function, the trial from confirmation | the date, history and concurrency tests of §23.2 |
| 5 | **The invoice lifecycle and pricing snapshots** | `open`, `paid`, `waived`, held; the transition table of §5.1 **without** the posting, restriction and enqueue steps (those are stubs that raise "not built") | the transition tests, excluding charge-dependent rows |
| 6 | **Event definitions** | the registry as data: names, versions, payload types, dedupe keys, the sequence counter; **no call to `jobs.enqueue_event`** | definition and sequence tests |
| 7 | **Exemptions, the switch and approvals** | the Super Admin functions, `switch_history`, `release_approvals`, the check that billing cannot be switched on without both approvals | the switch and exemption tests |
| 8 | **Read routes that show no balance** | the subscription and invoice reads without `walletShort` | the API tests |

**What waits** (group B of §23.15, each on a named contract): postings to 1100, sufficiency, `settle_merchant`, pay now, the sweep, reversal; the restriction migrations K1 to K7; the outbox integration; the VAT and payout accounts; any grant to a runtime role. No slice above starts before the reviewer approves this plan and the lead authorizes; nothing is authorized by this document.

**Pins.** P10 cites the generated **`docs/architecture/CROSS_PHASE_PIN_REGISTER.md`** (read at `c0cd988`, path last changed by the parent) and records here only what P10 relies on and why: P9's dependency contract (§14, the settled-share function and the three amounts), P12's plan (the eight-argument contract), P15's matrix (the rows for P10's functions) and the decisions register (§14.3). The register lists P10's own documents at their last-change commits; P10's earlier tables (§23.14, §23.15) are **superseded by the register** and are kept only as history. Each is **absent** from P10's tree except P10's own documents and the code paths in the register's P10 rows.

### 23.17 Register §15 applied (at `bfa338a`): the S5 share lock, the settled-share call chain, the billing worker's identity

**1. The S5 restriction lock (replaces §23.16's "recheck" wording; a recheck alone leaves the race).**

- **The exact row.** `tenancy.restriction_state`, **one row per merchant** (`merchant_id` primary key; `version bigint`, raised by every apply and lift; `blocked_categories text[]`, the union of the active restrictions' blocked categories). It is distinct from the per-restriction records of K1 (`tenancy.restrictions`): the records are history and detail; **the state row is the lock target and the summary**. It exists **from the moment the merchant exists** (created in the same transaction as the merchant by the signup function, backfilled by the migration for existing merchants), because an S5 operation must always have a row to lock: a missing row would let the race back in. This adds `identity.signup_merchant_owner` to K6's list (its ledger-opening change is already in `ledger_core`).
- **Who locks it, in which mode.** An **S5 money-moving operation** takes **`FOR SHARE`** on that merchant's row, **in category 23, after its own domain locks and before any outbox enqueue (27)**, reads `blocked_categories`, refuses if S5 is blocked, and **holds the share lock until its transaction commits**. **`tenancy.apply_restriction` and `lift_restriction` take the row `FOR NO KEY UPDATE`**: the register says `FOR UPDATE`; P5's rule L1 (the lock-order guard compares `FOR UPDATE` as `NKU`) makes it the same lock for this purpose, because `FOR NO KEY UPDATE` conflicts with `FOR SHARE` exactly as `FOR UPDATE` does. **Question to P5's owner:** confirm NKU, or state why `FOR UPDATE`.
- **Interaction with `assert_authority`'s lock-free read.** Unchanged: `assert_authority` and `is_category_blocked` read the state row **without a lock**. That read is the **admission check**: it turns a restricted business away early and cheaply, and it is never the permit point for money. **For an S5 operation the permit point is the moment the share lock is held**: an operation that committed before the suspension makes the suspension wait; one that starts after sees the restriction. Non-S5 operations (reads, writes that move no money) keep the lock-free read (TA-12: a request that passed may finish).
- **Ascending order, for every S5 operation.** Payments `18`, then loans `20` and investments `21` where they apply, billing `19`, **then the restriction row `23`, then the outbox `27`**. Billing's own raising of a restriction is `14, 18, 19, 23 (NKU), 27` (§23.13). Because every function acquires ascending, none of these can deadlock with another; a restriction that waits for an in-flight money move waits only on a **higher** category it does not hold.
- **The cost, stated.** A suspension **waits for the in-flight S5 operations of that one business** to commit (their transactions are short, a few statements); S5 operations that **start while the suspension holds the row wait** for it to commit (also short). S5 operations of the **same** business do not wait for each other here (shares do not conflict), and **other businesses are unaffected** (the row is per merchant). No global hot row.
- **P10's own S5 operations: none** (§23.16), so P10 supplies the lock rule and a stand-in S5 function for its tests; P9, P11 and any later S5 owner add the share-lock step to their own operations and their own test.
- **Tests (db suite, `test:concurrency`, CI on the exact head), both orders, with a stand-in S5 definer function and a barrier that stalls a transaction between steps:** (a) **S5 first:** the S5 operation holds the share lock mid-transaction, `apply_restriction` starts and **waits**, the S5 commits, the apply commits, the next S5 operation is refused, and the first operation's money movement **stands** (ledger entries asserted); (b) **suspension first:** `apply_restriction` holds the row, an S5 operation starts and **waits**, then **sees the restriction and refuses with no money moved** (no entry, no balance change asserted); (c) **lift vs S5**, both orders, with the matching outcomes; (d) `assert_authority` **does not wait** while `apply_restriction` holds the row, and returns the state as of commit; (e) **lock guard:** the S5 stand-in's footprint ends `…, 23:S, +27`; the apply and lift footprints are `23:NKU`; and (f) a **regression test that removing the share lock fails (a)** (a test that cannot fail is not a test).

**2. The settled-share call chain (one chain, one function of P10's).**

| Step | Function | Called by | Who may execute it | How the subject is known |
|---|---|---|---|---|
| 1 | `billing.pay_now(session, key)` | the API | the application role (D-07 matrix row) | the session's merchant, after `assert_authority` |
| 1' | `billing.run_pass`, `billing.sweep_pass`, `billing.warn_pass` | the billing worker | the billing worker's identity (below), these three only | iterate businesses from billing's own tables **[Withdrawn: see the function table and 23.24.]** |
| 2 | **`billing.settle_merchant(merchant, trigger)`**: **the one P10 function that calls P9's** | steps 1 and 1' | the owner path only: no login role | the merchant of the row being processed |
| 3 | **P9's settled-share function** (`payments.check_settled_share`, §23.18) | step 2 only | the owner path only: **no login role** | **the merchant taken from P10's locked `merchant_billing` row and passed as the argument; never a caller value** |

**What is locked before the calculation:** by the time step 2 calls step 3 it already holds, in order, **the four projections (category 14), the two wallet rows (18, share), the settings (19, share), the business's `merchant_billing` row (19, NKU) and its open invoices (19)**: the merchant is derived from that locked billing row, the confirmed share L cannot move (14 is held), and P9's own credit path takes the same 14 first, so a deposit cannot change P or D under the call. **Question to P9:** which lock does a *settlement-state* write take (the future "mark settled")? It must take the same category-14 or 18 lock, or the settled share is read while it changes. **Incomplete or unavailable settlement information** (the source undecided or down, a state unknown for any of the business's transactions, P9's function failing): the result is **`awaiting_settlement` or `unknown`, treated as `awaiting_settlement`: never spendable, never a suspension**. P9's function is **not a general balance query**: it answers only for a merchant its caller has locked, and only through the owner path.

**3. The billing worker's identity** **[replaced by §23.19.4: billing runs on the core-jobs runtime, database only; the text below is the earlier proposal]**. Billing's tasks are **database-only**: they need **no Paystack key, no mail credential and no storage credential**. **Request to P15 (the role matrix is P15's, with P9; nothing is assumed):** run them under the **narrowest** identity the matrix allows: **a dedicated billing role** if the matrix may hold more than two runtime identities, otherwise the **platform runtime** (which holds no provider key); **not the payments runtime**, because it holds the Paystack key and a billing fault must not sit beside it. That identity is granted `EXECUTE` on **`billing.run_pass`, `billing.sweep_pass` and `billing.warn_pass` only**, written **after** the matrix names it (D-07); the three passes are `SECURITY DEFINER` entry points (X-06's pattern) that call `billing.settle_merchant`, `run_business` and `record_fault` as the owner. **No role is named in this plan and none is granted by it.** P10's rows for P15's matrix: the three passes (above), `billing.pay_now` and `billing.reverse_charge` (application role), and the owner-path-only functions with **no** grant. **[Its `*_pass` entry points are withdrawn too: see 23.24.]**

### 23.18 Register §16 applied (at `075c59c`): the settled-share lock order

**The sentence, written the same in P9's and P10's plans:** **`billing.settle_merchant` takes its locks in ascending order: the four projections (14), the wallet rows (18), then the billing row (19), and only then calls `payments.check_settled_share`, passing the merchant from the locked billing row; P9's function re-checks that the merchant owns the wallet row it already holds `FOR SHARE`. The function is never called before both locks (18 and 19) are held.**

- **Name.** P9 names the function **`payments.check_settled_share`**; the earlier proposed name in §23.16 and §23.17 (`payments.settled_share_check`) is replaced by it. Arguments and result columns are P9's exact ones, stated in §23.19.
- **The footprint**, ascending, with the outbox last: **`14:NKU`, `18:S`, `19:S` (settings), `19:NKU` (the billing row), `19:NKU` (the invoices), [the call to `payments.check_settled_share`, which takes nothing P10 does not already hold], then `23:NKU` and `+23` where a restriction is raised or lifted, then `+15` and `+27`** (§23.13). Rev 9 §6.2 and §23.17 already acquire in this order; there is **no step in this plan that reads the settled share before 18 and 19 are held**, and the rule is now stated as a rule, not an accident of the step order.
- **The test: a call before both locks is impossible by construction.** Two parts. **(a) Structure:** `check_settled_share` is called from exactly one place, the body of `billing.settle_merchant`, **after** the statements that take the wallet and billing locks; a guard test over the function source (as the lock-order guard does for footprints) fails if the call appears before the `FOR NO KEY UPDATE` on the `merchant_billing` row or if any other function calls it. **(b) Behaviour:** called directly (as the migrator, as the API role, as the worker role) without the caller holding the wallet row, the function **refuses**, because it re-checks the wallet row it expects to hold `FOR SHARE`; the API role and the worker role are refused by privilege first. A test that the call fails when the billing row is not locked (a hand-built caller that skips it) is the negative control.

**Classification input for P11's `investments.mature_investment` (register §16.2, item 4).** A maturing investment moves money for a business's customers, so for P10's table it is **a business-effect job: category S8, `defer` while the business is restricted**, and **its transaction takes `FOR SHARE` on the merchant's `tenancy.restriction_state` row (category 23) after its category-21 locks and before any outbox enqueue (27)**, exactly the S5 rule of §23.17, because it moves money. Its footprint is P11's to state (21, then 23, then 27); P10's classification table lists it as: operation `investments.mature_investment`; category **S8**; job value **defer**; permit point: the share lock on the restriction row. Whether pure record-keeping at maturity may continue for a restricted business is, as before, the reviewer's ruling (S8's exception); P10 does not decide it. The same holds for `loans.verify_balances`, if P11 classifies it: a read-only check, S7, continue (P10's proposal, P11's classification).

### 23.19 Register §17 applied (at `dcf5a27`, and `CROSS_PHASE_INTEGRATION_PLAN.md`)

**1. `billing.settle_merchant` is an intentional S7 exception, and why.** It moves value between two ledgers, yet §23.16 lists no S5 operation of P10's. Stated plainly now: **subscription settlement is an obligation to the platform and it is how a billing restriction ends.** So it is category **S7**:

- it is **not blocked by** a restriction, and it takes **no `FOR SHARE`** on the restriction state row;
- **where it raises or lifts** a restriction it takes the row **`FOR NO KEY UPDATE`** (the register writes `FOR UPDATE`; P5's L1 makes them the same conflict with `FOR SHARE`, §23.17), in **category 23, after 19**, which **serializes it with every S5 operation**;
- **Why no share lock:** a restriction that blocked the charge that lifts it could never end. And a transaction that held `FOR SHARE` and then needed the row for update would **upgrade its own lock**, which deadlocks when two such transactions meet; the exception avoids that by never taking the share.
- **What it does not exempt:** it never moves money for a customer or a third party; it moves a business's own share to the platform, the exact amount of its own invoices, atomically.
- **Test (both race directions, plus a regression), in `test:concurrency`, CI on the exact head:** (a) an S5 stand-in holds its share lock mid-transaction; `settle_merchant`'s raise **waits**, the S5 commits (its money stands, asserted by ledger entries), the raise commits; (b) `settle_merchant`'s raise holds the row; an S5 stand-in starting then **waits, then refuses with no money moved**; (c) the same two orders for a **lift**; (d) a charge for a restricted business **is not refused** (settle runs and lifts); (e) **removing the share lock from the S5 stand-in makes (a) fail** (a test that cannot fail is not a test).

**2. P9's exact signature, everywhere.** `payments.check_settled_share(p_merchant_id uuid, p_amount_minor bigint) RETURNS TABLE (outcome text, confirmed_minor bigint, settled_minor bigint, pending_minor bigint, held_minor bigint)` (P9's dependency contract, planned, not built). **Outcomes:** `ok`, `awaiting_settlement`, `insufficient`, `unknown`. **Owner and privilege path:** P9 owns it; **no login role holds EXECUTE**; the only caller is `billing.settle_merchant` (the pay-now wrapper reaches it only through `settle_merchant`); it runs through the definer chain with the owner's rights; the merchant is the one read from the locked billing row, and P9 proves the rest. **Every earlier description in this plan (the `RETURNS text` form, the earlier names) is replaced by this one** (the two rows of §23.16 and the text of §23.18 are corrected in the same round).

**3. The money-moving operations that exist today in closed phases** (for P14 to verify against the code; read from `packages/db/test/support/lock-plan.ts`, the lock plan, at `87a2aaf`; **each change is a forward migration to a function the closed phase owns**, written by the lane that is assigned it, and **P10 does not edit them in its own migration** unless the lead assigns it, as with K1 to K6): **[Replaced by §23.20, which lists P14's eleven function for function; this table omitted `payments.resolve_unmatched`.]**

| Function | Owner | What it moves | Today's planned footprint | With the share lock | Proposed class |
|---|---|---|---|---|---|
| `savings.record_collection` | P8 | a collection (cash, or a Live-wallet collection from the customer to the business) | `2:S, A3:NKU, 14:NKU, 16:S, 17:S, +15, +17` | `…, 17:S, 23:S, +15, +17` | S5 (strict, by the Live-wallet source) |
| `savings.cancel_collection` | P8 | a reversal of a collection | `2:S, A3:NKU, 7:S, 8:S, 14:NKU, 17:NKU, +15` | `…, 17:NKU, 23:S, +15` | S5 |
| `savings.approve_remittance` | P8 | a cash remittance posting | `2:S, A3:NKU, 7:S, 8:S, 14:NKU, 17:NKU, 17:NKU, +17, +15, +17, +15` | `…, 17:NKU, 17:NKU, 23:S, +17, +15, +17, +15` | S5 (strict) |
| `savings.move_savings` | P8 | **withdrawals** to cash or to a loan, and moves into target savings | `2:S, A3:NKU, 7:S, 8:S, 14:NKU, +15, +17` | `…, 14:NKU, 23:S, +15, +17` | S5 |
| `ledger.post_manual_entry`, `ledger.reverse_entry` | P6 | a manual entry or reversal, which may debit 1100 | `2:S, A3:NKU, 7:S, 12:NKU, 14:NKU, +15` | `…, 14:NKU, 23:S, +15` | **S5 candidate**: the reviewer and P6 classify (a staff correction may need to continue) |
| `payments.classify_receipt` | P9 | reclassifies received money from the holding account to the business's own accounts | `2:S, A3:NKU, 7:S, 14:NKU, 18:NKU, +15` | `…, 18:NKU, 23:S, +15` | S5 candidate (P9 and the reviewer) |
| `payments.create_order`, `payments.record_order` | P9 | **payout** orders and their completion; **off** (P9-22) | `+18`; `14:NKU, 18:NKU, +15` | `…, 18:NKU, 23:S, …` when payouts are enabled | S5, when enabled |
| `payments.record_event` | P9 | an inbound credit | `14:NKU, 18:NKU, 18:W, +15, +18` | none | **S6, continue**: money arriving is never blocked |
| `billing.settle_merchant` | **P10** | the subscription charge | `14:NKU, 18:S, 19:S, 19:NKU, 19:NKU, [23:NKU only to raise or lift], +15, +27` | none: **S7 exception**, above | S7 |

The customer and tenancy functions of P7 (customers, assignments, invitations) post nothing. **Not listed because they do not exist yet:** loans disbursement and repayment, investments (P11). **P14 is asked to verify this list against the code** and to find any function that posts to the ledger and is missing from it (the ledger's `post_*_locked` callers are the net).

**4. Runtimes (register §17.2).** Billing **does not run on the Paystack runtime**: its tasks need no Paystack credential, and a billing fault must not share that boundary. P10 **adopts the three runtimes**: **payments** (Paystack only), **platform** (the relay, mail and storage), and **core jobs (database only)**. **P10's duties on core jobs:** `billing.run_pass`, `billing.sweep_pass` (including the hourly hold retries), `billing.warn_pass` (daily) and the hourly `billing.verify_charges`. P11's maturity and loan verification, retention purges and KYC scheduling run there too (their lanes' tables). The relay and mail runtime **cannot start a financial scheduled task**. §23.17's alternative ("a dedicated billing role, otherwise the platform runtime") is **replaced** by core jobs; P9's dependency contract still lets `alphakolect_worker` run billing passes, which P10 does **not** accept, and asks P9 to correct. **The role name is P15's matrix's to give; none is granted by this plan.** **[The pass functions named here are replaced by the listings and per-business entry points of 23.24.]**

**5. Open and unchanged.** P9's **settlement source**, the **reporting-lag item T**, and the **late-reversal accounting** stay open; **reverse and reopen is P10's recommendation, never a decision**, and nothing is built on it; P6's non-negative rule stays visible; the planning default is alternative 3.

**6. The WAT functions are wave 0.** The integration plan puts `util.wat_date` and `util.wat_midnight` in **wave 0, shared foundations**: small, independent, reviewed alone, and **P10's step 0a is the first migration of the whole programme that others depend on** (P9's deposit date, P10, P11, P12). Nothing else of P10's precedes it; P11 and P12 write none of their own.

**7. What P4 and P5 approve in the S5 lock (added to the K table).**

| # | Change | Owner phase | What they must approve |
|---|---|---|---|
| K7 | the S5 share-lock rule | P5, with P4 | `FOR SHARE` on the per-merchant `tenancy.restriction_state` row (category 23), after the operation's own locks and before the outbox (27); `apply_restriction` and `lift_restriction` `FOR NO KEY UPDATE` on the same row; that a suspension **waits for in-flight money moves of that one business**; that the admission check stays lock-free |
| K8 | the **settlement exception** | P5, with P4 | that `settle_merchant` is S7: blocked by no restriction, no share lock, and `FOR NO KEY UPDATE` on the row only where it raises or lifts |
| K9 | the **forward migrations adding `23:S` to existing S5 functions** (table above) | P8, P6 and P9 | one small migration per owner, extending each function's footprint in `lock-plan.ts` and its tests; none loosens an existing test | **[DEFERRED by the reviewer (register §19.2) until the S5 list is corrected (§23.21) and verified by P14.]**

### 23.20 P14's eleven (EXECUTABLE_TESTS §8.6, problems log P-30): the S5 table, function for function **[the classifications are re-derived and replaced by §23.21; the function list and the reconciliation note stand]**

P14 derived **eleven** definer functions on `main` that call the ledger's posting core or start a payment order (P14's `feat/p14-validation`, `docs/validation/EXECUTABLE_TESTS.md` §8.6). **This table replaces §23.19's table**, which listed ten of them in seven rows. I also searched the migrations in P10's tree myself for definer functions whose bodies call `post_template`, `post_entry`, `post_reversal` (or their `_locked` forms) or insert a payment order: the set is the same eleven, plus the posting core itself and `ledger.create_account`, `ledger.open_subaccount`, `payments.request_platform_wallet` (text matches that move no money, as P14 also found), and **`billing.settle_merchant`**, which is P10's and not on `main`. P14 verifies this table against the code; **a catalogue-driven test (P14's SC-1) is the authority, not this list.**

| # | Function | Owner | What it does | Class | Reason | Footprint today (`lock-plan.ts`) | Where `23:S` goes |
|---|---|---|---|---|---|---|---|
| 1 | `savings.record_collection` | P8 | records a collection; a Live-wallet collection moves the customer's wallet share to the business's | **S5** | customer-visible money movement initiated by the business (strict, by its Live-wallet source) | `2:S, A3:NKU, 14:NKU, 16:S, 17:S, +15, +17` | after `17:S`, before `+15` |
| 2 | `savings.cancel_collection` | P8 | reverses a collection | **S5** | moves the customer's recorded money back | `2:S, A3:NKU, 7:S, 8:S, 14:NKU, 17:NKU, +15` | after `17:NKU`, before `+15` |
| 3 | `savings.approve_remittance` | P8 | confirms cash and credits the customer's savings, fees posted | **S5** | the customer's balance changes by the business's act | `2:S, A3:NKU, 7:S, 8:S, 14:NKU, 17:NKU, 17:NKU, +17, +15, +17, +15` | after the second `17:NKU`, before the first `+17` |
| 4 | `savings.move_savings` | P8 | withdrawals (to cash or a loan) and moves into target savings | **S5** | the clearest case: the customer's money, moved by the business | `2:S, A3:NKU, 7:S, 8:S, 14:NKU, +15, +17` | after `14:NKU`, before `+15` |
| 5 | `ledger.post_manual_entry` | P6 | a manual journal entry by business staff | **S5 by default** | it can debit or credit the wallet account (1100). **Becomes S4** if P6 rules that a manual entry may not touch 1100 or any account that mirrors a wallet; P6 and the reviewer decide | `2:S, A3:NKU, 7:S, 12:NKU, 14:NKU, +15` | after `14:NKU`, before `+15` |
| 6 | `ledger.reverse_entry` | P6 | reverses any entry | **S5 by default** | the same: it can reverse a wallet movement. S4 on the same condition as #5 | `2:S, A3:NKU, 7:S, 12:NKU, 14:NKU, +15` | after `14:NKU`, before `+15` |
| 7 | `payments.create_order` | P9 | creates a **payout** order (off, P9-22) | **S5** (when payouts are enabled) | starts money leaving the business | `+18` (P9 plans `18` then `22`) | before `+18` |
| 8 | `payments.record_order` | P9 | records the result of an order the provider already acted on, and posts it | **S7** (continue) | **a fact already true at the provider**; blocking it would leave the books wrong. Only the *start* of a payout (#7) is the business's act. **Flagged to P9 and the reviewer** | `14:NKU, 18:NKU, +15` | none |
| 9 | `payments.record_event` | P9 | credits an inbound provider deposit (the worker) | **S6** (continue; no restriction applies) | money arriving is never blocked: the business must be able to pay | `14:NKU, 18:NKU, 18:W, +15, +18` | none |
| 10 | `payments.classify_receipt` | P9 | classifies received money: moves it from the holding account to the business's own accounts | **S4** | a business write among its own accounts; **1100 is untouched** (P9), so it moves no spendable share; refused for a restricted business by the ordinary admission check | `2:S, A3:NKU, 7:S, 14:NKU, 18:NKU, +15` | none |
| 11 | `payments.resolve_unmatched` | P9 | a platform person resolves money that arrived for no known wallet and credits it | **S9** (platform; not affected) | a platform operation; it credits **inbound** money and must still work for a restricted business | `A1:S, 14:NKU, 18:NKU, +15, +18` | none |
| (P10) | `billing.settle_merchant` | P10 | the subscription charge; not on `main` | **S7** (intentional exception, §23.19) | an obligation to the platform; how a restriction ends | `14:NKU, 18:S, 19:S, 19:NKU, 19:NKU, [23:NKU only to raise or lift], +15, +27` | none: `FOR NO KEY UPDATE` only where it raises or lifts |

**Classes, in the register's vocabulary.** The order named S4, S5, S7 and S8; two rows are `S6` (inbound money, continue) and `S9` (platform operation) because those are the classes of `SUSPENSION_SEMANTICS.md` §4 that say "continue" and "not affected"; both mean the restriction does not stop them. **S8 applies to none of the eleven**: they are not scheduled business-effect jobs.

**Reconciliation note, P14's list against P10's earlier one.**

| | Function | Note |
|---|---|---|
| In P14's list, **missing from P10's §23.19** | `payments.resolve_unmatched` | **P10 omitted it** (it appears in the lock plan; P10 had read it as a platform operation and did not list it). Now row 11, S9 |
| In P10's §23.19, **not in P14's** | `billing.settle_merchant` | P10's own; not on `main`; it will be a twelfth row for the catalogue test once built. P14's SC-5 already states it |
| Counted differently | `payments.create_order` and `payments.record_order` | P10's earlier table folded them into one "payouts" row; P14 lists two. Two rows now (#7 S5, #8 S7) |
| Counted differently | `ledger.post_manual_entry` and `ledger.reverse_entry` | folded into one earlier row; two now (#5, #6) |

**Result:** P10's table now has **eleven rows plus P10's own**, function for function the same set as P14's. **The change to each S5 row is a forward migration of its owner** (P8 rows 1 to 4, P6 rows 5 and 6, P9 row 7), adding the share-lock step and its test; none is made in P10's migration unless the lead assigns it. Of the eleven, **seven are S5** (two of them by default pending P6's ruling), one S4, one S7, one S6, one S9.

### 23.21 The fifth verdict applied (register §19 at `274db89`): the classifications re-derived from the function bodies

The reviewer read the P8 SQL and did not accept all eleven. **Every classification below is re-derived from the function body** (migration `20261027000300_savings_review` for P8, `20261028000200_payments_functions` for P9, `20261023000300_ledger_commands_and_reads` for P6, read at P10's tree), with the evidence stated. **This table replaces §23.20's.**

**Two rules, kept apart (the reviewer's point).** **(A) Who may do what while restricted** is decided by the **audience and the owner's Q13 answer**, and by the operation's category for the audiences Q13 allows: **an agent may only sign in and out and read its session; the owner and staff may use S1, S2 and the suspension notice (S11a).** So an agent's `record_collection` is **refused under a billing restriction whatever its label**, and so is every staff write that Q13 does not list. **(B) The lock** (`FOR SHARE` on the restriction state row, category 23) is taken **only by an operation that moves a customer's or the business's spendable share**, so that a suspension cannot commit between its admission and its money move. **The category label decides only (B).** A label with no lock never means the operation is allowed for a restricted business.

**Sub-labels added to S6, to reconcile `record_event` and `classify_receipt` by meaning** (`SUSPENSION_SEMANTICS.md` §4 is amended to match): **S6a, provider-side ingestion** (money arriving from outside: the credit and the receipt row it creates): **continue**, never blocked; **S6b, business-side bookkeeping of money already received** (an agent or staff recording cash that is already in hand): **no lock, because no spendable share moves**; admission by rule (A): refused while restricted unless the owner allows (P11's cash-repayment question and its form).

| # | Function | Evidence from the body (template, accounts, caller) | Class | Lock (B) | Admission under a billing restriction (A) |
|---|---|---|---|---|---|
| 1 | `savings.record_collection` (P8) | Caller: an **agent session** (`validate_session … audience = 'agent'`, an active agent membership). Posts `collection.cash_recorded`: **Dr 1210 cash with the agent / Cr 2190 collections awaiting confirmation**. **No 1100, no customer account (2100), no wallet movement.** (The wallet-funded template `collection.live`, Dr 1100 / Cr 2100, is **not used by any P8 function**; if a later phase uses it, that function is classified then.) | **S6b** (an agent records cash it already holds) | **none** | **refused**: an agent is refused entirely (Q13), whatever the label |
| 2 | `savings.cancel_collection` (P8) | Caller: owner or staff with `merchant.remittances.approve`. Allowed only when the collection's status is `recorded` (**before approval**: any other status returns `invalid_status`). Reverses the recorded entry with `post_reversal_locked` (**Dr 2190 / Cr 1210** back). **Nothing reaches a customer or 1100.** | **S4** (a business correction of a pending record) | **none**: a correction is not S5 merely because it posts a reversal | refused (a staff write Q13 does not list) |
| 3 | `savings.approve_remittance` (P8) | Caller: owner or staff with `merchant.remittances.approve`. Posts, per collection, `collection.cash_confirmed`: **Dr 1200 cash at office / Cr 1210 agent cash / Dr 2190 / Cr 2100 (the customer's savings)**, and the fee templates (**Dr 2100 / Cr 4100 or 4110**). | **S5** | **`23:S`** | refused |
| 4 | `savings.move_savings` (P8) | Caller: owner or staff with `merchant.withdrawals.create`. Posts `withdrawal.savings_cash` (**Dr 2100 / Cr 1200**), `withdrawal.target_cash` (**Dr 2110 / Cr 1200**) or `savings.to_target` (**Dr 2100 / Cr 2110**). The loan templates (`withdrawal.*_to_loan`) are not used in P8. | **S5** (accepted) | **`23:S`** | refused |
| 5 | `ledger.post_manual_entry` (P6) | A staff-posted journal entry over any active account; may touch 1100 | **S5**, conservative **pending P6** (S4 if P6 forbids a manual entry on 1100 and on any account that mirrors a wallet) | **`23:S`** | refused |
| 6 | `ledger.reverse_entry` (P6) | Reverses any entry, wallet movements included | **S5**, conservative pending P6 | **`23:S`** | refused |
| 7 | `payments.create_order` (P9) | Creates a **payout** order against a wallet; off (P9-22) | **S5 when payouts are enabled** | **`23:S`** | refused |
| 8 | `payments.record_order` (P9) | Records and posts the result of an order the provider has already acted on | **S7** (accepted) | none | not a business request (a worker) |
| 9 | `payments.record_event` (P9) | Credits an inbound provider deposit and creates the receipt row | **S6a**, continue (accepted) | none | never blocked **[At `ff472ea` it takes gross, fee and credit; footprint unchanged (§23.22).]** |
| 10 | `payments.classify_receipt` (P9) | Caller: a business actor with `merchant.wallet.classify`. Posts **Dr 2290 (money received, to classify) / Cr the business's own chosen account**; the function **refuses 1100 and 2290 as the target** (`v_account.code IN ('1100', '2290')`). **1100 is explicitly untouched.** | **S4** (a **merchant classification** among its own accounts; **not** the S6a ingestion of the receipt, which `record_event` did). §4's earlier "receipts" example meant the ingested receipt row, now S6a | **none**: it moves no spendable share | refused |
| 11 | `payments.resolve_unmatched` (P9) | Caller: platform staff; credits money that arrived for no known wallet | **S9** (accepted) | none | not affected |
| (P10) | `billing.settle_merchant` | The subscription charge | **S7** (accepted; §23.19) | `23:NKU` only where it raises or lifts | not blocked |

**Counts after re-derivation:** **S5: five** (rows 3, 4, 5, 6, 7; rows 5 to 7 conservative or conditional); S4: two (rows 2 and 10); S6a: one; S6b: one; S7: one (row 8) plus P10's; S9: one. Rows 1 and 2 **leave the S5 list**; their reasons are the evidence above, not the presence of a reversal.

**K1 to K9, with the reviewer's positions (domain owners still approve).**

| # | Change | Reviewer's position |
|---|---|---|
| K1 | the restriction records table and the per-merchant state row (P4) | **accept in principle** (ownership, lifecycle, RLS, backfill) |
| K2 | `tenancy.apply_restriction` | **accept in principle** (a definer-only issuing-authority path, no caller-supplied authority) |
| K3 | `tenancy.lift_restriction` | **accept in principle** (the same) |
| K4 | `assert_authority` returns `restricted` (P5) | **accept** (same signature, outcomes and precedence kept, all call sites tested) |
| K5 | the permission catalog's operation category (P5) | **accept** (unclassified permissions fail closed) |
| K6 | `verify_email`, `set_merchant_status`, `signup_merchant_owner` extended (P3, P4) | **in principle** (P3 and P4 approve) |
| K7 | the S5 share-lock rule | **in principle once the S5 list is corrected** (this section), **both race directions are tested, and P-25 is resolved** |
| K8 | the settlement exception | **accept** |
| K9 | forward migrations adding `23:S` to existing S5 functions | **DEFERRED** until this list is correct and P14 has verified it. **Rows 3, 4, 5, 6 and 7 are the only candidates** |

**P-30 inputs for P14** (the classification register is correct only when its code-derived test checks it): per function, **the template code, the accounts it debits and credits, the caller's audience and permission, and whether it touches 1100 or a customer account**: all in the table above. **P14's SC-1 (every posting or order-creating definer function has a class) and SC-2 (every S5 function blocks on the restriction row) run against rows 3 to 7 and the P10 function; SC-6's sabotage runs against `move_savings`.** P-30 stays open until P14 verifies this table against the code.

**Merchant derivation.** The earlier text in §23.16 that called the merchant derivation an unresolved difference with P9 is **removed**: P9's later contract agrees that a definer function passes the merchant it has locked.

### 23.22 P9 at `ff472ea` (Option B): pins and statements about P9's payments functions

P9 reports PR #13 green at `ff472ea` with Option B implemented. **P9's code has moved for the first time since `7a80448`**, so every earlier statement in this plan that "P9's code is unchanged since `7a80448`" held only up to `ff472ea`. Read at `ff472ea` with `git show` and `git diff 7a80448..ff472ea`. **P10's branch does not contain it** (`git rev-list --count HEAD..ff472ea` gave 179 commits when read); the branch structure is not changed and nothing is rebased. **[Corrected by §23.23: a CI run on PR #14 tests the merge of the head into P9's branch head, so run `47024126680` did run with Option B; only P10's branch itself is without it.]**

**What changed in P9's payments functions** (migration `20261130000100_payments_gross_and_fee`):

| Object | At `7a80448` | At `ff472ea` |
|---|---|---|
| `payments.provider_transactions` | `amount_minor` only | adds `gross_amount_minor` and `provider_fee_minor`; older rows keep them null; **no `amount = gross - fee` constraint**; `amount_minor` keeps its meaning, what the books credit |
| `payments.reconciliation_findings` | one shared event finding | adds `provider_event_id`, `event_key`, `reason`: one open finding per event |
| `payments.record_event` | `(uuid, uuid, boolean, text, text, bigint, text, text, timestamptz, integer)` | `(p_event_id uuid, p_lease_token uuid, p_found boolean, p_provider_tx_id text, p_account_number text, p_gross_amount_minor bigint, p_provider_fee_minor bigint, p_amount_minor bigint, p_currency text, p_status text, p_occurred_at timestamptz, p_max_attempts integer)`; unusable figures are refused without raising. Planned footprint unchanged (`14:NKU, 18:NKU, 18:W, +15, +18`). EXECUTE: `alphakolect_worker` |
| `payments.record_finding` | `(text, uuid, bigint, bigint)` | `(p_scope text, p_wallet_id uuid, p_provider_minor bigint, p_books_minor bigint, p_event_id uuid DEFAULT NULL, p_reason text DEFAULT NULL)`; the reconciler still calls it with four. EXECUTE: `alphakolect_worker` |
| `payments.refuse_event` | did not exist | **new** `(p_event_id uuid, p_lease_token uuid, p_reason text)`: an event whose answer cannot be recorded stays pending, backs off, and opens or updates its finding. Planned footprint `18:NKU, 18:W, +18`. EXECUTE: `alphakolect_worker` |
| The worker (`worker-tasks.ts`) | credited the amount less a fee that could default to zero | credits only with a stated, usable fee; a refused answer goes to `refuse_event`; one unrecordable event no longer stops the pass |

**The impact assessment of §15.3, item by item:**

1. **`payments.live_wallets`:** unchanged. P10's wallet precondition stands.
2. **The reconciler:** the pooled comparison in `reconcile()` is not changed by the diff (it sits at about lines 332 to 366 of `worker-tasks.ts` at `ff472ea`; this plan's "lines 310 to 318" is the `7a80448` position). AC-9's sum test stands.
3. **The deposit fee (§1, C9):** gross and fee are now recorded beside the net; **netting remains a provisional policy, not a confirmed Paystack rule**, an explicit zero fee is refused until Paystack confirms, and who bears the fee is not established. `amount_minor`, and so business 1100, keeps its meaning: L is unaffected. §11.2's payout design is untouched.
4. **The worker harness:** `worker.ts` and `worker-loop.ts` are unchanged.
5. **`current_date` (§1, C8):** `record_event` still posts with `current_date`; the WAT date for a deposit is decided (register §16.1, §17.1) and not yet in this code.
6. **Ledger and lock plan:** one new function, `refuse_event`, in category 18; no new category; **no footprint of §7 or §23 changes**.

**The settled-share function does not exist at `ff472ea`:** `payments.check_settled_share` is still planned, so the charge stays gated (§23.15, §23.19).

**The S5 classification (§23.21):** P10 calls none of `record_event`, `record_finding` or `refuse_event`. `record_event` stays **S6a**. `refuse_event` **posts nothing and creates no order**, so it is outside P14's posting-or-order set and takes no restriction lock; like all provider-side ingestion it continues for a restricted business.

**Refreshed pins** (`git log -1 --format=%H ff472ea -- <path>`); they replace the P9 rows of §15.1, §23.14 and §23.15:

| Path (on `feat/p9-paystack`) | Last-change commit | In P10's tree at this content | Class |
|---|---|---|---|
| `packages/db/prisma/migrations/20261130000100_payments_gross_and_fee` | `3c34f501147cdb2505a4b75cf56962f3774989e3` | **absent** | (a): P10 calls nothing in it |
| `packages/db/prisma/migrations/20261028000100_payments_core` (`live_wallets`) | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | present | (b) |
| `apps/api/src/modules/payments/worker-tasks.ts` | `c29784a7447bf57f7be8afc78d05ec1e5610e50f` | **an older version** | (b) for the pooled comparison; to be integrated before the build |
| `apps/api/src/worker.ts` | `0c39db468316c73a9b5b92c548d8718b72770b71` | present, unchanged | (b) |
| `apps/api/src/modules/payments/worker-loop.ts` | `dd7c23d498b4e67d0252edb0b965feb996327140` | present, unchanged | (b) |
| `packages/db/test/support/lock-plan.ts` | `3c34f501147cdb2505a4b75cf56962f3774989e3` | **an older version** (lacks `refuse_event`) | (b); to be integrated before the build |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `becd9c44de762e4e1ecca7c3d342611ff2f8ff98` | **absent** | (a) |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `b77d8e5149e2d95fbd871ef2db92a7051a9bda8c` | an older version | (a) |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `5eabaa46bd1247e12aeeacdcef1b51d8d790ccc9` | **absent** | (a) |

P10 did **not** re-read the full text of the three P9 documents at these commits for this update; it read P9's code diff and migration. **Integration before any build:** P10's branch needs P9's `ff472ea` (or the commit the reviewer names) by merge or by retargeting after P9 merges; the parent and the reviewer decide which and when.

### 23.23 What the CI runs on PR #14 test, and how P10's base takes accepted Option B

**A correction to my own record.** §23.22 said a green run on PR #14 tests P10's older payments code and says nothing about Option B. **That was wrong.** CI on a pull request checks out **the merge of the head into the base branch's head at that moment**. Run `47024126680` on head `a750de6` tested **merge `cdbee09`: `a750de6` into P9's `ff472ea`**, so it **ran with Option B**: db 49 files, 938 tests (including `payments-gross-fee.test.ts`, 24 tests); API all 66 files, 2208 passed, 3 skipped **[V: the run's log]**. **P10's branch itself still descends from `7a80448`** and does not contain Option B. The same holds for earlier runs: `47019141939` (the F-11 failure on `938b8c5`) tested merge `d054fb9` into P9's `274db89`, before Option B (db 914 tests); `46502363755` on `2ec391e` tested merge `6c02ffa` into `f654202`. A run's result belongs to its merge commit; a moving base is **not** a pin.

**How P10's base takes accepted Option B, before any implementation** (integration plan §3, `CROSS_PHASE_INTEGRATION_PLAN.md` last changed at `e4d89678d1380162dcd75538e5f05a313c172c8c`; **no branch restructuring now**):

1. **Now:** nothing moves. P10 cites Option B at `ff472ea` as planning-only (§23.22).
2. **When the reviewer accepts Option B at a named commit,** and before the first P10 implementation step that needs payments code (any group-B step of §23.15): the parent chooses one of the two ways the integration plan allows, and P10 does not choose for itself. **(a)** the parent-owned integration branch of D-11, created at the start of wave 1 from `main`, merges P9's accepted commit and then P10's reviewed slices; or **(b)** if the parent asks, **one forward merge of the accepted commit** (that SHA, not the branch head) into `feat/p10-billing-paystack`, recorded in a commit that names it; no rebase, no change of PR base. P10's recommendation is **(a)**.
3. **P10 step 0a (the WAT functions) needs no payments code** and does not wait.
4. **Migration order:** every P10 migration is dated after `20261130000100_payments_gross_and_fee`, and a clean install applies P9's first.

**What P10 verifies after taking it, on the exact commit, in CI:**

| Check | Expected |
|---|---|
| `payments.record_event` | `(uuid, uuid, boolean, text, text, bigint, bigint, bigint, text, text, timestamptz, integer)`; `alphakolect_worker` may execute; `PUBLIC` may not |
| `payments.record_finding` | `(text, uuid, bigint, bigint, uuid DEFAULT NULL, text DEFAULT NULL)`; the same grants; the reconciler's four-argument call still works |
| `payments.refuse_event` | `(uuid, uuid, text)`; the same grants |
| Lock plan | `record_event` `14:NKU, 18:NKU, 18:W, +15, +18`; `record_finding` `18:W, +18`; `refuse_event` `18:NKU, 18:W, +18` |
| Effect on P10's footprints | **none expected.** P10 calls none of the three. A charge and a deposit meet only on the 1100 projection (14, sorted in both) and then ascend (18, 19 for P10; 18 for P9). `refuse_event` takes no projection |
| Columns | `gross_amount_minor`, `provider_fee_minor` nullable; P10 reads neither; `amount_minor` still what the books credit, so L is unchanged |
| The reconciler's sum | AC-9's test passes on the merged tree |
| Settled share | `payments.check_settled_share` still absent: the charge stays gated |
| Whole suite | at least the counts observed on `cdbee09` (db 938; API 2208 passed, 3 skipped), with no test removed or loosened |

### 23.24 P15's billing rows at `2375fe1`, and a design error of mine they exposed

**The error.** My function table (§23.20's companion, `P10_BILLING_FUNCTION_TABLE.md` at `2ec391e`) had `run_pass`, `sweep_pass`, `retry_held_pass` and `warn_pass` as single database functions that loop over businesses. **A database function is one transaction.** Such a pass would hold many businesses' locks at once, take category 14 for the next business while holding 19 for the last (breaking ascending order, so it can deadlock), and lose every business's charge if one failed: contrary to §5.4, §6.2 and §23.2, which say one transaction per business. **Corrected:** the loop is in the **worker process**. The database offers **read-only candidate listings** and **per-business entry points**, and each call is its own transaction. The four `*_pass` functions are **withdrawn**.

**A second correction.** A fault was to be recorded "in a second transaction by the caller", which would have required a runtime grant on `record_fault`. Instead, `settle_due` and `pay_now` run `settle_merchant` inside a **sub-transaction** (a `BEGIN … EXCEPTION` block): the failed charge rolls back, releasing the locks it took, and `record_fault` then runs in the same transaction, ascending (19 only). `record_fault` is **owner path only**. A cancelled statement or a lock timeout is not caught as a fault: it is `busy` (§6.6). The lock-analyser spike (§16 step 4) covers this block.

**The corrected table is `P10_BILLING_FUNCTION_TABLE.md`** (rewritten in this round), with signature, owner, security context, caller, runtime, grant path and lock footprint on every row.

**P15's rows B1 to B9 against it** (P15 read P10 at `87a2aaf` and `29958ec`, before the function table existed):

| P15 row | P15 says | The answer |
|---|---|---|
| B1 `settle_merchant` | types MISSING; EXECUTE to core jobs | full signature (row 10); **no runtime EXECUTE: owner path only.** Core jobs calls **`billing.settle_due`** (row 6) instead |
| B2 `record_fault` | signature MISSING; core jobs | full signature (row 11); **owner path only** |
| B3 `run_business` | signature MISSING; "run, sweep, 7-day warning" | full signature (row 2); it issues invoices only; the warning is B4 |
| B4 `warn_upcoming` | signature MISSING | full signature (row 7) |
| B5 the hold retry | **name MISSING** | **`billing.held_retry_candidates(p_limit integer)`** (row 4) listing, then **`billing.settle_due(merchant, 'retry')`** (row 6) |
| B6 `verify_charges` | owner and security MISSING; read-only | full row 8; **it writes findings** to `billing.charge_findings` (once per cause), so it is not read-only |
| B7 `pay_now` | types MISSING; footprint ends `+15` | full signature (row 13); footprint includes `[23:NKU, +23]` and `+27` |
| B8 switch and exemptions | signatures MISSING; footprint `+19, +27` for all | rows 16, 18: `set_enabled` emits no event, so no `+27` |
| B9 `reverse_charge` | types MISSING | full signature (row 14), with the fingerprint every idempotent command takes |
| **Not in P15 at all** | | the four candidate listings (rows 1, 3, 4, 5), `settle_due` (row 6), `release_hold` (15), `record_release_approval` (17), the price functions (19), and every read (20 to 24) |

**Consequences for P15's text:** core jobs holds EXECUTE on **rows 1 to 8 only**; the check that rejects "any B function beyond B1 to B6" must use that list. **P10 withdraws its earlier request that five passes be rows of P12's `jobs.task_catalog`:** billing's loop is the core-jobs worker's own, one transaction per business; if P12's scheduler is to trigger it, it triggers the worker's loop, never a looping database function (**question for P12 and P15**). P15's §4A.4 can mark P10's item present once it has re-read the table at its new commit.

### 23.25 What can be implemented first, once the plan is approved, without P9-35, owner forms or K approvals

This **corrects §23.16's slice table**, which included items that need K6 or a grant.

| # | Can be built and tested | Limits | Needs only |
|---|---|---|---|
| F1 | **`util.wat_date`, `util.wat_midnight`** and their boundary and catalogue tests (step 0a, wave 0) | none | plan approval and the lead's authorization |
| F2 | **The `billing` schema:** tables, constraints, immutability triggers, row-level security, **no grant to any runtime role** | the VAT account waits for P6 | F1 |
| F3 | **Prices:** versions, tiers, custom prices, the price seed and its database checks, called as the migrator | no API route | F2 |
| F4 | **Agent counting** over a window, and the guard test that keeps the evidence | reads existing rows only | F1, F2 |
| F5 | **Billing dates and `run_business`:** the anchor rules, the decision moment from billing's own histories, one row per business and date, **against test fixtures**; the event enqueue is **not** called | billing rows are inserted by tests: **creating them on activation and recording lifecycle history change P3 and P4 functions (K6)** | F2 to F4 |
| F6 | **The invoice lifecycle and pricing snapshots:** `open`, `paid`, `waived`, held, the transitions that need no posting, restriction or enqueue | posting, restriction and enqueue steps are stubs that raise | F5 |
| F7 | **Event definitions** and the sequence table, as data | no call to `jobs.enqueue_event` | F2 |
| F8 | **The switch, approvals and exemption functions,** called as the migrator: refusals without the VAT treatment or either approval | **no API route and no new permission grant** until the role matrix is approved (D-07); no enqueue; the active-platform-wallet check reads P9's table as it stands in the base | F2, F6 |

**Not in the first slices:** the billing row on activation and lifecycle history (**K6**); any API route or runtime grant (**the role matrix**); the suspension mechanism (**K1 to K5, K7, K8**); any posting to or reliance on 1100, the charge, pay now, the sweep, reversal and `walletShort` (**P9-35 and `check_settled_share`**); the outbox (**P12**); the VAT split and payout accounts (**P6**). **Owner forms:** none of F1 to F8 depends on H1 to H7, J1 or P11's form. **Evidence limit:** F5, F6 and F8 pin lock footprints in `lock-plan.ts`, but **the lock-order guard is not reliable evidence until P-25 is resolved or accepted**.

### 23.26 P15's §4A.7 at `2aa8a17` was read from the withdrawn table: the mapping to use

P15 has replaced its billing rows with P10's table **as it stood at `53833ac`** (`P15_ROLE_RUNTIME_MATRIX.md`, last change `2aa8a170411b294218964ad8128674860f185c7c`). That version holds the looping `*_pass` functions that §23.24 withdraws as a design error. **The table to use is `P10_BILLING_FUNCTION_TABLE.md`, last change `87023afb1847ca727476e0b88d38869c054d60f8`.**

| P15 row | Now | P10 table row | Principal |
|---|---|---|---|
| B1 `run_pass` | **withdrawn**; replaced by `due_businesses` (listing) and a direct call of `run_business` per business | 1, 2 | `alphakolect_core_jobs` on both |
| B2 `run_business` (owner path only) | **changes to a core-jobs grant**: the worker calls it | 2 | `alphakolect_core_jobs` |
| B3 `sweep_pass` | **withdrawn**; `sweep_candidates` and `settle_due(m, 'sweep')` | 3, 6 | `alphakolect_core_jobs` |
| B4 `retry_held_pass` | **withdrawn**; `held_retry_candidates` and `settle_due(m, 'retry')` | 4, 6 | `alphakolect_core_jobs` |
| B5 `settle_merchant` | unchanged: **owner path only** | 10 | no login role |
| B6 `pay_now` | gains `p_fingerprint text` | 13 | `alphakolect_app` |
| B7 `record_fault` | owner path only; called by `settle_due` and `pay_now` after a sub-transaction rolls back, not by a runtime caller | 11 | no login role |
| B8 `warn_pass` | **withdrawn**; `warn_candidates` and `warn_upcoming` | 5, 7 | `alphakolect_core_jobs` |
| B9 `warn_upcoming` (owner path only) | **changes to a core-jobs grant** | 7 | `alphakolect_core_jobs` |
| B10 `check_settled_share` | unchanged | (P9's) | no login role |
| B11 `verify_charges` | returns `integer`; **writes findings** (`+19`); not read-only | 8 | `alphakolect_core_jobs` |
| B12 `reverse_charge` | gains `p_fingerprint text` | 14 | `alphakolect_app` |
| B13 to B17 | as in the table (rows 15 to 19); `set_exemption`'s `23` and `27` only when it lifts a restriction | 15 to 19 | `alphakolect_app` |
| B18, B19 | **the columns and arguments P15 marks MISSING are stated** | 20 to 24 | `alphakolect_app` |
| (new) | `post_invoice_locked` | 9 | no login role |

**So `alphakolect_core_jobs` holds EXECUTE on exactly eight billing functions** (table rows 1 to 8) and on no other.

**P15's two conflicts.**
1. **Who executes `settle_merchant`:** **no login role.** The core-jobs worker executes **`settle_due`**, which accepts only `run`, `sweep` and `retry` and calls `settle_merchant` as the owner. P9's contract wording that the core-jobs role calls `settle_merchant` should say `settle_due` (**request to P9**).
2. **How core jobs reaches its functions:** **directly, from its own worker loop,** each call its own transaction. They are **not** called by `jobs.run_scheduled_task` and **need no row in P12's `jobs.task_catalog`**; P10's earlier request to list five tasks is withdrawn (§23.24). If P12 or P15 prefer the scheduler to trigger billing, it must trigger the worker loop; a database function that loops over businesses is not acceptable. **For P12, P15 and the reviewer to confirm.**

### 23.27 P10's base now holds P9 `4236b95` (R1-6), and the decisions under the standing rule

**The merge.** `4236b958862570f48df4f0fc214e126a984a774e` was merged forward into this branch (merge commit `e9dcd60`, parents `5ecfc3d` and `4236b95`): no rebase, no change of PR base. **No conflicts.** P10 had changed only documents since `7a80448`, no file was changed on both sides, and **outside `docs/` the merged tree is identical to `4236b95`**, so the merge alters no guard and no test. This replaces §23.23's "nothing moves now" and every statement that P10's branch descends from `7a80448` without Option B.

**What §23.23 said to verify, read on the merged tree** (a reading of the code; the tests are CI's): one payments migration added since `7a80448`, `20261130000100_payments_gross_and_fee` (`record_event`, `record_finding`, `refuse_event` as §23.22 states them); `lock-plan.ts` gains `payments.refuse_event` (`18:NKU, 18:W, +18`) and nothing else changes, so **no P10 footprint changes**; since `ff472ea`, `worker.ts` writes its log synchronously (F-11, the SIGTERM ordering failure this PR saw on `938b8c5`), a reconciliation finding's scope may be `event`, and the worker-process and webhook-proxy tests changed. `payments.check_settled_share` is still absent: the charge stays gated.

| Path | Last-change commit at `4236b95` | In P10's tree |
|---|---|---|
| `apps/api/src/worker.ts` | `07907503b5f9fe1412ba2e0570e9d1e2f92f8f24` | present |
| `apps/api/src/modules/payments/worker-loop.ts` | `dd7c23d498b4e67d0252edb0b965feb996327140` | present |
| `apps/api/src/modules/payments/worker-tasks.ts` | `c29784a7447bf57f7be8afc78d05ec1e5610e50f` | present |
| `packages/db/test/support/lock-plan.ts` | `3c34f501147cdb2505a4b75cf56962f3774989e3` | present |
| `packages/db/prisma/migrations/20261130000100_payments_gross_and_fee` | `3c34f501147cdb2505a4b75cf56962f3774989e3` | present |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `c67cd0c4c11205fa0f398cbe00240aff58140432` | present |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `ab1a17b6d066d15fa37406ac1cfdcf56e5a45172` | present |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `9de611042e1a81b577b0be166c1a32e5a2a3715b` | present |

P10 read §16.15 of P9's plan for the decisions below and did not re-read the rest of the three documents.

**Carried from P9 plan §16.15.** **D-13:** beyond the Q13 list a billing-suspended business gets only the notice that says it is suspended and why; **S11b is refused**. **D-14:** staff may record a cash loan repayment already received while suspended, audited like any repayment; repaying from savings and reversing a repayment stay refused; agents stay blocked.

**P10's own open owner questions, decided under the same rule** (take the recommended option and record it). **None is the owner's answer or signature; the form's answer lines stay blank.**

| # | Question (`P10_OWNER_BILLING_PAYSTACK.md`) | Decided: the recommended option | Reason |
|---|---|---|---|
| P10-47 | H1, a business with no wallet | It owes the month and is not suspended while it has no wallet | a business shouldn't lose access over something AlphaKolect has not provided |
| P10-48 | H2, a fault on our side | Never suspends; held after three tries, retried hourly | the principle of the owner's G2 answer |
| P10-49 | H3, "immediately" | Pay now restores at once; a deposit within about a minute | instant when asked, no change to P9's credit path |
| P10-50 | H4, a deposit reversed after the charge | The Super Admin decides each case | rare and case-dependent. **The accounting policy among the three alternatives stays the reviewer's, P6's and the lead's** |
| P10-51 | H5, F4 and F5 | They stand as written | nothing changes for the business |
| P10-52 | H6, unsettled money | Only settled money counts; no suspension while waiting | the planning default |

**Escalated, not decided:** **H7**, the dated note under rule 10.3, changes the owner's signed rules and needs the owner's own approval, as rules 2.5 and 10.6 did. Release approvals A and B (P9's live-money conditions; the accountant's VAT letter) and the reviewer's approvals (the plan, K1 to K8) are named sign-offs and are not covered by the rule.
