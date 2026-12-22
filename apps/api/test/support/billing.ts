import type pg from 'pg';

// Billing test support (P10).

/** What a refused call must not have touched: the business's subscription and invoices. */
export const BILLING_SNAPSHOT_SQL = `
         'subscriptions', (SELECT json_agg(x ORDER BY x.id) FROM billing.subscriptions x WHERE merchant_id = $1),
         'billingInvoices', (SELECT json_agg(x ORDER BY x.id) FROM billing.invoices x WHERE merchant_id = $1),
         'billingPeriods', (SELECT json_agg(x ORDER BY x.id) FROM billing.periods x WHERE merchant_id = $1),
         'customPrices', (SELECT json_agg(x ORDER BY x.id) FROM billing.custom_prices x WHERE merchant_id = $1)`;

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
