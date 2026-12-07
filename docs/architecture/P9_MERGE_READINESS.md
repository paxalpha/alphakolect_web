# P9 (PR #13): merge readiness

**Prepared:** 6 December 2026, P9 lane. **For the independent reviewer. Nothing here merges, deploys or applies anything.** The author does not sign off their own work: this is the author's self-review and the list of what a merge changes and leaves open. Tags: **[V]** verified by me by the command named; **[A]** assumption.

## 1. Where it stands

| | |
|---|---|
| PR | #13 `feat/p9-paystack` into `main`, draft |
| Base | `main` at `031e4db`; **no commits on `main` since the branch point and no conflicts** [V: `git merge-tree` of the two heads]. Re-check at merge time |
| CI | the last full green run read from its log: run 47021788741 on `ff472ea` (contracts 105, database 938, API 2208 passed and 3 skipped, concurrency 38). Later heads carry documents and the F-11 change (section 5); **the CI result of the exact head that carries this file is read separately and reported with it, not claimed here** |
| Stack | #13, then #27 (`feat/p9-payments-off`, payments switched off in production and the API's `HOST`). #25, the same idea cut from `main`, is closed |

## 2. What the merge changes

**Database (two forward migrations; the earlier payments migrations are already on `main` and are not edited):**
- `20261119000100_payments_provider_scoped_claims`: the worker's three claim functions take the provider and claim only that provider's rows; the old two-argument forms are dropped.
- `20261130000100_payments_gross_and_fee`: `gross_amount_minor` and `provider_fee_minor` on `payments.provider_transactions` (null on older rows, nothing backfilled; **no** `gross - fee` constraint); one open finding per event on `payments.reconciliation_findings`; `payments.record_event` gets a **new signature** (the 10-argument form is dropped), `record_finding` two defaulted arguments, and `payments.refuse_event` is new. All granted to `alphakolect_worker` only. No posted ledger entry is touched. Rolling-deployment effects: `P9_OPTION_B_REVIEW.md` §5.
- `packages/db/sql/bootstrap/roles.sql` now strips every membership of `alphakolect_worker` on each run; `packages/db/sql/checks/worker-role.sql` is a read-only operator check.

**API contract:** `POST /v1/webhooks/transactpay` is **removed**; `POST /v1/webhooks/paystack` is added (a failed signature is a 401 and nothing is stored). The removal is the one reviewed exception in `packages/contracts/openapi/oasdiff-ignore.txt`; the CI job proves the exception is exact.

**Behaviour:** the Paystack adapter replaces TransactPay's; a deposit is credited only with a stated, non-zero fee (a missing or zero fee is refused and told to the platform team); wallet creation and payouts are **off** by default and payouts are refused in production; the worker loop stays alive between passes and stops cleanly on SIGTERM; its log is synchronous (section 5).

**CI and tools:** `ci.yml` (the exactness check for the contract exception, and the existing suites); `paystack-sandbox.yml` (on demand, by label or by hand, test key only); `pnpm webhook:proxy`, a loopback door for a test tunnel, not a production component.

## 3. What an operator must change

| Setting | Before (`main`) | After this merge |
|---|---|---|
| `PAYMENT_PROVIDER` | `transactpay` required in production | **`transactpay` is no longer a value; the process refuses to start with it.** Production accepts `paystack` (or `disabled` once #27 is merged). `fake` is refused in production |
| `TRANSACTPAY_BASE_URL`, `_PUBLIC_KEY`, `_SECRET_KEY`, `_ENCRYPTION_KEY_BASE64` | required with TransactPay | **not read at all**; a left-over value does nothing. The owner revokes the keys (`P9_TRANSACTPAY_CLOSURE_CHECKLIST.md`); no environment file was read for this review |
| `PAYSTACK_SECRET_KEY` | n/a | required with `paystack`: `sk_test_…` outside production, `sk_live_…` only in production |
| `PAYSTACK_PREFERRED_BANK`, `PAYSTACK_WALLET_EMAIL_DOMAIN` | n/a | required with `paystack`; the domain must end in a real top-level domain |
| `PAYSTACK_WEBHOOK_SIGNING_SECRET` | n/a | optional; without it only the older signature is accepted |
| `PAYSTACK_WALLET_CREATION`, `PAYSTACK_PAYOUTS` | n/a | default `off`; **leave off**; payouts `on` is refused in production |
| `WORKER_PASS_SECONDS`, `WORKER_RECONCILE_SECONDS` | n/a | optional (30 and 900 by default) |
| `WORKER_DATABASE_URL` | worker only | unchanged: the API refuses to start with it in production |

**Also:** re-run the role bootstrap (with `worker_password`) and `worker-role.sql` in each environment **before** the migrations; deploy in this order: stop the payments worker, apply the migrations, deploy the new worker, start it (`P9_OPTION_B_REVIEW.md` §5). Nothing registers a webhook URL at Paystack or opens a tunnel.

**For the pilot:** with #13 alone, production still requires a live Paystack key, which no one holds. **Merge #27 right after it**, and run the pilot with `PAYMENT_PROVIDER=disabled`, and `HOST=127.0.0.1` for the single-machine gate.

## 4. Self-review against `main`

| Check | Result |
|---|---|
| Conflicts with `main` | none [V] |
| "transactpay" (any case) outside `legacy/`, history and applied migrations | **one file in code or configuration: `packages/contracts/openapi/oasdiff-ignore.txt`**, the approved exception, which says why. Safe to delete after this merge (a follow-up, so the base spec then lacks the path) [V: `git grep -il` over everything but `legacy`, `docs` and the migrations] |
| Migrations | two mentions in comments of `20261028000100` and `…200`: **those migrations are already on `main` and immutable** (a checksum would change); they are not edited |
| Tests | the one test that used the old path as a refused example now uses `/v1/webhooks/another-provider`: the door refuses every path but the one webhook, so the example needs no provider's name |
| Docs | the target architecture and the restructuring map stated TransactPay in the present tense (diagram, custody, adapters, rotation, test plan); **corrected**. What remains in `docs/` is history: the revision notes, the superseded plan sections §1 to §15, the legacy-account closure, the owner's forms of that period (`P9_TRANSACTPAY_*`, three files), `BUSINESS_RULES.md` with its dated notes, and the evidence of earlier runs |
| `.env.example` files | none mentions TransactPay or tells anyone to configure it [V]; `apps/api/.env.example` documents the Paystack settings |
| READMEs | none mentions payments configuration |
| A type that disagreed with the contract | the findings row's scope type lacked `event`, which the database returns and the contract declares: **fixed** |

**Found, not fixed (for the reviewer):**
1. **The platform's findings list shows an event finding's marker amounts** (provider 1 kobo, books 0) as if they were a difference of money, and not the event or the reason. Showing them properly changes the API contract.
2. The Option B behaviours listed in `P9_OPTION_B_REVIEW.md` §6 (a second transaction for a database refusal; any `record_event` error opens a finding; a refused event is retried indefinitely).
3. An intermittent failure of the lock analysis (P-25) belongs to another lane; an earlier head of this PR also hit the shutdown-log race that section 5 corrects.

## 5. F-11: the shutdown log order, applied under the project lead's authorization

**Authorized by the project lead on 5 December 2026** ("Yes, apply it", relayed by the parent session). It was not part of Option B and was not applied until then.

| What | Where |
|---|---|
| The worker writes its log to a **synchronous** stdout (`pino.destination({ dest: 1, sync: true })`) | `apps/api/src/worker.ts` (`bf6369f`, with the import correction `0790750`) |
| A preload that keeps the thread pool busy, and the test that signals only once the writer is idle | `busy-threadpool.mjs`, `worker-process.test.ts` (`7cfbb60`, `d3342fb`, `96f495d`) |

**Evidence (one run each, none repeated):** the test **failed without** the change (PR #21, run 47224462197, with the original SIGTERM test also failing: "expected 4 to be less than 3" and "expected 6 to be less than 5") and **passed with** it (PR #20, run 47224497337). Mechanism: pino's default destination is asynchronous, and the exit flush skips the write in flight (`P9_HOSTILE_VALIDATION.md`, F-11).

**Trade-off:** with a synchronous destination, a stdout that blocks (a full pipe, a stalled log collector) **blocks the worker** inside a log call. That fails visibly, not silently, and is the price of no reordering and no loss at exit. The API's own logger is unchanged; `server.ts` also calls `process.exit` and has the same exposure in principle, untested. PRs #20 and #21 stay open until the parent says to close them.

## 6. What stays open after the merge

| Open | Owner and state |
|---|---|
| **Paystack's written answer** (classification, business-customer identity, notifications, fees, settlement, custody; condition 3) | sent 28 November; **support's first reply came on 6 December and answers some of it (section 6.1); it is not a compliance approval.** Custody, the multi-business model, validation of a business or cooperative, and fee incidence are unanswered; the project lead sent a longer follow-up the same day. **Wallet creation stays off** |
| **D2a, D2b, D2c** (the door and a real tunnel, one wallet, one deposit) | each needs its own authorization; none exists; no tunnel, wallet, deposit, payout or webhook registration |
| **The settlement-aware reconciler (P9-35)** and the settled-share function | designed, unbuilt, unresolved; every deposit would read as a difference until settled |
| **Independent review of the fee fix (Option B)** | `P9_OPTION_B_REVIEW.md`; this author's own checks are not a sign-off |
| **F-9, F-10** | plans only (`P9_F9_F10_CORRECTION_PLANS.md`) |
| **Custody** confirmed in writing by Paystack and a lawyer; the Paystack account live | live money is not authorized by any of this |
| **TransactPay**: close the old accounts, revoke the keys | the owner's, `P9_TRANSACTPAY_CLOSURE_CHECKLIST.md`; nothing done |
| **Environment**: role bootstrap and the role check in each real environment; the worker's credentials reaching only its runtime | P15 |
| The late-reversal policy, the owner's wallet-flow form | decisions of the owner, P6 and the reviewer |

### 6.1 What Paystack's 6 December reply adds (dependency contract §24)

| New fact | What it means for this merge | Decision and owner |
|---|---|---|
| **By default Paystack sweeps all deposited money, fees included, to the payout bank account at T+1**; only a requested manual-payout setting keeps it in a Paystack Balance | the reconciler, the settled-share design and payouts assume a pooled balance. **In the default mode the balance never rises with deposits and the reconciler would flag every deposit for ever** | **The mode must be known and chosen before any deposit, D2c included.** The owner's form `P9_OWNER_SETTLEMENT_MODE.md` (unanswered); P9 builds only for the balance mode |
| A **phone number** (with full name and email) is required to create an account, validation is required for our category, and creation is **API-only** | the adapter sends no phone, no validation fields, and is synchronous; validation is asynchronous | the owner's form `P9_OWNER_DVA_CUSTOMER_DETAILS.md` (unanswered); nothing is collected or built; **wallet creation stays off** |
| **B2B naming** must be enabled and a `product_name` passed at creation | the adapter passes none | plan only until Paystack enables it |
| **Inbound Transfer Approval** exists on Paystack-Titan only | a way to refuse a credit before it lands, against P12's decision to flag and never refuse | the owner's form `P9_OWNER_INBOUND_APPROVAL.md` (unanswered) |
| The **fee** is documented as 1% capped at ₦300 per incoming transaction; who bears it, when it is taken, and VAT are unanswered | none: **gross minus fee is not frozen in the schema**, which is why | unchanged |

**7 December:** the forms named "unanswered" above are now **decided with their suggested options** under the user's standing rule (plan §16.15, D-1 to D-13). That changes no gate: wallet creation and payouts stay off, and the custody and privacy sign-offs and the messages to Paystack are still outstanding.

**Effect on the order below:** none on the merge itself, which changes no live behaviour (wallet creation and payouts are off, nothing is deployed). It does mean that a **first deposit test cannot be authorized** until the settlement mode is chosen.

## 7. The order

1. The reviewer's independent review of #13, including Option B and this file.
2. Merge **#13** into `main` (the author does not merge). Before it runs anywhere real: the operator's list in section 3.
3. Merge **#27** (it is based on #13, so it must follow); retarget it to `main` when #13 merges.
4. Follow-ups: delete the contract exception line; close #20 and #21 when told; the sprint branches rebase on the result.
