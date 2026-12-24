import { POSITION_AT, type Position, type Positioned } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { scopeOf, type TenantTx } from '../../platform/tenant.js';

// The loans module's scoped repository (P11). The app holds no privilege on the loans tables: every read and write is a
// loans.* database function called with the caller's session, which takes the business from the session, decides the
// permission and the branch scope, and records its activity event. Refusals are returned as outcomes. Amounts are kobo
// strings.

export type ProductFields = {
  id: string;
  name: string;
  interest_rate_bp: number;
  frequency: 'daily' | 'weekly' | 'monthly';
  installments: number;
  charge_minor: string;
  min_principal_minor: string;
  max_principal_minor: string;
  status: 'active' | 'archived';
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
};
export type ProductWrite = { outcome: 'ok' | 'forbidden' | 'not_found' | 'invalid' | 'name_taken' } & {
  [K in keyof ProductFields]: ProductFields[K] | null;
};

export type ApplicationFields = {
  id: string;
  customer_id: string;
  product_id: string;
  product_name: string;
  interest_rate_bp: number;
  frequency: 'daily' | 'weekly' | 'monthly';
  installments: number;
  charge_minor: string;
  principal_minor: string;
  interest_minor: string;
  total_minor: string;
  purpose: string | null;
  status: 'submitted' | 'approved' | 'rejected' | 'cancelled';
  submitted_by_membership_id: string;
  decided_by_membership_id: string | null;
  decided_at: Date | null;
  decision_reason: string | null;
  created_at: Date;
};
export type ApplicationRow = ApplicationFields & Positioned;
export type ApplicationOutcome =
  | 'ok'
  | 'replayed'
  | 'key_reused'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'invalid_status'
  | 'product_archived'
  | 'invalid_amount'
  | 'already_waiting'
  | 'self_decision'
  | 'customer_inactive';
export type ApplicationWrite = { outcome: ApplicationOutcome } & {
  [K in keyof ApplicationFields]: ApplicationFields[K] | null;
};

export type InstallmentFields = {
  number: number;
  principal_minor: string;
  interest_minor: string;
  amount_minor: string;
};

export type ProductInput = {
  name: string;
  interestRateBp: number;
  frequency: string;
  installments: number;
  chargeMinor: string;
  minPrincipalMinor: string;
  maxPrincipalMinor: string;
};

const PRODUCT_FIELDS = `id, name, interest_rate_bp, frequency, installments, charge_minor, min_principal_minor,
              max_principal_minor, status, created_at, updated_at, archived_at`;
const APPLICATION_FIELDS = `id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments,
              charge_minor, principal_minor, interest_minor, total_minor, purpose, status,
              submitted_by_membership_id, decided_by_membership_id, decided_at, decision_reason, created_at`;
const audit = (ctx: RequestContext) => [ctx.ip, ctx.userAgent, ctx.requestId];

export const loansRepository = {
  async products(tx: TenantTx, status: string | null): Promise<ProductFields[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<ProductFields>(`SELECT ${PRODUCT_FIELDS} FROM loans.list_products($1, NULL, $2)`, [
      sessionId,
      status,
    ]);
  },

  async createProduct(tx: TenantTx, input: ProductInput, ctx: RequestContext): Promise<ProductWrite> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ProductWrite>(
      `SELECT outcome, ${PRODUCT_FIELDS}
         FROM loans.create_product($1, $2, $3, $4, $5, $6::bigint, $7::bigint, $8::bigint, $9, $10, $11)`,
      [
        sessionId,
        input.name,
        input.interestRateBp,
        input.frequency,
        input.installments,
        input.chargeMinor,
        input.minPrincipalMinor,
        input.maxPrincipalMinor,
        ...audit(ctx),
      ],
    );
    return row!;
  },

  async updateProduct(
    tx: TenantTx,
    productId: string,
    change: object,
    ctx: RequestContext,
  ): Promise<ProductWrite> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ProductWrite>(
      `SELECT outcome, ${PRODUCT_FIELDS} FROM loans.update_product($1, $2, $3::jsonb, $4, $5, $6)`,
      [sessionId, productId, JSON.stringify(change), ...audit(ctx)],
    );
    return row!;
  },

  async submit(
    tx: TenantTx,
    input: {
      customerId: string;
      productId: string;
      principalMinor: string;
      purpose: string | null;
      idempotencyKey: string;
    },
    ctx: RequestContext,
  ): Promise<ApplicationWrite> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ApplicationWrite>(
      `SELECT outcome, ${APPLICATION_FIELDS}
         FROM loans.submit_application($1, $2, $3, $4::bigint, $5, $6, $7, $8, $9)`,
      [
        sessionId,
        input.customerId,
        input.productId,
        input.principalMinor,
        input.purpose,
        input.idempotencyKey,
        ...audit(ctx),
      ],
    );
    return row!;
  },

  async decide(
    tx: TenantTx,
    applicationId: string,
    decision: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<ApplicationWrite> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ApplicationWrite>(
      `SELECT outcome, ${APPLICATION_FIELDS} FROM loans.decide_application($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, applicationId, decision, reason, ...audit(ctx)],
    );
    return row!;
  },

  async cancel(
    tx: TenantTx,
    applicationId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<ApplicationWrite> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ApplicationWrite>(
      `SELECT outcome, ${APPLICATION_FIELDS} FROM loans.cancel_application($1, $2, $3, $4, $5, $6)`,
      [sessionId, applicationId, reason, ...audit(ctx)],
    );
    return row!;
  },

  async applications(
    tx: TenantTx,
    filter: { customerId: string | null; status: string | null },
    page: { limit: number; after: Position | null },
  ): Promise<ApplicationRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<ApplicationRow>(
      `SELECT ${APPLICATION_FIELDS}, ${POSITION_AT}
         FROM loans.list_applications($1, NULL, $2, $3, $4, $5::timestamptz, $6)`,
      [
        sessionId,
        filter.customerId,
        filter.status,
        page.limit,
        page.after?.at ?? null,
        page.after?.id ?? null,
      ],
    );
  },

  async application(tx: TenantTx, applicationId: string): Promise<ApplicationFields | undefined> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ApplicationFields>(
      `SELECT ${APPLICATION_FIELDS} FROM loans.list_applications($1, $2)`,
      [sessionId, applicationId],
    );
    return row;
  },

  async schedule(tx: TenantTx, applicationId: string): Promise<InstallmentFields[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<InstallmentFields>(
      `SELECT number, principal_minor, interest_minor, amount_minor FROM loans.application_schedule($1, $2)`,
      [sessionId, applicationId],
    );
  },

  async applicationBranch(tx: TenantTx, applicationId: string): Promise<string | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ branch_id: string | null }>(
      `SELECT loans.application_branch($1, $2) AS branch_id`,
      [sessionId, applicationId],
    );
    return row?.branch_id ?? null;
  },
};
