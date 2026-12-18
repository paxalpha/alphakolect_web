import { createHash } from 'node:crypto';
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
  status: RefundStatus;
  accounting_status: 'none' | 'pending' | 'posted';
  version: number;
};
type RefundRequest = Readonly<{
  checkoutId: string;
  idempotencyKey: string;
  amountMinor: string;
  reason: string;
}>;

const FIELDS = `outcome, (refund).id, (refund).intent_id, (refund).amount_minor,
  (refund).status, (refund).accounting_status, (refund).version`;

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
    return {
      id: current.id,
      reference: order.reference,
      checkoutId: current.intent_id,
      status: current.status,
      accountingStatus: current.accounting_status,
    };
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
