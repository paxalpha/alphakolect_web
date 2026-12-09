# P9 cross-phase contract: what other phases may rely on

**Prepared:** 28 November 2026, by the P9 lane session, for the parent's cross-phase architecture review. **Pinned at:** the code of `7a80448022bd88d4c34d99645b4066f0b18aaf9d`
(head of PR #13 when read; CI green on it, run 46092610365). The commits after it on this branch are documentation only, so the code below is the same at any later head of this branch
until a code change lands; **re-pin at the head the reviewer approves**. Tags: **[V]** read in the code or the pull request by me; **[R]** a recommendation; **[A]** an assumption.
Nothing here is approved: P9 is not closed and nothing is live (plan §16.12 to §16.14).

## 1. What P9 provides (interfaces other phases may use)

| Surface | Where | Stability |
|---|---|---|
| `PaymentProvider` port: `createVirtualAccount`, `findVirtualAccountByAlias`, `getVirtualAccount`, `transfer`, `findTransferByReference`, `getTransaction`, `listTransactions`, `getBalance`, `verifyNotification`, `parseEvent`, optional `closeVirtualAccount`, and `capabilities` (e.g. `perAccountBalance`, `vaTransfer`) **[V]** | `apps/api/src/integrations/payments/provider.ts` | Stable in shape. Errors are `ProviderError` with `UNKNOWN_OUTCOME`, `NOT_FOUND`, `UNSUPPORTED`, `NOT_SENT`. A timeout is unknown, never a failure |
| `PaystackProvider`, `FakeProvider` (the deterministic test adapter, with failure injection) | `paystack-provider.ts`, `fake-provider.ts` | Paystack's shapes are documentation-based and **unproven by a deposit** (conditions 1, 4) |
| Types: `Money` (minor units, kobo), `VaRef`, `BankAccount`, `ProviderTransaction` (with `feeMinor`), `ProviderEvent` | `provider.ts` | Stable |
| Payments module: repository, service, routes, worker tasks and loop | `apps/api/src/modules/payments/` | Internal to the API |
| HTTP: merchant wallet and receipts (`GET /v1/merchant/wallet`, `/receipts`, `POST …/classification`), platform lists and resolutions, `POST /v1/platform/wallet`, `POST /v1/webhooks/paystack` | `routes.ts`; `packages/contracts/openapi/v1.json` | The webhook replaced `…/transactpay`, one reviewed contract exception (plan §16.10) |
| Worker entry point `apps/api/src/worker.ts` (`pnpm worker`), connects as `alphakolect_worker` with `WORKER_DATABASE_URL` | `apps/api/src/worker*.ts` | Stable; the loop logs per-pass lines and exits 0 on SIGTERM (Linux test) |
| Webhook-only door `pnpm webhook:proxy` (port 4001) | `apps/api/scripts/webhook-proxy.ts` | For tests with a tunnel only; not a production component **[A]** |
| Config: `PAYMENT_PROVIDER`, `PAYSTACK_SECRET_KEY`, `PAYSTACK_PREFERRED_BANK`, `PAYSTACK_WALLET_EMAIL_DOMAIN`, `PAYSTACK_WEBHOOK_SIGNING_SECRET`, `PAYSTACK_WALLET_CREATION`, `PAYSTACK_PAYOUTS`, `WORKER_DATABASE_URL` | `apps/api/src/platform/config.ts` | Production refuses fake provider, a test key, `PAYOUTS=on`, and an API holding `WORKER_DATABASE_URL` |

## 2. Database objects P9 owns **[V]**

Migrations, forward only: `20261028000100_payments_core`, `20261028000200_payments_functions`, `20261119000100_payments_provider_scoped_claims` (this last is the Paystack revision's only migration).

- **Schema `payments`, tables:** `live_wallets`, `provider_events`, `provider_transactions`, `receipts`, `payment_orders`, `reconciliation_findings`. RLS on the tenant tables; **no table privilege to any application role** (access is by function only).
- **Functions (23; corrected from 22, see `P9_DEPENDENCY_CONTRACT.md` §16):** the worker's `request_wallets`, `request_customer_wallets` (executable by no running process), `claim_wallets`, `record_wallet_created`, `record_wallet_failed`, `store_event` (also the API's), `claim_events`, `record_event`, `claim_orders`, `record_order`, `reconcile_wallets`, `record_finding`; internal `create_order`, `template_accounts`; the business's `merchant_wallet`, `list_receipts`, `classify_receipt`; the platform's `platform_list_wallets`, `platform_list_unmatched`, `platform_list_findings`, `resolve_unmatched`, `resolve_finding`, `request_platform_wallet`. Grants: ten to `alphakolect_app`, ten to `alphakolect_worker`; three (`request_customer_wallets`, `create_order`, `template_accounts`) to none.
- **Role:** `alphakolect_worker` (login only, no table privileges, no memberships; the bootstrap strips memberships on every run; `packages/db/sql/checks/worker-role.sql` verifies).
- **Ledger content P9 added:** chart account **2290 "Money received — to classify"** in both charts (existing ledgers included); templates `wallet.received` (merchant) and `platform.wallet_received` (platform), Dr 1100 / Cr 2290 (the credit is the amount less Paystack's fee, P9-14); five permissions (including the non-grantable `platform.wallet.create`); the activity events listed in plan §4.
- **Lock order:** payments tables are category 18; footprints are pinned in a guard test. Any change to a P9 function needs its footprint updated there.
- **Not P9's, only used:** ledger accounts 1100 (Business/Platform wallet), `subscription.paid` (merchant, Dr 5100 / Cr 1100) and `platform.subscription_received` (platform, Dr 1100 / Cr 4100): these templates come from P6's `20261023000100_ledger_core`. **P9 never posts them**; P10 does.

## 3. Wallet and ledger responsibilities

- A business's Live wallet is a Paystack **dedicated virtual account** under an alias email on AlphaKolect's domain. It is requested by the worker once the business's email is confirmed (BR-2.3), only if `PAYSTACK_WALLET_CREATION=on` (off by default; held until Paystack answers, condition 3).
- **One Paystack balance for the whole integration; per-business balances exist only in AlphaKolect's books** (account 1100 per ledger). Paystack cannot move money between accounts (`vaTransfer` false): a business-to-platform payment is a **book entry with no provider call** (owner Q5).
- P9 credits a deposit once per `(provider, provider_tx_id)`, only after confirming it with Paystack, net of the fee; money for no known wallet is stored `unmatched` and never guessed.
- The reconciler compares Paystack's one balance with the **sum of every wallet's 1100**, records findings, changes nothing. It is **not settlement-aware** (P9-35, not built): a credited-but-unsettled deposit reads as a difference.
- Payment orders (`payment_orders`, state machine with `unknown`) exist and are created only through `create_order`; **no code path creates one in P9**, and payouts are off.

## 4. Worker and deployment assumptions

1. Two processes from one image: the API and the worker; the worker connects as `alphakolect_worker`. The API must **not** hold `WORKER_DATABASE_URL` in production (it refuses to start). Condition 10: the worker's credentials reach its runtime alone, proven by P15.
2. Claims use leases (`FOR NO KEY UPDATE SKIP LOCKED`), so several workers are safe. A call with an effect starts only if its timeout ends inside the lease; the worker refuses to start otherwise.
3. Network calls are never made inside an open database transaction (TA-9).
4. The webhook endpoint needs the **raw request bytes** (a JSON parser hook keeps them) and must reach the API unchanged by any proxy; Paystack's three source addresses and the signing secret are configured per environment.
5. Each environment runs the role bootstrap (with `worker_password`) before these migrations and then the role check (condition 9).
6. Stored provider events have no retention rule yet (P15).
7. All testing runs in GitHub Actions; Paystack's test-mode suite is on demand only.

## 5. Dependent phases

| Phase | Need | Class | What it needs, and the proposed integration |
|---|---|---|---|
| **P10 billing** | Implementation-required | (a) **Posting**: `record_order` posts the amount alone to one ledger; a subscription must post to **two ledgers** (`subscription.paid` and `platform.subscription_received`) in one transaction. (b) **Fee and stamp duty** on payouts, each a line, from Paystack's own figures, with a new "provider fees" chart account in every ledger (as 2290 was added); condition 8. (c) **Late reversal** treatment (condition 13). (d) **Available-balance gate** before any withdrawal or charge (P9-35). (e) Its plan, which was written for TransactPay's VA-to-VA transfers and `notFoundFinal` windows, must be rewritten for Paystack (plan §16.6): a subscription is a book entry, not a provider call. **Strategy [R]:** P10 changes P9's functions (`create_order`, `record_order`, new order findings) **by forward migrations on its own branch, after P9's merge**; it must not edit P9's three migrations. Both lanes touch the lock-order guard, the function-grants inventory and the contract, so P10 rebases on `main` once P9 merges. Its plan on `feat/p10-billing-paystack` mentions a reservation in `create_order` and `payments.order_findings`; I did not review those against P9's guards. **[V that the P10 plan references them; not reviewed]** |
| **P15 infrastructure** | Implementation-required | Run the worker as a separate service identity with its own secret and rotation (condition 10); no worker credentials in the API's container; database access of the worker limited to its endpoint; the role bootstrap and `worker-role.sql` in each environment (condition 9); Paystack's three addresses in the proxy; a retention rule for stored events; the signing secret and webhook URL in the secret store. **Strategy [R]:** P15 consumes `worker.ts` and the config table in section 1 as is; any change of the worker's environment variables is a P9 change first. P15's PR #19 contains the same payments worker files as an ancestor **[V]**; I did not review its plan |
| **P11 loans and investments** | Planning-only **[A]** | Customer wallets and Live-wallet collections and repayments are P8b/OPEN-12, behind `request_customer_wallets`, which no process may run. Loans must not assume any customer-held money or per-account balance until custody is settled (condition 11). May read `payments.receipts` classification only through P9's functions |
| **P12 platform services (KYC limits)** | Planning-only **[A]** | KYC limits are "enforced in payments when built" (plan §1). The DVA identity question (P9-30) may add a phone, BVN or business validation requirement that lands in P12's data model; it waits for Paystack's reply (condition 3) |
| **P13 frontend** | Planning-only | Consumes only the contract: wallet ("being set up" while provisioning), receipts and classification, the platform lists. Wallet creation off means every business shows "being set up" until condition 3 |
| **P14 validation** | Planning-only | Reads P9's tests and the money-flow matrix as input; no interface of its own |

**Two cross-cutting rules for the parent's review [R]:** (1) the P9 migrations are not applied to any production database, so the only way to change a P9 object before merge is on this branch, and after merge by forward migration; (2) no phase may read P9's tables directly: the only access is through P9's functions.

## 6. Open points that could change this contract

- Paystack's written reply (condition 3) may change the wallet's customer and identity data.
- P9-35 (a settlement-aware reconciler) will change `reconcile_wallets`/`record_finding` and add per-transaction settlement state; this affects P10's gate.
- Custody (condition 11) could force a different wallet model; all dependent phases would then change.
- The reviewer's verdict on PR #13 may require code changes, so re-pin before any dependent phase depends on a SHA.
