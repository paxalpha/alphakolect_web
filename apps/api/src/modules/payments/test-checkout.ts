import { createHash } from 'node:crypto';
import type { TestCheckoutIntent } from '@alphakolect/contracts';
import { ProviderError, type TestCheckoutProvider } from '../../integrations/payments/provider.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { ngn } from '../../platform/money.js';
import { scopeOf, withTenant, type TenantContext, type TenantTx } from '../../platform/tenant.js';

export type TestCheckoutDeps = Readonly<{ provider: TestCheckoutProvider; email: string }>;

type IntentRow = {
  id: string;
  amount_minor: string;
  status: TestCheckoutIntent['status'];
  authorization_url: string | null;
  fee_minor: string | null;
  version: number;
};

type Outcome = 'reserved' | 'existing' | 'ok' | 'key_reused' | 'not_found' | 'forbidden';
type CheckoutRow = IntentRow & { outcome: Outcome };
type Evidence =
  | { authorizationUrl: string }
  | { status: Exclude<TestCheckoutIntent['status'], 'unconfirmed'>; feeMinor?: bigint };

const FIELDS = `outcome, (intent).id, (intent).amount_minor, (intent).status,
  (intent).authorization_url, (intent).fee_minor, (intent).version`;

const checkoutRepo = {
  async reserve(tx: TenantTx, keyDigest: string, amount: string): Promise<CheckoutRow> {
    const [row] = await tx.query<CheckoutRow>(
      `SELECT ${FIELDS} FROM payments.reserve_test_checkout($1, $2, $3)`,
      [scopeOf(tx).sessionId, keyDigest, amount],
    );
    return row!;
  },
  async record(tx: TenantTx, intent: IntentRow, evidence: Evidence): Promise<CheckoutRow> {
    const initialized = 'authorizationUrl' in evidence;
    const [row] = await tx.query<CheckoutRow>(
      `SELECT ${FIELDS} FROM payments.record_test_checkout($1, $2, $3, $4, $5, $6)`,
      [
        scopeOf(tx).sessionId,
        intent.id,
        intent.version,
        initialized ? null : evidence.status,
        initialized ? evidence.authorizationUrl : null,
        initialized ? null : (evidence.feeMinor?.toString() ?? null),
      ],
    );
    return row!;
  },
};

function requireAccess(row: CheckoutRow): void {
  if (row.outcome === 'forbidden')
    throw new AppError(403, 'FORBIDDEN', 'Only the business owner may use test checkout');
  if (row.outcome === 'not_found') throw new AppError(404, 'NOT_FOUND', 'Checkout intent not found');
  if (row.outcome === 'key_reused')
    throw new AppError(
      409,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was used with a different amount',
    );
}

function present(row: IntentRow): TestCheckoutIntent {
  return {
    id: row.id,
    reference: row.id,
    amount: { amountMinor: row.amount_minor, currency: 'NGN' },
    status: row.status,
    // Paystack can report an untouched checkout as abandoned while its hosted link is still usable.
    authorizationUrl: row.status === 'pending' || row.status === 'abandoned' ? row.authorization_url : null,
    feeMinor: row.fee_minor,
  };
}

export class TestCheckoutService {
  constructor(
    private readonly db: Db,
    private readonly deps: TestCheckoutDeps,
  ) {}

  async run(tenant: TenantContext, key: string, amountMinor: string): Promise<TestCheckoutIntent> {
    const digest = createHash('sha256').update(key).digest('hex');
    const intent = await withTenant(this.db, tenant, (tx) => checkoutRepo.reserve(tx, digest, amountMinor));
    requireAccess(intent);
    if (intent.status === 'failed' || intent.status === 'reversed') return present(intent);

    // Commit the reservation before any network I/O. Even if the process dies immediately after that commit,
    // another process will only verify this reference, because the first POST might already have been accepted.
    const order = { reference: intent.id, amount: ngn(BigInt(intent.amount_minor)) };
    let evidence: Evidence;
    try {
      evidence =
        intent.outcome === 'reserved'
          ? await this.deps.provider.initializeTestCheckout({ ...order, email: this.deps.email })
          : await this.deps.provider.verifyTestCheckout(order);
    } catch (err) {
      if (err instanceof ProviderError) return present(intent);
      throw err;
    }

    const stored = await withTenant(this.db, tenant, (tx) => checkoutRepo.record(tx, intent, evidence));
    requireAccess(stored);
    return present(stored);
  }
}
