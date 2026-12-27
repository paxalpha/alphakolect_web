import { POSITION_AT, type Positioned } from '../../platform/pagination.js';
import { scopeOf, type TenantTx } from '../../platform/tenant.js';

// The billing module's scoped repository (P10; ADR-15 T13–T15, B1): the business's two reads. The app holds no privilege
// on the billing tables: each is a billing.* function called with the caller's session, which takes the business from the
// session and decides the permission. Dates are selected as text: a WAT calendar day has no time or zone.

export type SubscriptionRow = {
  status: 'trial' | 'active' | 'suspended' | 'cancelled';
  trial_ends_on: string;
  next_invoice_on: string;
  owed_minor: string;
};

export type PaymentAccountRow = {
  account_name: string | null;
  bank_name: string | null;
  account_number: string | null;
  instructions: string | null;
  hidden: boolean;
};

export type InvoiceDocumentRow = {
  number: string | null;
  business_name: string;
  billing_on: string;
  period_end: string;
  agents_counted: number;
  amount_minor: string;
  status: 'issued' | 'paid' | 'void';
  issued_at: Date;
  last_pay_on: string | null;
  confirmed_on: Date | null;
  paid_method: 'bank_transfer' | 'cash' | null;
  paid_reference: string | null;
};
export type NextChargeRow = { next_on: string; agents: number; expected_minor: string | null };
export type PlanRow = { min_agents: number; max_agents: number; price_minor: string; effective_from: string };

export type InvoiceFields = {
  id: string;
  billing_on: string;
  period_end: string;
  agents_counted: number;
  amount_minor: string;
  status: 'issued' | 'paid' | 'void';
  created_at: Date;
  last_pay_on: string | null;
  number: string | null;
};
export type InvoiceRow = InvoiceFields & Positioned;

export type PaymentFields = {
  id: string;
  invoice_id: string;
  billing_on: string;
  amount_minor: string;
  method: 'bank_transfer' | 'cash';
  reference: string;
  status: 'pending' | 'confirmed' | 'rejected';
  rejection_reason: string | null;
  created_at: Date;
};
export type PaymentRow = PaymentFields & Positioned;

export const billingRepository = {
  /** billing.merchant_payments: a page, newest first. */
  async payments(
    tx: TenantTx,
    limit: number,
    after: { at: string; id: string } | null,
  ): Promise<PaymentRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<PaymentRow>(
      `SELECT id, invoice_id, billing_on::text AS billing_on, amount_minor, method, reference, status,
              rejection_reason, created_at, ${POSITION_AT}
         FROM billing.merchant_payments($1, $2, $3::timestamptz, $4)`,
      [sessionId, limit, after?.at ?? null, after?.id ?? null],
    );
  },

  /** billing.merchant_subscription: null before the subscription is started. */
  async subscription(tx: TenantTx): Promise<SubscriptionRow | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<SubscriptionRow>(
      `SELECT status, trial_ends_on::text AS trial_ends_on, next_invoice_on::text AS next_invoice_on, owed_minor
         FROM billing.merchant_subscription($1)`,
      [sessionId],
    );
    return row ?? null;
  },

  /** billing.current_payment_account: where to pay; its columns are null until the team sets one. */
  async paymentAccount(tx: TenantTx): Promise<PaymentAccountRow | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<PaymentAccountRow>(
      `SELECT account_name, bank_name, account_number, instructions, hidden FROM billing.current_payment_account($1)`,
      [sessionId],
    );
    return row ?? null;
  },

  /** billing.merchant_invoice: one invoice with its confirmed payment, or nothing. */
  async invoiceDocument(tx: TenantTx, invoiceId: string): Promise<InvoiceDocumentRow | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<InvoiceDocumentRow>(
      `SELECT number, business_name, billing_on::text AS billing_on, period_end::text AS period_end, agents_counted,
              amount_minor, status, issued_at, last_pay_on::text AS last_pay_on, confirmed_on, paid_method, paid_reference
         FROM billing.merchant_invoice($1, $2)`,
      [sessionId, invoiceId],
    );
    return row ?? null;
  },

  /** billing.merchant_next_charge and merchant_plans: what will be charged. */
  async priceOutlook(tx: TenantTx): Promise<{ next: NextChargeRow | null; plans: PlanRow[] }> {
    const { sessionId } = scopeOf(tx);
    const [next] = await tx.query<NextChargeRow>(
      `SELECT next_on::text AS next_on, agents, expected_minor FROM billing.merchant_next_charge($1)`,
      [sessionId],
    );
    const plans = await tx.query<PlanRow>(
      `SELECT min_agents, max_agents, price_minor, effective_from::text AS effective_from
         FROM billing.merchant_plans($1)`,
      [sessionId],
    );
    return { next: next ?? null, plans };
  },

  /** billing.merchant_invoices: a page, newest first. */
  async invoices(
    tx: TenantTx,
    limit: number,
    after: { at: string; id: string } | null,
  ): Promise<InvoiceRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<InvoiceRow>(
      `SELECT id, billing_on::text AS billing_on, period_end::text AS period_end, agents_counted, amount_minor, status,
              created_at, last_pay_on::text AS last_pay_on, number, ${POSITION_AT}
         FROM billing.merchant_invoices($1, $2, $3::timestamptz, $4)`,
      [sessionId, limit, after?.at ?? null, after?.id ?? null],
    );
  },
};
