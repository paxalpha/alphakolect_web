import type {
  BillingPlanList,
  CreatePriceRequest,
  InvoiceList,
  MerchantSubscription,
  Money,
  PageQuery,
  Permission,
  PlatformInvoiceList,
  UnbilledDateList,
  PlatformSubscriptionList,
} from '@alphakolect/contracts';
import { refusalMessage } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { AuthContext } from '../../platform/http/authenticate.js';
import { decodeCursor, pageOf, POSITION_AT, type Positioned } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { withTenant, type TenantContext } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import { billingRepository as repo, type InvoiceFields } from './repository.js';

// Billing by hand (P10 slice 1). The business's reads go through its session; a platform command is one call of one
// billing.* function, which locks, checks the permission, writes and records in one transaction; the platform lists are
// sensitive reads (the function records the read and returns the page). Nothing here charges anyone or posts to the books.

const money = (amountMinor: string): Money => ({ amountMinor, currency: 'NGN' });

const toInvoice = (r: InvoiceFields) => ({
  invoiceId: r.id,
  billingOn: r.billing_on,
  periodEnd: r.period_end,
  agentsCounted: r.agents_counted,
  amount: money(r.amount_minor),
  status: r.status,
  issuedAt: r.created_at.toISOString(),
});

type SubscriptionListRow = Positioned & {
  outcome: string;
  merchant_id: string;
  merchant_name: string;
  status: 'trial' | 'active' | 'suspended' | 'cancelled';
  trial_ends_on: string;
  next_invoice_on: string;
  custom_price_minor: string | null;
  owed_minor: string;
  created_at: Date;
};
type InvoiceListRow = Positioned &
  InvoiceFields & { outcome: string; merchant_id: string; merchant_name: string };
type UnbilledRow = Positioned & {
  outcome: string;
  merchant_id: string;
  merchant_name: string;
  billing_on: string;
  reason: 'deactivated' | 'awaiting_price';
};

type DeniedAction =
  | 'billing.price_set'
  | 'billing.subscription_started'
  | 'billing.custom_price_set'
  | 'billing.invoice_issued'
  | 'platform.billing_subscriptions_read'
  | 'platform.billing_invoices_read'
  | 'platform.billing_unbilled_read';

/** What a command answers: its outcome, and the id of what it made. */
type Outcome = { outcome: string; id: string | null };

export type BillingDeps = { db: Db; audit: Pick<AuditLog, 'recordBestEffort'> };

export class BillingService {
  constructor(private readonly deps: BillingDeps) {}

  // ── the business ──

  async subscription(tenant: TenantContext): Promise<MerchantSubscription> {
    const row = await withTenant(this.deps.db, tenant, (tx) => repo.subscription(tx));
    return {
      subscription: row && {
        status: row.status,
        trialEndsOn: row.trial_ends_on,
        nextInvoiceOn: row.next_invoice_on,
        owed: money(row.owed_minor),
      },
    };
  }

  async invoices(tenant: TenantContext, query: PageQuery): Promise<InvoiceList> {
    const scope = 'listMerchantInvoices';
    const after = decodeCursor(query.cursor, scope);
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.invoices(tx, query.limit, after));
    return pageOf(rows, query.limit, scope, toInvoice);
  }

  // ── the platform team ──

  async plans(auth: AuthContext): Promise<BillingPlanList> {
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<{
        id: string;
        min_agents: number;
        max_agents: number;
        price_minor: string;
        effective_from: string;
      }>(
        `SELECT id, min_agents, max_agents, price_minor, effective_from::text AS effective_from
           FROM billing.platform_list_plans($1)`,
        [auth.sessionId],
      ),
    );
    return {
      items: rows.map((r) => ({
        planId: r.id,
        minAgents: r.min_agents,
        maxAgents: r.max_agents,
        price: money(r.price_minor),
        effectiveFrom: r.effective_from,
      })),
    };
  }

  async createPrice(
    auth: AuthContext,
    body: CreatePriceRequest,
    ctx: RequestContext,
  ): Promise<{ planId: string }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<Outcome>(
        `SELECT outcome, id FROM billing.create_price($1, $2, $3, $4::bigint, $5::date, $6, $7, $8)`,
        [
          auth.sessionId,
          body.minAgents,
          body.maxAgents,
          body.priceMinor,
          body.effectiveFrom,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      );
      return row!;
    });
    switch (r.outcome) {
      case 'ok':
        return { planId: r.id! };
      case 'forbidden':
        throw await this.refused(auth, 'billing.price_set', 'platform.billing.prices', null, ctx);
      case 'already_exists':
        throw new AppError(409, 'ALREADY_EXISTS', 'That band already has a price from that date');
      default:
        throw new AppError(400, 'VALIDATION_ERROR', 'A new price starts at least 30 days from today');
    }
  }

  async startSubscription(
    auth: AuthContext,
    merchantId: string,
    ctx: RequestContext,
  ): Promise<{ subscriptionId: string }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<Outcome>(
        `SELECT outcome, id FROM billing.start_subscription($1, $2, $3, $4, $5)`,
        [auth.sessionId, merchantId, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    switch (r.outcome) {
      case 'ok':
        return { subscriptionId: r.id! };
      case 'forbidden':
        throw await this.refused(
          auth,
          'billing.subscription_started',
          'platform.billing.manage',
          merchantId,
          ctx,
        );
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Business not found');
      case 'already_exists':
        throw new AppError(409, 'ALREADY_EXISTS', 'This business has a subscription already');
      default:
        throw new AppError(
          409,
          'INVALID_LIFECYCLE_TRANSITION',
          'The business is deactivated or has not confirmed its email',
        );
    }
  }

  async setCustomPrice(
    auth: AuthContext,
    merchantId: string,
    priceMinor: string,
    ctx: RequestContext,
  ): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<Outcome>(
        `SELECT outcome, id FROM billing.set_custom_price($1, $2, $3::bigint, $4, $5, $6)`,
        [auth.sessionId, merchantId, priceMinor, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    switch (r.outcome) {
      case 'ok':
        return;
      case 'forbidden':
        throw await this.refused(
          auth,
          'billing.custom_price_set',
          'platform.billing.custom_price',
          merchantId,
          ctx,
        );
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'This business has no subscription');
      default:
        throw new AppError(400, 'VALIDATION_ERROR', 'The price is not valid');
    }
  }

  async issueInvoices(auth: AuthContext, ctx: RequestContext): Promise<{ issued: number; unbilled: number }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string; issued: number; unbilled: number }>(
        `SELECT outcome, issued, unbilled FROM billing.issue_invoices($1, $2, $3, $4)`,
        [auth.sessionId, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    if (r.outcome === 'forbidden')
      throw await this.refused(auth, 'billing.invoice_issued', 'platform.billing.manage', null, ctx);
    return { issued: r.issued, unbilled: r.unbilled };
  }

  async platformSubscriptions(
    auth: AuthContext,
    query: PageQuery,
    ctx: RequestContext,
  ): Promise<PlatformSubscriptionList> {
    const scope = 'listBillingSubscriptions';
    const after = decodeCursor(query.cursor, scope);
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<SubscriptionListRow>(
        `SELECT outcome, id, merchant_id, merchant_name, status, trial_ends_on::text AS trial_ends_on,
                next_invoice_on::text AS next_invoice_on, custom_price_minor, owed_minor, created_at, ${POSITION_AT}
           FROM billing.platform_list_subscriptions($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
        [
          auth.sessionId,
          query.limit,
          after?.at ?? null,
          after?.id ?? null,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      ),
    );
    if (rows[0]?.outcome === 'forbidden')
      throw await this.refused(
        auth,
        'platform.billing_subscriptions_read',
        'platform.billing.read',
        null,
        ctx,
      );
    return pageOf(rows, query.limit, scope, (r) => ({
      subscriptionId: r.id,
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
      status: r.status,
      trialEndsOn: r.trial_ends_on,
      nextInvoiceOn: r.next_invoice_on,
      customPrice: r.custom_price_minor === null ? null : money(r.custom_price_minor),
      owed: money(r.owed_minor),
      startedAt: r.created_at.toISOString(),
    }));
  }

  async platformInvoices(
    auth: AuthContext,
    query: PageQuery,
    ctx: RequestContext,
  ): Promise<PlatformInvoiceList> {
    const scope = 'listBillingInvoices';
    const after = decodeCursor(query.cursor, scope);
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<InvoiceListRow>(
        `SELECT outcome, id, merchant_id, merchant_name, billing_on::text AS billing_on,
                period_end::text AS period_end, agents_counted, amount_minor, status, created_at, ${POSITION_AT}
           FROM billing.platform_list_invoices($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
        [
          auth.sessionId,
          query.limit,
          after?.at ?? null,
          after?.id ?? null,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      ),
    );
    if (rows[0]?.outcome === 'forbidden')
      throw await this.refused(auth, 'platform.billing_invoices_read', 'platform.billing.read', null, ctx);
    return pageOf(rows, query.limit, scope, (r) => ({
      ...toInvoice(r),
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
    }));
  }

  async platformUnbilled(
    auth: AuthContext,
    query: PageQuery,
    ctx: RequestContext,
  ): Promise<UnbilledDateList> {
    const scope = 'listUnbilledDates';
    const after = decodeCursor(query.cursor, scope);
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<UnbilledRow>(
        `SELECT outcome, id, merchant_id, merchant_name, billing_on::text AS billing_on, reason, created_at,
                ${POSITION_AT}
           FROM billing.platform_list_unbilled($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
        [
          auth.sessionId,
          query.limit,
          after?.at ?? null,
          after?.id ?? null,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      ),
    );
    if (rows[0]?.outcome === 'forbidden')
      throw await this.refused(auth, 'platform.billing_unbilled_read', 'platform.billing.read', null, ctx);
    return pageOf(rows, query.limit, scope, (r) => ({
      periodId: r.id,
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
      billingOn: r.billing_on,
      reason: r.reason,
    }));
  }

  /** A refusal by the database alone (a permission withdrawn between the two checks), recorded best effort. */
  private async refused(
    auth: AuthContext,
    action: DeniedAction,
    permission: Permission,
    targetId: string | null,
    ctx: RequestContext,
  ): Promise<AppError> {
    await this.deps.audit.recordBestEffort({
      action,
      outcome: 'denied',
      actorIdentityId: auth.identityId,
      actorAudience: 'platform',
      actorMembershipId: auth.membershipId,
      targetType: targetId ? 'billing' : null,
      targetId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
      summary: { reason: 'forbidden' },
    });
    return new AppError(403, 'FORBIDDEN', refusalMessage(permission));
  }
}
