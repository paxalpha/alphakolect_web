import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The one place a browser test writes to its throwaway database: moving a synthetic business back in time. A billing
// date is 90 days after sign-up and an invoice falls due a week after its date, which no browser test can wait for, and
// the product has no way to shorten either.

const COMPOSE = fileURLToPath(new URL('../../../../infrastructure/compose.yaml', import.meta.url));

function write(ownerEmail: string, sql: string): void {
  if (!/^[a-z0-9.-]+@example\.test$/.test(ownerEmail)) throw new Error('only a synthetic address');
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      COMPOSE,
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'alphakolect',
      '-d',
      'alphakolect',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, stdio: ['pipe', 'pipe', 'inherit'] },
  );
}

/** Make this owner's business look as if it signed up and confirmed its email 100 days ago. */
export function endTrial(ownerEmail: string): void {
  write(
    ownerEmail,
    `
      UPDATE identity.identities SET email_verified_at = now() - interval '100 days' WHERE email = '${ownerEmail}';
      UPDATE tenancy.merchants m SET created_at = now() - interval '100 days'
        FROM tenancy.merchant_memberships mm JOIN identity.identities i ON i.id = mm.identity_id
       WHERE mm.merchant_id = m.id AND mm.kind = 'owner' AND i.email = '${ownerEmail}';
    `,
  );
}

/**
 * Leave this owner's business with an invoice billed some days ago (eight or more is overdue) and unpaid, its notice
 * delivered that day, then run the restriction as the scheduler does. The scheduler itself is tested against the database and the jobs process.
 */
export function billOverdue(ownerEmail: string, daysAgo = 8): void {
  if (!Number.isInteger(daysAgo) || daysAgo < 1) throw new Error('a whole number of days');
  write(
    ownerEmail,
    `
      WITH billed AS (
        INSERT INTO billing.invoices (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
        SELECT s.merchant_id, s.id, util.wat_date() - ${daysAgo}, util.wat_date() + 19, 0, 500000
          FROM billing.subscriptions s
          JOIN tenancy.merchant_memberships mm ON mm.merchant_id = s.merchant_id AND mm.kind = 'owner'
          JOIN identity.identities i ON i.id = mm.identity_id
         WHERE i.email = '${ownerEmail}'
        RETURNING merchant_id, id, billing_on),
      queued AS (
        INSERT INTO billing.queued_notices (merchant_id, kind, subject_id)
        SELECT merchant_id, 'invoice_issued', id FROM billed)
      INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome, shown_at)
      SELECT merchant_id, id, 'shown', util.wat_midnight(billing_on) FROM billed;
      SELECT billing.restrict_overdue(5000);
    `,
  );
}

/** Leave this owner's business with an invoice whose notice the relay gave up on. */
export function billUnwarned(ownerEmail: string, daysAgo: number): void {
  write(
    ownerEmail,
    `
      WITH billed AS (
        INSERT INTO billing.invoices (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
        SELECT s.merchant_id, s.id, util.wat_date() - ${daysAgo}, util.wat_date() + 19, 0, 500000
          FROM billing.subscriptions s
          JOIN tenancy.merchant_memberships mm ON mm.merchant_id = s.merchant_id AND mm.kind = 'owner'
          JOIN identity.identities i ON i.id = mm.identity_id
         WHERE i.email = '${ownerEmail}'
        RETURNING merchant_id, id),
      queued AS (
        INSERT INTO billing.queued_notices (merchant_id, kind, subject_id)
        SELECT merchant_id, 'invoice_issued', id FROM billed)
      INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome)
      SELECT merchant_id, id, 'failed' FROM billed;
    `,
  );
}
