import type {
  ConfirmationAccepted,
  CustomerSettlement,
  SettlementPayoutRequest,
} from '@alphakolect/contracts';
import { refusalMessage } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { fingerprintOf, type Claim, type IdempotencyStore } from '../../platform/idempotency.js';
import type { RequestContext } from '../../platform/request-context.js';
import { scopeOf, withTenant, type TenantContext, type TenantTx } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import { confirmationRefusal, keyedConfirmation, type ConfirmationResult } from '../confirmations/index.js';

// Money owed to a removed customer (migration 20261227110000): every rule is the database's.

type StateRow = {
  open: boolean;
  confirmation_id: string | null;
  wallet: 'savings' | 'target';
  amount_minor: string;
  payment: 'paid_now' | 'already_paid';
  paid_on: string | null;
  mine: boolean;
  may_confirm: boolean;
  would_be_alone: boolean;
};

type Outcome = ConfirmationResult['outcome'];

export const settlementRepository = {
  /** savings.settlement_of; no row for a customer the caller may not reach. */
  async state(tx: TenantTx, customerId: string): Promise<StateRow | undefined> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<StateRow>(
      `SELECT open, confirmation_id, wallet, amount_minor::text, payment, to_char(paid_on, 'YYYY-MM-DD') AS paid_on,
              mine, may_confirm, would_be_alone
         FROM savings.settlement_of($1, $2)`,
      [sessionId, customerId],
    );
    return row;
  },

  /** savings.request_settlement */
  async request(
    tx: TenantTx,
    claim: Claim,
    customerId: string,
    body: SettlementPayoutRequest,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ConfirmationResult>(
      `SELECT outcome, confirmation_id
         FROM savings.request_settlement($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11)`,
      [
        sessionId,
        customerId,
        claim.key,
        claim.fingerprint,
        body.wallet,
        body.amountMinor,
        body.payment,
        body.paidOn ?? null,
        ctx.ip,
        ctx.userAgent,
        ctx.requestId,
      ],
    );
    return row!;
  },

  /** savings.confirm_settlement */
  async confirm(
    tx: TenantTx,
    claim: Claim,
    customerId: string,
    confirmationId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ outcome: Outcome }>(
      `SELECT outcome FROM savings.confirm_settlement($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        sessionId,
        customerId,
        confirmationId,
        claim.key,
        claim.fingerprint,
        ctx.ip,
        ctx.userAgent,
        ctx.requestId,
      ],
    );
    return { outcome: row!.outcome, confirmation_id: confirmationId };
  },

  /**
   * tenancy.withdraw_confirmation, only for a payout request about this customer: checked first, in the same
   * transaction, so no other request is ever withdrawn through this address.
   */
  async withdraw(
    tx: TenantTx,
    customerId: string,
    confirmationId: string,
    ctx: RequestContext,
  ): Promise<Outcome> {
    const { sessionId } = scopeOf(tx);
    const [theirs] = await tx.query<{ yes: boolean }>(
      `SELECT savings.is_settlement_request($1, $2, $3) AS yes`,
      [sessionId, customerId, confirmationId],
    );
    if (!theirs!.yes) return 'not_found';
    const [row] = await tx.query<{ outcome: Outcome }>(
      `SELECT outcome FROM tenancy.withdraw_confirmation($1, $2, $3, $4, $5)`,
      [sessionId, confirmationId, ctx.ip, ctx.userAgent, ctx.requestId],
    );
    return row!.outcome;
  },
};

type Action = 'confirmation.requested' | 'confirmation.confirmed' | 'confirmation.withdrawn';

export class SettlementService {
  constructor(
    private readonly deps: {
      db: Db;
      audit: Pick<AuditLog, 'recordBestEffort'>;
      idempotency: IdempotencyStore;
    },
  ) {}

  async state(tenant: TenantContext, customerId: string): Promise<CustomerSettlement> {
    const row = await withTenant(this.deps.db, tenant, (tx) => settlementRepository.state(tx, customerId));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Customer not found');
    return {
      open: row.open,
      waiting: row.confirmation_id
        ? {
            confirmationId: row.confirmation_id,
            wallet: row.wallet,
            amount: { amountMinor: row.amount_minor, currency: 'NGN' },
            payment: row.payment,
            paidOn: row.paid_on,
            mine: row.mine,
            mayConfirm: row.may_confirm,
            wouldBeAlone: row.would_be_alone,
          }
        : null,
    };
  }

  async request(
    tenant: TenantContext,
    key: string,
    customerId: string,
    body: SettlementPayoutRequest,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'savings.settlement_request',
      key,
      fingerprint: fingerprintOf('savings.settlement_request', customerId, body),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) =>
          settlementRepository.request(tx, claim, customerId, body, ctx),
        ),
      () => this.refused(tenant, 'confirmation.requested', null, ctx),
    );
  }

  async confirm(
    tenant: TenantContext,
    key: string,
    customerId: string,
    confirmationId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'savings.settlement_confirm',
      key,
      fingerprint: fingerprintOf('savings.settlement_confirm', confirmationId, { customerId }),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) =>
          settlementRepository.confirm(tx, claim, customerId, confirmationId, ctx),
        ),
      () => this.refused(tenant, 'confirmation.confirmed', confirmationId, ctx),
    );
  }

  async withdraw(
    tenant: TenantContext,
    customerId: string,
    confirmationId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const outcome = await withTenant(this.deps.db, tenant, (tx) =>
      settlementRepository.withdraw(tx, customerId, confirmationId, ctx),
    );
    if (outcome === 'forbidden')
      throw await this.refused(tenant, 'confirmation.withdrawn', confirmationId, ctx);
    if (outcome === 'ok' || outcome === 'replayed') return { confirmationId };
    throw confirmationRefusal(outcome);
  }

  private async refused(
    tenant: TenantContext,
    action: Action,
    targetId: string | null,
    ctx: RequestContext,
  ): Promise<AppError> {
    await this.deps.audit.recordBestEffort({
      action,
      outcome: 'denied',
      merchantId: tenant.merchantId,
      actorIdentityId: tenant.identityId,
      actorAudience: tenant.audience,
      actorMembershipId: tenant.membershipId,
      targetType: 'confirmation_request',
      targetId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
      summary: { reason: 'forbidden' },
    });
    return new AppError(403, 'FORBIDDEN', refusalMessage('merchant.withdrawals.create'));
  }
}
