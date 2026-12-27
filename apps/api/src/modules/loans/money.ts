import type {
  ConfirmationAccepted,
  Loan,
  LoanAccepted,
  LoanDefaultCorrectionRequest,
  LoanDefaultRequest,
  LoanDetail,
  LoanList,
  LoanListQuery,
  LoanRepaymentAccepted,
  LoanRepaymentRequest,
  LoanReversalList,
  LoanReversalRequest,
  LoanWriteOffList,
  LoanWriteOffRequest,
  Money,
  Permission,
} from '@alphakolect/contracts';
import { refusalMessage, type BranchResolver } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { AuthContext } from '../../platform/http/authenticate.js';
import { fingerprintOf, inProgress, type Claim, type IdempotencyStore } from '../../platform/idempotency.js';
import { decodeCursor, pageOf } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf, withTenant, type TenantContext } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import { confirmationRefusal, keyedConfirmation } from '../confirmations/index.js';
import {
  loanMoneyRepository as repo,
  type LoanCommandResult,
  type LoanCommandOutcome,
  type LoanFields,
} from './money-repository.js';

// A loan's money (LOAN_ACCOUNTING_CONTRACT.md): opened from an approved application, handed over, or reversed by two
// people. Every rule, posting and state check is the database's, under its locks: here are the answers to its
// refusals and the idempotency of each command.

const money = (amountMinor: string): Money => ({ amountMinor, currency: 'NGN' });
const iso = (d: Date) => d.toISOString();

const toLoan = (r: LoanFields): Loan => ({
  loanId: r.id,
  applicationId: r.application_id,
  customerId: r.customer_id,
  reference: r.reference,
  principal: money(r.principal_minor),
  interest: money(r.interest_minor),
  total: money(r.total_minor),
  charge: money(r.charge_minor),
  frequency: r.frequency,
  installments: r.installments,
  status: r.status,
  paid: money(r.paid_minor),
  openedAt: iso(r.opened_at),
  disbursedAt: r.disbursed_at ? iso(r.disbursed_at) : null,
  disbursedOn: r.disbursed_on,
  closedAt: r.closed_at ? iso(r.closed_at) : null,
});

const REVERSAL_KIND: Record<string, LoanReversalList['items'][number]['kind']> = {
  'loans.disbursement_reversal': 'disbursement',
  'loans.repayment_reversal': 'repayment',
  'loans.write_off_reversal': 'write_off',
};

const loanNotFound = () => new AppError(404, 'NOT_FOUND', 'Loan not found');

function refusal(outcome: Exclude<LoanCommandOutcome, 'ok' | 'forbidden'>, notFound: () => AppError) {
  switch (outcome) {
    case 'not_claimed':
      return inProgress();
    case 'invalid':
      return new AppError(400, 'VALIDATION_ERROR', 'The request is not valid');
    case 'not_found':
      return notFound();
    case 'invalid_status':
    case 'customer_inactive':
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'The status does not allow this');
    case 'already_open':
      return new AppError(409, 'LOAN_ALREADY_OPEN', 'This application already has a loan');
    case 'insufficient_cash':
      return new AppError(409, 'INSUFFICIENT_CASH', 'The books hold less cash than the loan');
    case 'insufficient_savings':
      return new AppError(409, 'INSUFFICIENT_SAVINGS', 'The customer’s savings cannot cover this');
    case 'overpayment':
      return new AppError(409, 'LOAN_OVERPAYMENT', 'That is more than is owed');
    case 'second_person_needed':
      return new AppError(403, 'SECOND_PERSON_NEEDED', 'Someone else must correct this default');
  }
}

type LoanCommand =
  | 'loans.loan_opened'
  | 'loans.loan_cancelled'
  | 'loans.loan_disbursed'
  | 'loans.repayment_recorded'
  | 'loans.loan_defaulted'
  | 'loans.default_corrected';
type Refused = LoanCommand | 'confirmation.requested' | 'confirmation.confirmed' | 'confirmation.withdrawn';
const REFUSED: Record<Refused, { permission: Permission; targetType: string }> = {
  'loans.loan_opened': { permission: 'merchant.loans.disburse', targetType: 'loan_application' },
  'loans.loan_cancelled': { permission: 'merchant.loans.disburse', targetType: 'loan' },
  'loans.loan_disbursed': { permission: 'merchant.loans.disburse', targetType: 'loan' },
  'loans.repayment_recorded': { permission: 'merchant.loans.repay', targetType: 'loan' },
  'loans.loan_defaulted': { permission: 'merchant.loans.default', targetType: 'loan' },
  'loans.default_corrected': { permission: 'merchant.loans.default', targetType: 'loan' },
  'confirmation.requested': { permission: 'merchant.loans.reverse', targetType: 'loan' },
  'confirmation.confirmed': { permission: 'merchant.loans.reverse', targetType: 'confirmation_request' },
  'confirmation.withdrawn': { permission: 'merchant.loans.reverse', targetType: 'confirmation_request' },
};

export type LoanMoneyDeps = {
  db: Db;
  audit: Pick<AuditLog, 'recordBestEffort'>;
  idempotency: IdempotencyStore;
};

export class LoanMoneyService {
  constructor(private readonly deps: LoanMoneyDeps) {}

  /** The branch resolvers of the loan money endpoints (P5 §7.6): read before the policy decision. */
  branchResolvers(): Readonly<Record<string, BranchResolver>> {
    // One resolver per read, each naming it: the lock guard follows a repository call, not a function passed in.
    const own: BranchResolver = async (_req, auth) => ({ branchId: auth.branchId });
    const ofLoan: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        repo.loanBranch(tx, String(req.params.loanId)),
      ),
    });
    const ofApplication: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        repo.applicationBranch(tx, String(req.params.applicationId)),
      ),
    });
    const ofReversal: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        repo.reversalBranch(tx, String(req.params.reversalId)),
      ),
    });
    const ofWriteOff: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        repo.writeOffBranch(tx, String(req.params.writeOffRequestId)),
      ),
    });
    return {
      listLoans: own,
      getLoan: ofLoan,
      openLoan: ofApplication,
      cancelLoan: ofLoan,
      disburseLoan: ofLoan,
      requestLoanDisbursementReversal: ofLoan,
      listLoanReversals: own,
      confirmLoanReversal: ofReversal,
      withdrawLoanReversal: ofReversal,
      recordLoanRepayment: ofLoan,
      requestLoanRepaymentReversal: ofLoan,
      confirmLoanRepaymentReversal: ofReversal,
      recordLoanDefault: ofLoan,
      correctLoanDefault: ofLoan,
      requestLoanWriteOff: ofLoan,
      listLoanWriteOffRequests: own,
      confirmLoanWriteOff: ofWriteOff,
      withdrawLoanWriteOff: ofWriteOff,
      requestLoanWriteOffReversal: ofLoan,
      confirmLoanWriteOffReversal: ofReversal,
    };
  }

  async loans(tenant: TenantContext, query: LoanListQuery): Promise<LoanList> {
    const scope =
      `listLoans|applicationId=${query.applicationId ?? ''}|customerId=${query.customerId ?? ''}` +
      `|status=${query.status ?? ''}`;
    const after = decodeCursor(query.cursor, scope);
    const rows = await withTenant(this.deps.db, tenant, (tx) =>
      repo.loans(
        tx,
        {
          applicationId: query.applicationId ?? null,
          customerId: query.customerId ?? null,
          status: query.status ?? null,
        },
        { limit: query.limit, after },
      ),
    );
    return pageOf(rows, query.limit, scope, toLoan);
  }

  async loan(tenant: TenantContext, loanId: string): Promise<LoanDetail> {
    return withTenant(this.deps.db, tenant, async (tx) => {
      const row = await repo.loan(tx, loanId);
      if (!row) throw loanNotFound();
      const schedule = await repo.schedule(tx, loanId);
      const repayments = await repo.repayments(tx, loanId);
      const mark = await repo.defaultMark(tx, loanId);
      const writeOffs = await repo.writeOffs(tx, loanId);
      return {
        ...toLoan(row),
        defaultMark: mark
          ? {
              markedAt: iso(mark.marked_at),
              markedByMembershipId: mark.marked_by_membership_id,
              reason: mark.reason,
              mine: mark.mine,
            }
          : null,
        writeOffs: writeOffs.map((w) => ({
          writeOffId: w.id,
          number: w.number,
          principal: money(w.principal_minor),
          interest: money(w.interest_minor),
          writtenOffAt: iso(w.written_off_at),
          writtenOffOn: w.written_off_on,
          reversedAt: w.reversed_at ? iso(w.reversed_at) : null,
        })),
        repayments: repayments.map((r) => ({
          repaymentId: r.id,
          number: r.number,
          source: r.source,
          amount: money(r.amount_minor),
          interest: money(r.interest_minor),
          recordedAt: iso(r.recorded_at),
          recordedOn: r.recorded_on,
          reversedAt: r.reversed_at ? iso(r.reversed_at) : null,
        })),
        schedule: schedule.map((i) => ({
          number: i.number,
          dueOn: i.due_on,
          principal: money(i.principal_minor),
          interest: money(i.interest_minor),
          amount: money(i.amount_minor),
          paid: money(i.paid_minor),
        })),
      };
    });
  }

  async open(
    tenant: TenantContext,
    key: string,
    applicationId: string,
    ctx: RequestContext,
  ): Promise<LoanAccepted> {
    const claim: Claim = {
      operation: 'loans.loan_open',
      key,
      fingerprint: fingerprintOf('loans.loan_open', applicationId, {}),
    };
    return this.keyed(
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.open(tx, claim, applicationId, ctx)),
      () => new AppError(404, 'NOT_FOUND', 'Loan application not found'),
      () => this.refused(tenant, 'loans.loan_opened', applicationId, ctx),
    );
  }

  async cancel(
    tenant: TenantContext,
    key: string,
    loanId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<LoanAccepted> {
    const claim: Claim = {
      operation: 'loans.loan_cancel',
      key,
      fingerprint: fingerprintOf('loans.loan_cancel', loanId, { reason }),
    };
    return this.keyed(
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.cancel(tx, claim, loanId, reason, ctx)),
      loanNotFound,
      () => this.refused(tenant, 'loans.loan_cancelled', loanId, ctx),
    );
  }

  async disburse(
    tenant: TenantContext,
    key: string,
    loanId: string,
    ctx: RequestContext,
  ): Promise<LoanAccepted> {
    const claim: Claim = {
      operation: 'loans.disbursement',
      key,
      fingerprint: fingerprintOf('loans.disbursement', loanId, {}),
    };
    return this.keyed(
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.disburse(tx, claim, loanId, ctx)),
      loanNotFound,
      () => this.refused(tenant, 'loans.loan_disbursed', loanId, ctx),
    );
  }

  async requestReversal(
    tenant: TenantContext,
    key: string,
    loanId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.disbursement_reversal_request',
      key,
      fingerprint: fingerprintOf('loans.disbursement_reversal_request', loanId, { reason }),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.requestReversal(tx, claim, loanId, reason, ctx)),
      () => this.refused(tenant, 'confirmation.requested', loanId, ctx),
    );
  }

  async repay(
    tenant: TenantContext,
    key: string,
    loanId: string,
    body: LoanRepaymentRequest,
    ctx: RequestContext,
  ): Promise<LoanRepaymentAccepted> {
    const claim: Claim = {
      operation: 'loans.repayment',
      key,
      fingerprint: fingerprintOf('loans.repayment', loanId, body),
    };
    const stored = await this.keyedStore(
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.repay(tx, claim, loanId, body, ctx)),
      loanNotFound,
      () => this.refused(tenant, 'loans.repayment_recorded', loanId, ctx),
    );
    return { repaymentId: String(stored.repaymentId) };
  }

  async requestRepaymentReversal(
    tenant: TenantContext,
    key: string,
    loanId: string,
    body: { repaymentId: string; reason: string },
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.repayment_reversal_request',
      key,
      fingerprint: fingerprintOf('loans.repayment_reversal_request', loanId, body),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) => repo.requestRepaymentReversal(tx, claim, loanId, body, ctx)),
      () => this.refused(tenant, 'confirmation.requested', loanId, ctx),
    );
  }

  async confirmRepaymentReversal(
    tenant: TenantContext,
    key: string,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.repayment_reversal_confirm',
      key,
      fingerprint: fingerprintOf('loans.repayment_reversal_confirm', reversalId, {}),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) => repo.confirmRepaymentReversal(tx, claim, reversalId, ctx)),
      () => this.refused(tenant, 'confirmation.confirmed', reversalId, ctx),
    );
  }

  async reversals(tenant: TenantContext): Promise<LoanReversalList> {
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.reversals(tx));
    return {
      items: rows.map((r) => ({
        reversalId: r.id,
        kind: REVERSAL_KIND[r.kind]!,
        repaymentId: r.repayment_id,
        amount: money(r.amount_minor),
        loanId: r.loan_id,
        reference: r.reference,
        customerId: r.customer_id,
        reason: r.reason,
        requestedByMembershipId: r.requested_by_membership_id,
        requestedAt: iso(r.requested_at),
        expiresAt: iso(r.expires_at),
        mine: r.mine,
        mayConfirm: r.may_confirm,
        wouldBeAlone: r.would_be_alone,
      })),
    };
  }

  async confirmReversal(
    tenant: TenantContext,
    key: string,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.disbursement_reversal_confirm',
      key,
      fingerprint: fingerprintOf('loans.disbursement_reversal_confirm', reversalId, {}),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.confirmReversal(tx, claim, reversalId, ctx)),
      () => this.refused(tenant, 'confirmation.confirmed', reversalId, ctx),
    );
  }

  async withdrawReversal(
    tenant: TenantContext,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const result = await withTenant(this.deps.db, tenant, (tx) => repo.withdraw(tx, reversalId, ctx));
    if (result.outcome === 'ok' || result.outcome === 'replayed') return { confirmationId: reversalId };
    if (result.outcome === 'forbidden')
      throw await this.refused(tenant, 'confirmation.withdrawn', reversalId, ctx);
    throw confirmationRefusal(result.outcome);
  }

  async markDefaulted(
    tenant: TenantContext,
    key: string,
    loanId: string,
    body: LoanDefaultRequest,
    ctx: RequestContext,
  ): Promise<LoanAccepted> {
    const claim: Claim = {
      operation: 'loans.default',
      key,
      fingerprint: fingerprintOf('loans.default', loanId, body),
    };
    return this.keyed(
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.markDefaulted(tx, claim, loanId, body, ctx)),
      loanNotFound,
      () => this.refused(tenant, 'loans.loan_defaulted', loanId, ctx),
    );
  }

  async correctDefault(
    tenant: TenantContext,
    key: string,
    loanId: string,
    body: LoanDefaultCorrectionRequest,
    ctx: RequestContext,
  ): Promise<LoanAccepted> {
    const claim: Claim = {
      operation: 'loans.default_correction',
      key,
      fingerprint: fingerprintOf('loans.default_correction', loanId, body),
    };
    return this.keyed(
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.correctDefault(tx, claim, loanId, body, ctx)),
      loanNotFound,
      () => this.refused(tenant, 'loans.default_corrected', loanId, ctx),
    );
  }

  async requestWriteOff(
    tenant: TenantContext,
    key: string,
    loanId: string,
    body: LoanWriteOffRequest,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.write_off_request',
      key,
      fingerprint: fingerprintOf('loans.write_off_request', loanId, body),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) => repo.requestWriteOff(tx, claim, loanId, body.reason, ctx)),
      () => this.refused(tenant, 'confirmation.requested', loanId, ctx, 'merchant.loans.write_off'),
    );
  }

  async confirmWriteOff(
    tenant: TenantContext,
    key: string,
    requestId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.write_off_confirm',
      key,
      fingerprint: fingerprintOf('loans.write_off_confirm', requestId, {}),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () => withTenant(this.deps.db, tenant, (tx) => repo.confirmWriteOff(tx, claim, requestId, ctx)),
      () => this.refused(tenant, 'confirmation.confirmed', requestId, ctx, 'merchant.loans.write_off'),
    );
  }

  async waitingWriteOffs(tenant: TenantContext): Promise<LoanWriteOffList> {
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.waitingWriteOffs(tx));
    return {
      items: rows.map((r) => ({
        writeOffRequestId: r.id,
        loanId: r.loan_id,
        reference: r.reference,
        customerId: r.customer_id,
        amount: money(r.amount_minor),
        reason: r.reason,
        requestedByMembershipId: r.requested_by_membership_id,
        requestedAt: iso(r.requested_at),
        expiresAt: iso(r.expires_at),
        mine: r.mine,
        mayConfirm: r.may_confirm,
        wouldBeAlone: r.would_be_alone,
      })),
    };
  }

  async withdrawWriteOff(
    tenant: TenantContext,
    requestId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const result = await withTenant(this.deps.db, tenant, (tx) => repo.withdraw(tx, requestId, ctx));
    if (result.outcome === 'ok' || result.outcome === 'replayed') return { confirmationId: requestId };
    if (result.outcome === 'forbidden')
      throw await this.refused(tenant, 'confirmation.withdrawn', requestId, ctx, 'merchant.loans.write_off');
    throw confirmationRefusal(result.outcome);
  }

  async requestWriteOffReversal(
    tenant: TenantContext,
    key: string,
    loanId: string,
    body: LoanReversalRequest,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.write_off_reversal_request',
      key,
      fingerprint: fingerprintOf('loans.write_off_reversal_request', loanId, body),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) =>
          repo.requestWriteOffReversal(tx, claim, loanId, body.reason, ctx),
        ),
      () => this.refused(tenant, 'confirmation.requested', loanId, ctx),
    );
  }

  async confirmWriteOffReversal(
    tenant: TenantContext,
    key: string,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationAccepted> {
    const claim: Claim = {
      operation: 'loans.write_off_reversal_confirm',
      key,
      fingerprint: fingerprintOf('loans.write_off_reversal_confirm', reversalId, {}),
    };
    return keyedConfirmation(
      this.deps.idempotency,
      tenant,
      claim,
      () =>
        withTenant(this.deps.db, tenant, (tx) => repo.confirmWriteOffReversal(tx, claim, reversalId, ctx)),
      () => this.refused(tenant, 'confirmation.confirmed', reversalId, ctx),
    );
  }

  /** Run a loan command once per Idempotency-Key: a retry gets the first answer, a refusal frees the key. */
  private async keyed(
    tenant: TenantContext,
    claim: Claim,
    command: () => Promise<LoanCommandResult>,
    notFound: () => AppError,
    forbidden: () => Promise<AppError>,
  ): Promise<LoanAccepted> {
    const stored = await this.keyedStore(tenant, claim, command, notFound, forbidden);
    return { loanId: String(stored.loanId) };
  }

  /** The same, answering with what the command stored for retries. */
  private async keyedStore(
    tenant: TenantContext,
    claim: Claim,
    command: () => Promise<LoanCommandResult>,
    notFound: () => AppError,
    forbidden: () => Promise<AppError>,
  ): Promise<Record<string, unknown>> {
    const stored = await this.deps.idempotency.claim(tenant.sessionId, claim);
    if (stored) return stored;
    let result: LoanCommandResult;
    try {
      result = await command();
    } catch (err) {
      await this.deps.idempotency.release(tenant.sessionId, claim);
      throw err;
    }
    if (result.outcome === 'ok')
      return result.repayment_id ? { repaymentId: result.repayment_id } : { loanId: result.loan_id };
    await this.deps.idempotency.release(tenant.sessionId, claim);
    if (result.outcome === 'forbidden') throw await forbidden();
    throw refusal(result.outcome, notFound);
  }

  private async refused(
    tenant: TenantContext,
    action: Refused,
    targetId: string,
    ctx: RequestContext,
    needed?: Permission,
  ): Promise<AppError> {
    const { permission, targetType } = REFUSED[action];
    await this.deps.audit.recordBestEffort({
      action,
      outcome: 'denied',
      merchantId: tenant.merchantId,
      actorIdentityId: tenant.identityId,
      actorAudience: tenant.audience,
      actorMembershipId: tenant.membershipId,
      targetType,
      targetId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
      summary: { reason: 'forbidden' },
    });
    return new AppError(403, 'FORBIDDEN', refusalMessage(needed ?? permission));
  }
}
