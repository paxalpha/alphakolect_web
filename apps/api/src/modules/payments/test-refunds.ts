import { createHash } from 'node:crypto';
import type { TestRefund } from '@alphakolect/contracts';
import {
  ProviderError,
  type TestRefundEvidence,
  type TestRefundProvider,
} from '../../integrations/payments/provider.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { ngn } from '../../platform/money.js';
import { scopeOf, withTenant, type TenantContext } from '../../platform/tenant.js';

type RefundStatus = 'requested' | 'dispatching' | 'submitted' | TestRefundEvidence['status'];
type RefundRow = {
  outcome: string;
  id: string;
  intent_id: string;
  amount_minor: string;
  reason: string;
  status: RefundStatus;
  accounting_status: 'none' | 'pending' | 'posted';
  version: number;
  lookup_exhausted: boolean;
};
type RefundRequest = Readonly<{
  checkoutId: string;
  idempotencyKey: string;
  amountMinor: string;
  reason: string;
}>;

const FIELDS = `outcome, (refund).id, (refund).intent_id, (refund).amount_minor, (refund).reason,
  (refund).status, (refund).accounting_status, (refund).version,
  ((refund).lookup_attempts >= 12 AND ((refund).lookup_lease_until IS NULL
    OR (refund).lookup_lease_until <= CURRENT_TIMESTAMP)) AS lookup_exhausted`;

function present(row: Omit<RefundRow, 'outcome' | 'version'>): TestRefund {
  return {
    id: row.id,
    reference: `ak-refund-${row.id}`,
    checkoutId: row.intent_id,
    amount: { currency: 'NGN', amountMinor: row.amount_minor },
    reason: row.reason,
    status: row.status,
    accountingStatus: row.accounting_status,
    reconciliation:
      row.status === 'processed' ? 'complete' : row.lookup_exhausted ? 'needs-review' : 'pending',
  };
}

function requireRefund(row: RefundRow): RefundRow {
  switch (row.outcome) {
    case 'forbidden':
      throw new AppError(403, 'FORBIDDEN', 'Only the business owner may use sandbox refunds');
    case 'not_found':
      throw new AppError(404, 'NOT_FOUND', 'Sandbox checkout or refund not found');
    case 'invalid_request':
      throw new AppError(400, 'INVALID_REQUEST', 'Invalid sandbox refund');
    case 'key_reused':
      throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This key was used for a different sandbox refund');
    case 'ineligible':
    case 'amount_exceeded':
    case 'provider_mismatch':
    case 'evidence_conflict':
      throw new AppError(409, 'CONFLICT', 'Sandbox refund conflicts with the recorded payment or evidence');
    default:
      return row;
  }
}

export class TestRefundService {
  constructor(
    private readonly db: Db,
    private readonly provider: TestRefundProvider,
  ) {}

  async run(tenant: TenantContext, request: RefundRequest) {
    const digest = createHash('sha256').update(request.idempotencyKey).digest('hex');
    const refund = await withTenant(this.db, tenant, async (tx) => {
      const [row] = await tx.query<RefundRow>(
        `SELECT ${FIELDS} FROM payments.reserve_test_checkout_refund($1, $2, $3, $4, 'NGN', $5)`,
        [scopeOf(tx).sessionId, request.checkoutId, digest, request.amountMinor, request.reason],
      );
      return requireRefund(row!);
    });
    const order = {
      reference: `ak-refund-${refund.id}`,
      checkoutReference: refund.intent_id,
      amount: ngn(BigInt(refund.amount_minor)),
    };
    let current = refund;
    try {
      if (current.status === 'requested') {
        current = await this.record(tenant, current, 'dispatching');
        // Only the caller that committed the dispatch claim can issue the POST.
        if (current.outcome === 'recorded') {
          await this.provider.submitTestRefund(order);
          current = await this.record(tenant, current, 'submitted');
        }
      }
      if (current.status !== 'processed') {
        const evidence = await this.provider.findTestRefund(order);
        if (evidence) current = await this.record(tenant, current, evidence);
      }
    } catch (error) {
      if (!(error instanceof ProviderError) || error.code !== 'UNKNOWN_OUTCOME') throw error;
    }
    return present(current);
  }

  async get(tenant: TenantContext, refundId: string): Promise<TestRefund> {
    const [row] = await this.read(tenant, refundId, null, null, 1);
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Sandbox refund not found');
    return present(row);
  }

  async list(tenant: TenantContext, checkoutId: string, before: string | undefined, limit: number) {
    const rows = await this.read(tenant, null, checkoutId, before ?? null, limit + 1);
    const items = rows.slice(0, limit).map(present);
    return { items, nextBefore: rows.length > limit ? items.at(-1)!.id : null };
  }

  private read(
    tenant: TenantContext,
    refundId: string | null,
    checkoutId: string | null,
    before: string | null,
    limit: number,
  ) {
    return withTenant(this.db, tenant, (tx) =>
      tx.query<Omit<RefundRow, 'outcome' | 'version'>>(
        `SELECT id, intent_id, amount_minor, reason, status, accounting_status,
                (lookup_attempts >= 12 AND (lookup_lease_until IS NULL
                  OR lookup_lease_until <= CURRENT_TIMESTAMP)) AS lookup_exhausted
           FROM payments.read_test_checkout_refunds($1, $2, $3, $4, $5)`,
        [scopeOf(tx).sessionId, refundId, checkoutId, before, limit],
      ),
    );
  }

  private record(
    tenant: TenantContext,
    refund: RefundRow,
    change: 'dispatching' | 'submitted' | TestRefundEvidence,
  ) {
    return withTenant(this.db, tenant, async (tx) => {
      const observation = typeof change === 'string' ? null : change;
      const [row] = await tx.query<RefundRow>(
        `SELECT ${FIELDS} FROM payments.record_test_checkout_refund($1, $2, $3, $4, $5, $6)`,
        [
          scopeOf(tx).sessionId,
          refund.id,
          refund.version,
          typeof change === 'string' ? change : change.status,
          observation?.providerId.toString() ?? null,
          observation?.updatedAt ?? null,
        ],
      );
      return requireRefund(row!);
    });
  }
}
