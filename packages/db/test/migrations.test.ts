import { readdirSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { FIXTURE } from './support/fixtures.js';
import { migrateDeploy, runPrisma } from './support/setup-db.js';

const MODULE_SCHEMAS = [
  'audit',
  'billing',
  'customers',
  'documents',
  'identity',
  'investments',
  'jobs',
  'kyc',
  'ledger',
  'loans',
  'notifications',
  'payments',
  'savings',
  'support',
  'tenancy',
  'util',
];

const TABLES = [
  'audit.audit_events',
  'audit.event_catalog',
  // P5.8 step (a): the retention purge's own tables (Part 2)
  'audit.purge_exports',
  'audit.purge_report_handovers',
  'audit.purge_report_requests',
  'audit.purge_reports',
  'audit.purge_reservation',
  'audit.purge_run_events',
  'audit.purge_run_pages',
  'audit.purge_runs',
  'billing.custom_prices',
  'billing.invoice_cancellations',
  'billing.invoices',
  'billing.lifecycle_history',
  'billing.notice_deliveries',
  'billing.notice_resends',
  'billing.payment_account',
  'billing.payment_account_changes',
  'billing.payments',
  'billing.periods',
  'billing.plans',
  'billing.queued_notices',
  'billing.standing_changes',
  'billing.subscriptions',
  'customers.app_invitations',
  'customers.assignments',
  'customers.customers',
  'identity.identities',
  'identity.membership_selection_challenges',
  'identity.mfa_challenges',
  'identity.one_time_tokens',
  'identity.permission_catalog',
  'identity.platform_membership_grants',
  'identity.platform_memberships',
  'identity.recovery_codes',
  'identity.refresh_tokens',
  'identity.sessions',
  'identity.totp_credentials',
  // P12: the outbox
  'investments.applications',
  'investments.products',
  'jobs.dedupe_keys',
  'jobs.event_types',
  'jobs.outbox_events',
  'jobs.relay_state',
  'jobs.schedules',
  'jobs.subject_sequences',
  'jobs.task_catalog',
  'ledger.accounts',
  'ledger.balance_projection',
  'ledger.chart_template',
  'ledger.journal_entries',
  'ledger.journal_lines',
  'ledger.ledgers',
  'ledger.posting_templates',
  'loans.application_installments',
  'loans.applications',
  'loans.products',
  // P12: in-app notices
  'notifications.notifications',
  'payments.live_wallets',
  'payments.payment_orders',
  'payments.provider_events',
  'payments.provider_transactions',
  'payments.receipts',
  'payments.reconciliation_findings',
  'savings.collections',
  'savings.cycles',
  'savings.enrolments',
  'savings.movements',
  'savings.opening_balances',
  'savings.packages',
  'savings.remittances',
  'savings.reversals',
  'savings.target_goals',
  // P12: support
  'support.announcement_targets',
  'support.announcements',
  'support.faqs',
  'support.messages',
  'support.tickets',
  'tenancy.branches',
  'tenancy.confirmation_requests',
  'tenancy.invitations',
  'tenancy.merchant_memberships',
  'tenancy.merchants',
  'tenancy.product_access',
  'tenancy.role_permissions',
  'tenancy.roles',
  'util.authorization_containment',
  'util.idempotency_records',
  'util.rate_limit_counters',
];

let owner: pg.Client;

beforeAll(async () => {
  owner = await connectAs('migrator');
});
afterAll(async () => {
  await owner.end();
});

describe('migrations from zero (P1 exit criterion)', () => {
  it('applied every migration in the repository, all finished, none rolled back', async () => {
    const onDisk = readdirSync(new URL('../prisma/migrations', import.meta.url), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const { rows } = await owner.query(
      `SELECT migration_name FROM public._prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
    );
    expect(rows.map((r) => r.migration_name)).toEqual(onDisk);
  });

  // These two start the Prisma CLI as a child process, which took 44 s on a memory-starved machine
  // (2026-10-04) — longer than the 30 s default — so they get more time. The assertions are unchanged.
  const CLI_TIMEOUT_MS = 120_000;

  it(
    're-running migrate deploy is a no-op',
    () => {
      expect(migrateDeploy(inject('testDatabase'))).toMatch(/No pending migrations to apply/);
    },
    CLI_TIMEOUT_MS,
  );

  it(
    'schema.prisma matches the migrated database exactly (no drift)',
    () => {
      // Exit code 0 = no difference, 2 = the schema and the migrations disagree.
      const { status, output } = runPrisma(
        ['migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code'],
        inject('testDatabase'),
      );
      expect(status, output).toBe(0);
    },
    CLI_TIMEOUT_MS,
  );

  it('takes no financial date from the server clock: every one is util.wat_date(), the Lagos day', async () => {
    // For the hour after midnight in Lagos the server is still on the day before. This also fails when a later
    // migration replaces a function from an older copy.
    const server = String.raw`\m(current_date|localtimestamp)\M|(now\(\)|current_timestamp)::date`;
    const functions = await owner.query(
      `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1) AND p.prosrc ~* $2 ORDER BY 1`,
      [MODULE_SCHEMAS, server],
    );
    const defaults = await owner.query(
      `SELECT table_schema || '.' || table_name || '.' || column_name AS name FROM information_schema.columns
        WHERE table_schema = ANY($1) AND column_default ~* $2 ORDER BY 1`,
      [MODULE_SCHEMAS, server],
    );
    expect([...functions.rows, ...defaults.rows]).toEqual([]);
  });

  it('writes the journal in one function, which refuses a closed month: every posting path ends there', async () => {
    // A later migration that adds a writer, or replaces the posting core from an older copy, fails here.
    const writers = await owner.query(
      `SELECT n.nspname || '.' || p.proname AS name, p.prosrc FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1) AND p.prosrc ~* $2 ORDER BY 1`,
      [MODULE_SCHEMAS, String.raw`INSERT\s+INTO\s+"?ledger"?\."?journal_(entries|lines)`],
    );
    expect(writers.rows.map((r) => r.name)).toEqual(['ledger.post_entry_locked']);
    expect(writers.rows[0].prosrc).toMatch(
      /p_effective_date <= \(SELECT l\.closed_through FROM ledger\.ledgers/,
    );
    expect(writers.rows[0].prosrc).toContain("'period_closed'");
  });

  it('created one schema per module (TARGET_ARCHITECTURE §19)', async () => {
    const { rows } = await owner.query(
      `SELECT nspname FROM pg_namespace WHERE nspname = ANY($1) ORDER BY nspname`,
      [MODULE_SCHEMAS],
    );
    expect(rows.map((r) => r.nspname)).toEqual(MODULE_SCHEMAS);
  });

  it('created exactly the expected tables, all owned by the migrator (never the app role)', async () => {
    const { rows } = await owner.query(
      `SELECT n.nspname || '.' || c.relname AS name, pg_get_userbyid(c.relowner) AS owner
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND n.nspname = ANY($1) ORDER BY 1`,
      [MODULE_SCHEMAS],
    );
    expect(rows.map((r) => r.name)).toEqual(TABLES);
    expect(new Set(rows.map((r) => r.owner))).toEqual(new Set(['alphakolect_migrator']));
  });
});

describe('ids and tenant keys', () => {
  it('generates UUIDv7 ids by default', async () => {
    const { rows } = await owner.query(`SELECT util.uuid_v7()::text AS id`);
    expect(rows[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("composite (merchant_id, id) keys reject a reference to another merchant's ledger", async () => {
    await owner.query('BEGIN');
    try {
      await expectSqlState(
        owner.query(
          `INSERT INTO ledger.accounts (merchant_id, ledger_id, code, name, type)
           VALUES ($1, $2, '9999', 'Cross-tenant', 'asset')`,
          [FIXTURE.A.merchantId, FIXTURE.B.ledgerId],
        ),
        SQLSTATE.foreignKeyViolation,
      );
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});
