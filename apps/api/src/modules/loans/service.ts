import type {
  CreateLoanProductRequest,
  LoanApplication,
  LoanApplicationDetail,
  LoanApplicationList,
  LoanApplicationListQuery,
  LoanDecisionRequest,
  LoanProduct,
  LoanProductList,
  Money,
  Permission,
  SubmitLoanApplicationRequest,
  UpdateLoanProductRequest,
} from '@alphakolect/contracts';
import { refusalMessage, type BranchResolver } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { AuthContext } from '../../platform/http/authenticate.js';
import { decodeCursor, pageOf } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf, withTenant, type TenantContext, type TenantTx } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import { customersRepository } from '../customers/index.js';
import {
  loansRepository as repo,
  type ApplicationFields,
  type ApplicationWrite,
  type ProductFields,
  type ProductWrite,
} from './repository.js';

// Loans, first slice (P11): products, and applications with their schedules, decided by another person. Nothing is
// disbursed and nothing is posted. Who may act is decided by the router's policy middleware from the endpoint's
// permission and, for the branch-scoped endpoints, the customer's branch, then again by every database function under
// its locks.

const money = (amountMinor: string): Money => ({ amountMinor, currency: 'NGN' });
const iso = (d: Date) => d.toISOString();

const toProduct = (r: ProductFields): LoanProduct => ({
  productId: r.id,
  name: r.name,
  interestRateBp: r.interest_rate_bp,
  frequency: r.frequency,
  installments: r.installments,
  charge: money(r.charge_minor),
  minPrincipal: money(r.min_principal_minor),
  maxPrincipal: money(r.max_principal_minor),
  status: r.status,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  archivedAt: r.archived_at ? iso(r.archived_at) : null,
});

const toApplication = (r: ApplicationFields): LoanApplication => ({
  applicationId: r.id,
  customerId: r.customer_id,
  productId: r.product_id,
  productName: r.product_name,
  interestRateBp: r.interest_rate_bp,
  frequency: r.frequency,
  installments: r.installments,
  charge: money(r.charge_minor),
  principal: money(r.principal_minor),
  interest: money(r.interest_minor),
  total: money(r.total_minor),
  purpose: r.purpose,
  status: r.status,
  submittedByMembershipId: r.submitted_by_membership_id,
  decidedByMembershipId: r.decided_by_membership_id,
  decidedAt: r.decided_at ? iso(r.decided_at) : null,
  decisionReason: r.decision_reason,
  createdAt: iso(r.created_at),
});

type LoanAction =
  | 'loans.product_created'
  | 'loans.product_updated'
  | 'loans.application_submitted'
  | 'loans.application_approved'
  | 'loans.application_rejected'
  | 'loans.application_cancelled';
const REFUSED: Record<LoanAction, { permission: Permission; targetType: string }> = {
  'loans.product_created': { permission: 'merchant.loans.manage', targetType: 'loan_product' },
  'loans.product_updated': { permission: 'merchant.loans.manage', targetType: 'loan_product' },
  'loans.application_submitted': { permission: 'merchant.loans.apply', targetType: 'customer' },
  'loans.application_approved': { permission: 'merchant.loans.approve', targetType: 'loan_application' },
  'loans.application_rejected': { permission: 'merchant.loans.approve', targetType: 'loan_application' },
  'loans.application_cancelled': { permission: 'merchant.loans.apply', targetType: 'loan_application' },
};

const applicationNotFound = () => new AppError(404, 'NOT_FOUND', 'Loan application not found');

export type LoansDeps = { db: Db; audit: Pick<AuditLog, 'recordBestEffort'> };

export class LoansService {
  constructor(private readonly deps: LoansDeps) {}

  /** The branch resolvers of the branch-scoped loan endpoints (P5 §7.6): read before the policy decision. */
  branchResolvers(): Readonly<Record<string, BranchResolver>> {
    const ofCustomer: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        customersRepository.branchOf(tx, String(req.params.customerId)),
      ),
    });
    const ofApplication: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        repo.applicationBranch(tx, String(req.params.applicationId)),
      ),
    });
    const own: BranchResolver = async (_req, auth) => ({ branchId: auth.branchId });
    return {
      listLoanApplications: own,
      submitLoanApplication: ofCustomer,
      getLoanApplication: ofApplication,
      decideLoanApplication: ofApplication,
      cancelLoanApplication: ofApplication,
    };
  }

  async products(tenant: TenantContext, status: string | null): Promise<LoanProductList> {
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.products(tx, status));
    return { items: rows.map(toProduct) };
  }

  async createProduct(
    tenant: TenantContext,
    input: CreateLoanProductRequest,
    ctx: RequestContext,
  ): Promise<LoanProduct> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.createProduct(tx, input, ctx));
    if (r.outcome === 'forbidden') throw await this.refused(tenant, 'loans.product_created', null, ctx);
    return this.productAnswer(r);
  }

  async updateProduct(
    tenant: TenantContext,
    productId: string,
    change: UpdateLoanProductRequest,
    ctx: RequestContext,
  ): Promise<LoanProduct> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.updateProduct(tx, productId, change, ctx));
    if (r.outcome === 'forbidden') throw await this.refused(tenant, 'loans.product_updated', productId, ctx);
    return this.productAnswer(r);
  }

  private productAnswer(r: ProductWrite): LoanProduct {
    switch (r.outcome) {
      case 'ok':
        return toProduct(r as ProductFields);
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Loan product not found');
      case 'name_taken':
        throw new AppError(409, 'NAME_TAKEN', 'An active loan product of the business has this name');
      default:
        throw new AppError(400, 'VALIDATION_ERROR', 'The loan product is not valid');
    }
  }

  async applications(tenant: TenantContext, query: LoanApplicationListQuery): Promise<LoanApplicationList> {
    const scope = `listLoanApplications|customerId=${query.customerId ?? ''}|status=${query.status ?? ''}`;
    const after = decodeCursor(query.cursor, scope);
    const rows = await withTenant(this.deps.db, tenant, (tx) =>
      repo.applications(
        tx,
        { customerId: query.customerId ?? null, status: query.status ?? null },
        { limit: query.limit, after },
      ),
    );
    return pageOf(rows, query.limit, scope, toApplication);
  }

  async application(tenant: TenantContext, applicationId: string): Promise<LoanApplicationDetail> {
    return withTenant(this.deps.db, tenant, async (tx) => {
      const row = await repo.application(tx, applicationId);
      if (!row) throw applicationNotFound();
      return this.withSchedule(tx, row);
    });
  }

  async submit(
    tenant: TenantContext,
    customerId: string,
    input: SubmitLoanApplicationRequest,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<LoanApplicationDetail> {
    const result = await withTenant(this.deps.db, tenant, async (tx) => {
      const r = await repo.submit(
        tx,
        {
          customerId,
          productId: input.productId,
          principalMinor: input.principalMinor,
          purpose: input.purpose ?? null,
          idempotencyKey,
        },
        ctx,
      );
      // A member who may submit but not read gets the application they made, without the schedule's reading reach.
      return r.outcome === 'ok' || r.outcome === 'replayed'
        ? { r, detail: await this.withSchedule(tx, r as ApplicationFields) }
        : { r, detail: null };
    });
    if (result.detail) return result.detail;
    if (result.r.outcome === 'forbidden')
      throw await this.refused(tenant, 'loans.application_submitted', customerId, ctx);
    throw this.applicationRefusal(result.r);
  }

  async decide(
    tenant: TenantContext,
    applicationId: string,
    input: LoanDecisionRequest,
    ctx: RequestContext,
  ): Promise<LoanApplication> {
    const r = await withTenant(this.deps.db, tenant, (tx) =>
      repo.decide(tx, applicationId, input.decision, input.reason, ctx),
    );
    if (r.outcome === 'ok') return toApplication(r as ApplicationFields);
    if (r.outcome === 'forbidden')
      throw await this.refused(
        tenant,
        input.decision === 'approved' ? 'loans.application_approved' : 'loans.application_rejected',
        applicationId,
        ctx,
      );
    throw this.applicationRefusal(r);
  }

  async cancel(
    tenant: TenantContext,
    applicationId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<LoanApplication> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.cancel(tx, applicationId, reason, ctx));
    if (r.outcome === 'ok') return toApplication(r as ApplicationFields);
    if (r.outcome === 'forbidden')
      throw await this.refused(tenant, 'loans.application_cancelled', applicationId, ctx);
    throw this.applicationRefusal(r);
  }

  private async withSchedule(tx: TenantTx, row: ApplicationFields): Promise<LoanApplicationDetail> {
    const schedule = await repo.schedule(tx, row.id);
    return {
      ...toApplication(row),
      schedulePreview: schedule.map((i) => ({
        number: i.number,
        principal: money(i.principal_minor),
        interest: money(i.interest_minor),
        amount: money(i.amount_minor),
      })),
    };
  }

  private applicationRefusal(r: ApplicationWrite): AppError {
    switch (r.outcome) {
      case 'not_found':
        return applicationNotFound();
      case 'key_reused':
        return new AppError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was used with another request',
        );
      case 'already_waiting':
        return new AppError(409, 'APPLICATION_WAITING', 'The customer already has an application waiting');
      case 'self_decision':
        return new AppError(
          403,
          'SELF_APPROVAL_REFUSED',
          'Someone else must approve or reject an application you submitted',
        );
      case 'invalid_status':
      case 'customer_inactive':
        return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'The status does not allow this');
      case 'product_archived':
        return new AppError(422, 'PRODUCT_ARCHIVED', 'This loan product is no longer offered');
      case 'invalid_amount':
        return new AppError(422, 'INVALID_AMOUNT', 'The amount is outside the product’s limits');
      default:
        return new AppError(400, 'VALIDATION_ERROR', 'The request is not valid');
    }
  }

  private async refused(
    tenant: TenantContext,
    action: LoanAction,
    targetId: string | null,
    ctx: RequestContext,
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
    return new AppError(403, 'FORBIDDEN', refusalMessage(permission));
  }
}
