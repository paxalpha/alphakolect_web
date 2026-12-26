import { randomBytes } from 'node:crypto';
import type pg from 'pg';

// Billing test support (P10).

/** What a refused call must not have touched: the business's subscription and invoices. */
export const BILLING_SNAPSHOT_SQL = `
         'subscriptions', (SELECT json_agg(x ORDER BY x.id) FROM billing.subscriptions x WHERE merchant_id = $1),
         'billingInvoices', (SELECT json_agg(x ORDER BY x.id) FROM billing.invoices x WHERE merchant_id = $1),
         'billingPeriods', (SELECT json_agg(x ORDER BY x.id) FROM billing.periods x WHERE merchant_id = $1),
         'customPrices', (SELECT json_agg(x ORDER BY x.id) FROM billing.custom_prices x WHERE merchant_id = $1),
         'billingPayments', (SELECT json_agg(x ORDER BY x.id) FROM billing.payments x WHERE merchant_id = $1),
         'billingCancellations',
           (SELECT json_agg(x ORDER BY x.id) FROM billing.invoice_cancellations x WHERE merchant_id = $1)`;

/**
 * Issuing invoices acts on every business that is due, and test files share a database. A test that issues takes this
 * lock, so no other test issues between another's arranging a due date and its own request.
 */
export async function withIssuing<T>(db: pg.Client, run: () => Promise<T>): Promise<T> {
  await db.query(`SELECT pg_advisory_lock(hashtext('test.billing.issue'))`);
  try {
    return await run();
  } finally {
    await db.query(`SELECT pg_advisory_unlock(hashtext('test.billing.issue'))`);
  }
}

/**
 * A business with a subscription and three unpaid invoices: one to claim a payment against, one that already carries a
 * claim somebody else made, one somebody else has asked to cancel. Never due again and never overdue, so no test that issues invoices adds to it and no scheduled pass restricts it.
 */
export async function billingResources(db: pg.Client, merchantId: string) {
  const id = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0].id as string;
  const subscriptionId = await id(
    `INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
     VALUES ($1, 'active', '2026-01-01', 1, '2099-01-01') RETURNING id`,
    [merchantId],
  );
  const invoice = (billingOn: string) =>
    id(
      `INSERT INTO billing.invoices
         (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
       VALUES ($1, $2, $3::date, $3::date + 27, 0, 500000) RETURNING id`,
      [merchantId, subscriptionId, billingOn],
    );
  const invoiceId = await invoice('2099-02-01');
  const paymentId = await id(
    `INSERT INTO billing.payments
       (merchant_id, invoice_id, amount_minor, method, reference, idem_key, submitted_by_identity_id,
        submitted_by_audience)
     VALUES ($1, $2, 500000, 'cash', upper(gen_random_uuid()::text), gen_random_uuid()::text, gen_random_uuid(),
             'merchant')
     RETURNING id`,
    [merchantId, await invoice('2099-03-01')],
  );
  const cancellationId = await id(
    `INSERT INTO billing.invoice_cancellations (merchant_id, invoice_id, reason, requested_by_identity_id)
     VALUES ($1, $2, 'Issued in error', gen_random_uuid()) RETURNING id`,
    [merchantId, await invoice('2099-04-01')],
  );
  return { invoiceId, paymentId, cancellationId };
}

type Billed = { billing: { invoiceId: string } };
const claim = (w: Billed) => ({
  invoiceId: w.billing.invoiceId,
  amountMinor: '500000',
  method: 'cash',
  reference: `REF-${randomBytes(8).toString('hex')}`,
});

/** A valid body for each payment command. */
export const billingBodies = {
  submitSubscriptionPayment: claim,
  recordBillingPayment: claim,
  rejectBillingPayment: () => ({ reason: 'matrix test' }),
  requestInvoiceCancellation: () => ({ reason: 'matrix test' }),
};
