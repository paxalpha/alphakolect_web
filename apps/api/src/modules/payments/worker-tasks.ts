import type { Logger } from 'pino';
import {
  ProviderError,
  type BankAccount,
  type PaymentProvider,
  type ProviderTransaction,
  type ProviderTxRef,
  type VaOwner,
  type VaRef,
} from '../../integrations/payments/provider.js';
import type { Db, Queryable } from '../../platform/db.js';
import { ngn } from '../../platform/money.js';
import { reconcilePaystackSettlements } from './paystack-reconciliation.js';

// The payments worker's tasks (P9 §3; TA-8, TA-11). Each claims one row in a short transaction, calls the provider with
// no transaction open (P9-4), and records what the provider said in another. The database functions decide what it means;
// the worker never makes up an amount or an account (P9-2). It connects as alphakolect_worker, and the functions take the
// business from the row, so a job cannot touch another business's books.
//
// Leases (P9-R3). A row is claimed only when the worker is about to work on it, and a call with an effect at the provider
// starts only if it will have ended, at its timeout, before the lease does: no second worker can be asking about a row
// while such a call is in flight. A worker too late to start one abandons the row to the next claim. Whatever it does
// record carries its claim's token, so an answer from an expired lease changes nothing.

const LEASE_SECONDS = 300;
/** Claimed one at a time; this many in one pass. */
const BATCH = 50;
/** About two days of attempts at the longest delay: then the platform team sees the wallet as failed. */
const WALLET_MAX_ATTEMPTS = 50;
/** An event the provider does not know after this many looks is rejected: forged, or never real. */
const EVENT_MAX_ATTEMPTS = 8;
/** An event that has had no usable answer after this many looks is one for the platform team, and still looked at. */
const EVENT_STUCK_ATTEMPTS = 8;

const errorText = (err: unknown) =>
  err instanceof ProviderError ? `${err.code}: ${err.message}` : 'Unexpected error';

type ClaimedEvent = { id: string; lease_token: string };

/**
 * Records what the provider said of one event, or that it said nothing usable (`unavailable`). The books are to credit
 * the payment less the fee the provider stated: a provisional policy (how the fee is collected and who bears it are not
 * confirmed, plan Option B), so the gross and the fee are recorded beside the credit, as stated.
 */
async function recordEvent(
  tx: Queryable,
  event: ClaimedEvent,
  money: ProviderTransaction | null,
  unavailable: boolean,
): Promise<string> {
  const [row] = await tx.query<{ outcome: string }>(
    `SELECT payments.record_event($1, $2, $3, $4, $5, $6::bigint, $7::bigint, $8::bigint, $9, $10, $11, $12) AS outcome`,
    [
      event.id,
      event.lease_token,
      unavailable || money !== null,
      money?.providerTxId ?? null,
      money?.toAccountNumber ?? null,
      money?.amount.amountMinor.toString() ?? null,
      money?.feeMinor.toString() ?? null,
      money ? (money.amount.amountMinor - money.feeMinor).toString() : null,
      money?.amount.currency ?? null,
      unavailable ? 'pending' : (money?.status ?? null),
      money?.createdAt ?? null,
      EVENT_MAX_ATTEMPTS,
    ],
  );
  return row!.outcome;
}

/** An event whose answer cannot be recorded: it stays pending and backs off, and its own finding names the rule. */
async function refuseEvent(tx: Queryable, event: ClaimedEvent, reason: string): Promise<void> {
  await tx.query(`SELECT payments.refuse_event($1, $2, $3)`, [event.id, event.lease_token, reason]);
}

/** The one open finding of an event, naming it: seen again, it is refreshed, never doubled (the amounts are a marker). */
async function eventFinding(tx: Queryable, eventId: string, reason: string): Promise<void> {
  await tx.query(`SELECT payments.record_finding('event', NULL, 1, 0, $1, $2)`, [eventId, reason]);
}

export type PaymentsWorkerDeps = {
  db: Db;
  provider: PaymentProvider;
  logger: Pick<Logger, 'error' | 'warn' | 'info'>;
  leaseSeconds?: number;
};

export class PaymentsWorker {
  private readonly leaseMs: number;

  constructor(private readonly deps: PaymentsWorkerDeps) {
    this.leaseMs = (deps.leaseSeconds ?? LEASE_SECONDS) * 1000;
    // A lookup, the creation (up to three calls: customer lookup, customer, account) and the lookup after it all end
    // inside the lease, with a tenth of it to spare.
    if (5 * deps.provider.requestTimeoutMs >= this.leaseMs * 0.9)
      throw new Error('The worker’s lease must outlast the provider’s timeouts');
  }

  /** Whether `calls` calls in a row, started now, end at their timeouts inside a lease asked for at `claimedAt`. */
  private inLease(claimedAt: number, calls = 1): boolean {
    const elapsed = performance.now() - claimedAt;
    return elapsed + calls * this.deps.provider.requestTimeoutMs < this.leaseMs * 0.9;
  }

  /** Request a wallet for each business whose email is confirmed (BR-2.3), then create those due. */
  async provisionWallets(): Promise<void> {
    const { db, provider } = this.deps;
    // Switched off (the provider's own rules for who may be given an account are not met yet): nothing is requested, so
    // nothing waits claimed or counts attempts; switching on picks every business up.
    if (!provider.capabilities.createWallets) return;
    await db.transaction(async (tx) => {
      await tx.query(`SELECT payments.request_wallets($1)`, [provider.name]);
    });
    await this.createWallets();
  }

  /** Create the wallets already requested and due: the second half of provisionWallets. */
  async createWallets(): Promise<void> {
    const { db, provider, logger } = this.deps;
    if (!provider.capabilities.createWallets) return;
    for (let n = 0; n < BATCH; n++) {
      const claimedAt = performance.now();
      const [w] = await db.transaction((tx) =>
        tx.query<{
          id: string;
          lease_token: string;
          owner_kind: VaOwner['kind'];
          merchant_id: string | null;
          customer_id: string | null;
          alias: string;
          display_name: string;
        }>(
          `SELECT id, lease_token, owner_kind, merchant_id, customer_id, alias, display_name
             FROM payments.claim_wallets(1, $1, $2)`,
          [this.leaseMs / 1000, provider.name],
        ),
      );
      if (!w) return;
      try {
        // Asked first: a request that timed out may have created it (B1: creation is not documented as idempotent). Only a
        // definite "no such account" goes on to create one (P9-R2); anything else throws, and is tried again later.
        let account = await provider.findVirtualAccountByAlias(w.alias);
        if (!account) {
          // The creation may take three calls (the customer is looked up, made, and given an account), then one lookup.
          if (!this.inLease(claimedAt, 4)) {
            logger.warn(
              { walletId: w.id },
              'Too late in the lease to create a wallet: left for the next claim',
            );
            continue;
          }
          const created = await provider.createVirtualAccount(
            {
              kind: w.owner_kind,
              ownerId: w.customer_id ?? w.merchant_id ?? 'platform',
              name: w.display_name,
            },
            w.alias,
          );
          // The alias's account is the lookup's answer: creation is not idempotent, and if another account was ever made
          // for this alias, the lookup still names the first (plan §14). An unclear answer retries and finds it.
          account = (await provider.findVirtualAccountByAlias(w.alias)) ?? created;
        }
        const { providerRef, accountNumber, accountName, bankName } = account;
        await db.transaction(async (tx) => {
          await tx.query(`SELECT payments.record_wallet_created($1, $2, $3, $4, $5, $6)`, [
            w.id,
            w.lease_token,
            providerRef,
            accountNumber,
            accountName,
            bankName,
          ]);
        });
      } catch (err) {
        logger.warn({ walletId: w.id, code: (err as ProviderError).code }, 'A wallet was not created');
        await db.transaction(async (tx) => {
          await tx.query(`SELECT payments.record_wallet_failed($1, $2, $3, $4)`, [
            w.id,
            w.lease_token,
            errorText(err),
            WALLET_MAX_ATTEMPTS,
          ]);
        });
      }
    }
  }

  /** Confirm each stored event by asking the provider; only what it answers is recorded (TA-8, P9-2). */
  async confirmEvents(): Promise<void> {
    const { db, provider, logger } = this.deps;
    for (let n = 0; n < BATCH; n++) {
      const [e] = await db.transaction((tx) =>
        tx.query<{ id: string; lease_token: string; reference: string | null; attempts: number }>(
          `SELECT id, lease_token, reference, attempts FROM payments.claim_events(1, $1, $2)`,
          [this.leaseMs / 1000, provider.name],
        ),
      );
      if (!e) return;
      let tx: ProviderTransaction | null = null;
      let unavailable = false;
      // Why the provider's figures could not be used, when it answered with figures that cannot be recorded.
      let refused: string | undefined;
      if (e.reference) {
        try {
          tx = await provider.getTransaction(e.reference);
        } catch (err) {
          // NOT_FOUND: the provider does not know it. Anything else tells nothing, an amount we cannot record included:
          // look again later.
          unavailable = !(err instanceof ProviderError && err.code === 'NOT_FOUND');
          if (err instanceof ProviderError && err.code === 'INVALID_EVENT')
            refused = err.reason ?? 'invalid_answer';
          if (unavailable)
            logger.warn(
              { eventId: e.id, code: (err as ProviderError).code },
              'The provider could not confirm an event',
            );
        }
      }
      // Could not ask: found, still pending. Unknown to the provider, or not money arriving (an order is settled by its
      // own lookup): not found. Otherwise what the provider said.
      const money = !unavailable && tx?.to.kind === 'va' ? tx : null;
      if (!refused) {
        try {
          const outcome = await db.transaction((t) => recordEvent(t, e, money, unavailable));
          // The books refuse figures too, and say by which rule.
          if (outcome.startsWith('invalid:')) refused = outcome.slice('invalid:'.length);
        } catch (err) {
          // One event the books cannot take must not stop the pass or go unseen (F-4).
          logger.error(
            { eventId: e.id, code: (err as { code?: string }).code },
            'An event could not be recorded',
          );
          refused = 'record_failed';
        }
      }
      if (refused) {
        // Told at once, not after the looks: the money may be real and the books will not show it.
        const reason = refused;
        logger.error({ eventId: e.id, reason }, 'An event’s answer was refused');
        await db.transaction((t) => refuseEvent(t, e, reason));
      } else if (unavailable && e.attempts >= EVENT_STUCK_ATTEMPTS) {
        // Money may be behind it, and the books will not show it: the event's own finding says so.
        logger.error({ eventId: e.id }, 'An event has had no usable answer from the provider');
        await db.transaction((t) => eventFinding(t, e.id, 'no_usable_answer'));
      }
    }
  }

  /**
   * Send what was claimed as 'created'; look up everything else by our reference, never sending it again (TA-8). The
   * claim already marked it 'unknown', so a worker that dies here leaves an order to be looked up.
   */
  async settleOrders(): Promise<void> {
    const { db, provider } = this.deps;
    for (let n = 0; n < BATCH; n++) {
      const claimedAt = performance.now();
      const [o] = await db.transaction((tx) =>
        tx.query<{
          id: string;
          lease_token: string;
          prior_state: string;
          reference: string;
          amount_minor: string;
          from_provider_ref: string;
          to_provider_ref: string | null;
          to_bank: { accountNumber: string; bankCode: string } | null;
        }>(
          `SELECT id, lease_token, prior_state, reference, amount_minor, from_provider_ref, to_provider_ref, to_bank
             FROM payments.claim_orders(1, $1, $2)`,
          [this.leaseMs / 1000, provider.name],
        ),
      );
      if (!o) return;
      let state: string;
      let ref: ProviderTxRef | null = null;
      let error: string | null = null;
      try {
        // A payout takes up to three calls: the name enquiry, the recipient and the transfer.
        if (o.prior_state === 'created' && this.inLease(claimedAt, 3)) {
          const to: VaRef | BankAccount = o.to_bank
            ? { kind: 'bank', bankCode: o.to_bank.bankCode, accountNumber: o.to_bank.accountNumber }
            : { kind: 'va', providerRef: o.to_provider_ref! };
          ref = await provider.transfer(
            { kind: 'va', providerRef: o.from_provider_ref },
            to,
            ngn(BigInt(o.amount_minor)),
            o.reference,
            o.reference,
          );
        } else {
          ref = await provider.findTransferByReference(o.reference);
        }
        state = !ref
          ? 'unknown'
          : ref.status === 'successful'
            ? 'succeeded'
            : ref.status === 'pending'
              ? 'submitted'
              : 'failed';
      } catch (err) {
        error = errorText(err);
        // Only a refusal the provider stated is a failure; everything else may have taken effect.
        state =
          err instanceof ProviderError &&
          [
            'INSUFFICIENT_FUNDS',
            'ACCOUNT_CLOSED',
            'INVALID_REQUEST',
            'UNSUPPORTED',
            'NOT_FOUND',
            // A step before the transfer failed: nothing was sent (the Paystack adapter's name enquiry and recipient).
            'NOT_SENT',
          ].includes(err.code) &&
          o.prior_state === 'created'
            ? 'failed'
            : 'unknown';
      }
      await db.transaction(async (tx) => {
        await tx.query(`SELECT payments.record_order($1, $2, $3, $4, $5, $6)`, [
          o.id,
          o.lease_token,
          state,
          ref?.providerTxId ?? null,
          ref?.providerTxId ?? null,
          error,
        ]);
      });
    }
  }

  /** Compare the books with the provider: per wallet where it can say, otherwise in total (P9-3, Q5). */
  async reconcile(): Promise<void> {
    const { db, provider, logger } = this.deps;
    const balanceOf = async (account?: VaRef) => {
      try {
        return (await provider.getBalance(account)).amountMinor;
      } catch (err) {
        logger.warn({ code: (err as ProviderError).code }, 'The provider’s balance was not available');
        return null;
      }
    };
    if (provider.name === 'paystack' && provider.getSettlementEvidence) {
      await reconcilePaystackSettlements(db, provider.getSettlementEvidence, balanceOf, logger);
      return;
    }
    const wallets = await db.transaction((tx) =>
      tx.query<{ wallet_id: string; provider: string; provider_ref: string; books_minor: string }>(
        `SELECT wallet_id, provider, provider_ref, books_minor FROM payments.reconcile_wallets()`,
      ),
    );
    const mine = wallets.filter((w) => w.provider === provider.name);
    const record = (scope: string, walletId: string | null, providerMinor: bigint, booksMinor: bigint) =>
      db.transaction(async (tx) => {
        const [row] = await tx.query<{ outcome: string }>(
          `SELECT payments.record_finding($1, $2, $3::bigint, $4::bigint) AS outcome`,
          [scope, walletId, providerMinor.toString(), booksMinor.toString()],
        );
        if (row!.outcome === 'recorded')
          logger.error({ scope, walletId }, 'Reconciliation found a difference');
      });
    if (provider.capabilities.perAccountBalance) {
      for (const w of mine) {
        const balance = await balanceOf({ kind: 'va', providerRef: w.provider_ref });
        if (balance !== null) await record('wallet', w.wallet_id, balance, BigInt(w.books_minor));
      }
    } else if (mine.length > 0) {
      const balance = await balanceOf();
      const total = mine.reduce((sum, w) => sum + BigInt(w.books_minor), 0n);
      if (balance !== null) await record('pooled', null, balance, total);
    }
  }

  /** One pass of the tasks that run often. */
  async runOnce(): Promise<void> {
    await this.provisionWallets();
    await this.confirmEvents();
    await this.settleOrders();
  }
}
