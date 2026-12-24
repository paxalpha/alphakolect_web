import type {
  CreateInvestmentProductRequest,
  InvestmentApplication,
  InvestmentApplicationList,
  InvestmentApplicationListQuery,
  InvestmentDecisionRequest,
  InvestmentProduct,
  InvestmentProductList,
  Money,
  Permission,
  SubmitInvestmentApplicationRequest,
  UpdateInvestmentProductRequest,
} from '@alphakolect/contracts';
import { refusalMessage, type BranchResolver } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { AuthContext } from '../../platform/http/authenticate.js';
import { decodeCursor, pageOf } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf, withTenant, type TenantContext } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import { customersRepository } from '../customers/index.js';
import {
  investmentsRepository as repo,
  type ApplicationFields,
  type ApplicationWrite,
  type ProductFields,
  type ProductWrite,
} from './repository.js';

// Investments, first slice (P11): products, and applications with a preview of the return, decided by another person.
// Nothing is taken in or paid out and nothing is posted. Who may act is decided by the router's policy middleware from the endpoint's
// permission and, for the branch-scoped endpoints, the customer's branch, then again by every database function under
// its locks.

const money = (amountMinor: string): Money => ({ amountMinor, currency: 'NGN' });
const iso = (d: Date) => d.toISOString();

const toProduct = (r: ProductFields): InvestmentProduct => ({
  productId: r.id,
  name: r.name,
  rateBp: r.rate_bp,
  termDays: r.term_days,
  minPrincipal: money(r.min_principal_minor),
  maxPrincipal: money(r.max_principal_minor),
  status: r.status,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  archivedAt: r.archived_at ? iso(r.archived_at) : null,
});

const toApplication = (r: ApplicationFields): InvestmentApplication => ({
  applicationId: r.id,
  customerId: r.customer_id,
  productId: r.product_id,
  productName: r.product_name,
  rateBp: r.rate_bp,
  termDays: r.term_days,
  principal: money(r.principal_minor),
  returnPreview: money(r.interest_minor),
  totalPreview: money(r.total_minor),
  purpose: r.purpose,
  status: r.status,
  submittedByMembershipId: r.submitted_by_membership_id,
  decidedByMembershipId: r.decided_by_membership_id,
  decidedAt: r.decided_at ? iso(r.decided_at) : null,
  decisionReason: r.decision_reason,
  createdAt: iso(r.created_at),
});

type InvestmentAction =
  | 'investments.product_created'
  | 'investments.product_updated'
  | 'investments.application_submitted'
  | 'investments.application_approved'
  | 'investments.application_rejected'
  | 'investments.application_cancelled';
const REFUSED: Record<InvestmentAction, { permission: Permission; targetType: string }> = {
  'investments.product_created': {
    permission: 'merchant.investments.manage',
    targetType: 'investment_product',
  },
  'investments.product_updated': {
    permission: 'merchant.investments.manage',
    targetType: 'investment_product',
  },
  'investments.application_submitted': { permission: 'merchant.investments.apply', targetType: 'customer' },
  'investments.application_approved': {
    permission: 'merchant.investments.approve',
    targetType: 'investment_application',
  },
  'investments.application_rejected': {
    permission: 'merchant.investments.approve',
    targetType: 'investment_application',
  },
  'investments.application_cancelled': {
    permission: 'merchant.investments.apply',
    targetType: 'investment_application',
  },
};

const applicationNotFound = () => new AppError(404, 'NOT_FOUND', 'Investment application not found');

export type InvestmentsDeps = { db: Db; audit: Pick<AuditLog, 'recordBestEffort'> };

export class InvestmentsService {
  constructor(private readonly deps: InvestmentsDeps) {}

  /** The branch resolvers of the branch-scoped investment endpoints (P5 §7.6): read before the policy decision. */
  branchResolvers(): Readonly<Record<string, BranchResolver>> {
    const ofCustomer: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        customersRepository.branchOf(tx, String(req.params.customerId)),
      ),
    });
    const ofApplication: BranchResolver = async (req, auth) => ({
      branchId: await withTenant(this.deps.db, tenantContextOf(auth as AuthContext), (tx) =>
        repo.applicationBranch(tx, String(req.params.investmentApplicationId)),
      ),
    });
    const own: BranchResolver = async (_req, auth) => ({ branchId: auth.branchId });
    return {
      listInvestmentApplications: own,
      submitInvestmentApplication: ofCustomer,
      getInvestmentApplication: ofApplication,
      decideInvestmentApplication: ofApplication,
      cancelInvestmentApplication: ofApplication,
    };
  }

  async products(tenant: TenantContext, status: string | null): Promise<InvestmentProductList> {
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.products(tx, status));
    return { items: rows.map(toProduct) };
  }

  async createProduct(
    tenant: TenantContext,
    input: CreateInvestmentProductRequest,
    ctx: RequestContext,
  ): Promise<InvestmentProduct> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.createProduct(tx, input, ctx));
    if (r.outcome === 'forbidden') throw await this.refused(tenant, 'investments.product_created', null, ctx);
    return this.productAnswer(r);
  }

  async updateProduct(
    tenant: TenantContext,
    productId: string,
    change: UpdateInvestmentProductRequest,
    ctx: RequestContext,
  ): Promise<InvestmentProduct> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.updateProduct(tx, productId, change, ctx));
    if (r.outcome === 'forbidden')
      throw await this.refused(tenant, 'investments.product_updated', productId, ctx);
    return this.productAnswer(r);
  }

  private productAnswer(r: ProductWrite): InvestmentProduct {
    switch (r.outcome) {
      case 'ok':
        return toProduct(r as ProductFields);
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Investment product not found');
      case 'name_taken':
        throw new AppError(409, 'NAME_TAKEN', 'An active investment product of the business has this name');
      default:
        throw new AppError(400, 'VALIDATION_ERROR', 'The investment product is not valid');
    }
  }

  async applications(
    tenant: TenantContext,
    query: InvestmentApplicationListQuery,
  ): Promise<InvestmentApplicationList> {
    const scope = `listInvestmentApplications|customerId=${query.customerId ?? ''}|status=${query.status ?? ''}`;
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

  async application(tenant: TenantContext, applicationId: string): Promise<InvestmentApplication> {
    const row = await withTenant(this.deps.db, tenant, (tx) => repo.application(tx, applicationId));
    if (!row) throw applicationNotFound();
    return toApplication(row);
  }

  async submit(
    tenant: TenantContext,
    customerId: string,
    input: SubmitInvestmentApplicationRequest,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<InvestmentApplication> {
    const r = await withTenant(this.deps.db, tenant, (tx) =>
      repo.submit(
        tx,
        {
          customerId,
          productId: input.productId,
          principalMinor: input.principalMinor,
          purpose: input.purpose ?? null,
          idempotencyKey,
        },
        ctx,
      ),
    );
    if (r.outcome === 'ok' || r.outcome === 'replayed') return toApplication(r as ApplicationFields);
    if (r.outcome === 'forbidden')
      throw await this.refused(tenant, 'investments.application_submitted', customerId, ctx);
    throw this.applicationRefusal(r);
  }

  async decide(
    tenant: TenantContext,
    applicationId: string,
    input: InvestmentDecisionRequest,
    ctx: RequestContext,
  ): Promise<InvestmentApplication> {
    const r = await withTenant(this.deps.db, tenant, (tx) =>
      repo.decide(tx, applicationId, input.decision, input.reason, ctx),
    );
    if (r.outcome === 'ok') return toApplication(r as ApplicationFields);
    if (r.outcome === 'forbidden')
      throw await this.refused(
        tenant,
        input.decision === 'approved'
          ? 'investments.application_approved'
          : 'investments.application_rejected',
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
  ): Promise<InvestmentApplication> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.cancel(tx, applicationId, reason, ctx));
    if (r.outcome === 'ok') return toApplication(r as ApplicationFields);
    if (r.outcome === 'forbidden')
      throw await this.refused(tenant, 'investments.application_cancelled', applicationId, ctx);
    throw this.applicationRefusal(r);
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
        return new AppError(422, 'PRODUCT_ARCHIVED', 'This investment product is no longer offered');
      case 'invalid_amount':
        return new AppError(422, 'INVALID_AMOUNT', 'The amount is outside the product’s limits');
      default:
        return new AppError(400, 'VALIDATION_ERROR', 'The request is not valid');
    }
  }

  private async refused(
    tenant: TenantContext,
    action: InvestmentAction,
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
