import type {
  BillingPlanList,
  CreatePriceRequest,
  InvoiceList,
  MerchantSubscription,
  Money,
  PageQuery,
  BillingNoticeProblemList,
  CurrentPaymentAccount,
  ProposePaymentAccountRequest,
  PlatformPaymentAccount,
  PriceOutlook,
  InvoiceDocument,
  AutomaticIssuing,
  InvoiceCancellationList,
  PaymentClaimRequest,
  PaymentList,
  PlatformPaymentList,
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
import {
  billingRepository as repo,
  type InvoiceFields,
  type PaymentAccountRow,
  type PaymentFields,
} from './repository.js';

// Billing by hand (P10 slice 1). The business's reads go through its session; a platform command is one call of one
// billing.* function, which locks, checks the permission, writes and records in one transaction; the platform lists are
// sensitive reads (the function records the read and returns the page). Nothing here charges anyone or posts to the books.

const money = (amountMinor: string): Money => ({ amountMinor, currency: 'NGN' });

const accountOf = (r: {
  account_name: string | null;
  bank_name: string | null;
  account_number: string | null;
  instructions: string | null;
}) =>
  r.account_name && r.bank_name && r.account_number
    ? {
        accountName: r.account_name,
        bankName: r.bank_name,
        accountNumber: r.account_number,
        instructions: r.instructions ?? '',
      }
    : null;

const toPaymentAccount = (r: PaymentAccountRow | null): CurrentPaymentAccount => ({
  account: r ? accountOf(r) : null,
  updating: r?.hidden ?? false,
});

// A number as it is stored: a bigint, far below what a double holds exactly.
const invoiceNumber = (n: string | null) => (n === null ? null : Number(n));

const toInvoice = (r: InvoiceFields) => ({
  invoiceId: r.id,
  number: invoiceNumber(r.number),
  billingOn: r.billing_on,
  periodEnd: r.period_end,
  agentsCounted: r.agents_counted,
  amount: money(r.amount_minor),
  status: r.status,
  issuedAt: r.created_at.toISOString(),
  lastPayOn: r.last_pay_on,
});

const toPayment = (r: PaymentFields) => ({
  paymentId: r.id,
  invoiceId: r.invoice_id,
  billingOn: r.billing_on,
  amount: money(r.amount_minor),
  method: r.method,
  reference: r.reference,
  status: r.status,
  rejectionReason: r.rejection_reason,
  submittedAt: r.created_at.toISOString(),
});

type PaymentListRow = Positioned &
  PaymentFields & {
    outcome: string;
    merchant_id: string;
    merchant_name: string;
    submitted_by_you: boolean;
  };

/** Why a claimed payment was not stored. */
function claimRefusal(outcome: string): AppError {
  switch (outcome) {
    case 'not_found':
      return new AppError(404, 'NOT_FOUND', 'Invoice not found');
    case 'amount_mismatch':
      return new AppError(400, 'VALIDATION_ERROR', 'The amount must be the invoice’s amount');
    case 'pending_exists':
      return new AppError(409, 'ALREADY_EXISTS', 'A payment for this invoice is already waiting');
    case 'already_paid':
    case 'not_payable':
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This invoice is not to be paid');
    case 'key_reused':
      return new AppError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was used with another request',
      );
    default:
      return new AppError(400, 'VALIDATION_ERROR', 'The payment is not valid');
  }
}

function cancellationRefusal(outcome: string): AppError {
  switch (outcome) {
    case 'already_requested':
      return new AppError(409, 'ALREADY_EXISTS', 'A cancellation of this invoice is already waiting');
    case 'already_decided':
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This cancellation was already decided');
    case 'already_paid':
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'A paid invoice cannot be cancelled');
    case 'not_payable':
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This invoice was already cancelled');
    case 'payment_pending':
      return new AppError(
        409,
        'INVALID_LIFECYCLE_TRANSITION',
        'Decide the payment waiting for this invoice first',
      );
    default:
      return new AppError(400, 'VALIDATION_ERROR', 'A cancellation needs a reason');
  }
}

type CancellationListRow = Positioned & {
  outcome: string;
  merchant_id: string;
  merchant_name: string;
  invoice_id: string;
  billing_on: string;
  amount_minor: string;
  reason: string;
  status: 'requested' | 'confirmed' | 'declined';
  requested_by_you: boolean;
  created_at: Date;
  invoice_status: 'issued' | 'paid' | 'void';
};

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
type NoticeProblemRow = Positioned & {
  outcome: string;
  merchant_id: string;
  merchant_name: string;
  billing_on: string;
  amount_minor: string;
  problem: 'failed' | 'nobody';
  attempts: number;
  has_owner: boolean;
};
type InvoiceListRow = Positioned &
  InvoiceFields & {
    outcome: string;
    merchant_id: string;
    merchant_name: string;
    warning: 'waiting' | 'shown' | 'nobody' | 'failed' | null;
  };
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
  | 'platform.billing_unbilled_read'
  | 'platform.billing_payments_read'
  | 'billing.payment_submitted'
  | 'billing.payment_confirmed'
  | 'billing.payment_rejected'
  | 'billing.cancellation_requested'
  | 'billing.invoice_cancelled'
  | 'billing.cancellation_declined'
  | 'platform.billing_cancellations_read'
  | 'billing.notice_resent'
  | 'billing.payment_account_proposed'
  | 'billing.payment_account_confirmed'
  | 'billing.payment_account_hidden'
  | 'billing.automatic_issuing_set'
  | 'platform.billing_notices_read';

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

  async invoiceDocument(tenant: TenantContext, invoiceId: string): Promise<InvoiceDocument> {
    const r = await withTenant(this.deps.db, tenant, (tx) => repo.invoiceDocument(tx, invoiceId));
    if (!r) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
    return {
      number: invoiceNumber(r.number),
      businessName: r.business_name,
      billingOn: r.billing_on,
      periodEnd: r.period_end,
      agentsCounted: r.agents_counted,
      amount: money(r.amount_minor),
      status: r.status,
      issuedAt: r.issued_at.toISOString(),
      lastPayOn: r.last_pay_on,
      receipt:
        r.confirmed_on && r.paid_method && r.paid_reference !== null
          ? { confirmedAt: r.confirmed_on.toISOString(), method: r.paid_method, reference: r.paid_reference }
          : null,
    };
  }

  async priceOutlook(tenant: TenantContext): Promise<PriceOutlook> {
    const { next, plans } = await withTenant(this.deps.db, tenant, (tx) => repo.priceOutlook(tx));
    return {
      nextCharge: next && {
        billingOn: next.next_on,
        agents: next.agents,
        expected: next.expected_minor === null ? null : money(next.expected_minor),
      },
      prices: plans.map((p) => ({
        minAgents: p.min_agents,
        maxAgents: p.max_agents,
        price: money(p.price_minor),
        effectiveFrom: p.effective_from,
      })),
    };
  }

  async paymentAccount(tenant: TenantContext): Promise<CurrentPaymentAccount> {
    return toPaymentAccount(await withTenant(this.deps.db, tenant, (tx) => repo.paymentAccount(tx)));
  }

  async invoices(tenant: TenantContext, query: PageQuery): Promise<InvoiceList> {
    const scope = 'listMerchantInvoices';
    const after = decodeCursor(query.cursor, scope);
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.invoices(tx, query.limit, after));
    return pageOf(rows, query.limit, scope, toInvoice);
  }

  async payments(tenant: TenantContext, query: PageQuery): Promise<PaymentList> {
    const scope = 'listMerchantPayments';
    const after = decodeCursor(query.cursor, scope);
    const rows = await withTenant(this.deps.db, tenant, (tx) => repo.payments(tx, query.limit, after));
    return pageOf(rows, query.limit, scope, toPayment);
  }

  /** The business's claim: the same key and request give the same payment. */
  async submitPayment(
    auth: AuthContext,
    body: PaymentClaimRequest,
    key: string,
    ctx: RequestContext,
  ): Promise<{ paymentId: string }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<Outcome>(
        `SELECT outcome, id FROM billing.submit_payment($1, $2, $3::bigint, $4, $5, $6, $7, $8, $9)`,
        [
          auth.sessionId,
          body.invoiceId,
          body.amountMinor,
          body.method,
          body.reference,
          key,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      );
      return row!;
    });
    if (r.outcome === 'ok' || r.outcome === 'replayed') return { paymentId: r.id! };
    if (r.outcome === 'forbidden')
      throw await this.refused(auth, 'billing.payment_submitted', 'merchant.subscription.pay', null, ctx);
    throw claimRefusal(r.outcome);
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
                period_end::text AS period_end, agents_counted, amount_minor, status, created_at,
                last_pay_on::text AS last_pay_on, warning, number, ${POSITION_AT}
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
      ownerNotice: r.warning,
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

  async recordPayment(
    auth: AuthContext,
    body: PaymentClaimRequest,
    key: string,
    ctx: RequestContext,
  ): Promise<{ paymentId: string }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<Outcome>(
        `SELECT outcome, id FROM billing.record_payment($1, $2, $3::bigint, $4, $5, $6, $7, $8, $9)`,
        [
          auth.sessionId,
          body.invoiceId,
          body.amountMinor,
          body.method,
          body.reference,
          key,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      );
      return row!;
    });
    if (r.outcome === 'ok' || r.outcome === 'replayed') return { paymentId: r.id! };
    if (r.outcome === 'forbidden')
      throw await this.refused(auth, 'billing.payment_submitted', 'platform.billing.record', null, ctx);
    throw claimRefusal(r.outcome);
  }

  async decidePayment(
    auth: AuthContext,
    paymentId: string,
    decision: 'confirmed' | 'rejected',
    reason: string | null,
    ctx: RequestContext,
  ): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM billing.decide_payment($1, $2, $3, $4, $5, $6, $7)`,
        [auth.sessionId, paymentId, decision, reason, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    const action = decision === 'confirmed' ? 'billing.payment_confirmed' : 'billing.payment_rejected';
    switch (r.outcome) {
      case 'ok':
      case 'replayed':
        return;
      case 'forbidden':
        throw await this.refused(auth, action, 'platform.billing.verify', paymentId, ctx);
      case 'same_person':
        await this.refused(auth, action, 'platform.billing.verify', paymentId, ctx);
        throw new AppError(403, 'FORBIDDEN', 'Someone else must decide a payment you recorded');
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Payment not found');
      case 'already_decided':
        throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This payment was already decided');
      case 'reference_used':
        throw new AppError(409, 'ALREADY_EXISTS', 'That reference already paid another invoice');
      default:
        throw new AppError(400, 'VALIDATION_ERROR', 'A rejection needs a reason');
    }
  }

  async platformPayments(
    auth: AuthContext,
    query: PageQuery,
    ctx: RequestContext,
  ): Promise<PlatformPaymentList> {
    const scope = 'listBillingPayments';
    const after = decodeCursor(query.cursor, scope);
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<PaymentListRow>(
        `SELECT outcome, id, merchant_id, merchant_name, invoice_id, billing_on::text AS billing_on, amount_minor,
                method, reference, status, rejection_reason, submitted_by_you, created_at, ${POSITION_AT}
           FROM billing.platform_list_payments($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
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
      throw await this.refused(auth, 'platform.billing_payments_read', 'platform.billing.read', null, ctx);
    return pageOf(rows, query.limit, scope, (r) => ({
      ...toPayment(r),
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
      submittedByYou: r.submitted_by_you,
    }));
  }

  // ── cancelling an invoice issued by mistake ──

  /** The same person asking again with the same reason gets the open request. */
  async requestCancellation(
    auth: AuthContext,
    invoiceId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<{ cancellationId: string }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<Outcome>(
        `SELECT outcome, id FROM billing.request_cancellation($1, $2, $3, $4, $5, $6)`,
        [auth.sessionId, invoiceId, reason, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    if (r.outcome === 'ok' || r.outcome === 'replayed') return { cancellationId: r.id! };
    if (r.outcome === 'forbidden')
      throw await this.refused(auth, 'billing.cancellation_requested', 'platform.billing.record', null, ctx);
    if (r.outcome === 'not_found') throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
    throw cancellationRefusal(r.outcome);
  }

  async decideCancellation(
    auth: AuthContext,
    cancellationId: string,
    decision: 'confirmed' | 'declined',
    ctx: RequestContext,
  ): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM billing.decide_cancellation($1, $2, $3, $4, $5, $6)`,
        [auth.sessionId, cancellationId, decision, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    const action = decision === 'confirmed' ? 'billing.invoice_cancelled' : 'billing.cancellation_declined';
    switch (r.outcome) {
      case 'ok':
      case 'replayed':
        return;
      case 'forbidden':
        throw await this.refused(auth, action, 'platform.billing.verify', cancellationId, ctx);
      case 'same_person':
        await this.refused(auth, action, 'platform.billing.verify', cancellationId, ctx);
        throw new AppError(403, 'FORBIDDEN', 'Someone else must confirm a cancellation you asked for');
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Cancellation not found');
      default:
        throw cancellationRefusal(r.outcome);
    }
  }

  async platformCancellations(
    auth: AuthContext,
    query: PageQuery,
    ctx: RequestContext,
  ): Promise<InvoiceCancellationList> {
    const scope = 'listInvoiceCancellations';
    const after = decodeCursor(query.cursor, scope);
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<CancellationListRow>(
        `SELECT outcome, id, merchant_id, merchant_name, invoice_id, billing_on::text AS billing_on, amount_minor,
                reason, status, invoice_status, requested_by_you, created_at, ${POSITION_AT}
           FROM billing.platform_list_cancellations($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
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
        'platform.billing_cancellations_read',
        'platform.billing.read',
        null,
        ctx,
      );
    return pageOf(rows, query.limit, scope, (r) => ({
      cancellationId: r.id,
      invoiceId: r.invoice_id,
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
      billingOn: r.billing_on,
      amount: money(r.amount_minor),
      reason: r.reason,
      status: r.status,
      invoiceStatus: r.invoice_status,
      requestedByYou: r.requested_by_you,
      requestedAt: r.created_at.toISOString(),
    }));
  }

  async platformNoticeProblems(
    auth: AuthContext,
    query: PageQuery,
    ctx: RequestContext,
  ): Promise<BillingNoticeProblemList> {
    const scope = 'listBillingNoticeProblems';
    const after = decodeCursor(query.cursor, scope);
    const rows = await this.deps.db.transaction((tx) =>
      tx.query<NoticeProblemRow>(
        `SELECT outcome, id, merchant_id, merchant_name, billing_on::text AS billing_on, amount_minor, problem,
                attempts, has_owner, created_at, ${POSITION_AT}
           FROM billing.platform_list_notice_problems($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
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
      throw await this.refused(auth, 'platform.billing_notices_read', 'platform.billing.read', null, ctx);
    return pageOf(rows, query.limit, scope, (r) => ({
      invoiceId: r.id,
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
      billingOn: r.billing_on,
      amount: money(r.amount_minor),
      problem: r.problem,
      attempts: r.attempts,
      hasOwner: r.has_owner,
    }));
  }

  async resendNotice(auth: AuthContext, invoiceId: string, ctx: RequestContext): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM billing.resend_notice($1, $2, $3, $4, $5)`,
        [auth.sessionId, invoiceId, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    switch (r.outcome) {
      case 'ok':
        return;
      case 'forbidden':
        throw await this.refused(auth, 'billing.notice_resent', 'platform.billing.manage', invoiceId, ctx);
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
      case 'no_owner':
        throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This business has no active owner to tell');
      case 'not_payable':
        throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This invoice is not to be paid');
      default:
        throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This notice has not failed');
    }
  }

  async platformPaymentAccount(auth: AuthContext): Promise<PlatformPaymentAccount> {
    const { shown, waiting } = await this.deps.db.transaction(async (tx) => {
      const [shown] = await tx.query<PaymentAccountRow>(
        `SELECT account_name, bank_name, account_number, instructions, hidden
           FROM billing.current_payment_account($1)`,
        [auth.sessionId],
      );
      const [waiting] = await tx.query<{
        change_id: string;
        account_name: string;
        bank_name: string;
        account_number: string;
        instructions: string;
        proposed_at: Date;
        proposed_by_you: boolean;
      }>(
        `SELECT change_id, account_name, bank_name, account_number, instructions, proposed_at, proposed_by_you
           FROM billing.proposed_payment_account($1)`,
        [auth.sessionId],
      );
      return { shown, waiting };
    });
    return {
      ...toPaymentAccount(shown ?? null),
      proposal: waiting
        ? {
            changeId: waiting.change_id,
            account: accountOf(waiting)!,
            proposedAt: waiting.proposed_at.toISOString(),
            proposedByYou: waiting.proposed_by_you,
          }
        : null,
    };
  }

  async proposePaymentAccount(
    auth: AuthContext,
    body: ProposePaymentAccountRequest,
    ctx: RequestContext,
  ): Promise<{ changeId: string }> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string; change_id: string | null }>(
        `SELECT outcome, change_id FROM billing.propose_payment_account($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          auth.sessionId,
          body.accountName,
          body.bankName,
          body.accountNumber,
          body.instructions,
          ctx.ip,
          ctx.userAgent,
          ctx.requestId,
        ],
      );
      return row!;
    });
    if (r.outcome === 'ok') return { changeId: r.change_id! };
    if (r.outcome === 'forbidden')
      throw await this.refused(
        auth,
        'billing.payment_account_proposed',
        'platform.billing.account',
        null,
        ctx,
      );
    if (r.outcome === 'unchanged')
      throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This is the account businesses see already');
    throw new AppError(400, 'VALIDATION_ERROR', 'Give the account name, bank and ten-digit account number');
  }

  async automaticIssuing(auth: AuthContext): Promise<AutomaticIssuing> {
    const [row] = await this.deps.db.transaction((tx) =>
      tx.query<{ enabled: boolean }>(`SELECT enabled FROM billing.automatic_issuing_state($1)`, [
        auth.sessionId,
      ]),
    );
    // no row only if the permission was withdrawn between the two checks: then the switch reads as off
    return { enabled: row?.enabled ?? false };
  }

  async setAutomaticIssuing(auth: AuthContext, enabled: boolean, ctx: RequestContext): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM billing.set_automatic_issuing($1, $2, $3, $4, $5)`,
        [auth.sessionId, enabled, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    if (r.outcome !== 'ok')
      throw await this.refused(auth, 'billing.automatic_issuing_set', 'platform.billing.manage', null, ctx);
  }

  async confirmPaymentAccount(auth: AuthContext, changeId: string, ctx: RequestContext): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM billing.confirm_payment_account($1, $2, $3, $4, $5)`,
        [auth.sessionId, changeId, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    const action = 'billing.payment_account_confirmed';
    switch (r.outcome) {
      case 'ok':
        return;
      case 'forbidden':
        throw await this.refused(auth, action, 'platform.billing.account', changeId, ctx);
      case 'same_person':
        await this.refused(auth, action, 'platform.billing.account', changeId, ctx);
        throw new AppError(403, 'FORBIDDEN', 'Someone else must confirm an account you proposed');
      case 'proposer_lapsed':
        throw new AppError(
          409,
          'INVALID_LIFECYCLE_TRANSITION',
          'Whoever proposed it may no longer do so. Propose it again.',
        );
      default:
        throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'This proposal is no longer waiting');
    }
  }

  async hidePaymentAccount(auth: AuthContext, ctx: RequestContext): Promise<void> {
    const r = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM billing.hide_payment_account($1, $2, $3, $4)`,
        [auth.sessionId, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return row!;
    });
    if (r.outcome !== 'ok')
      throw await this.refused(auth, 'billing.payment_account_hidden', 'platform.billing.account', null, ctx);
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
      merchantId: auth.merchantId,
      actorIdentityId: auth.identityId,
      actorAudience: auth.audience,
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
